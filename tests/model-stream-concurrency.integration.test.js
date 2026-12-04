// @vitest-environment node
import { createServer } from "node:http";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ZioonAdcProvider } from "../.migration-build/adc-provider/src/provider.mjs";
import { ExtensionHostBridge } from "../apps/runtime/src/marketplace/host-bridge.mjs";
import { normalizeExtensionPackage } from "../packages/runtime-client/src/extension-package.mjs";
import { CancellationController } from "../packages/runtime/dist/index.js";

it("starts concurrent model streams in one operation and cancels only the selected request", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "zioon-model-concurrency-")));
  const provider = new ZioonAdcProvider({ supportDirectory: new URL("../.migration-build/adc-provider/support/", import.meta.url).pathname });
  const responses = new Map(), closed = new Set(), calls = [];
  let bothStarted;
  const ready = new Promise(resolve => { bothStarted = resolve; });
  const server = createServer(async (request, response) => {
    let body = ""; for await (const bytes of request) body += bytes;
    const input = JSON.parse(body);
    responses.set(input.id, response);
    response.on("close", () => closed.add(input.id));
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(`data: ${input.id}\n\n`);
    if (responses.size === 2) bothStarted();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const identity = { version: 1, accountId: "adc-owner", actor: { id: "agent", kind: "agent" },
    root: { rootId: "root_current", path: root, writable: true } };
  const args = input => ({ rootId: "root_current", path: ".", request: structuredClone(input), _adcContext: identity });
  const adapter = {
    async canStartStream() {
      return (await provider.execute("resource_epoch", {
        rootId: "root_current", path: ".", _adcContext: identity
      })).streamStart === "invoke";
    },
    async transport(input, context, options) {
      calls.push(input.action);
      return provider.execute(`extension_${input.action}`, args(input), options.signal?.abortSignal);
    },
    async *stream(input, context, { signal }) {
      calls.push("stream");
      const controller = new AbortController();
      const subscription = signal.onCancel(reason => controller.abort(reason));
      const pages = [];
      let wake, complete = false, error;
      const task = provider.execute("extension_stream", args(input), controller.signal,
        async page => { pages.push(page); wake?.(); })
        .then(page => { pages.push(page); complete = true; wake?.(); },
          cause => { error = cause; complete = true; wake?.(); });
      try {
        while (pages.length || !complete) {
          if (!pages.length) await new Promise(resolve => { wake = resolve; });
          wake = null;
          if (error) throw error;
          if (pages.length) yield pages.shift();
        }
        if (error) throw error;
      } finally {
        controller.abort("closed"); subscription.dispose(); await task;
      }
    }
  };
  const bridge = new ExtensionHostBridge({ tools: () => { throw new Error("shell fallback"); }, adcAdapter: adapter,
    resolveResourceEpoch: async () => provider.generation });
  const artifact = normalizeExtensionPackage({ schemaVersion: 1, kind: "plugin",
    manifest: { slug: "concurrent-model", name: "Model", summary: "Concurrency fixture",
      version: "1.0.0", category: "开发", license: "MIT" },
    plugin: { id: "concurrent-model", version: "1.0.0", entries: { runtime: "./runtime.mjs" }, runtime: { apiVersion: 2 },
      capabilities: [{ id: "relay", kind: "model", host: "runtime", models: [{ id: "tiny", supportsStreaming: true }] }] },
    files: { "runtime.mjs": `export function activateRuntimePlugin(c) {
      c.models.registerProvider({id:"relay",models:[{id:"tiny",supportsStreaming:true}],
        async request(input,ctx) {
          await Promise.resolve();
          try { c.events.emit("model.event",input); throw new Error("scope unexpectedly accepted"); }
          catch(error) { if(error.message!=="event_scope") throw error; }
          ctx.recordUsage({inputTokens:input.id==="first"?1:2});
          return fetch("http://127.0.0.1:${server.address().port}",{method:"POST",
            body:JSON.stringify(input),signal:ctx.abortSignal});
        }});
      return {};
    }` }
  });
  const binding = bridge.binding({ listingId: "concurrent-model", executionEpoch: "version:1",
    config: { nodeId: "adc:fixture", workspaceRoot: root } }, artifact, "zioon-owner");
  const cancellation = [new CancellationController(), new CancellationController()];
  const contexts = cancellation.map((controller, index) => ({ principal: { userId: "zioon-owner" },
    invocationId: `model:${index}`, signal: controller.signal, authorize: async () => {} }));
  let streams = [], timer;
  try {
    const description = await bridge.ensure(binding, artifact, contexts[0], { warm: true });
    const handler = description.handlers[0];
    const collect = async (index, id) => {
      const output = [];
      try {
        for await (const event of bridge.invokeStream(binding, description, handler, { id }, contexts[index])) output.push(event);
        return { output };
      } catch (error) { return { output, error }; }
    };
    streams = [collect(0, "first"), collect(1, "second")];
    await Promise.race([ready, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("second model waited for first model")), 3000);
    })]);
    clearTimeout(timer);
    expect(calls.filter(call => call === "invoke")).toHaveLength(0);
    expect(calls.filter(call => call === "stream")).toHaveLength(2);
    cancellation[0].cancel("selected-stream-cancelled");
    const first = await streams[0];
    expect(first.error).toBeDefined();
    expect(closed.has("second")).toBe(false);
    responses.get("second").end("data: second-complete\n\n");
    const second = await streams[1];
    expect(second.error).toBeUndefined();
    const text = Buffer.concat(second.output.filter(event => event.type === "chunk")
      .map(event => Buffer.from(event.payload, "base64"))).toString();
    expect(text).toContain("second");
    expect(text).not.toContain("first");
    expect(second.output.at(-1)).toMatchObject({ type: "result", payload: { complete: true } });
  } finally {
    clearTimeout(timer);
    for (const controller of cancellation) controller.cancel("test-finished");
    for (const response of responses.values()) response.end();
    await Promise.allSettled(streams);
    await bridge.close(); await provider.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
}, 15000);
