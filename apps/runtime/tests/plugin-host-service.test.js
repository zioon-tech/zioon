import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPostgresTestDatabase, provisionTestTeam } from "./helpers/postgres-test-database.mjs";
import { PostgresWorkbenchStateStore } from "../src/postgres-workbench-state-store.mjs";
import { MarketplaceService } from "../src/marketplace/service.mjs";
import { createMemoryArtifactStore } from "../src/marketplace/artifact-store.mjs";
import { createPluginDevelopmentService } from "../src/plugin-development-service.mjs";
import { createPluginDevelopmentHttpHandler } from "../src/plugin-development-http-handler.mjs";
import { createPluginHostService } from "../src/plugin-host-service.mjs";
import { createDevelopmentController } from "../../../src/plugin/development-controller.mjs";
import { collectDevelopmentBuild } from "../../../packages/runtime-client/src/development-build.mjs";
import { normalizeExtensionPackage } from "../../../packages/runtime-client/src/extension-package.mjs";

describe("account plugin catalog and ADC development through the shared application service", () => {
  let db, store, market, development, service, server, origin, directory, alice, bob, revoked = false;
  const binding = `erb_${"a".repeat(32)}`, calls = [], requests = [];
  const context = () => ({ principal: { kind: "account", user: alice, space: { id: "space:plugins" } } });
  const adapter = {
    async context(nodeId, call) {
      if (revoked) throw Object.assign(new Error("resource revoked"), { statusCode: 403 });
      expect(nodeId).toBe(`adc:${binding}`);
      return { call: { ...call, target: { resourceBindingId: binding } } };
    },
    async operation(nodeId, call, action, path) {
      await this.context(nodeId, call);
      calls.push({ action, userId: call.principal.user.id, nodeId, path });
      if (action === "development_watch_stop") return { stopped: true };
      const build = await collectDevelopmentBuild(async file => {
        try { return await readFile(join(path, file), "utf8"); }
        catch (error) { if (error.code === "ENOENT") error.statusCode = 404; throw error; }
      });
      return { build, hash: createHash("sha256").update(JSON.stringify(build)).digest("hex") };
    }
  };
  beforeAll(async () => {
    db = await createPostgresTestDatabase("plugin_account_service");
    alice = await provisionTestTeam(db, { spaceId: "space:plugins", ownerSubject: "plugins-alice" });
    bob = await db.accounts.resolveIdentity({ issuer: "https://identity.test", subject: "plugins-bob" });
    store = await new PostgresWorkbenchStateStore(db.pool, { spaceId: "space:plugins" }).initialize();
    market = await new MarketplaceService({ pool: db.pool, artifactStore: createMemoryArtifactStore() }).initialize();
    development = createPluginDevelopmentService({ store, marketplace: market, artifactStore: market.artifactStore, adcAdapter: adapter,
      authorizeAdcSource: async principal => {
        if (principal.user.id !== alice.id) throw Object.assign(new Error("source denied"), { statusCode: 403 });
      } });
    service = createPluginHostService({ marketplace: market, development });
    directory = await mkdtemp(join(tmpdir(), "zioon-account-development-"));
    await writeFile(join(directory, "manifest.json"), JSON.stringify({
      manifestVersion: 2, id: "dev.account-fixture", name: "Account fixture", version: "0.1.0",
      entries: { workbench: "./main.js" }
    }));
    await writeFile(join(directory, "main.js"), "export function activate() {}");
    const handler = createPluginDevelopmentHttpHandler({ service: development });
    server = createServer(async (request, response) => {
      requests.push(request.url);
      request.zionPrincipal = context().principal;
      const url = new URL(request.url, "http://test");
      if (url.pathname === "/v1/execution-resources") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ resources: [
          { id: binding, provider: "adc", state: "active", rootPath: directory },
          { id: "disabled", provider: "adc", state: "disabled" }, { id: "legacy", provider: "legacy", state: "active" }
        ] })); return;
      }
      if (await handler(request, response, url)) return;
      response.writeHead(404); response.end("{}");
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(async () => {
    if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    await db?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });
  beforeEach(() => { revoked = false; });

  it("reads the account catalog without any device and excludes another account's private packages", async () => {
    const uploaded = await market.uploadPrivate(alice.id, "Alice", { expectedRevision: (await market.snapshot(alice.id)).revision, artifact: normalizeExtensionPackage({
      schemaVersion: 1, kind: "plugin", manifest: { slug: "private-fixture", name: "Private fixture",
        summary: "Account-only tool", version: "1.0.0", category: "开发", license: "MIT" },
      plugin: { manifestVersion: 2, id: "dev.private-fixture", name: "Private fixture", version: "1.0.0",
        entries: { runtime: "./runtime.mjs" }, runtime: { apiVersion: 2 } },
      files: { "runtime.mjs": "export const runtimePluginApiVersion = 2; export function activateRuntimePlugin() {}" }
    }) });
    expect(uploaded).toBeTruthy();
    expect((await service.search({ query: "Private fixture", runContext: context() })).count).toBe(1);
    expect((await service.search({ query: "Private fixture", runContext: {
      principal: { kind: "account", user: bob, space: { id: "space:plugins" } }
    } })).count).toBe(0);
    expect(calls).toHaveLength(0);
    await expect(service.list()).rejects.toMatchObject({ statusCode: 401 });
  });

  it("shares the verified build between the headless tool and a fresh HTTP consumer", async () => {
    const started = await service.startDev({ path: directory, nodeId: `adc:${binding}`, runContext: context() });
    expect(started.buildStatus).toBe("available");
    const listing = await service.listDev({ runContext: context() });
    expect(listing.sessions[0]).toMatchObject({ pluginId: "dev.account-fixture", devId: "dev.account-fixture", dir: directory });
    const snapshot = await (await fetch(`${origin}/v1/workbench-state/plugin-development`)).json();
    expect(snapshot.entries[0].build.digest).toBe(started.build.digest);
    const read = await fetch(`${origin}/v1/workbench-state/plugin-development/dev.account-fixture/builds/${started.build.digest}/main.js`);
    expect(await read.text()).toContain("export function activate");
    expect(calls.every(call => call.userId === alice.id && call.nodeId === `adc:${binding}`)).toBe(true);
  });

  it("keeps successful builds and old browser records when a source read fails, then migrates on success", async () => {
    const records = { "dev.account-fixture": { dir: directory, devId: "dev-old", baseUrl: "http://127.0.0.1:8767" } };
    const controller = createDevelopmentController({ baseUrl: origin, manager: {
      listDevSessionRecords: () => records,
      removeDevSessionRecord: ({ pluginId }) => { delete records[pluginId]; }
    } });
    expect(await controller.resources()).toEqual([{ id: binding, provider: "adc", state: "active", rootPath: directory }]);
    const before = await controller.list();
    revoked = true;
    await expect(controller.start(directory, `adc:${binding}`)).rejects.toThrow("resource revoked");
    expect(controller.legacySources()).toHaveLength(1);
    expect((await controller.list()).entries[0].build.digest).toBe(before.entries[0].build.digest);
    revoked = false;
    await writeFile(join(directory, "main.js"), "export function activate() { return 'updated'; }");
    await controller.start(directory, `adc:${binding}`);
    expect(controller.legacySources()).toHaveLength(0);
    expect((await controller.list()).entries[0].build.digest).not.toBe(before.entries[0].build.digest);
    revoked = true;
    expect(await controller.stop("dev.account-fixture")).toEqual({ stopped: ["dev.account-fixture"] });
    expect((await controller.list()).entries).toEqual([]);
    revoked = false;
    expect(requests.every(path => !path.includes("device-services") && !path.includes("/plugins/"))).toBe(true);
  });

  it("fences stale revisions, cross-resource tool access and source revocation", async () => {
    const started = await service.startDev({ path: directory, nodeId: `adc:${binding}`, runContext: context() });
    await expect(development.remove(context(), "dev.account-fixture", started.revision - 1))
      .rejects.toMatchObject({ code: "revision_conflict" });
    await expect(development.sourceOperation({ ...context(), target: { resourceBindingId: `erb_${"b".repeat(32)}` } },
      "dev.account-fixture", "snapshot")).rejects.toMatchObject({ code: "extension_run_resource_mismatch" });
    revoked = true;
    await expect(service.stopDev({ devId: "dev.account-fixture", runContext: context() }))
      .rejects.toMatchObject({ statusCode: 403 });
    expect((await development.snapshot(context())).entries).toHaveLength(1);
    revoked = false;
    expect(await service.stopDev({ devId: "dev.account-fixture", runContext: context() }))
      .toEqual({ stopped: ["dev.account-fixture"] });
  });

  it("retains the private KV registry until a successful account transaction owns the data", async () => {
    const otherContext = { principal: { kind: "account", user: bob, space: { id: "space:plugins" } } };
    const key = `runtime.plugins.development.private.${createHash("sha256").update(bob.id).digest("hex")}`;
    await store.writeKV(key, { schemaVersion: 1, revision: 4, entries: [{
      pluginId: "dev.legacy", name: "Legacy", version: "0.1.0", nodeId: "node:old", devId: "dev-old", directory
    }] });
    expect((await development.snapshot(otherContext)).entries[0].pluginId).toBe("dev.legacy");
    await expect(development.remove(otherContext, "dev.legacy", 3)).rejects.toMatchObject({ code: "revision_conflict" });
    expect(await store.readKV(key)).toBeTruthy();
    await development.remove(otherContext, "dev.legacy", 4);
    expect((await market.account(bob.id)).development).toMatchObject({ revision: 5, entries: [] });
    expect(await store.readKV(key)).toBeNull();
  });
});
