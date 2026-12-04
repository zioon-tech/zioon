import { createServer } from "node:http";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPostgresTestDatabase } from "./helpers/postgres-test-database.mjs";
import { MarketplaceService } from "../src/marketplace/service.mjs";
import { createMemoryArtifactStore } from "../src/marketplace/artifact-store.mjs";
import { RuntimePluginService } from "../src/runtime-plugin-service.mjs";
import { RuntimeToolBroker } from "../src/runtime-tool-broker.mjs";
import { withExtensionTools } from "../src/marketplace/execution-service.mjs";
import { PostgresSchedulerStore } from "../src/postgres-scheduler-store.mjs";
import { RuntimeSchedulerWorker } from "../src/scheduler-worker.mjs";
import { ExtensionInvocationEngine } from "../src/marketplace/invocation-engine.mjs";
import { createSchedulerHttpHandler } from "../src/scheduler-http-handler.mjs";
import { CancellationController } from "../../../packages/runtime/dist/index.js";
import { normalizePluginManifest } from "../../../packages/plugin-sdk/src/manifest.mjs";
import { normalizeExtensionPackage, privateExtensionRelease } from "../../../packages/runtime-client/src/extension-package.mjs";
import { installationFiles } from "../src/marketplace/installation-content.mjs";

const backend = "dev.account-demo";
const artifact = (slug = "lifecycle", version = "1.0.0", ids = [backend]) => normalizeExtensionPackage({
  schemaVersion: 1, kind: "plugin",
  manifest: { slug, name: "Lifecycle", summary: "Account lifecycle test", version,
    category: "开发", license: "MIT" },
  plugin: { id: `test.${slug}`, name: "Lifecycle", version, entries: { workbench: "./main.js" },
    runtime: { sharedPluginIds: ids } },
  files: { "main.js": "export {};" }
});
const release = privateExtensionRelease(artifact(), "test");
const principal = userId => ({ userId });
const requestFor = userId => ({ principal: principal(userId),
  policy: { preset: "trusted-automation", allowedTools: ["accountDemo"] } });

