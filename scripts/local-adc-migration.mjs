import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { finished } from "node:stream/promises";
import { mkdir, readFile, writeFile, access, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import pg from "pg";
import { createLocalDevOidc, localDevSubject } from "../apps/runtime/src/accounts/local-dev-oidc.mjs";
import { PostgresAccountStore } from "../apps/runtime/src/accounts/postgres-account-store.mjs";
import { repairLocalAdcIdentityFixture } from "./local-adc-identity-fixture.mjs";
import { prepareZioonDevice } from "./prepare-zioon-device.mjs";

const repository = resolve(import.meta.dirname, "..");
const adcRoot = resolve(repository, "../adc-zioon-migration-20261126");
const directory = resolve(process.env.ZIOON_ADC_PREVIEW_DIR || join(tmpdir(), "zioon-adc-local-20261126"));
const runtimeOrigin = "http://127.0.0.1:18866";
const issuer = "http://127.0.0.1:18080";
const adcOrigin = "http://127.0.0.1:18987";
const publicConfig = join(directory, "preview.json");
const packaged = resolve(process.env.ADC_NODE_PACKAGE || join(adcRoot, ".migration-build/provider-verified-node"));
const binary = join(packaged, "runtime/bin/node");
const nodeEntry = join(packaged, "lib/adc-node.mjs");
const workspace = join(directory, "workspace");
const workbenchDist = resolve(process.env.ZIOON_WORKBENCH_DIST || join(repository, ".migration-build/workbench-candidate"));
const nodeEnvironment = { ...process.env, ADC_NODE_CONFIG: join(directory, "node", "node.json") };
const nodeCli = args => promisify(execFile)(binary, [nodeEntry, ...args], { env: nodeEnvironment, timeout: 60000 });
const command = process.argv[2] || "up";

await mkdir(directory, { recursive: true, mode: 0o700 });
if (command === "repair-login") {
  const config = JSON.parse(await readFile(publicConfig, "utf8"));
  console.log(JSON.stringify(await repairLocalAdcIdentityFixture(config)));
} else if (command === "prepare-provider") {
  const providerPackage = JSON.parse(await readFile(join(repository, ".migration-build/adc-provider-package.json"), "utf8"));
  console.log(JSON.stringify(await prepareZioonDevice({ cli: nodeCli, receipt: providerPackage, expectedOrigin: adcOrigin })));
} else if (command === "device") {
  const cli = nodeCli;
  const status = JSON.parse((await cli(["status"])).stdout);
  if (!status.paired && !process.argv[3]) throw new Error("Pass the pairing code created in the local ADC Console.");
  if (!status.paired) await cli(["setup","--url",adcOrigin,"--code",process.argv[3],
    "--label","本地 ADC 验收 Mac","--access","selected","--root-path",workspace,"--root-id","root_preview","--no-service"]);
  else if (status.controlPlaneUrl !== adcOrigin) throw new Error("The preview Node belongs to another origin.");
  await cli(["workspace","on"]);
  const receipt = JSON.parse(await readFile(join(repository, ".migration-build/adc-provider-package.json"), "utf8"));
  console.log(JSON.stringify(await prepareZioonDevice({ cli, receipt, expectedOrigin: adcOrigin })));
  const child = spawn(binary, [nodeEntry, "run"], { env: nodeEnvironment, stdio: "inherit" });
  for (const signal of ["SIGINT","SIGTERM"]) process.once(signal, () => child.kill(signal));
  await new Promise(done => child.once("exit", done));
} else if (command === "up") {
  await Promise.all([access(join(workbenchDist, "index.html")), access(join(adcRoot, "apps/console/dist/index.html")), access(binary)]);
  const adminUrl = "postgresql://zion@127.0.0.1:55432/zion?sslmode=disable";
  const admin = new pg.Pool({ connectionString: adminUrl, max: 1 });
  let config;
  try { config = JSON.parse(await readFile(publicConfig, "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  if (!config) {
    const suffix = randomBytes(5).toString("hex");
    const names = { zioon: `zioon_adc_preview_${suffix}`, adc: `adc_zioon_preview_${suffix}` };
    for (const name of Object.values(names)) await admin.query(`CREATE DATABASE "${name}"`);
    const urls = Object.fromEntries(Object.entries(names).map(([name, database]) => {
      const url = new URL(adminUrl); url.pathname = `/${database}`; return [name, url.href];
    }));
    const accounts = await new PostgresAccountStore({ connectionString: urls.zioon }).initialize();
    try {
      const identity = await accounts.resolveIdentity({ issuer, subject: localDevSubject("preview-infrastructure@example.test"),
        name: "本地验收环境", email: "preview-infrastructure@example.test", emailVerified: true });
      const space = await accounts.personalSpace(identity.id);
      config = { version: 1, databases: urls, spaceId: space.id, runtimeOrigin, issuer, adcOrigin };
      await writeFile(publicConfig, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
      await writeFile(join(directory, "adc-server.secret"), randomBytes(48).toString("base64url"), { mode: 0o600 });
    } finally { await accounts.close(); }
  }
  await admin.end();
  if (config.runtimeOrigin !== runtimeOrigin || config.adcOrigin !== adcOrigin || config.issuer !== issuer)
    throw new Error("Preview configuration does not match this environment.");
  await mkdir(workspace, { recursive: true });
  try { await writeFile(join(workspace, "README.md"), "# ADC 本地验收\n\n可以在这里测试文件编辑、上传、终端与插件。\n", { flag: "wx" }); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  for (const origin of [runtimeOrigin, issuer, adcOrigin]) {
    const serving = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(500) }).then(() => true).catch(() => false);
    if (serving) throw new Error(`Port already serves another process: ${origin}`);
  }
  const logDirectory = join(directory, "logs", new Date().toISOString().replace(/[:.]/g, "-"));
  await mkdir(logDirectory, { recursive: true, mode: 0o700 });
  const children = [], outputs = new Map(), logs = [];
  let stopping = false, resolveStopped;
  const stopped = new Promise(done => { resolveStopped = done; });
  const start = (name, command, args, cwd, env) => {
    const logPath = join(logDirectory, `${name}.log`);
    const log = createWriteStream(logPath, { flags: "a", mode: 0o600 });
    logs.push(log);
    log.on("error", error => {
      console.error(`Cannot write ${name} log: ${error.message}`);
      process.exitCode = 1;
      resolveStopped();
    });
    const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore","pipe","pipe"] });
    children.push(child);
    outputs.set(name, "");
    for (const stream of [child.stdout, child.stderr]) stream.on("data", bytes => {
      outputs.set(name, (outputs.get(name) + bytes.toString()).slice(-16000));
      log.write(bytes);
    });
    child.once("error", error => {
      console.error(`${name} failed: ${error.message}. Log: ${logPath}`);
      process.exitCode = 1;
      resolveStopped();
    });
    child.once("close", (code, signal) => {
      log.end();
      if (!stopping) {
        console.error(`${name} exited: ${code ?? signal}. Log: ${logPath}\n${outputs.get(name)}`);
        process.exitCode = code || 1;
        resolveStopped();
      }
    });
    return child;
  };
  const ready = async (name, origin, child, healthPath = "/health") => {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (child.exitCode !== null) throw new Error(`${name} startup failed\n${outputs.get(name)}`);
      if (await fetch(`${origin}${healthPath}`, { signal: AbortSignal.timeout(1000) }).then(r => r.ok).catch(() => false)) return;
      await new Promise(done => setTimeout(done, 100));
    }
    throw new Error(`${name} startup timed out\n${outputs.get(name)}`);
  };
  let identity;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    for (const child of children.reverse()) if (child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise(done => {
        const timer = setTimeout(() => { child.kill("SIGKILL"); done(); }, 5000);
        child.once("exit", () => { clearTimeout(timer); done(); });
      });
    }
    await identity?.close();
    for (const log of logs) {
      log.end();
      await finished(log).catch(() => {});
    }
  };
  for (const signal of ["SIGINT","SIGTERM"]) process.once(signal, () => resolveStopped());
  try {
    identity = await createLocalDevOidc({ databaseUrl: config.databases.zioon, port: 18080,
      runtimeOrigin, clientId: "zion-local",
      additionalClients: [{ id: "adc-local", redirectUri: `${adcOrigin}/api/auth/callback/zioon` }] });
    const adc = start("ADC", process.execPath, ["--import","tsx","apps/control-plane/src/main.ts"], adcRoot, {
      DATABASE_URL: config.databases.adc, ADC_AUTH_SECRET: (await readFile(join(directory, "adc-server.secret"), "utf8")).trim(),
      ADC_PUBLIC_URL: adcOrigin, PORT: "18987", HOST: "127.0.0.1", ADC_WORKSPACE_ENABLED: "1",
      ADC_WORKSPACE_ORIGINS: runtimeOrigin, ADC_CORS_ORIGINS: runtimeOrigin,
      ADC_WORKSPACE_DIRECT_ORIGINS: runtimeOrigin,
      ADC_WORKSPACE_DIRECT_REDIRECT_URIS: `${runtimeOrigin}/,${runtimeOrigin}/mobile/`,
      ADC_WORKSPACE_DIRECT_NAVIGATION_QUERY_KEYS: "space,zionSession",
      ADC_AUTH_APP_NAME: "Zioon Account",
      ADC_OAUTH_DYNAMIC_REGISTRATION: "true", ADC_REQUIRE_EMAIL_VERIFICATION: "false",
      ADC_REGISTRATION_ENABLED: "true",
      ADC_ACCOUNT_OIDC_ISSUER: issuer, ADC_ACCOUNT_OIDC_CLIENT_ID: "adc-local", ADC_ACCOUNT_OIDC_CLIENT_SECRET: "",
      ADC_ACCOUNT_OIDC_PROVIDER_ID: "zioon", ADC_ACCOUNT_OIDC_NAME: "Zioon",
      ADC_NODE_RELEASE_DIR: join(adcRoot, ".migration-build/node"), ADC_TRANSFER_BACKEND: "local",
      ADC_TRANSFER_DIR: join(directory, "transfers"), ADC_ASSET_DIR: join(directory, "assets"),
      ZIOON_ACCOUNT_ISSUER: "", ZIOON_ACCOUNT_COOKIE_DOMAIN: "", ADC_SMTP_URL: "",
      ADC_GITHUB_CLIENT_ID: "", ADC_GITHUB_CLIENT_SECRET: ""
    });
    await ready("ADC", adcOrigin, adc);
    await repairLocalAdcIdentityFixture(config);
    const runtime = start("Zioon", process.execPath, ["apps/runtime/src/main.mjs"], repository, {
      ZION_DATABASE_URL: config.databases.zioon, ZION_SPACE_ID: config.spaceId, ZION_RUNTIME_AUTH_MODE: "accounts",
      ZION_RUNTIME_HOST: "127.0.0.1", ZION_RUNTIME_PORT: "18866", ZION_RUNTIME_PUBLIC_URL: runtimeOrigin,
      ZION_RUNTIME_DATA_DIR: join(directory, "runtime"), ZION_RUNTIME_WORKBENCH_DIST: workbenchDist,
      ZION_OIDC_ISSUER: issuer, ZION_OIDC_CLIENT_ID: "zion-local", ZION_ACCOUNT_ALLOW_LOOPBACK_HTTP: "1",
      ZION_OIDC_CLIENT_SECRET: "", ZION_ACCOUNT_LEGACY_WORKSPACE_ID: "",
      ZION_RUNTIME_MODEL_PROFILES: join(directory, "runtime/model-profiles.json"),
      ZION_RUNTIME_INTERACTION_PROFILES: join(directory, "runtime/interaction-profiles.json"),
      ZION_RUNTIME_CREDENTIAL_STORE: join(directory, "runtime/credentials.json"),
      ZION_RUNTIME_ENGINE: process.env.ZION_RUNTIME_ENGINE || config.engine || "echo", ZION_RUNTIME_TOOL_MODE: "node",
      ZION_RUNTIME_PLUGINS: "dev.session-manager,dev.skills,dev.tools,dev.plugins,dev.terminal-manager,dev.agents,dev.scheduler,dev.langchain-chat,dev.mail,dev.context-compression,dev.goal,dev.observability",
      ZION_RUNTIME_EXTERNAL_PLUGINS: "none", ZION_ARTIFACT_STORE: "local",
      ZION_RUNTIME_EXTERNALIZED_BUILTIN_SYNC: "0",
      ZION_ENV: "development",
      ZION_ARTIFACT_DIRECTORY: join(directory, "artifacts"), ZION_ALLOW_DANGEROUS: "1",
      ZION_ACCOUNT_ALLOW_RESOURCE_EXECUTION: "1", ZION_RUNTIME_MIGRATE_LOCAL_TOOLS_STATE: "0",
      ZIOON_ADC_EXECUTION_RESOURCES: "1", ZIOON_ADC_WORKSPACE: "1", ZIOON_ADC_SERVICE_URL: adcOrigin,
      ZIOON_ADC_PROVIDER_ID: "zioon-preview",
      ZIOON_ADC_ORIGIN: "",
      ZIOON_ACCOUNT_ISSUER: "", ZION_MEMORY_SERVICE_URL: "", ZION_MEMORY_ACCOUNT_CONNECTIONS_DIR: "",
      ZION_RUNTIME_EXTERNAL_PLUGIN_ROOT: join(directory, "plugins"),
      ZIOON_WORKBENCH_ORIGIN: runtimeOrigin, ZIOON_MOBILE_ORIGIN: runtimeOrigin,
      ZION_LOCAL_TOOLS_URL: "http://127.0.0.1:1", ZION_PLUGIN_SERVICE_URL: "http://127.0.0.1:1",
      ZION_DATABASE_POOL_SIZE: "5"
    });
    await ready("Zioon", runtimeOrigin, runtime);
    const pool = new pg.Pool({ connectionString: config.databases.zioon, max: 2 });
    let workspaceReadiness;
    try {
      const result = await pool.query(`SELECT space_id,user_id,id FROM runtime_execution_resources
        WHERE provider='adc' AND state='active' AND payload_json->>'rootId'='root_preview'
          AND payload_json->>'rootPath'=ANY($1::text[])`, [[workspace, await realpath(workspace)]]);
      workspaceReadiness = { registeredDirectories: result.rows.length };
    } finally { await pool.end(); }
    console.log(JSON.stringify({ ready: true, workbench: `${runtimeOrigin}/`, mobile: `${runtimeOrigin}/mobile/`,
      register: `${issuer}/register?return_to=${encodeURIComponent(`${runtimeOrigin}/v1/account/login?returnTo=/`)}`,
      adc: `${adcOrigin}/app`, adcRegister: `${adcOrigin}/register`,
      stateDirectory: directory, logDirectory, workspaceReadiness,
      defaultEngine: process.env.ZION_RUNTIME_ENGINE || config.engine || "echo" }, null, 2));
    await stopped;
  } finally { await stop(); }
} else throw new Error("Use up, device <local-ADC-pairing-code>, prepare-provider, or repair-login.");
