import { describe, expect, it } from "vitest";
import { createScopedConnectionService } from "../src/adc-sdk.mjs";
import { createAdcConnectionService } from "../src/adc-connection-service.mjs";
import { normalizeAdcProviderArgs } from "../src/adc-provider-args.mjs";
import { adcSubmissionFailure } from "../src/adc-extension-host-adapter.mjs";
import { createServer } from "node:http";
import { once } from "node:events";

const tool = "mcp.zioon.extension_invoke.01234567";
const official = () => createScopedConnectionService({ config: {} });
const wrapper = () => createAdcConnectionService({
  stateStore: { readKV: async () => null, writeKV: async () => {} }
});

describe("ADC connection argument normalization", () => {
  it("sends explicit input consumption through the pinned SDK without submitting another invocation", async () => {
    const requests = [];
    const principal = { kind: "account", user: { id: "alice" }, space: { id: "personal" } };
    const connection = createAdcConnectionService({
      serviceUrl: "https://adc.test",
      stateStore: { readKV: async () => ({ value: { connection: { accessToken: "test-only",
        expiresAt: Date.now() + 3600000 } } }), writeKV: async () => {} },
      fetcher: async (url, init) => {
        requests.push({ url: String(url), method: init.method, body: init.body, authorization: init.headers.authorization });
        return new Response(JSON.stringify({ accepted: true, inputRetirementAccepted: true }),
          { status: 200, headers: { "content-type": "application/json" } });
      }
    });
    try {
      expect(await connection.withTransport({ principal }, (transport, signal) =>
        transport.consumed("inv_existing", signal))).toEqual({ accepted: true, inputRetirementAccepted: true });
      expect(requests).toEqual([{ url: "https://adc.test/api/v1/invocations/inv_existing/consumed",
        method: "POST", body: '{"retireInput":true}', authorization: "Bearer test-only" }]);
    } finally { connection.dispose(); }
  });
  it("sends a large model request through the real scoped HTTP SDK and preserves the quota rejection", async () => {
    const received = [];
    const nodeId = "node_0123456789abcdef0123456789abcdef";
    const context = { accountId: "acct_0123456789abcdef0123456789abcdef",
      actorId: "actor_0123456789abcdef0123456789abcdef", grantId: "grant_0123456789abcdef0123456789abcdef",
      rootAccess: "all", rootIds: ["root_device"], nodeIds: [nodeId], allowedTools: [tool] };
    const server = createServer(async (req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/api/v1/me") {
        res.end(JSON.stringify({ kind: "agent", context, grant: { allowedTools: [tool] } }));
        return;
      }
      if (req.url.startsWith("/api/v1/invocations") && req.method === "POST") {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        received.push(JSON.parse(raw));
        res.statusCode = 400;
        res.end(JSON.stringify({ error: { code: "invalid_request", message: "Temporary storage quota exceeded",
          retryable: false } }));
        return;
      }
      res.statusCode = 404; res.end("{}");
    });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    const principal = { kind: "account", user: { id: "alice" }, space: { id: "personal" } };
    const connection = createAdcConnectionService({
      serviceUrl: `http://127.0.0.1:${server.address().port}`,
      stateStore: { readKV: async () => ({ value: { connection: { accessToken: "test-only",
        expiresAt: Date.now() + 3600000 } } }), writeKV: async () => {} }
    });
    try {
      let failure;
      try {
        await connection.withTransport({ principal }, (transport, signal) => transport.invoke({
          tool, nodeId, args: { rootId: "root_device", path: "", request: { input: {
            body: { messages: [{ role: "system", content: "x".repeat(150000) }] } } } },
          idempotencyKey: "http-quota-test-001", executionTimeoutMs: 600000, waitMs: 0
        }, signal));
      } catch (error) { failure = error; }
      expect(received).toHaveLength(1);
      expect(JSON.stringify(received[0].args).length).toBeGreaterThan(128 * 1024);
      expect(received[0]).toMatchObject({ tool, target: { nodeId }, executionTimeoutMs: 600000 });
      expect(failure).toMatchObject({ name: "AdcClientError", statusCode: 400,
        error: { code: "invalid_request", message: "Temporary storage quota exceeded" } });
      expect(adcSubmissionFailure(failure).code).toBe("adc_provider_storage_quota_exceeded");
    } finally {
      connection.dispose();
      await new Promise(resolve => server.close(resolve));
    }
  });
  it("accepts large model requests that the official schema validator incorrectly rejects", () => {
    const input = { rootId: "root", path: "", request: {
      invocationId: "model:one",
      input: { body: { model: "ferry", stream: true,
        messages: [{ role: "system", content: "x".repeat(150000) },
          { role: "user", content: "Please review this short conversation." }],
        tools: [{ type: "function", function: { name: "read_file",
          parameters: { type: "object", properties: { path: { type: "string" } } } } }] } }
    } };
    const service = official();
    expect(() => service.normalizeArgs(tool, input)).toThrow("JSON schema exceeds 128 KiB");
    const normalized = wrapper(service).normalizeArgs(tool, input);
    expect(normalized.args).toEqual(input);
    expect(normalized.argsHash).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(normalized).toEqual(wrapper(service).normalizeArgs(tool, {
      request: input.request, path: "", rootId: "root"
    }));
  });

  it("matches official receipt hashes for nested, Unicode and numeric keys", () => {
    const service = official(), connection = wrapper(service);
    for (const input of [
      {},
      { request: { z: 1, "é": 2, a: 3, "中": 4 }, rootId: "root" },
      { "10": "ten", "2": "two", a: { Z: 1, z: 2, A: 3, a: 4 } },
      { items: [null, true, false, 0, -0, 1.25, "中文\n\"text\"", { b: [2, 1], a: 3 }] },
      JSON.parse('{"__proto__":{"safe":true},"constructor":"value","request":{}}')
    ]) {
      const normalized = connection.normalizeArgs(tool, input);
      expect(normalized).toEqual(service.normalizeArgs(tool, JSON.parse(JSON.stringify(input))));
      expect(normalized.argsHash).toEqual(service.normalizeArgs(tool, input).argsHash);
    }
  });

  it("hashes serialized wire JSON when optional fields are omitted", () => {
    const input = { request: { optional: undefined, values: [undefined, null], createdAt: new Date(0) } };
    const wire = JSON.parse(JSON.stringify(input));
    expect(wrapper(official()).normalizeArgs(tool, input)).toEqual(official().normalizeArgs(tool, wire));
  });

  it("keeps native tool validation and defaults in the activated official service", () => {
    const service = official(), connection = wrapper(service);
    const input = { jobId: "job_0123456789abcdef0123456789abcdef" };
    expect(connection.normalizeArgs("task.wait", input)).toEqual(service.normalizeArgs("task.wait", input));
    expect(connection.normalizeArgs("task.wait", input).args.waitMs).toBe(4000);
    expect(() => connection.normalizeArgs("task.wait", { jobId: 123 })).toThrow();
    expect(() => connection.normalizeArgs("task.wait", { ...input, extra: true })).toThrow();
  });

  it.each([null, [], "string", 123, undefined, new Date(0)])("rejects non-object arguments %s", input => {
    expect(() => wrapper(official()).normalizeArgs(tool, input))
      .toThrow("adc_provider_arguments_invalid");
  });

  it("rejects circular, bigint and object-to-primitive JSON inputs", () => {
    const circular = {}; circular.request = circular;
    for (const input of [circular, { request: 1n }, { toJSON: () => null }]) {
      expect(() => wrapper(official()).normalizeArgs(tool, input)).toThrow("adc_provider_arguments_invalid");
    }
  });

  it.each(["mcp.x.tool.01234567", "mcp.zioon.tool.1234", "mcp.zioon.tool.0123456G",
    "provider.extension_invoke", undefined])("rejects invalid tool identifiers %s", name => {
    expect(() => wrapper(official()).normalizeArgs(name, {})).toThrow();
    expect(() => normalizeAdcProviderArgs(name, {})).toThrow("adc_provider_tool_invalid");
  });

  it("requires durable account storage at initialization", () => {
    expect(() => createAdcConnectionService({})).toThrow("adc_connection_state_unavailable");
  });
});
