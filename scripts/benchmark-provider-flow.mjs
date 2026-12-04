import assert from "node:assert/strict";
import { readFile, writeFile, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import JSZip from "jszip";
import { normalizeExtensionPackage } from "../packages/runtime-client/src/extension-package.mjs";

// A reproducible transport experiment, not an upstream-model benchmark.
// Each returned poll incurs the same 250 ms simulated round trip.
const [baselineArchive, candidateDirectory, outputFile] = process.argv.slice(2);
assert(baselineArchive && candidateDirectory && outputFile,
  "Usage: node scripts/benchmark-provider-flow.mjs BASELINE.zip CANDIDATE_DIR OUTPUT.json");
const require = createRequire(new URL("../packages/device-runtime/package.json", import.meta.url));
const { Client } = await import(pathToFileURL(require.resolve("@modelcontextprotocol/sdk/client/index.js")).href);
const { StdioClientTransport } = await import(pathToFileURL(require.resolve("@modelcontextprotocol/sdk/client/stdio.js")).href);
const scratch = await realpath(await mkdtemp(join(tmpdir(), "provider-flow-benchmark-")));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const results = [];
try {
  const zip = await JSZip.loadAsync(await readFile(baselineArchive));
  const baseline = join(scratch, "baseline");
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    assert(!entry.name.startsWith("/") && !entry.name.split("/").includes(".."));
    const path = join(baseline, entry.name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, await entry.async("nodebuffer"));
  }
  for (const [name, distribution] of [["baseline", baseline], ["candidate", resolve(candidateDirectory)]]) {
    const workspace = join(scratch, name + "-workspace");
    await mkdir(workspace);
    const client = new Client({ name: "flow-benchmark", version: "1.0.0" });
    const transport = new StdioClientTransport({ command: process.execPath,
      args: [join(distribution, "src/provider.mjs"), "--stdio"], cwd: workspace, env: {}, stderr: "inherit" });
    await client.connect(transport);
    try {
      const call = async (tool, request = {}) => {
        const response = await client.callTool({ name: tool, arguments: {
          rootId: "root_flow", path: ".", request, _adcContext: { version: 1,
            accountId: "benchmark", actor: { id: "benchmark", kind: "agent" },
            root: { rootId: "root_flow", path: workspace, writable: true } }
        } });
        assert(!response.isError, response.content?.[0]?.text);
        return response.structuredContent;
      };
      const { generation } = await call("resource_epoch");
      const artifact = normalizeExtensionPackage({ schemaVersion: 1, kind: "plugin",
        manifest: { slug: "flow-benchmark", name: "Flow benchmark", summary: "Bounded stream benchmark",
          version: "1.0.0", category: "开发", license: "MIT" },
        plugin: { id: "flow-benchmark", version: "1.0.0", entries: { runtime: "./runtime.mjs" },
          runtime: { apiVersion: 2 }, capabilities: [{ id: "relay", kind: "model", host: "runtime",
            models: [{ id: "fixture", supportsStreaming: true, supportsTools: false }] }] },
        files: { "runtime.mjs": `export function activateRuntimePlugin(c) {
          c.models.registerProvider({id:"relay",models:[{id:"fixture",supportsStreaming:true,supportsTools:false}],
            request(){return {status:200,headers:{"content-type":"text/event-stream"},body:(async function*(){
              for(let i=0;i<20;i++){await new Promise(r=>setTimeout(r,10));yield new Uint8Array(256).fill(65+i);}
            })()};}});return {};
        }` } });
      const binding = { accountId: "benchmark", listingId: "flow-benchmark", epoch: "one",
        digest: artifact.digest, resourceEpoch: generation, config: { nodeId: "adc:benchmark", workspaceRoot: workspace } };
      const base = { protocolVersion: 1, binding };
      const description = await call("extension_ensure", { ...base, artifact });
      const envelope = { ...base, hostEpoch: description.hostEpoch, invocationId: "stream" };
      const started = performance.now();
      await call("extension_invoke", { ...envelope, handle: description.handlers[0].handle, input: {}, context: {} });
      let ack = -1, polls = 0, done = false, firstByteMs, timing;
      const chunks = [];
      while (!done) {
        const page = await call("extension_poll", { ...envelope, ack });
        await wait(250); polls++;
        for (const event of page.events || []) {
          assert.equal(event.sequence, ack + 1); ack = event.sequence;
          if (event.type === "chunk") {
            firstByteMs ??= performance.now() - started;
            chunks.push(Buffer.from(event.payload, "base64"));
          }
        }
        done = page.done; timing = page.result?.timing;
        assert(polls < 100);
      }
      const bytes = Buffer.concat(chunks);
      assert.equal(bytes.length, 5120);
      for (let i = 0; i < 20; i++) assert(bytes.subarray(i * 256, (i + 1) * 256).every(b => b === 65 + i));
      results.push({ name, firstByteMs, elapsedMs: performance.now() - started, polls,
        bytes: bytes.length, timing, correctSequenceAndContent: true });
      await call("extension_dispose", { ...base, hostEpoch: description.hostEpoch });
    } finally { await client.close(); }
  }
  await writeFile(outputFile, JSON.stringify({
    scope: "local packaged Provider, synthetic source and 250ms poll delay; not a 207 latency result",
    results
  }, null, 2) + "\n");
  console.log(JSON.stringify(results, null, 2));
} finally { await rm(scratch, { recursive: true, force: true }); }
