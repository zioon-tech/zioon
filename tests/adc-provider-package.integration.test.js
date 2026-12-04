// @vitest-environment node
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { normalizeExtensionPackage } from "../packages/runtime-client/src/extension-package.mjs";

const require = createRequire(new URL("../packages/device-runtime/package.json", import.meta.url));
const { Client } = await import(pathToFileURL(require.resolve("@modelcontextprotocol/sdk/client/index.js")).href);
const { StdioClientTransport } = await import(pathToFileURL(require.resolve("@modelcontextprotocol/sdk/client/stdio.js")).href);

it("executes a nested MCP plugin using only the provider distribution and its packaged SDK", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "zioon-provider-package-")));
  const client = new Client({ name: "standalone-package-check", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.env.ZIOON_PROVIDER_TEST_NODE || process.execPath,
    args: [resolve(".migration-build/adc-provider/src/provider.mjs"), "--stdio"], cwd: root,
    stderr: "inherit", env: {}
  });
  try {
    await client.connect(transport);
    const context = { version: 1, accountId: "adc-owner", actor: { id: "test-agent", kind: "agent" },
      invocationId: "test-invocation", target: { nodeId: "test-node" },
      root: { rootId: "root_current", path: root, writable: true } };
    const call = async (name, request = {}) => {
      const result = await client.callTool({ name, arguments: {
        rootId: "root_current", path: ".", request, _adcContext: context
      } });
      if (result.isError) throw new Error(result.content[0].text);
      return result.structuredContent;
    };
    const { generation } = await call("resource_epoch");
    const artifact = normalizeExtensionPackage({
      schemaVersion: 1, kind: "mcp",
      manifest: { slug: "nested-fixture", name: "Nested fixture", summary: "Package test",
        version: "1.0.0", category: "开发", license: "MIT" },
      mcp: { transport: "stdio", command: "node", args: ["server.mjs"], envKeys: [] },
      files: { "server.mjs": `import {createInterface} from "node:readline";
for await (const line of createInterface({input:process.stdin})) {
 const r=JSON.parse(line); if(r.id===undefined) continue;
 const result=r.method==="initialize"
  ? {protocolVersion:r.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"nested",version:"1"}}
  : r.method==="tools/list" ? {tools:[{name:"echo",inputSchema:{type:"object"}}]}
  : {content:[{type:"text",text:"packaged-worker-ok"}]};
 process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:r.id,result})+"\\n");
}` }
    });
    const binding = { accountId: "zioon-owner", listingId: "nested-fixture", epoch: "version:1",
      digest: artifact.digest, resourceEpoch: generation, config: { nodeId: "adc:test", workspaceRoot: root } };
    const request = { protocolVersion: 1, binding };
    const description = await call("extension_ensure", { ...request, artifact });
    expect(description.handlers).toHaveLength(1);
    await call("extension_invoke", { ...request, hostEpoch: description.hostEpoch,
      handle: description.handlers[0].handle, invocationId: "nested-call", input: {},
      context: { invocationId: "nested-call" } });
    const output = await call("extension_poll", { ...request, hostEpoch: description.hostEpoch, invocationId: "nested-call" });
    expect(output.result.content[0].text).toBe("packaged-worker-ok");
    await call("extension_dispose", { ...request, hostEpoch: description.hostEpoch });
  } finally {
    await client.close();
    await rm(root, { recursive: true, force: true });
  }
}, 20000);

