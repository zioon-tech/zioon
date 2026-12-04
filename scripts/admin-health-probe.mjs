import { open, rename, unlink, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { boundedJson } from "../apps/runtime/src/platform-admin/service-health.mjs";

const validUrl = value => {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash || !(url.protocol === "https:"
    || url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))) throw new Error("Invalid probe URL");
  return url.href;
};
export function validateProbeConfig(input) {
  if (!input || !Array.isArray(input.targets) || !input.targets.length || input.targets.length > 8
    || !Number.isInteger(input.failureThreshold ?? 3) || (input.failureThreshold ?? 3) < 2 || (input.failureThreshold ?? 3) > 10
    || !Number.isInteger(input.recoveryThreshold ?? 2) || (input.recoveryThreshold ?? 2) < 1 || (input.recoveryThreshold ?? 2) > 10)
    throw new Error("Invalid probe configuration");
  const targets = input.targets.map(target => {
    if (!/^[a-z][a-z0-9_-]{0,39}$/.test(target.id) || !["liveness", "discovery", "http"].includes(target.kind)) throw new Error("Invalid probe target");
    const url = validUrl(target.url);
    return { id: target.id, kind: target.kind, url, identity: createHash("sha256").update(`${target.kind}|${url}`).digest("hex") };
  });
  if (new Set(targets.map(target => target.id)).size !== targets.length) throw new Error("Duplicate probe target");
  let webhook = null;
  if (input.webhook) {
    webhook = { url: validUrl(input.webhook.url), bearerToken: input.webhook.bearerToken || "" };
    if (typeof webhook.bearerToken !== "string" || webhook.bearerToken.length > 512 || /[\x00-\x20\x7f]/.test(webhook.bearerToken))
      throw new Error("Invalid webhook authentication");
  }
  return { targets, webhook, failureThreshold: input.failureThreshold ?? 3, recoveryThreshold: input.recoveryThreshold ?? 2 };
}
export function validateProbeState(value, config) {
  if (!value || value.version !== 1 || typeof value.targets !== "object" || value.targets === null) throw new Error("Invalid probe state");
  const targets = {};
  for (const target of config.targets) {
    const row = value.targets[target.id];
    if (!row || row.identity !== target.identity) continue;
    if (!["ok", "failed"].includes(row.confirmedStatus) || !["ok", "failed"].includes(row.notifiedStatus)
      || !["consecutiveFailures", "consecutiveSuccesses", "changedAt"].every(key => Number.isSafeInteger(row[key]) && row[key] >= 0)
      || row.consecutiveFailures > 10 || row.consecutiveSuccesses > 10) throw new Error("Invalid target state");
    targets[target.id] = { ...row };
  }
  return { version: 1, targets };
}
export async function runHealthProbe(config, state = { version: 1, targets: {} }, { deliver = false, fetchImpl = fetch, now = Date.now } = {}) {
  if (deliver && !config.webhook) throw new Error("Delivery requires a configured webhook");
  const next = validateProbeState(state, config);
  const checks = [];
  // At most eight requests, sequential, each with a body and time bound.
  for (const target of config.targets) {
    const startedAt = now();
    let ok = false;
    try {
      const response = await fetchImpl(target.url, { redirect: "error", signal: AbortSignal.timeout(2500), headers: { accept: "application/json" } });
      if (response.ok) {
        if (target.kind === "http") { await response.body?.cancel(); ok = true; }
        else {
          const value = await boundedJson(response, 65536);
          ok = target.kind === "discovery" ? value.issuer === new URL(target.url).origin : value.ok === true || value.status === "ok";
        }
      } else await response.body?.cancel();
    } catch { /* Diagnostics deliberately exclude target URLs and response bodies. */ }
    const latencyMs = Math.max(0, now() - startedAt);
    const row = next.targets[target.id] || { identity: target.identity, confirmedStatus: "ok", notifiedStatus: "ok",
      consecutiveFailures: 0, consecutiveSuccesses: 0, changedAt: now() };
    row.consecutiveFailures = ok ? 0 : Math.min(10, row.consecutiveFailures + 1);
    row.consecutiveSuccesses = ok ? Math.min(10, row.consecutiveSuccesses + 1) : 0;
    const confirmed = !ok && row.consecutiveFailures >= config.failureThreshold ? "failed"
      : ok && row.consecutiveSuccesses >= config.recoveryThreshold ? "ok" : row.confirmedStatus;
    if (row.confirmedStatus !== confirmed) { row.confirmedStatus = confirmed; row.changedAt = now(); }
    const event = row.confirmedStatus !== row.notifiedStatus ? {
      eventId: `${target.id}:${target.identity.slice(0, 12)}:${row.changedAt}:${row.confirmedStatus}`,
      target: target.id, status: row.confirmedStatus, changedAt: row.changedAt, kind: target.kind
    } : null;
    let delivery = event ? "dry_run" : "not_needed";
    if (event && deliver) {
      try {
        const response = await fetchImpl(config.webhook.url, { method: "POST", redirect: "error", signal: AbortSignal.timeout(2500),
          headers: { "content-type": "application/json", "idempotency-key": event.eventId,
            ...(config.webhook.bearerToken ? { authorization: `Bearer ${config.webhook.bearerToken}` } : {}) },
          body: JSON.stringify(event) });
        await response.body?.cancel();
        if (!response.ok) throw new Error("Webhook failed");
        row.notifiedStatus = row.confirmedStatus; delivery = "delivered";
      } catch { delivery = "retry_pending"; }
    }
    next.targets[target.id] = row;
    checks.push({ id: target.id, ok, latencyMs, checkedAt: now(),
      confirmedStatus: row.confirmedStatus, consecutiveFailures: row.consecutiveFailures, event, delivery });
  }
  return { state: next, checks, mode: deliver ? "deliver" : "dry_run" };
}
async function readSmallJson(path, max) {
  const file = await open(path, "r");
  try {
    const buffer = Buffer.alloc(max + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await file.read(buffer, size, buffer.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > max) throw new Error("JSON file exceeds size limit");
    return JSON.parse(buffer.subarray(0, size).toString("utf8"));
  } finally { await file.close(); }
}
async function acquireLock(path) {
  try {
    const file = await open(path, "wx", 0o600);
    await file.writeFile(JSON.stringify({ pid: process.pid }));
    return file;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const existing = await open(path, "r");
    let stale = false, identity;
    try {
      identity = await existing.stat();
      const value = await readSmallJson(path, 128).catch(() => null);
      if (Number.isSafeInteger(value?.pid) && value.pid > 0) {
        try { process.kill(value.pid, 0); } catch (error) { stale = error.code === "ESRCH"; }
      } else stale = Date.now() - identity.mtimeMs > 120000;
    } finally { await existing.close(); }
    if (!stale) throw error;
    const current = await open(path, "r");
    const latest = await current.stat(); await current.close();
    if (latest.ino !== identity.ino || latest.mtimeMs !== identity.mtimeMs) throw error;
    await unlink(path);
    const file = await open(path, "wx", 0o600);
    await file.writeFile(JSON.stringify({ pid: process.pid }));
    return file;
  }
}
export async function probeCli(args) {
  const deliver = args.includes("--deliver");
  const configFlag = args.indexOf("--config"), stateFlag = args.indexOf("--state");
  if (configFlag < 0 || stateFlag < 0 || !args[configFlag + 1] || !args[stateFlag + 1]
    || args.length !== (deliver ? 5 : 4)) throw new Error("Usage: node scripts/admin-health-probe.mjs --config FILE --state FILE [--deliver]");
  const configPath = resolve(args[configFlag + 1]), statePath = resolve(args[stateFlag + 1]);
  if (configPath === statePath) throw new Error("Configuration and state paths must differ");
  const config = validateProbeConfig(await readSmallJson(configPath, 16384));
  await mkdir(dirname(statePath), { recursive: true, mode: 0o700 });
  const lock = await acquireLock(`${statePath}.lock`);
  let temporary;
  try {
    const state = await readSmallJson(statePath, 32768).catch(error => {
      if (error.code === "ENOENT") return { version: 1, targets: {} };
      throw error;
    });
    const result = await runHealthProbe(config, state, { deliver });
    temporary = `${statePath}.${process.pid}.tmp`;
    const file = await open(temporary, "wx", 0o600);
    try { await file.writeFile(JSON.stringify(result.state)); await file.sync(); } finally { await file.close(); }
    await rename(temporary, statePath); temporary = null;
    console.log(JSON.stringify({ mode: result.mode, checks: result.checks }));
    return result.checks.some(row => !row.ok || row.delivery === "retry_pending") ? 1 : 0;
  } finally {
    if (temporary) await unlink(temporary).catch(() => {});
    await lock.close(); await unlink(`${statePath}.lock`);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  probeCli(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(error => {
    console.error(error.code === "EEXIST" ? "Probe already running, or stale lock requires inspection" : "Probe failed; check configuration and local state");
    process.exitCode = 2;
  });
}
