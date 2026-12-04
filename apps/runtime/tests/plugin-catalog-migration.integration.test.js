import { createServer } from "node:http";
import JSZip from "jszip";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPostgresTestDatabase } from "./helpers/postgres-test-database.mjs";
import { MarketplaceService } from "../src/marketplace/service.mjs";
import { createMemoryArtifactStore } from "../src/marketplace/artifact-store.mjs";
import { createMarketplaceHttpHandler } from "../src/marketplace/http-handler.mjs";
import { importedPluginArtifact } from "../src/marketplace/plugin-import.mjs";
import { createExtensionsClient } from "../../../packages/runtime-client/src/extensions.mjs";
import { createAccountPluginCatalog, readPluginArchive } from "../../../src/plugin/account-catalog.mjs";

const source = (version = "1.0.0") => ({ schemaVersion: 1,
  manifest: { name: "Legacy UI", version, license: "MIT", zion: {
    id: "legacy.ui", name: "Legacy UI", version, main: "./ui.mjs",
    activationEvents: ["onStartupFinished"], dependencies: { "dev.tools": ">=0.1.0" },
    contributes: { styles: ["./style.css"], skills: ["./skills/example"] }
  } },
  files: { "ui.mjs": "export function activate() {}", "style.css": ".legacy{color:inherit}",
    "skills/example/SKILL.md": "---\nname: example\ndescription: retained\n---\nInstructions" } });
const archive = async (value = source()) => {
  const zip = new JSZip();
  zip.file("manifest.json", JSON.stringify(value.manifest));
  for (const [path, content] of Object.entries(value.files)) zip.file(path, content);
  const bytes = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  return { size: bytes.length, arrayBuffer: async () => bytes };
};

describe("legacy plugin catalog retirement over real HTTP and PostgreSQL", () => {
  let db, market, server, baseUrl, alice, bob;
  const defaultArtifact = importedPluginArtifact(source("2.0.0"));
  const application = { id: "zion.fixture-ui", name: "Fixture UI", summary: "Fixture", description: "Fixture",
    kind: "plugin", category: "开发", version: "2.0.0", license: "MIT", changelog: "Fixture",
    publisher: { id: "zion", name: "Zioon", origin: "official" }, artifact: defaultArtifact,
    components: [{ id: "fixture-ui", kind: "plugin", name: "Fixture UI" }] };
  beforeAll(async () => {
    db = await createPostgresTestDatabase("plugin_catalog_migration");
    alice = (await db.accounts.resolveIdentity({ issuer: "https://test", subject: "alice" })).id;
    bob = (await db.accounts.resolveIdentity({ issuer: "https://test", subject: "bob" })).id;
    market = await new MarketplaceService({ pool: db.pool, artifactStore: createMemoryArtifactStore(),
      applicationReleases: [application] }).initialize();
    const handle = createMarketplaceHttpHandler({ service: market });
    server = createServer(async (req, res) => {
      const id = req.headers["x-fixture-account"];
      if (id) req.zionPrincipal = { kind: "account", user: { id, name: "Fixture" } };
      if (!await handle(req, res, new URL(req.url, "http://fixture"))) { res.writeHead(404); res.end(); }
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(async () => {
    if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    await db?.close();
  });
  const client = id => createExtensionsClient({ baseUrl, headers: { "x-fixture-account": id } });

  it("imports UI-only ZIPs into a private account release while retaining the complete UI contract", async () => {
    const paths = [], local = { id: "legacy.ui", origin: "external", enabled: true };
    let refreshes = 0;
    const catalog = createAccountPluginCatalog({ baseUrl,
      manager: { get: () => local, getPluginOrigin: p => p.origin },
      refresh: async () => refreshes++,
      fetchImpl: (url, options) => { paths.push(new URL(url).pathname);
        return fetch(url, { ...options, headers: { ...options.headers, "x-fixture-account": alice } }); }
    });
    const installed = await catalog.importFile(await archive());
    const snapshot = await client(alice).snapshot();
    const release = snapshot.entries.find(entry => entry.id === installed.id);
    expect(release.installation.status).toBe("ready");
    expect(release.installation.config).toBeUndefined();
    await expect(market.executionFor(alice, installed.id)).rejects.toMatchObject({ code: "execution_host_unsupported" });
    expect(release.artifact.plugin.entries.runtime).toBeUndefined();
    expect(release.artifact.plugin.dependencies["dev.tools"]).toBe(">=0.1.0");
    expect(release.artifact.plugin.activationEvents).toEqual(["onStartupFinished"]);
    expect(catalog.canAdopt(local, release, alice)).toBe(true);
    expect(catalog.canAdopt(local, release, bob)).toBe(false);
    expect(refreshes).toBe(1);
    expect(paths.every(path => path.startsWith("/v1/marketplace/"))).toBe(true);
    const asset = client(alice).assetUrl(installed.id, "1.0.0", "manifest.json");
    const manifest = await (await fetch(asset, { headers: { "x-fixture-account": alice } })).json();
    expect(manifest.packagedFiles).toContain("skills/example/SKILL.md");
    expect((await fetch(asset, { headers: { "x-fixture-account": bob } })).status).toBe(404);
    expect((await fetch(asset)).status).toBe(401);
  });

  it("refuses an altered version and a stale write without changing the installed release", async () => {
    const api = client(alice), before = await api.snapshot();
    const changed = source(); changed.files["ui.mjs"] = "export function activate() { throw Error('changed'); }";
    await expect(api.request("private-plugin-builds", { method: "POST",
      body: { build: changed, expectedRevision: before.revision } })).rejects.toMatchObject({ code: "release_immutable" });
    await expect(api.request("private-plugin-builds", { method: "POST",
      body: { build: source("1.0.1"), expectedRevision: before.revision - 1 } })).rejects.toMatchObject({ statusCode: 409 });
    expect((await api.snapshot()).revision).toBe(before.revision);
  });

  it("retains default uninstall choices even after event compaction, and never requires an online device", async () => {
    const api = client(bob), initial = await api.snapshot();
    const entry = initial.entries.find(entry => entry.id === application.id);
    const args = { version: entry.version, digest: entry.digest, applicationDefault: true, enabled: false };
    await api.install(entry.id, { ...args, expectedRevision: initial.revision });
    const added = await api.snapshot();
    expect(added.entries.find(e => e.id === entry.id).installation.enabled).toBe(false);
    await api.uninstall(entry.id, added.revision);
    await db.pool.query("UPDATE marketplace_accounts SET state_json=jsonb_set(state_json,'{events}','[]') WHERE user_id=$1", [bob]);
    const removed = await api.snapshot();
    expect(await api.install(entry.id, { ...args, expectedRevision: removed.revision })).toMatchObject({ skipped: true });
    expect((await api.snapshot()).entries.find(e => e.id === entry.id).installation).toBeUndefined();
  });

  it("rejects traversal and inflated archives before any account mutation", async () => {
    const invalid = source(); invalid.files["../outside.js"] = "invalid";
    await expect(readPluginArchive(await archive(invalid))).rejects.toThrow(/不支持/);
    const bomb = source(); bomb.files["large.js"] = "x".repeat(4 * 1024 * 1024);
    await expect(readPluginArchive(await archive(bomb))).rejects.toThrow(/解压后/);
    const value = source(); value.files["api.ts"] = "TypeScript";
    await expect(readPluginArchive(await archive(value))).rejects.toThrow(/不支持/);
  });
});
