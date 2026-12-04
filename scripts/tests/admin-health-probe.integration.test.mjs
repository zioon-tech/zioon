import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { validateProbeConfig, runHealthProbe } from "../admin-health-probe.mjs";

test("Local external probes confirm failures, deduplicate, retry delivery and notify recovery", async () => {
  let failed = false, deliveryFails = false, notifications = [], healthCalls = 0, time = 1000;
  const server = createServer(async (req, res) => {
    if (req.url === "/health") {
      healthCalls++; res.writeHead(failed ? 503 : 200, { "content-type": "application/json" }); res.end('{"ok":true}'); return;
    }
    assert.equal(req.url, "/receiver");
    let body = ""; for await (const chunk of req) body += chunk;
    const event = JSON.parse(body); assert.equal(req.headers["idempotency-key"], event.eventId);
    notifications.push(event); res.writeHead(deliveryFails ? 503 : 204); res.end();
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const config = validateProbeConfig({ targets: [{ id: "runtime", url: origin + "/health", kind: "liveness" }],
    webhook: { url: origin + "/receiver" } });
  let state;
  const step = async (deliver = true) => { time += 60000; const result = await runHealthProbe(config, state, { deliver, now: () => time }); state = result.state; return result; };
  try {
    await step(); failed = true;
    await step(); await step(); assert.equal(notifications.length, 0);
    deliveryFails = true;
    assert.equal((await step()).checks[0].delivery, "retry_pending");
    const firstId = notifications[0].eventId;
    deliveryFails = false; assert.equal((await step()).checks[0].delivery, "delivered");
    assert.equal(notifications[1].eventId, firstId);
    await step(); assert.equal(notifications.length, 2);
    failed = false; await step(); assert.equal(notifications.length, 2);
    await step(); assert.equal(notifications.at(-1).status, "ok");
    await step(); assert.equal(notifications.length, 3);
    failed = true; await step(false); await step(false);
    const dry = await step(false);
    assert.equal(dry.checks[0].delivery, "dry_run"); assert.equal(notifications.length, 3);
    assert.equal(healthCalls, 12);
    assert.throws(() => validateProbeConfig({ targets: [{ id: "runtime", kind: "liveness", url: "http://remote.invalid" }] }));
    assert.throws(() => validateProbeConfig({ targets: [{ id: "runtime", kind: "liveness", url: origin + "/health?token=secret" }] }));
    assert.throws(() => validateProbeConfig({ targets: Array(9).fill(config.targets[0]) }));
    await assert.rejects(runHealthProbe(config, { version: 1, targets: { runtime: { ...state.targets.runtime, consecutiveFailures: -1 } } }));
  } finally { await new Promise(done => { server.close(done); server.closeAllConnections(); }); }
});

test("Probe rejects oversized bodies and resets state when a target changes", async () => {
  const config = validateProbeConfig({ targets: [{ id: "memory", kind: "liveness", url: "http://127.0.0.1/health" }] });
  let state;
  for (let i = 0; i < 3; i++) {
    const result = await runHealthProbe(config, state, { fetchImpl: async () => new Response("x".repeat(65537)) });
    state = result.state;
  }
  assert.equal(state.targets.memory.confirmedStatus, "failed");
  const changed = validateProbeConfig({ targets: [{ id: "memory", kind: "liveness", url: "http://127.0.0.1/ready" }] });
  const result = await runHealthProbe(changed, state, { fetchImpl: async () => new Response('{"ok":true}') });
  assert.equal(result.checks[0].confirmedStatus, "ok"); assert.equal(result.checks[0].event, null);
});

test("CLI persists local state, reclaims abandoned locks and rejects malformed state", async () => {
  const temp = await mkdtemp(join(tmpdir(), "admin-probe-"));
  const server = createServer((req, res) => { res.writeHead(200); res.end('{"ok":true}'); });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const configPath = join(temp, "config.json"), statePath = join(temp, "state.json");
  await writeFile(configPath, JSON.stringify({ targets: [{ id: "runtime", kind: "liveness",
    url: `http://127.0.0.1:${server.address().port}/health` }] }));
  const cli = new URL("../admin-health-probe.mjs", import.meta.url).pathname;
  const args = [cli, "--config", configPath, "--state", statePath];
  const execute = promisify(execFile);
  try {
    const result = await execute(process.execPath, args);
    assert.equal(JSON.parse(result.stdout).mode, "dry_run");
    const state = JSON.parse(await readFile(statePath, "utf8"));
    assert.equal(state.targets.runtime.consecutiveSuccesses, 1);
    await writeFile(`${statePath}.lock`, '{"pid":2147483647}');
    await execute(process.execPath, args);
    assert.equal(JSON.parse(await readFile(statePath, "utf8")).targets.runtime.consecutiveSuccesses, 2);
    await writeFile(`${statePath}.lock`, JSON.stringify({ pid: process.pid }));
    await assert.rejects(execute(process.execPath, args), error => error.code === 2);
    await rm(`${statePath}.lock`);
    await writeFile(statePath, "invalid");
    await assert.rejects(execute(process.execPath, args), error => error.code === 2);
    assert.equal(await readFile(statePath, "utf8"), "invalid");
  } finally { await new Promise(done => { server.close(done); server.closeAllConnections(); }); await rm(temp, { recursive: true, force: true }); }
});
