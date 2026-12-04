import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { createPostgresTestDatabase } from "./helpers/postgres-test-database.mjs";
import { ExecutionResourceStore } from "../src/execution-resource-store.mjs";
import { ExecutionResourceRouter } from "../src/execution-resource-router.mjs";
import { AdcInvocationStore, adcHash } from "../src/adc-invocation-store.mjs";
import { AdcExtensionHostAdapter, adcSubmissionFailure } from "../src/adc-extension-host-adapter.mjs";
import { createAdcConnectionService } from "../src/adc-connection-service.mjs";
import { AdcConsumptionService } from "../src/adc-consumption-service.mjs";
import { PostgresRunStore } from "../src/postgres-run-store.mjs";

// Independent receipt producer: use the official implementation on a compact
// value and its canonical hash algorithm for larger model request parameters.
const receiptJson = value => Array.isArray(value) ? `[${value.map(receiptJson).join(",")}]`
  : value && typeof value === "object"
    ? `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${receiptJson(item)}`).join(",")}}`
    : JSON.stringify(value);
const receiptHash = value => `sha256:${createHash("sha256").update(receiptJson(value)).digest("hex")}`;

const suite = process.env.ZION_TEST_POSTGRES_URL ? describe : describe.skip;
suite("ADC Provider dispatch with durable resource authority", () => {
  let database;
  beforeAll(async () => { database = await createPostgresTestDatabase("provider_dispatch"); }, 30000);
  afterAll(async () => { await database?.close(); });
  async function fixture({ officialConnection = false, durableConsumption = false } = {}) {
    const principal = { version: 1, kind: "user", userId: "alice", spaceId: database.nextSpaceId(), grantId: "grant" };
    const store = new ExecutionResourceStore(database.pool);
    const binding = await store.create(principal, { provider: "adc", providerNodeId: "node",
      rootId: "root", rootPath: "/workspace", platform: "linux", adcAccountId: "account", connectionGeneration: 1 });
    const tool = { name: "provider.resource_epoch", provider: { providerId: "zioon", sourceToolName: "resource_epoch" } };
    const discovery = { accountId: "account", tools: [tool], devices: [{ nodeId: "node", platform: "linux",
      roots: [{ rootId: "root", path: "/workspace" }], tools: [tool] }] };
    let generation = 1, authorized = true, response, loseResponse = false,
      afterDispatch = () => {}, afterDiscovery = () => {}, queued = false, submitted = 0, rejection;
    const calls = { discover: 0, status: 0, task: 0, waitMs: [] };
    const transport = {
      status: async () => { calls.status++; return { accountId: "account" }; },
      discover: async () => { calls.discover++; afterDiscovery(); return discovery; },
      async invoke(input) {
        calls.waitMs.push(input.waitMs); submitted++;
        if (rejection) throw rejection;
        response = { invocationId: input.invocationId, status: "succeeded",
          output: { structuredContent: { generation: "provider:one" } },
          receipt: { invocationId: input.invocationId, receiptId: "receipt", nodeId: input.nodeId,
            tool: input.tool, terminalStatus: "succeeded", argsHash: officialConnection
              ? receiptHash(input.args) : `sha256:${adcHash(input.args)}`,
            idempotencyKeyHash: `sha256:${createHash("sha256").update(JSON.stringify(input.idempotencyKey)).digest("hex")}` } };
        afterDispatch(response);
        if (loseResponse) throw new Error("response lost after acceptance");
        if (queued) return { invocationId: response.invocationId, status: "queued" };
        return response;
      },
      task: async input => {
        calls.task++; calls.waitMs.push(input.waitMs);
        if (!response) throw Object.assign(new Error("not found"), { statusCode: 404 });
        return response;
      }
    };
    const rawConnection = { read: async () => ({ generation }), withTransport: async (_, fn) => fn(transport),
      normalizeArgs: (_, args) => ({ argsHash: `sha256:${adcHash(args)}` }) };
    const consumed = [];
    transport.consumed = async id => { consumed.push(id); return { accepted: true, inputRetirementAccepted: true }; };
    const connection = officialConnection ? {
      ...rawConnection,
      normalizeArgs: createAdcConnectionService({
        stateStore: { readKV: async () => null, writeKV: async () => {} }
      }).normalizeArgs
    } : rawConnection;
    const router = new ExecutionResourceRouter({ store, connection, delegated: {}, enabled: true,
      authorize: async () => { if (!authorized) throw Object.assign(new Error("grant_revoked"), { code: "grant_revoked" }); } });
    const invocations = new AdcInvocationStore(database.pool);
    const consumption = durableConsumption ? new AdcConsumptionService({ invocations, connection,
      originSpaceId: principal.spaceId }) : undefined;
    const adapter = new AdcExtensionHostAdapter({ router, connection, invocations, consumption });
    const nodeId = `adc:${binding.id}`;
    const context = { principal, runId: "run", invocationId: "model" };
    const execute = () => adapter.operation(nodeId, context, "resource_epoch", "/workspace", {});
    return { adapter, nodeId, principal, store, binding, discovery, calls, execute, context, consumption, consumed,
      submitted: () => submitted, generation: value => { generation = value; },
      rejectSubmission: error => { rejection = error; },
      revoke: () => { authorized = false; }, loseResponse: () => { loseResponse = true; },
      afterDispatch: fn => { afterDispatch = fn; }, afterDiscovery: fn => { afterDiscovery = fn; },
      output: fn => { transport.output = fn; },
      outputProtocol: () => { transport.outputProtocol = async () => true; },
      queue: () => { queued = true; } };
  }
  it("retains control replies locally before consumption and replays after ADC retires its body", async () => {
    const f = await fixture({ durableConsumption: true });
    expect(await f.execute()).toEqual({ generation: "provider:one" });
    await f.consumption.flush();
    expect(f.consumed).toHaveLength(1);
    f.afterDiscovery(() => {});
    expect(await f.execute()).toEqual({ generation: "provider:one" });
    expect(f.submitted()).toBe(1);
    expect(f.calls.task).toBe(0);
  });
  it("defers a model invocation's full input consumption until its consumer confirms persistence", async () => {
    const f = await fixture({ durableConsumption: true });
    f.discovery.tools[0].provider.sourceToolName = "extension_invoke";
    const context = { ...f.context, consumerKind: "model", turn: 1, attemptId: "attempt",
      consumerTranscriptSpaceId: f.principal.spaceId };
    const value = await f.adapter.operation(f.nodeId, context, "extension_invoke", "/workspace",
      { invocationId: "model", input: { messages: [{ role: "user", content: "large request" }] } });
    expect(value).toEqual({ generation: "provider:one" });
    await f.consumption.flush();
    expect(f.consumed).toHaveLength(0);
    const runs = new PostgresRunStore(database.pool, { spaceId: f.principal.spaceId });
    await runs.create({ id: f.context.runId, status: "running", updatedAt: Date.now() });
    await runs.appendTranscript({ schemaVersion: 1, id: "transcript", runId: f.context.runId,
      attemptId: "attempt", turn: 1, ordinal: 0, role: "assistant", content: "saved answer", createdAt: Date.now() });
    await f.consumption.flush();
    expect(f.consumed).toHaveLength(1);
  });
  it("uses one current discovery for dispatch and another before publishing, without an extra task round trip", async () => {
    const f = await fixture();
    expect(await f.execute()).toEqual({ generation: "provider:one" });
    expect(f.calls).toEqual({ discover: 2, status: 0, task: 0, waitMs: [4000] });
    expect(f.submitted()).toBe(1);
    // Replaying the same operation recovers its immutable receipt.
    expect(await f.execute()).toEqual({ generation: "provider:one" });
    expect(f.submitted()).toBe(1);
    expect(f.calls.task).toBe(1);
  });
  it("checks local model authority without network work and rejects local revocation", async () => {
    const f = await fixture();
    expect(await f.adapter.authorizeModelHost(f.nodeId, f.principal)).toMatchObject({
      provider: "adc", resourceBindingId: f.nodeId.slice(4), connectionGeneration: 1
    });
    expect(f.calls.discover).toBe(0);
    f.revoke();
    await expect(f.adapter.authorizeModelHost(f.nodeId, f.principal)).rejects.toThrow("grant_revoked");
    await expect(f.execute()).rejects.toThrow("grant_revoked");
    expect(f.submitted()).toBe(0);
  });
  const largeModelRequest = f => {
    const tool = { name: "mcp.zioon.extension_invoke.01234567",
      provider: { providerId: "zioon", sourceToolName: "extension_invoke" } };
    f.discovery.tools.push(tool); f.discovery.devices[0].tools.push(tool);
    const request = { invocationId: "large-model:one", input: { body: { model: "ferry", stream: true,
      messages: [{ role: "system", content: "x".repeat(150000) }, { role: "user", content: "Hello." }],
      tools: [{ type: "function", function: { name: "read_file",
        parameters: { type: "object", properties: { path: { type: "string" } } } } }] } } };
    return () => f.adapter.operation(f.nodeId, f.context, "extension_invoke", "/workspace", request);
  };
  it("publishes and replays a model request larger than 128 KiB through the real connection wrapper", async () => {
    const f = await fixture({ officialConnection: true }), execute = largeModelRequest(f);
    expect(await execute()).toEqual({ generation: "provider:one" });
    expect(await execute()).toEqual({ generation: "provider:one" });
    expect(f.submitted()).toBe(1);
    expect(f.calls.task).toBe(1);
  });
  it.each(["argsHash", "idempotencyKeyHash"])("still withholds a large request result with a mismatched receipt %s", async field => {
    const f = await fixture({ officialConnection: true }), execute = largeModelRequest(f);
    f.afterDispatch(result => { result.receipt[field] = "mismatched"; });
    await expect(execute()).rejects.toThrow("adc_provider_receipt_mismatch");
    expect(f.submitted()).toBe(1);
  });
  it("still withholds a large request result after authority is revoked", async () => {
    const f = await fixture({ officialConnection: true }), execute = largeModelRequest(f);
    f.afterDispatch(() => f.revoke());
    await expect(execute()).rejects.toThrow("grant_revoked");
    expect(f.submitted()).toBe(1);
  });
  const streamingTools = f => {
    for (const operation of ["extension_invoke", "extension_poll"]) {
      const tool = { name: `provider.${operation}`, provider: { providerId: "zioon", sourceToolName: operation } };
      f.discovery.tools.push(tool); f.discovery.devices[0].tools.push(tool);
    }
    return operation => f.adapter.operation(f.nodeId, f.context, operation, "/workspace",
      { invocationId: "stream:one" }, { nonce: String(f.calls.discover) });
  };
  it("negotiates combined streaming through the current epoch while keeping older providers compatible", async () => {
    const f = await fixture();
    const tool = { name: "provider.extension_stream", outputStreaming: true,
      inputSchema: { type: "object" }, provider: { providerId: "zioon", sourceToolName: "extension_stream" } };
    f.discovery.tools.push(tool); f.discovery.devices[0].tools.push(tool);
    f.outputProtocol();
    const binding = { config: { nodeId: f.nodeId, workspaceRoot: "/workspace" } };
    binding.resourceEpoch = await f.adapter.epoch(binding, f.context);
    expect(await f.adapter.canStartStream({ binding }, f.context)).toBe(false);
    f.afterDispatch(value => { value.output.structuredContent = { generation: "provider:two", streamStart: "invoke" }; });
    binding.resourceEpoch = await f.adapter.epoch(binding, f.context);
    expect(await f.adapter.canStartStream({ binding }, f.context)).toBe(true);
    expect(await f.adapter.canStartStream({ binding: { ...binding, resourceEpoch: "provider:one" } }, f.context)).toBe(false);
  });
  it("reuses the previous stream route while checking live authority before publishing each page", async () => {
    const f = await fixture(), call = streamingTools(f);
    await call("extension_invoke");
    expect(f.calls.discover).toBe(2);
    await call("extension_poll");
    expect(f.calls.discover).toBe(3);
    f.afterDispatch(() => { f.discovery.devices[0].roots = []; });
    await expect(call("extension_poll")).rejects.toThrow("adc_resource_grant_changed");
  });
  it("reuses routing across warm model turns but validates each result with fresh discovery", async () => {
    const f = await fixture(), call = streamingTools(f);
    await call("extension_invoke");
    expect(f.calls.discover).toBe(2);
    // A new model turn has a different context object and invocation identity.
    await f.adapter.operation(f.nodeId, { ...f.context, invocationId: "model:turn2" },
      "extension_invoke", "/workspace", { invocationId: "stream:two" });
    expect(f.submitted()).toBe(2);
    expect(f.calls.discover).toBe(3);
    f.afterDispatch(() => { f.discovery.tools = []; });
    await expect(call("extension_poll")).rejects.toMatchObject({ code: "adc_provider_capability_unavailable" });
    const discovered = f.calls.discover;
    await expect(call("extension_poll")).rejects.toMatchObject({ code: "adc_provider_capability_unavailable" });
    expect(f.calls.discover).toBe(discovered + 1);
    expect(f.submitted()).toBe(3);
  });
  it("does not publish a result when a local grant is revoked during the final discovery", async () => {
    const f = await fixture();
    f.afterDiscovery(() => { if (f.submitted()) f.revoke(); });
    await expect(f.execute()).rejects.toThrow("grant_revoked");
    expect(f.submitted()).toBe(1);
  });
  it("invalidates cached routing on an uncertain submission without replaying the side effect", async () => {
    const f = await fixture(), call = streamingTools(f);
    await call("extension_invoke");
    f.loseResponse();
    await expect(call("extension_poll")).rejects.toThrow("adc_provider_submission_unconfirmed");
    const discovered = f.calls.discover;
    // Reconcile the same poll nonce; the durable invocation record is retained.
    const value = await call("extension_poll");
    expect(value).toEqual({ generation: "provider:one" });
    expect(f.calls.discover).toBe(discovered + 2);
    expect(f.submitted()).toBe(2);
  });
  it("rejects replaced connections and revoked local grants before using a stream route", async () => {
    for (const change of ["generation", "grant"]) {
      const f = await fixture(), call = streamingTools(f);
      await call("extension_invoke");
      if (change === "generation") f.generation(2);
      else f.revoke();
      await expect(call("extension_poll")).rejects.toThrow(change === "generation"
        ? "adc_connection_generation_changed" : "grant_revoked");
      expect(f.submitted()).toBe(1);
    }
  });
  it("lets admitted streams drain but blocks new model turns", async () => {
    const f = await fixture(), call = streamingTools(f);
    await call("extension_invoke");
    await f.store.update(f.principal, f.binding.id, 1, { state: "draining" });
    await expect(call("extension_poll")).resolves.toEqual({ generation: "provider:one" });
    await expect(f.adapter.operation(f.nodeId, { ...f.context }, "extension_invoke",
      "/workspace", { invocationId: "new-stream" })).rejects.toThrow("resource_draining");
    expect(f.submitted()).toBe(2);
  });
  it("retains the admitted target for cancellation after a combined model stream starts draining", async () => {
    const f = await fixture();
    for (const operation of ["extension_stream", "extension_cancel"]) {
      const tool = { name: `provider.${operation}`, provider: { providerId: "zioon", sourceToolName: operation } };
      f.discovery.tools.push(tool); f.discovery.devices[0].tools.push(tool);
    }
    let accepted, cancelled = false;
    f.afterDispatch(value => { accepted = structuredClone(value); });
    f.output(async function* () {
      const result = accepted;
      await f.store.update(f.principal, f.binding.id, 1, { state: "draining" });
      yield { type: "output", payload: { events: [], done: false } };
      yield { type: "result", result };
    });
    await f.adapter.operation(f.nodeId, f.context, "extension_stream", "/workspace",
      { invocationId: "combined:one", start: "invoke" }, { onOutput: async () => {
        await f.adapter.operation(f.nodeId, f.context, "extension_cancel", "/workspace",
          { invocationId: "combined:one" });
        cancelled = true;
      } });
    expect(cancelled).toBe(true);
    expect(f.submitted()).toBe(2);
  });
  it("rejects old stream targets after a binding is disabled and reactivated", async () => {
    const f = await fixture(), call = streamingTools(f);
    await call("extension_invoke");
    await f.store.update(f.principal, f.binding.id, 1, { state: "disabled" });
    await f.store.update(f.principal, f.binding.id, 2, { state: "active" });
    await expect(call("extension_poll")).rejects.toThrow("resource_binding_changed");
    expect(f.submitted()).toBe(1);
  });
  it("rejects a connection replacement during discovery before dispatch", async () => {
    const f = await fixture();
    f.afterDiscovery(() => f.generation(2));
    await expect(f.execute()).rejects.toThrow("adc_connection_generation_changed");
    expect(f.submitted()).toBe(0);
  });
  it("waits on a queued invocation rather than submitting a replacement", async () => {
    const f = await fixture(); f.queue();
    expect(await f.execute()).toEqual({ generation: "provider:one" });
    expect(f.submitted()).toBe(1);
    expect(f.calls.task).toBe(1);
    expect(f.calls.waitMs).toEqual([4000, 4000]);
  });
  it.each(["account", "root", "generation", "grant", "tool", "writable"])("withholds a completed result after a %s change", async change => {
    const f = await fixture();
    f.afterDispatch(() => {
      if (change === "account") f.discovery.accountId = "another-account";
      if (change === "root") f.discovery.devices[0].roots[0].path = "/another-root";
      if (change === "generation") f.generation(2);
      if (change === "grant") f.revoke();
      if (change === "tool") f.discovery.tools = [];
      if (change === "writable") f.discovery.devices[0].roots[0].writable = false;
    });
    await expect(f.execute()).rejects.toMatchObject({ code: {
      account: "adc_account_changed", root: "adc_resource_grant_changed",
      generation: "adc_connection_generation_changed", grant: "grant_revoked",
      tool: "adc_provider_capability_unavailable", writable: "adc_resource_grant_changed"
    }[change] });
    expect(f.submitted()).toBe(1);
  });
  it.each(["nodeId", "tool", "argsHash", "idempotencyKeyHash", "invocationId"])("rejects a mismatched receipt %s", async field => {
    const f = await fixture();
    f.afterDispatch(result => { result.receipt[field] = "mismatched"; });
    await expect(f.execute()).rejects.toThrow("adc_provider_receipt_mismatch");
  });
  it("reconciles an unconfirmed submission by its existing identity without invoking again", async () => {
    const f = await fixture(); f.loseResponse();
    await expect(f.execute()).rejects.toThrow("adc_provider_submission_unconfirmed");
    expect(await f.execute()).toEqual({ generation: "provider:one" });
    expect(f.submitted()).toBe(1);
    expect(f.calls.task).toBe(1);
  });
  it("records an explicit ADC rejection as failed and never submits it again", async () => {
    const f = await fixture();
    f.rejectSubmission(Object.assign(new Error("request validation failed"), { name: "AdcClientError",
      statusCode: 400, error: { code: "invalid_request", details: { issues: [{ code: "too_big", path: ["args"] }] } } }));
    await expect(f.execute()).rejects.toMatchObject({ code: "adc_provider_submission_rejected",
      details: { statusCode: 400, providerCode: "invalid_request" } });
    const records = (await database.pool.query("SELECT status,payload_json FROM runtime_adc_invocations WHERE run_id=$1 AND origin_space_id=$2",
      [f.context.runId, f.principal.spaceId])).rows;
    expect(records[0]).toMatchObject({ status: "failed",
      payload_json: { submissionError: { confirmed: true, issues: [{ code: "too_big", path: ["args"] }] } } });
    await expect(f.execute()).rejects.toMatchObject({ code: "adc_provider_submission_rejected" });
    expect(f.submitted()).toBe(1);
    expect(f.calls.task).toBe(0);
  });
  it("keeps a lost submission unconfirmed when ADC has no record and never resubmits it", async () => {
    const f = await fixture();
    f.rejectSubmission(new Error("connection lost"));
    await expect(f.execute()).rejects.toMatchObject({ code: "adc_provider_submission_unconfirmed" });
    await expect(f.execute()).rejects.toMatchObject({ code: "adc_provider_submission_unconfirmed" });
    expect(f.submitted()).toBe(1);
    expect(f.calls.task).toBe(1);
  });
  it("keeps account verification when an older transport omits accountId", async () => {
    const f = await fixture();
    delete f.discovery.accountId;
    expect(await f.execute()).toEqual({ generation: "provider:one" });
    expect(f.calls.status).toBe(2);
  });
});

describe("ADC submission diagnostics", () => {
  it("distinguishes capacity exhaustion from the individual request size limit", () => {
    const reject = message => adcSubmissionFailure({ name: "AdcClientError", statusCode: 400,
      error: { code: "invalid_request", message } });
    expect(reject("Temporary storage quota exceeded").code).toBe("adc_provider_storage_quota_exceeded");
    expect(reject("Invocation payload exceeds storage limit; use file.transfer for large files").code)
      .toBe("adc_provider_payload_too_large");
  });
  it("keeps credentials, argument values and error messages out of persisted diagnostics", () => {
    const error = Object.assign(new Error("secret-token"), { name: "AdcClientError", statusCode: 400,
      error: { code: "invalid_request", message: "secret-token", details: {
        authorization: "secret-token", args: "secret-token", issues: [{ code: "invalid_type",
          path: ["args", "request"], message: "secret-token", input: "secret-token" }]
      } } });
    expect(JSON.stringify(adcSubmissionFailure(error))).not.toContain("secret-token");
    expect(adcSubmissionFailure(error)).toMatchObject({ confirmed: true, statusCode: 400,
      providerCode: "invalid_request", issues: [{ code: "invalid_type", path: ["args", "request"] }] });
  });
  it.each([408, 409, 429, 500, 502, 503])("keeps HTTP %s uncertain for reconciliation", statusCode => {
    expect(adcSubmissionFailure({ name: "AdcClientError", statusCode, error: { code: "internal" } }))
      .toMatchObject({ confirmed: false, code: "adc_provider_submission_unconfirmed" });
  });
});