describe("Shared Runtime account plugin lifecycle", () => {
  let database, market, plugins, broker, alice, bob, root;
  const signal = new CancellationController().signal;
  const callFor = userId => ({ ...requestFor(userId), invocationId: "old-run:call",
    runId: "old-run", toolCall: { name: "accountDemo", arguments: {} } });
  const add = async (userId, id = release.id, version = "1.0.0") => {
    const wanted = (await market.releases(database.pool, userId)).find(r => r.id === id && r.version === version);
    return market.install(userId, id, { version, digest: wanted.digest, discardWorkspace: true });
  };
  const change = async (userId, enabled, remove = false, id = release.id) => market.change(userId, id,
    { expectedRevision: (await market.account(userId)).revision, enabled }, remove);
  const store = () => new PostgresSchedulerStore(database.pool, {
    spaceId: database.nextSpaceId(), availableTools: [],
    disabledAccountIds: () => market.disabledRuntimePluginUsers(backend)
  });
  const taskFor = (userId, enabled = false) => ({
    title: "Retained task", prompt: "Execute report", enabled, taskType: "agent",
    executionPrincipal: principal(userId),
    schedule: { kind: "interval", intervalMinutes: 5, misfirePolicy: "run-once" },
    capability: { preset: "read-only", allowedTools: [] }
  });

  beforeAll(async () => {
    database = await createPostgresTestDatabase("plugin_lifecycle");
    alice = (await database.accounts.resolveIdentity({ issuer: "https://tests.zion.invalid", subject: "plugin-alice" })).id;
    bob = (await database.accounts.resolveIdentity({ issuer: "https://tests.zion.invalid", subject: "plugin-bob" })).id;
    market = await new MarketplaceService({ pool: database.pool, artifactStore: createMemoryArtifactStore(),
      applicationReleases: [release], runtimePluginIds: [backend] }).initialize();
    root = await mkdtemp(join(tmpdir(), "zioon-lifecycle-"));
    await mkdir(join(root, backend));
    await writeFile(join(root, backend, "manifest.json"), JSON.stringify({
      id: backend, name: backend, version: "1.0.0", entries: { runtime: "./runtime.mjs" }, runtime: { apiVersion: 2 }
    }));
    await writeFile(join(root, backend, "runtime.mjs"), `
      export const runtimePluginApiVersion = 2;
      class AccountContextProvider {
        id = "accountDemo.context";
        #text = "demo-context";
        async prepare() { return { text: this.#text }; }
        async contribute(messages) {
          return [...messages, { role: "user", content: this.#text }];
        }
      }
      export function activateRuntimePlugin(context) {
        context.tools.registerTool({ name: "accountDemo", description: "Account demo",
          inputSchema: { type: "object", properties: {} },
          policy: { minimumPreset: "trusted-automation" },
          invoke: async () => ({ ok: true, content: "executed" }) });
        context.runs.registerController({ id: "accountDemo.hook", beforeStart: async () => "demo-hook" });
        context.runs.registerCommands(async () => ({ command: "executed" }));
        return { contextProviders: [new AccountContextProvider()],
          runPostProcessors: [{ id: "accountDemo.processor", process: async () => ({ processed: true }) }] };
      }
    `);
    plugins = new RuntimePluginService({ pluginRoots: [root], enabledPluginIds: [backend], accountPlugins: market });
    await plugins.start();
    const wrapped = withExtensionTools(plugins, { fixedOperation: vi.fn(), marketplace: market });
    broker = new RuntimeToolBroker({
      localTools: { listTools: async () => [], invoke: vi.fn(), supportedToolNames: [] },
      pluginTools: wrapped,
      receipts: { getToolReceipt: vi.fn(), saveToolReceipt: vi.fn() },
      authorizeInvocation: async call => { await wrapped.authorizeInvocation(call); return call; }
    });
  });
  beforeEach(async () => {
    await database.pool.query("TRUNCATE marketplace_accounts,marketplace_runtime_plugins");
  });
  afterAll(async () => {
    await plugins?.stop();
    if (root) await rm(root, { recursive: true, force: true });
    await database?.close();
  });

  it("preserves binding through normalization and rejects invalid/unregistered references", async () => {
    expect(normalizeExtensionPackage(artifact()).plugin.runtime.sharedPluginIds).toEqual([backend]);
    expect(() => normalizePluginManifest({ id: "test", version: "1.0.0",
      runtime: { sharedPluginIds: ["../bad"] } })).toThrow("sharedPluginIds");
    const unknown = privateExtensionRelease(artifact("unknown", "1.0.0", ["missing.backend"]), "test");
    await database.pool.query(`INSERT INTO marketplace_releases
      (listing_id,version,digest,manifest_json,published_at) VALUES ($1,$2,$3,$4,$5)`,
    [unknown.id, unknown.version, "unknown", unknown, Date.now()]);
    await expect(add(alice, unknown.id)).rejects.toMatchObject({ code: "runtime_plugin_unavailable" });
    expect((await market.account(alice)).installations).toEqual({});
  });

  it("hides tools and blocks old Run invocation/replay immediately for only the disabled account", async () => {
    await add(alice); await add(bob);
    expect(await plugins.listTools(requestFor(alice))).toHaveLength(1);
    expect((await plugins.invoke(callFor(alice), signal)).content).toBe("executed");
    await change(alice, false);
    expect(await plugins.listTools(requestFor(alice))).toEqual([]);
    await expect(plugins.invoke(callFor(alice), signal)).rejects.toMatchObject({ code: "runtime_plugin_disabled" });
    await expect(broker.authorizeForReplay(callFor(alice))).rejects.toMatchObject({ code: "runtime_plugin_disabled" });
    expect(await plugins.listTools(requestFor(bob))).toHaveLength(1);
    expect((await plugins.invoke(callFor(bob), signal)).ok).toBe(true);
    await change(alice, true);
    expect(await plugins.listTools(requestFor(alice))).toHaveLength(1);
  });

  it("keeps revocation after uninstall and restart; reinstallation restores the account", async () => {
    await add(alice);
    await change(alice, false, true);
    expect((await market.account(alice)).installations).toEqual({});
    const restarted = await new MarketplaceService({ pool: database.pool,
      artifactStore: market.artifactStore, applicationReleases: [release], runtimePluginIds: [backend] }).initialize();
    expect(await restarted.runtimePluginEnabled(backend, requestFor(alice))).toBe(false);
    expect(await restarted.runtimePluginEnabled(backend, requestFor(bob))).toBe(true);
    await add(alice);
    expect(await market.runtimePluginEnabled(backend, requestFor(alice))).toBe(true);
  });

  it("reports account plugin revocation for direct Runs before a generic tool policy error", async () => {
    await add(alice);
    await change(alice, false);
    const engine = new ExtensionInvocationEngine({ engine: { id: "test" },
      runs: { get: async () => ({ principal: principal(alice),
        metadata: { pluginToolInvocation: { pluginId: backend, tool: "accountDemo", arguments: {} } } }) },
      resolvePluginTool: () => plugins.getToolDefinitions()[0],
      authorizePluginTool: (pluginId, run) => market.assertRuntimePlugin(pluginId, run)
    });
    await expect(engine.streamTurn({ runId: "disabled-run", messages: [], tools: [] }).next())
      .rejects.toMatchObject({ code: "runtime_plugin_disabled" });
  });

  it("disables account context, hooks, post-processing and commands as well as tools", async () => {
    await add(alice);
    const context = { request: requestFor(alice) };
    const [provider] = plugins.getContextProviders();
    const [hook] = plugins.getRunControllers();
    const [processor] = plugins.getRunPostProcessors();
    expect(await provider.prepare(context)).toEqual({ text: "demo-context" });
    expect(await provider.prepare(requestFor(alice))).toEqual({ text: "demo-context" });
    expect(await provider.contribute([], context)).toEqual([{ role: "user", content: "demo-context" }]);
    expect(await hook.beforeStart(context)).toBe("demo-hook");
    expect(await processor.process(requestFor(alice))).toEqual({ processed: true });
    await change(alice, false);
    expect(await provider.prepare(context)).toBeNull();
    expect(await provider.prepare(requestFor(alice))).toBeNull();
    expect(await provider.contribute([], context)).toEqual([]);
    expect(await hook.beforeStart(context)).toBeUndefined();
    expect(await processor.process(requestFor(alice))).toBeUndefined();
    await expect(plugins.invokeCommand(backend, {}, requestFor(alice))).rejects.toMatchObject({ code: "runtime_plugin_disabled" });
    expect(await hook.beforeStart({ request: requestFor(bob) })).toBe("demo-hook");
  });

  it("combines multiple enabled owners and revokes when the last owner is disabled", async () => {
    const other = privateExtensionRelease(artifact("other"), "test");
    await new MarketplaceService({ pool: database.pool, artifactStore: market.artifactStore,
      applicationReleases: [other] }).initialize();
    await add(alice); await add(alice, other.id);
    await change(alice, false);
    expect(await market.runtimePluginEnabled(backend, requestFor(alice))).toBe(true);
    await change(alice, false, true, other.id);
    expect(await market.runtimePluginEnabled(backend, requestFor(alice))).toBe(false);
  });

  it("preserves an existing disabled UI installation when upgrading to a version with a backend binding", async () => {
    const legacy = privateExtensionRelease(artifact("upgrade", "1.0.0", []), "test");
    const modern = privateExtensionRelease(artifact("upgrade", "1.1.0", [backend]), "test");
    await new MarketplaceService({ pool: database.pool, artifactStore: market.artifactStore,
      applicationReleases: [legacy, modern] }).initialize();
    await add(alice, legacy.id, "1.0.0");
    await change(alice, false, false, legacy.id);
    await add(alice, modern.id, "1.1.0");
    expect((await market.account(alice)).installations[modern.id].enabled).toBe(false);
    expect(await market.runtimePluginEnabled(backend, requestFor(alice))).toBe(false);
    await change(alice, true, false, modern.id);
    expect(await market.runtimePluginEnabled(backend, requestFor(alice))).toBe(true);
  });

  it("updates binding on local revision reload/restore without losing revocation history", async () => {
    await add(alice);
    const install = (await market.account(alice)).installations[release.id];
    await market.configure(alice, release.id, { expectedRevision: (await market.account(alice)).revision,
      config: { nodeId: "node:test", workspaceRoot: "/workspace" } });
    let current = (await market.account(alice)).installations[release.id];
    await market.prepareInstallation(alice, release.id, current.executionEpoch);
    const loaded = await market.releaseFor(alice, release.id, install.version, { content: true });
    const files = installationFiles(loaded);
    const descriptor = JSON.parse(files["zion-extension.json"]);
    descriptor.plugin.runtime.sharedPluginIds = [];
    files["zion-extension.json"] = JSON.stringify(descriptor);
    current = (await market.account(alice)).installations[release.id];
    await market.activateInstallation(alice, release.id, current.executionEpoch, files, "edited");
    expect(await market.runtimePluginEnabled(backend, requestFor(alice))).toBe(false);
    current = (await market.account(alice)).installations[release.id];
    await market.restoreInstallation(alice, release.id, current.executionEpoch);
    expect(await market.runtimePluginEnabled(backend, requestFor(alice))).toBe(true);
  });

  it("retains configuration/history, skips disabled due tasks and resumes with existing misfire policy", async () => {
    const scheduler = store();
    await add(alice);
    let now = Date.now();
    scheduler.now = () => now;
    const task = await scheduler.createTask(taskFor(alice, true));
    const history = await scheduler.runNow(task.id);
    const claimed = await scheduler.claim({ workerId: "history", availableTools: [] });
    await scheduler.complete(claimed.id, "history", { status: "success", output: "retained history" });
    const preserved = await scheduler.getTask(task.id);
    await change(alice, false);
    now = task.nextRun + 120_000;
    expect(await scheduler.tick()).toEqual([]);
    expect(await scheduler.getTask(task.id)).toEqual(preserved);
    expect((await scheduler.getRun(history.id)).output).toBe("retained history");
    await change(alice, true);
    expect(await scheduler.tick()).toHaveLength(1);
    expect((await scheduler.getTask(task.id)).nextRun).toBeGreaterThan(now);
  });

  it("filters disabled pending accounts before LIMIT so they cannot starve another account", async () => {
    const scheduler = store();
    await add(alice);
    const a = await scheduler.createTask(taskFor(alice));
    let now = Date.now();
    scheduler.now = () => now++;
    for (let i = 0; i < 105; i++) await scheduler.runNow(a.id);
    const b = await scheduler.createTask(taskFor(bob));
    const runnable = await scheduler.runNow(b.id);
    await change(alice, false);
    const claimed = await scheduler.claim({ workerId: "bob-worker", availableTools: [] });
    expect(claimed.id).toBe(runnable.id);
    expect((await scheduler.listRuns({ taskId: a.id, limit: 200 })).runs.every(r => r.status === "pending")).toBe(true);
  });

  it("releases a claimed occurrence if disabled before execution or during model resolution", async () => {
    const scheduler = store();
    await add(alice);
    const task = await scheduler.createTask(taskFor(alice));
    const queued = await scheduler.runNow(task.id);
    const executor = { execute: vi.fn() };
    const worker = new RuntimeSchedulerWorker({ executor, scheduler, tools: { invoke: vi.fn() },
      workerId: "race-worker", availableTools: [],
      canExecuteTask: task => market.runtimePluginEnabled(backend, { principal: task.executionPrincipal }) });
    const claimed = await worker.claim();
    await change(alice, false);
    await worker.executeClaim(claimed);
    expect(executor.execute).not.toHaveBeenCalled();
    expect(await scheduler.getRun(queued.id)).toMatchObject({ status: "pending", workerId: null, startedAt: null });
    await change(alice, true);
    worker.resolveRequest = async () => { await change(alice, false); return null; };
    await worker.executeClaim(await worker.claim());
    expect(executor.execute).not.toHaveBeenCalled();
    expect((await scheduler.getRun(queued.id)).status).toBe("pending");
  });

  it("denies manual execution and changes over HTTP while preserving readable tasks and history", async () => {
    const scheduler = store();
    await add(alice);
    const task = await scheduler.createTask(taskFor(alice));
    const handler = createSchedulerHttpHandler({ scheduler,
      authorizeMutation: user => market.assertRuntimePlugin(backend, { principal: user }) });
    const server = createServer((req, res) => {
      req.zionPrincipal = principal(alice);
      void handler(req, res, new URL(req.url, "http://runtime.test"));
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    try {
      await change(alice, false);
      for (const [path, method] of [
        [`/v1/scheduler/tasks/${task.id}/run`, "POST"],
        ["/v1/scheduler/tasks", "POST"],
        [`/v1/scheduler/tasks/${task.id}`, "PUT"],
        [`/v1/scheduler/tasks/${task.id}`, "DELETE"]
      ]) {
        const response = await fetch(origin + path, { method, body: "{}" });
        expect(response.status).toBe(403);
        expect((await response.json()).code).toBe("runtime_plugin_disabled");
      }
      expect((await fetch(origin + "/v1/scheduler/tasks")).status).toBe(200);
      expect((await scheduler.getTask(task.id)).title).toBe("Retained task");
    } finally {
      await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    }
  });
});
