import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { createLocalDevOidc, localDevSubject } from "../apps/runtime/src/accounts/local-dev-oidc.mjs";
import { PostgresAccountStore } from "../apps/runtime/src/accounts/postgres-account-store.mjs";
import { privateExtensionRelease } from "../packages/runtime-client/src/extension-package.mjs";

// This isolated development fixture shares only the existing local IdP.
// It never imports ADC tokens, browser cookies, or model credentials.
const repository = resolve(import.meta.dirname, "..");
const directory = resolve(process.env.ZIOON_BYTEINTL_PREVIEW_DIR || join(tmpdir(), "zioon-byteintl-workbench-20261128"));
const runtimeOrigin = "http://localhost:18867";
const issuer = "http://localhost:18081";
const adcOrigin = process.env.ZIOON_BYTEINTL_ADC_ORIGIN || "https://adc.zioon.tech";
const providerNodeId = process.env.ZIOON_BYTEINTL_PROVIDER_NODE_ID || "node_0mvizth2uf3cc0e8f84ae7f78b7a0";
const credentialsFile = "/data00/home/tangzihang.133/.zion-next/byteintl-workbench-20261128.json";
const workbenchDist = join(repository, ".migration-build/workbench-candidate");
await access(join(workbenchDist, "index.html"));
await mkdir(directory, { recursive: true, mode: 0o700 });
const source = JSON.parse(await readFile(join(tmpdir(), "zioon-adc-local-20261126/preview.json"), "utf8"));
const configPath = join(directory, "preview.json");
let config;
try { config = JSON.parse(await readFile(configPath, "utf8")); }
catch (error) { if (error.code !== "ENOENT") throw error; }
if (!config) {
  const adminUrl = new URL(source.databases.zioon);
  adminUrl.pathname = "/zion";
  const admin = new pg.Pool({ connectionString: adminUrl.href, max: 1 });
  const database = `zioon_byteintl_preview_${randomBytes(5).toString("hex")}`;
  try { await admin.query(`CREATE DATABASE "${database}"`); }
  finally { await admin.end(); }
  const databaseUrl = new URL(adminUrl);
  databaseUrl.pathname = `/${database}`;
  const accounts = await new PostgresAccountStore({ connectionString: databaseUrl.href }).initialize();
  try {
    const user = await accounts.resolveIdentity({ issuer, subject: localDevSubject("test@zioon.local"),
      name: "ADC 本地测试", email: "test@zioon.local", emailVerified: true });
    const space = await accounts.personalSpace(user.id);
    config = { version: 1, databaseUrl: databaseUrl.href, identityDatabaseUrl: source.databases.zioon,
      userId: user.id, spaceId: space.id, email: user.email, runtimeOrigin, issuer, adcOrigin };
    await writeFile(configPath, JSON.stringify(config, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  } finally { await accounts.close(); }
}
if (config.runtimeOrigin !== runtimeOrigin || config.issuer !== issuer
  || (!process.env.ZIOON_BYTEINTL_ADC_ORIGIN && config.adcOrigin !== adcOrigin))
  throw new Error("This preview configuration belongs to another environment.");
for (const origin of [runtimeOrigin, issuer]) {
  if (await fetch(`${origin}/health`, { signal: AbortSignal.timeout(1000) }).then(() => true).catch(() => false))
    throw new Error(`The preview is already running: ${origin}`);
}
const artifact = JSON.parse(await readFile(config.artifactFile
  || join(repository, ".migration-build/byteintl-account-v025-20261128.json"), "utf8"));
const release = privateExtensionRelease(artifact, config.userId, "ADC 本地测试");
const accounts = await new PostgresAccountStore({ connectionString: config.databaseUrl }).initialize();
let identity, runtime;
let stopping = false;
const log = createWriteStream(join(directory, "runtime.log"), { flags: "a", mode: 0o600 });
const stop = async () => {
  if (stopping) return;
  stopping = true;
  runtime?.kill("SIGTERM");
  await identity?.close();
  await accounts.close();
  log.end();
};
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => void stop());
try {
  identity = await createLocalDevOidc({ databaseUrl: config.identityDatabaseUrl, port: 18081,
    publicIssuer: issuer, development: true, runtimeOrigin, clientId: "zion-local" });
  runtime = spawn(process.execPath, ["apps/runtime/src/main.mjs"], {
    cwd: repository, stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      ZION_DATABASE_URL: config.databaseUrl, ZION_SPACE_ID: config.spaceId,
      ZION_RUNTIME_AUTH_MODE: "accounts", ZION_RUNTIME_HOST: "127.0.0.1",
      ZION_RUNTIME_PORT: "18867", ZION_RUNTIME_PUBLIC_URL: runtimeOrigin,
      ZION_RUNTIME_DATA_DIR: join(directory, "runtime"), ZION_RUNTIME_WORKBENCH_DIST: workbenchDist,
      ZION_OIDC_ISSUER: issuer, ZION_OIDC_CLIENT_ID: "zion-local", ZION_OIDC_CLIENT_SECRET: "",
      ZION_ACCOUNT_ALLOW_LOOPBACK_HTTP: "1", ZION_ACCOUNT_LEGACY_WORKSPACE_ID: "",
      ZION_RUNTIME_ENGINE: "echo", ZION_RUNTIME_TOOL_MODE: "node",
      ZION_RUNTIME_PLUGINS: "dev.session-manager,dev.skills,dev.tools,dev.plugins,dev.terminal-manager,dev.agents,dev.scheduler,dev.langchain-chat,dev.mail,dev.context-compression,dev.goal,dev.observability",
      ZION_RUNTIME_EXTERNAL_PLUGINS: "none", ZION_RUNTIME_EXTERNALIZED_BUILTIN_SYNC: "0",
      ZION_RUNTIME_EXTERNAL_PLUGIN_ROOT: join(directory, "plugins"), ZION_ENV: "development",
      ZION_ALLOW_DANGEROUS: "1", ZION_ACCOUNT_ALLOW_RESOURCE_EXECUTION: "1",
      ZION_RUNTIME_MIGRATE_LOCAL_TOOLS_STATE: "0", ZION_ARTIFACT_STORE: "local",
      ZION_ARTIFACT_DIRECTORY: join(directory, "artifacts"),
      ZIOON_ADC_EXECUTION_RESOURCES: "1", ZIOON_ADC_WORKSPACE: "1",
      ZIOON_ADC_SERVICE_URL: adcOrigin, ZIOON_ADC_PROVIDER_ID: "zioon-preview",
      ZIOON_ADC_ORIGIN: "", ZIOON_ACCOUNT_ISSUER: "", ZIOON_ACCOUNT_COOKIE_DOMAIN: "",
      ZION_MEMORY_SERVICE_URL: "", ZION_MEMORY_ACCOUNT_CONNECTIONS_DIR: "",
      ZIOON_WORKBENCH_ORIGIN: runtimeOrigin, ZIOON_MOBILE_ORIGIN: runtimeOrigin,
      ZION_LOCAL_TOOLS_URL: "http://127.0.0.1:1", ZION_PLUGIN_SERVICE_URL: "http://127.0.0.1:1",
      ZION_DATABASE_POOL_SIZE: "5"
    }
  });
  runtime.stdout.pipe(log, { end: false });
  runtime.stderr.pipe(log, { end: false });
  const exited = new Promise((done, reject) => {
    runtime.once("error", reject);
    runtime.once("exit", (code, signal) => done({ code, signal }));
  });
  for (let attempt = 0; ; attempt++) {
    if (runtime.exitCode !== null || attempt === 150)
      throw new Error(`Runtime startup failed; inspect ${join(directory, "runtime.log")}`);
    if (await fetch(`${runtimeOrigin}/health`, { signal: AbortSignal.timeout(1000) })
      .then(response => response.ok).catch(() => false)) break;
    await new Promise(done => setTimeout(done, 100));
  }
  // A newly issued session belongs only to the reserved local test fixture.
  const session = await accounts.createSession(config.userId, { activeSpaceId: config.spaceId });
  await writeFile(join(directory, "fixture-api-session.json"),
    JSON.stringify({ token: session.token, expiresAt: session.expiresAt }) + "\n", { mode: 0o600 });
  const api = async (path, method = "GET", body) => {
    const response = await fetch(`${runtimeOrigin}${path}`, {
      method, headers: { authorization: `Bearer ${session.token}`, origin: runtimeOrigin,
        ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error", signal: AbortSignal.timeout(30000)
    });
    const value = await response.json();
    if (!response.ok) throw new Error(`${path}: ${value.code || response.status}: ${value.error || ""}`);
    return value;
  };
  let snapshot = await api("/v1/marketplace/snapshot");
  if (!snapshot.entries.some(entry => entry.id === release.id)) {
    await api("/v1/marketplace/private-releases", "POST", { artifact, expectedRevision: snapshot.revision });
    snapshot = await api("/v1/marketplace/snapshot");
  }
  if (!snapshot.entries.find(entry => entry.id === release.id)?.installation)
    await api(`/v1/marketplace/installations/${encodeURIComponent(release.id)}`, "POST",
      { version: release.version, digest: snapshot.entries.find(entry => entry.id === release.id).digest,
        expectedRevision: snapshot.revision });
  const ready = { ready: true, workbench: `${runtimeOrigin}/`, login: `${runtimeOrigin}/v1/account/login?returnTo=/`,
    account: config.email, userId: config.userId, spaceId: config.spaceId, adc: adcOrigin,
    providerNodeId, listingId: release.id, credentialsFile, version: artifact.manifest.version,
    directory, state: "awaiting_adc_authorization" };
  await writeFile(join(directory, "ready.json"), JSON.stringify(ready, null, 2) + "\n", { mode: 0o600 });
  console.log(JSON.stringify(ready, null, 2));
  const result = await exited;
  if (!stopping && result.code !== 0) throw new Error(`Runtime exited: ${result.code ?? result.signal}`);
} finally { await stop(); }
