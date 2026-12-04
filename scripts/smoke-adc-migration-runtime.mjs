import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createPostgresTestDatabase } from "../apps/runtime/tests/helpers/postgres-test-database.mjs";
if (!process.env.ZION_TEST_POSTGRES_URL) throw new Error("Set ZION_TEST_POSTGRES_URL for an isolated schema.");
const database = await createPostgresTestDatabase("adc_main");
const directory = await mkdtemp(resolve(tmpdir(), "zioon-adc-main-"));
const child = spawn(process.execPath, ["apps/runtime/src/main.mjs", "--port", "0", "--engine", "echo",
  "--tool-mode","local","--auth-mode","pairing","--access-control","0","--data-dir",directory,
  "--runtime-plugins","dev.terminal-manager,dev.scheduler,dev.mail",
  "--external-runtime-plugins","none",
  "--migrate-local-tools-state","0","--scheduler-worker","0","--project-automation-worker","0"], {
  cwd: resolve(import.meta.dirname, ".."),
  env: { ...process.env, ...database.childEnvironment, ZION_SPACE_ID: database.defaultSpaceId,
    ZION_LOCAL_TOOLS_URL: "http://127.0.0.1:1", ZION_PLUGIN_SERVICE_URL: "http://127.0.0.1:1",
    ZIOON_ADC_EXECUTION_RESOURCES: "1", ZIOON_ADC_WORKSPACE: "1" },
  stdio: ["ignore","pipe","pipe"]
});
let logs = "", errors = "";
child.stdout.on("data", bytes => { logs += bytes.toString(); });
child.stderr.on("data", bytes => { errors += bytes.toString(); });
const exit = new Promise(done => child.once("exit", done));
try {
  const address = await new Promise((done, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Runtime startup timed out\n${errors}`)), 20000);
    child.stdout.on("data", () => {
      const match = logs.match(/Zion Runtime listening at (http:\/\/[^\s]+)/);
      if (match) { clearTimeout(timeout); done(match[1]); }
    });
    child.once("exit", code => { clearTimeout(timeout); reject(new Error(`Runtime exited ${code}\n${errors}`)); });
  });
  const health = await fetch(`${address}/health`).then(async response => ({ status: response.status, body: await response.json() }));
  if (health.status !== 200) throw new Error("Runtime health did not succeed");
  child.kill("SIGTERM");
  const code = await Promise.race([exit, new Promise((_, reject) =>
    setTimeout(() => reject(new Error("Runtime shutdown timed out")), 20000).unref())]);
  if (code !== 0) throw new Error(`Runtime shutdown failed ${code}\n${errors}`);
  console.log(JSON.stringify({ isolatedSchema: true, startup: "passed", health: "passed", gracefulShutdown: "passed" }));
} finally {
  if (child.exitCode === null) { child.kill("SIGTERM"); await exit; }
  await rm(directory, { recursive: true, force: true });
  await database.close();
}