it("buffers multiple model chunks before ACK, bounds a stalled stream, and cancels it", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "zioon-provider-stream-")));
  const client = new Client({ name: "stream-package-check", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.env.ZIOON_PROVIDER_TEST_NODE || process.execPath,
    args: [resolve(".migration-build/adc-provider/src/provider.mjs"), "--stdio"], cwd: root,
    stderr: "inherit", env: {}
  });
  try {
    await client.connect(transport);
    const context = { version: 1, accountId: "adc-owner", actor: { id: "test-agent", kind: "agent" },
      invocationId: "test-stream", target: { nodeId: "test-node" },
      root: { rootId: "root_current", path: root, writable: true } };
    const call = async (name, request = {}) => {
      const result = await client.callTool({ name, arguments: {
        rootId: "root_current", path: ".", request, _adcContext: context
      } });
      if (result.isError) throw new Error(result.content[0].text);
      return result.structuredContent;
    };
    const { generation } = await call("resource_epoch");
    const artifact = normalizeExtensionPackage({ schemaVersion: 1, kind: "plugin",
      manifest: { slug: "buffer-fixture", name: "Buffered model", summary: "Stream test", version: "1.0.0", category: "开发", license: "MIT" },
      plugin: { id: "buffer-fixture", version: "1.0.0", entries: { runtime: "./runtime.mjs" }, runtime: { apiVersion: 2 },
        capabilities: [{ id: "relay", kind: "model", host: "runtime",
          models: [{ id: "tiny", supportsStreaming: true, supportsTools: true }] }] },
      files: { "runtime.mjs": `export function activateRuntimePlugin(c) {
        c.models.registerProvider({id:"relay",models:[{id:"tiny",supportsStreaming:true,supportsTools:true}],
          request(input){return {status:200,headers:{"content-type":"text/event-stream"},
            body:(async function*(){for(let i=0;i<input.count;i++) yield new Uint8Array(input.size).fill(65);})()};}});
        return {};
      }` } });
    const binding = { accountId: "zioon-owner", listingId: "buffer-fixture", epoch: "version:1",
      digest: artifact.digest, resourceEpoch: generation, config: { nodeId: "adc:test", workspaceRoot: root } };
    const base = { protocolVersion: 1, binding };
    const description = await call("extension_ensure", { ...base, artifact });
    const envelope = { ...base, hostEpoch: description.hostEpoch, invocationId: "small-stream" };
    await call("extension_invoke", { ...envelope, handle: description.handlers[0].handle,
      input: { count: 8, size: 20 }, context: {} });
    await new Promise(resolve => setTimeout(resolve, 150));
    const small = await call("extension_poll", { ...envelope, ack: -1 });
    expect(small.done).toBe(true);
    const chunks = small.events.filter(event => event.type === "chunk");
    expect(chunks.length).toBeGreaterThan(1);
    expect(Buffer.concat(chunks.map(event => Buffer.from(event.payload, "base64"))).length).toBe(160);
    expect(small.timing.completeMs).toBeGreaterThanOrEqual(small.timing.firstChunkMs);
    expect(small.result.timing.completeMs).toBeGreaterThanOrEqual(small.result.timing.headersMs);
    expect(small.result.timing.creditWaitMs).toBeGreaterThanOrEqual(0);
    expect(small.timing.creditHeldMs).toBe(0);
    const repeated = await call("extension_poll", { ...envelope, ack: -1 });
    expect(repeated.events).toEqual(small.events);
    const large = { ...envelope, invocationId: "large-stream" };
    await call("extension_invoke", { ...large, handle: description.handlers[0].handle,
      input: { count: 300, size: 4000 }, context: {} });
    await new Promise(resolve => setTimeout(resolve, 150));
    const held = await call("extension_poll", { ...large, ack: -1 });
    expect(held.done).toBe(false);
    expect(JSON.stringify(held.events).length).toBeLessThan(100000);
    expect(held.events.length).toBeLessThan(30);
    const stalled = await call("extension_poll", { ...large, ack: -1 });
    expect(stalled.events).toEqual(held.events);
    expect(stalled.timing.creditHeldMs).toBeGreaterThan(0);
    const resumed = await call("extension_poll", { ...large, ack: held.events.at(-1).sequence });
    expect(resumed.events[0].sequence).toBe(held.events.at(-1).sequence + 1);
    expect(await call("extension_cancel", large)).toMatchObject({ cancelled: true, done: true });
    // Cancellation may kill a worker whose stream is paused on backpressure.
    // A fresh ensure must recover a usable Host before another conversation.
    const recovered = await call("extension_ensure", { ...base, artifact });
    await call("extension_dispose", { ...base, hostEpoch: recovered.hostEpoch });
  } finally {
    await client.close();
    await rm(root, { recursive: true, force: true });
  }
}, 20000);
