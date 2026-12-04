import { it, expect } from "vitest";
import { createServer } from "node:http";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { AdcExtensionHostAdapter } from "../src/adc-extension-host-adapter.mjs";
import { createDeviceComponentRelease } from "../src/device-component-release.mjs";

it("distinguishes missing components, denied tools, offline and changed account without executing a tool", async () => {
  const binding = { state: "active", rootId: "root", rootPath: "/project", platform: "darwin",
    providerNodeId: "node", adcAccountId: "account", connectionGeneration: 1 };
  const node = { nodeId: "node", platform: "darwin", status: "online", roots: [{ rootId: "root", path: "/project" }], tools: [] };
  const discovery = { devices: [node], tools: [] };
  let generation = 1, accountId = "account";
  const connection = {
    read: async () => ({ generation }),
    withTransport: async (_, fn) => fn({ status: async () => ({ accountId }), discover: async () => discovery })
  };
  const adapter = new AdcExtensionHostAdapter({ connection, router: { store: { get: async () => binding } } });
  const check = () => adapter.readiness(`adc:erb_${"a".repeat(32)}`, { kind: "account" });
  expect(await check()).toMatchObject({ status: "component_required" });
  node.tools = ["resource_epoch", "extension_ensure", "extension_refresh", "extension_invoke",
    "extension_poll", "extension_cancel", "extension_dispose"].map(name => ({
    name: `provider.${name}`, provider: { providerId: "zioon", sourceToolName: name }
  }));
  // Older binaries publish the same names but cannot decode artifactJson.
  discovery.tools = [...node.tools, { name: "task.status" }, { name: "task.result" }];
  expect(await check()).toMatchObject({ status: "component_required", reason: "adc_component_upgrade_required" });
  for (const tool of node.tools) {
    tool.inputSchema = { properties: { request: { properties: { artifactJson: { type: "string" } } } } };
  }
  discovery.tools = [];
  expect(await check()).toMatchObject({ status: "authorization_required" });
  discovery.tools = [...node.tools, { name: "task.status" }, { name: "task.result" }];
  expect(await check()).toMatchObject({ status: "available" });
  node.status = "offline";
  expect(await check()).toMatchObject({ status: "offline" });
  node.status = "online"; accountId = "other";
  expect(await check()).toMatchObject({ status: "connection_required" });
  accountId = "account"; generation = 2;
  expect(await check()).toMatchObject({ status: "connection_required" });
});

it("serves only the verified application package through a public immutable download", async () => {
  const directory = await mkdtemp(join(tmpdir(), "zioon-component-download-"));
  const bytes = Buffer.from("isolated package fixture"), sha256 = createHash("sha256").update(bytes).digest("hex");
  const descriptor = { providerId: "zioon", version: "1.0.0", fileName: `zioon-provider-1.0.0-${sha256.slice(0, 12)}.zip`, sha256 };
  let server;
  try {
    await writeFile(join(directory, descriptor.fileName), bytes);
    await writeFile(join(directory, "release.json"), JSON.stringify(descriptor));
    const release = createDeviceComponentRelease(directory);
    const value = await release.descriptor();
    server = createServer(async (req, res) => {
      if (!await release.handleHttp(req, res, new URL(req.url, "http://localhost"))) { res.writeHead(404); res.end(); }
    });
    await new Promise(done => server.listen(0, "127.0.0.1", done));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const response = await fetch(`${origin}${value.downloadPath}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("immutable");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
    expect((await fetch(`${origin}${value.downloadPath}`, { method: "HEAD" })).status).toBe(200);
    expect((await fetch(`${origin}/downloads/zioon-device/other.zip`)).status).toBe(404);
    await writeFile(join(directory, descriptor.fileName), "tampered");
    await expect(createDeviceComponentRelease(directory).descriptor()).rejects.toThrow("integrity");
  } finally {
    await new Promise(done => server ? server.close(done) : done());
    await rm(directory, { recursive: true, force: true });
  }
});
