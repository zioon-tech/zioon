import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createPostgresTestDatabase } from "./helpers/postgres-test-database.mjs";
import { AdcInvocationStore, adcHash } from "../src/adc-invocation-store.mjs";
import { AdcToolProvider } from "../src/adc-tool-provider.mjs";
import { AdcConsumptionService, adcConsumerContext } from "../src/adc-consumption-service.mjs";
import { RuntimeToolBroker } from "../src/runtime-tool-broker.mjs";
import { PostgresRunStore } from "../src/postgres-run-store.mjs";
import { createAdcExecutionController } from "../src/adc-execution-controller.mjs";
import { CancellationController } from "../../../packages/runtime/dist/index.js";

const suite = process.env.ZION_TEST_POSTGRES_URL ? describe : describe.skip;
suite("ADC consumption after durable persistence", () => {
  let database;
  beforeAll(async () => { database = await createPostgresTestDatabase("adc_consumption"); }, 30000);
  afterAll(async () => { await database?.close(); });
  async function fixture() {
    const spaceId = database.nextSpaceId();
    const principal = { version: 1, kind: "user", spaceId, userId: "alice", grantId: "grant" };
    const context = { principal, runId: "run", invocationId: "turn:1",
      target: { provider: "adc", resourceBindingId: "erb_example", connectionGeneration: 1 } };
    const binding = { adcAccountId: "account", connectionGeneration: 1 };
    const invocations = new AdcInvocationStore(database.pool);
    let generation = 1, accountId = "account", fail = false, confirmed = true;
    const consumed = vi.fn(async () => {
      if (fail) throw new Error("response lost");
      return { accepted: true, ...(confirmed ? { inputRetirementAccepted: true } : {}) };
    });
    const transport = { status: async () => ({ accountId }), consumed,
      invoke: vi.fn(() => { throw new Error("must never dispatch"); }) };
    const connection = { read: async () => ({ generation }),
      withTransport: async (_context, operation) => operation(transport) };
    const service = () => new AdcConsumptionService({ invocations, connection, originSpaceId: spaceId,
      intervalMs: 10, report: vi.fn() });
    const consumption = service();
    const prepare = async (id, status = "succeeded", group = context.invocationId) => {
      const call = { ...context, invocationId: id, toolCall: { id, name: "Bash", arguments: { command: "secret command" } } };
      const record = await invocations.prepare(call, { tool: "shell.exec", args: { command: "secret command" } });
      return invocations.update(record, { status, consumerInvocationId: group,
        consumptionContext: adcConsumerContext(context, binding) });
    };
    return { context, invocations, consumption, prepare, consumed, service, transport, connection, spaceId,
      generation: value => { generation = value; }, account: value => { accountId = value; },
      fail: value => { fail = value; }, confirmed: value => { confirmed = value; } };
  }
  it("confirms only a completed turn, protecting active, unknown and independent turns", async () => {
    const f = await fixture();
    const complete = await f.prepare("provider:complete");
    await f.prepare("provider:active", "running");
    await f.prepare("provider:unknown", "unknown_outcome");
    await f.prepare("provider:other", "succeeded", "turn:2");
    await f.consumption.flush();
    expect(f.consumed).not.toHaveBeenCalled();
    await f.consumption.complete(f.context);
    await f.consumption.flush();
    expect(f.consumed).toHaveBeenCalledTimes(1);
    expect(f.consumed.mock.calls[0][0]).toBe(complete.adcInvocationId);
    const saved = await f.invocations.get(f.spaceId, complete.invocationId);
    expect(saved.consumedAt).toBeGreaterThan(0);
    expect(JSON.stringify(saved)).not.toContain("secret command");
    for (const id of ["provider:active", "provider:unknown", "provider:other"])
      expect((await f.invocations.get(f.spaceId, id)).consumptionReadyAt).toBeUndefined();
  });
  it("retries a lost confirmation after restart using the same identity without reexecution", async () => {
    const f = await fixture(), record = await f.prepare("provider:retry");
    f.fail(true);
    await f.consumption.complete(f.context);
    await f.consumption.flush();
    const pending = await f.invocations.get(f.spaceId, record.invocationId);
    expect(pending.consumptionReadyAt).toBeGreaterThan(0);
    expect(pending.consumedAt).toBeUndefined();
    await f.consumption.dispose();
    await f.invocations.update(pending, { consumptionRetryAt: 0 });
    f.fail(false);
    const restarted = f.service();
    await restarted.flush();
    expect(f.consumed).toHaveBeenCalledTimes(2);
    expect(f.consumed.mock.calls.map(call => call[0])).toEqual([record.adcInvocationId, record.adcInvocationId]);
    expect(f.transport.invoke).not.toHaveBeenCalled();
    expect((await f.invocations.get(f.spaceId, record.invocationId)).consumedAt).toBeGreaterThan(0);
  });
  for (const boundary of ["generation", "account", "old-server"]) {
    it(`keeps confirmation pending at the ${boundary} boundary`, async () => {
      const f = await fixture(), record = await f.prepare(`provider:${boundary}`);
      if (boundary === "generation") f.generation(2);
      if (boundary === "account") f.account("another");
      if (boundary === "old-server") f.confirmed(false);
      await f.consumption.complete(f.context);
      await f.consumption.flush();
      expect(f.consumed).toHaveBeenCalledTimes(boundary === "old-server" ? 1 : 0);
      const saved = await f.invocations.get(f.spaceId, record.invocationId);
      expect(saved.consumedAt).toBeUndefined();
      expect(saved.consumptionRetryAt).toBeGreaterThan(0);
    });
  }
  it("preserves durable consumption fields across a stale invocation update", async () => {
    const f = await fixture(), record = await f.prepare("provider:stale");
    await f.consumption.complete(f.context);
    await f.consumption.flush();
    const updated = await f.invocations.update(record, { receiptId: "receipt" });
    expect(updated.consumedAt).toBeGreaterThan(0);
    expect(updated.consumptionReadyAt).toBeGreaterThan(0);
  });
  it("consumes each model turn only after its complete assistant transcript is committed, while the Run is still running", async () => {
    const f = await fixture();
    const first = await f.prepare("model:one"), second = await f.prepare("model:two");
    for (const [record, turn] of [[first, 1], [second, 2]]) await f.invocations.update(record, {
      consumerKind: "model", consumerTurn: turn, consumerAttemptId: "attempt"
    });
    const runs = new PostgresRunStore(database.pool, { spaceId: f.spaceId });
    await runs.create({ id: f.context.runId, attemptId: "attempt", status: "running", updatedAt: Date.now() });
    await f.consumption.flush();
    expect(f.consumed).not.toHaveBeenCalled();
    await runs.appendTranscript({ schemaVersion: 1, id: "transcript", runId: f.context.runId,
      attemptId: "wrong-attempt", turn: 1, ordinal: 0, role: "assistant", content: "wrong", createdAt: Date.now() });
    await f.consumption.flush();
    expect(f.consumed).not.toHaveBeenCalled();
    await runs.appendTranscript({ schemaVersion: 1, id: "transcript", runId: f.context.runId,
      attemptId: "attempt", turn: 1, ordinal: 0, role: "assistant", content: "answer",
      reasoningContent: "reasoning", toolCalls: [{ id: "call", name: "read", arguments: { path: "a.txt" } }], createdAt: Date.now() });
    await f.consumption.flush();
    expect(f.consumed.mock.calls.map(call => call[0])).toEqual([first.adcInvocationId]);
    expect((await runs.get(f.context.runId)).status).toBe("running");
    expect((await f.invocations.get(f.spaceId, second.invocationId)).consumptionReadyAt).toBeUndefined();
  });
  it("recovers a model confirmation after a crash immediately following transcript commit, including shared destinations", async () => {
    const f = await fixture(), record = await f.prepare("model:shared");
    const destination = database.nextSpaceId();
    await f.invocations.update(record, { consumerKind: "model", consumerTurn: 1,
      consumerAttemptId: "attempt", consumerTranscriptSpaceId: destination });
    const runs = new PostgresRunStore(database.pool, { spaceId: destination });
    await runs.create({ id: f.context.runId, status: "running", updatedAt: Date.now() });
    await f.consumption.dispose();
    await runs.appendTranscript({ schemaVersion: 1, id: "transcript", runId: f.context.runId,
      attemptId: "attempt", turn: 1, ordinal: 0, role: "assistant", content: "shared answer", createdAt: Date.now() });
    expect((await f.invocations.get(f.spaceId, record.invocationId)).consumptionReadyAt).toBeUndefined();
    const restarted = f.service();
    await restarted.flush();
    expect((await f.invocations.get(f.spaceId, record.invocationId)).consumedAt).toBeGreaterThan(0);
    expect(f.transport.invoke).not.toHaveBeenCalled();
  });
  it("recovers tool consumption after the authoritative receipt commits but its confirmation marker is lost", async () => {
    const f = await fixture(), record = await f.prepare("provider:tool");
    const runs = new PostgresRunStore(database.pool, { spaceId: f.spaceId });
    await runs.create({ id: f.context.runId, status: "running", updatedAt: Date.now() });
    await runs.saveToolReceipt({ invocationId: f.context.invocationId, runId: f.context.runId,
      toolName: "Bash", requestHash: "request", result: { ok: true, content: "saved result" } });
    expect((await f.invocations.get(f.spaceId, record.invocationId)).consumptionReadyAt).toBeUndefined();
    await f.consumption.flush();
    expect((await f.invocations.get(f.spaceId, record.invocationId)).consumedAt).toBeGreaterThan(0);
    expect(f.transport.invoke).not.toHaveBeenCalled();
  });
  it("stores the authoritative tool receipt before acknowledging, then replays without fetching retired ADC output", async () => {
    const f = await fixture();
    const invocation = { ...f.context, invocationId: "tool:one", policy: { preset: "trusted-automation", allowedTools: ["Bash"] },
      toolCall: { id: "tool:one", name: "Bash", arguments: { command: "echo hi" } } };
    const record = await f.prepare(invocation.invocationId, "succeeded", invocation.invocationId);
    const receipts = new PostgresRunStore(database.pool, { spaceId: f.spaceId });
    await receipts.create({ id: invocation.runId, status: "running", updatedAt: Date.now() });
    const persisted = vi.fn(async call => {
      expect((await receipts.getToolReceipt(call.invocationId)).result.content).toBe("hi");
      await f.consumption.complete(call);
    });
    const broker = new RuntimeToolBroker({ receipts, onResultPersisted: persisted,
      localTools: { listTools: async () => [], invoke: () => { throw new Error("unexpected fallback"); } } });
    const provider = { step: vi.fn(async () => ({ pending: false, record,
      result: { ok: true, content: "hi" } })) };
    const controller = createAdcExecutionController({ provider, withBroker: (_call, op) => op(broker) });
    const signal = new CancellationController().signal;
    expect((await controller.handle({ invocation, signal })).result).toMatchObject({ ok: true, content: "hi" });
    await f.consumption.flush();
    expect(f.consumed).toHaveBeenCalledTimes(1);
    provider.step.mockRejectedValue(new Error("ADC body retired"));
    expect((await controller.handle({ invocation, signal })).result).toMatchObject({ ok: true, content: "hi" });
    expect(provider.step).toHaveBeenCalledTimes(1);
  });
  it("does not acknowledge when the tool receipt cannot be persisted", async () => {
    const f = await fixture(), record = await f.prepare("tool:failed");
    const invocation = { ...f.context, invocationId: record.invocationId,
      policy: { preset: "trusted-automation", allowedTools: ["Bash"] },
      toolCall: { id: record.invocationId, name: "Bash", arguments: { command: "echo hi" } } };
    const broker = new RuntimeToolBroker({ onResultPersisted: call => f.consumption.complete(call),
      receipts: { getToolReceipt: async () => null, saveToolReceipt: async () => { throw new Error("database unavailable"); } },
      localTools: { listTools: async () => [], invoke: async () => {} } });
    const controller = createAdcExecutionController({ provider: { step: async () => ({
      pending: false, record, result: { ok: true, content: "hi" } }) }, withBroker: (_call, op) => op(broker) });
    await expect(controller.handle({ invocation, signal: new CancellationController().signal })).rejects.toThrow("database unavailable");
    await f.consumption.flush();
    expect(f.consumed).not.toHaveBeenCalled();
  });
  it("persists direct tool consumers and replays their existing receipts after ADC retirement", async () => {
    const f = await fixture();
    const binding = { id: "erb_example", rootId: "root", rootPath: "/workspace",
      providerNodeId: "node", adcAccountId: "account", connectionGeneration: 1 };
    const invocation = { ...f.context, invocationId: "direct-tool",
      policy: { preset: "trusted-automation", allowedTools: ["Bash"], fileRoots: ["/workspace"] },
      toolCall: { id: "direct-tool", name: "Bash", arguments: { command: "echo hi" } } };
    f.connection.normalizeArgs = (_tool, args) => ({ args, argsHash: `sha256:${adcHash(args)}` });
    f.connection.discover = async () => ({ tools: [{ name: "shell.exec" }],
      devices: [{ nodeId: "node", tools: [{ name: "shell.exec" }] }] });
    f.connection.rememberTask = async () => {};
    f.transport.invoke.mockImplementation(async input => ({ status: "succeeded",
      invocationId: input.invocationId, output: { stdout: "hi", exitCode: 0 },
      receipt: { invocationId: input.invocationId, nodeId: "node", tool: "shell.exec",
        terminalStatus: "succeeded", argsHash: `sha256:${adcHash(input.args)}` } }));
    f.transport.task = vi.fn(() => { throw new Error("ADC result body retired"); });
    const router = { resolveTarget: async () => {}, store: { get: async () => binding } };
    const receipts = new PostgresRunStore(database.pool, { spaceId: f.spaceId });
    await receipts.create({ id: f.context.runId, status: "running", updatedAt: Date.now() });
    const broker = new RuntimeToolBroker({ receipts, onResultPersisted: call => f.consumption.complete(call),
      localTools: { listTools: async () => [], invoke: () => { throw new Error("unexpected fallback"); } } });
    const provider = new AdcToolProvider({ router, connection: f.connection, invocations: f.invocations,
      consumption: f.consumption, persistResult: (call, result) => broker.persistExternalResult(call, result),
      readResult: call => broker.readExternalResult(call) });
    const signal = new CancellationController().signal;
    const first = await provider.invoke(invocation, signal);
    expect(first.ok).toBe(true);
    expect((await receipts.getToolReceipt(invocation.invocationId)).result).toEqual(first);
    await f.consumption.flush();
    expect(f.consumed).toHaveBeenCalledTimes(1);
    expect(await provider.invoke(invocation, signal)).toEqual(first);
    expect(f.transport.invoke).toHaveBeenCalledTimes(1);
    expect(f.transport.task).not.toHaveBeenCalled();
  });
});
