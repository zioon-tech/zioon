import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import pg from "pg";
import { createPostgresTestDatabase } from "./helpers/postgres-test-database.mjs";
import { ExecutionResourceStore } from "../src/execution-resource-store.mjs";
import { ExecutionResourceRouter } from "../src/execution-resource-router.mjs";
import { AdcExtensionHostAdapter } from "../src/adc-extension-host-adapter.mjs";
import { ExtensionExecutionService } from "../src/marketplace/execution-service.mjs";
import { ExtensionHostBridge } from "../src/marketplace/host-bridge.mjs";
import { AccountExtensionModelEngine } from "../src/marketplace/model-engine.mjs";
import { createAdcResourceMonitor } from "../src/adc-resource-monitor.mjs";
import { AdcInvocationStore, adcHash } from "../src/adc-invocation-store.mjs";
import { AdcToolProvider } from "../src/adc-tool-provider.mjs";
import { createAdcExecutionController } from "../src/adc-execution-controller.mjs";
import { RuntimeToolBroker } from "../src/runtime-tool-broker.mjs";
import { PostgresRunStore } from "../src/postgres-run-store.mjs";
import { PostgresWorkbenchStateStore } from "../src/postgres-workbench-state-store.mjs";
import { createAgentExecutor, normalizeCapabilityPolicy, CancellationController } from "../../../packages/runtime/dist/index.js";
import { normalizeExecutionTarget } from "../../../packages/runtime-client/src/execution-resources.mjs";
import { LOCAL_TOOLS_TOOL_DEFINITIONS } from "../../../packages/local-tools-client/src/index.mjs";
import { NodeBroker } from "../src/node-broker.mjs";
import { PostgresNodeStateStore } from "../src/postgres-node-state-store.mjs";
import { terminalReference } from "../../../packages/node-protocol/src/resource-references.mjs";

const suite = process.env.ZION_TEST_POSTGRES_URL ? describe : describe.skip;
suite("ADC resource and Run durability on PostgreSQL", () => {
  let database;
  beforeAll(async () => { database = await createPostgresTestDatabase("adc_resources"); }, 30_000);
  afterAll(async () => { await database?.close(); });
  const principal = (spaceId, userId = "alice") => ({ version: 1, kind: "user", spaceId, userId, grantId: "grant_run" });
  const bindingInput = { provider: "adc", providerNodeId: "node_example", rootId: "root_workspace",
    rootPath: "/workspace", platform: "linux", adcAccountId: "acct_example", connectionGeneration: 1 };

  it("isolates same-path bindings and atomically rejects stale revisions", async () => {
    const store = new ExecutionResourceStore(database.pool), space = database.nextSpaceId();
    const alice = principal(space), bob = principal(space, "bob");
    const binding = await store.create(alice, bindingInput);
    expect(await store.get(bob, binding.id)).toBeNull();
    const outcomes = await Promise.allSettled([0, 1].map(() => store.update(alice, binding.id, 1, { state: "draining" })));
    expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect((await store.get(alice, binding.id)).revision).toBe(2);
    expect(normalizeExecutionTarget({ resourceBindingId: binding.id })).toEqual({ resourceBindingId: binding.id });
    expect(() => normalizeExecutionTarget({ resourceBindingId: binding.id, nodeId: "forged" })).toThrow("one registered");
    expect(() => normalizeExecutionTarget({ ...binding, provider: "adc" })).toThrow();
  });
  it("reuses a directory mapping across concurrent registration and separates connection generations with a tiny pool", async () => {
    const tiny = new pg.Pool({ connectionString: database.connectionString, max: 1, options: `-c search_path=${database.schema}` });
    try {
      const store = new ExecutionResourceStore(tiny), actor = principal(database.nextSpaceId());
      const registered = await Promise.all([store.register(actor, bindingInput), store.register(actor, bindingInput)]);
      expect(registered[0].id).toBe(registered[1].id);
      const changed = await store.register(actor, { ...bindingInput, connectionGeneration: 2 });
      expect(changed.id).not.toBe(registered[0].id);
    } finally { await tiny.end(); }
  });

  it("refreshes only new admissions after verifying the same writable ADC resource", async () => {
    const store = new ExecutionResourceStore(database.pool), actor = principal(database.nextSpaceId());
    const binding = await store.create(actor, bindingInput);
    let generation = 1, accountId = binding.adcAccountId, writable = true, path = binding.rootPath;
    let discovered = 0, duringDiscovery = async () => {};
    const connection = { read: async () => ({ generation }), withTransport: async (_call, op) => op({
      status: async () => ({ accountId }),
      discover: async () => {
        discovered++; await duringDiscovery();
        return { devices: [{ nodeId: binding.providerNodeId, platform: binding.platform,
          roots: [{ rootId: binding.rootId, path, writable }] }] };
      }
    }) };
    const router = new ExecutionResourceRouter({ store, connection, delegated: {}, enabled: true });
    const request = { principal: actor, target: { resourceBindingId: binding.id } };
    const old = (await router.resolveBinding(request, { admission: true })).target;
    generation = 6;
    for (const [call, options] of [
      [request, { admission: true }],
      [{ ...request, target: old }, { admission: true, reconnect: true }],
      [{ ...request, principal: { ...actor, kind: "service" } }, { admission: true, reconnect: true }],
      [{ ...request, target: { ...request.target, serviceDelegationId: "delegation" } }, { admission: true, reconnect: true }]
    ]) await expect(router.resolveBinding(call, options)).rejects.toThrow("adc_connection_generation_changed");
    expect(discovered).toBe(0);
    accountId = "other";
    await expect(router.resolveBinding(request, { admission: true, reconnect: true })).rejects.toThrow("adc_account_changed");
    accountId = binding.adcAccountId; writable = false;
    await expect(router.resolveBinding(request, { admission: true, reconnect: true })).rejects.toThrow("adc_resource_grant_changed");
    writable = true; path = "/another";
    await expect(router.resolveBinding(request, { admission: true, reconnect: true })).rejects.toThrow("adc_resource_grant_changed");
    path = binding.rootPath;
    duringDiscovery = async () => { generation = 7; };
    await expect(router.resolveBinding(request, { admission: true, reconnect: true })).rejects.toThrow("adc_connection_generation_changed");
    expect((await store.get(actor, binding.id)).connectionGeneration).toBe(1);
    generation = 6; duringDiscovery = async () => {};
    const results = await Promise.all([0, 1].map(() => router.resolveBinding(request, { admission: true, reconnect: true })));
    expect(results[0].target).toEqual(results[1].target);
    expect(results[0].target).toMatchObject({ resourceBindingId: binding.id, connectionGeneration: 6, revision: 2 });
    await expect(router.resolveBinding({ ...request, target: old })).rejects.toThrow("resource_binding_changed");
    const beforeDisable = await store.get(actor, binding.id);
    await store.update(actor, binding.id, beforeDisable.revision, { state: "disabled" });
    await store.update(actor, binding.id, beforeDisable.revision + 1, { state: "active" });
    await expect(store.reconnect(actor, beforeDisable, 7)).rejects.toThrow("resource_revision_conflict");
  });

  it("does not refresh a binding disabled while checking the replacement connection", async () => {
    const store = new ExecutionResourceStore(database.pool), actor = principal(database.nextSpaceId());
    const binding = await store.create(actor, bindingInput);
    const connection = { read: async () => ({ generation: 6 }), withTransport: async (_call, op) => op({
      status: async () => ({ accountId: binding.adcAccountId }),
      discover: async () => {
        await store.update(actor, binding.id, binding.revision, { state: "disabled" });
        return { devices: [{ nodeId: binding.providerNodeId, platform: binding.platform,
          roots: [{ rootId: binding.rootId, path: binding.rootPath, writable: true }] }] };
      }
    }) };
    const router = new ExecutionResourceRouter({ store, connection, delegated: {}, enabled: true });
    await expect(router.resolveBinding({ principal: actor, target: { resourceBindingId: binding.id } },
      { admission: true, reconnect: true })).rejects.toThrow("resource_revision_conflict");
    expect(await store.get(actor, binding.id)).toMatchObject({ state: "disabled", connectionGeneration: 1 });
  });

  it("pins model resources across guards and resumes while a new Run refreshes the connection", async () => {
    const store = new ExecutionResourceStore(database.pool), actor = principal(database.nextSpaceId());
    const binding = await store.create(actor, bindingInput);
    let generation = 1;
    const connection = { read: async () => ({ generation }), withTransport: async (_call, op) => op({
      status: async () => ({ accountId: binding.adcAccountId }),
      discover: async () => ({ devices: [{ nodeId: binding.providerNodeId, platform: binding.platform,
        roots: [{ rootId: binding.rootId, path: binding.rootPath, writable: true }] }] })
    }) };
    const router = new ExecutionResourceRouter({ store, connection, delegated: {}, enabled: true });
    const adapter = new AdcExtensionHostAdapter({ router, connection });
    const install = { config: { nodeId: `adc:${binding.id}`, workspaceRoot: "/workspace" } };
    const artifact = { digest: "digest" };
    const marketplace = {
      executionFor: async () => ({ install, artifact, configDigest: "config" }),
      assertExecution: async () => ({ install, artifactDigest: "digest", configDigest: "config" })
    };
    const execution = new ExtensionExecutionService({ marketplace, allowNode: () => { throw new Error("unexpected fallback"); },
      hostBridge: new ExtensionHostBridge({ authorizeModelHost: (...args) => adapter.authorizeModelHost(...args) }) });
    const selected = { id: "extension.fixture", providerId: "provider", model: "model", capabilities: {}, limits: {},
      extension: { listingId: "listing", providerId: "handler", epoch: "epoch", model: { id: "model" } } };
    let run;
    const engine = new AccountExtensionModelEngine({ engine: { id: "fixture" }, runs: { get: async () => run },
      execution, catalog: { list: async () => [selected] } });
    const request = { principal: actor, model: { profileId: selected.id, providerId: selected.providerId, modelId: selected.model },
      policy: { preset: "read-only", allowedTools: [], fileRoots: ["/workspace"] } };
    const first = await engine.prepare(request, { resumed: false });
    expect(first.metadata.extensionModelPlan.resourceTarget).toMatchObject({ connectionGeneration: 1, revision: 1 });
    generation = 6;
    const old = { ...request, metadata: first.metadata };
    await expect(engine.prepare(old, { resumed: true })).rejects.toThrow("adc_connection_generation_changed");
    await expect(engine.prepare(request, { resumed: false, preview: true })).rejects.toThrow("adc_connection_generation_changed");
    expect((await store.get(actor, binding.id)).connectionGeneration).toBe(1);
    const next = await engine.prepare(request, { resumed: false });
    expect(next.metadata.extensionModelPlan.resourceTarget).toMatchObject({ connectionGeneration: 6, revision: 2 });
    await expect(engine.prepare(old, { resumed: true })).rejects.toThrow("resource_binding_changed");
    expect(await engine.prepare({ ...request, metadata: next.metadata }, { resumed: true })).toEqual(next);
    run = old;
    const iterator = engine.streamTurn({ ...request, runId: "old", signal: new CancellationController().signal });
    await expect(iterator.next()).rejects.toThrow("resource_binding_changed");
    const currentTarget = next.metadata.extensionModelPlan.resourceTarget;
    await store.update(actor, binding.id, 2, { state: "draining" });
    expect(await execution.authorizeHost(request, install, { modelOnly: true, target: currentTarget })).toEqual(currentTarget);
    await expect(engine.prepare(request, { resumed: false })).rejects.toThrow("resource_draining");
  });

  it("serializes a private connection across independent Runtime store objects", async () => {
    const space = database.nextSpaceId();
    const a = await new PostgresWorkbenchStateStore(database.pool, { spaceId: space }).initialize();
    const b = await new PostgresWorkbenchStateStore(database.pool, { spaceId: space }).initialize();
    const key = "runtime.plugin.adc.private.connection";
    await a.writeKV(key, { refreshGeneration: 0 });
    let exchanges = 0;
    await Promise.all([a, b].map((store) => store.withKVLock(key, async (locked) => {
      const state = (await locked.readKV(key)).value;
      if (state.refreshGeneration === 0) {
        exchanges++;
        await new Promise((resolve) => setTimeout(resolve, 30));
        await locked.writeKV(key, { refreshGeneration: 1 });
      }
    })));
    expect(exchanges).toBe(1);
    expect((await b.readKV(key)).value).toEqual({ refreshGeneration: 1 });
    const tiny = new pg.Pool({ connectionString: database.connectionString, max: 1, options: `-c search_path=${database.schema}` });
    try {
      const one = new PostgresWorkbenchStateStore(tiny, { spaceId: space });
      await one.withKVLock(key, async (locked) => {
        await locked.writeKV(key, { refreshGeneration: 2 });
        expect((await locked.readKV(key)).value.refreshGeneration).toBe(2);
      });
    } finally { await tiny.end(); }
  });

  it("uses ADC grants immediately despite historical rollout and preserves resource lifecycle", async () => {
    const space = database.nextSpaceId(), actor = principal(space);
    const resources = new ExecutionResourceStore(database.pool);
    const binding = await resources.create(actor, bindingInput);
    let granted = true;
    const connection = { read: async () => ({ generation: 1 }), withTransport: async (_call, op) => op({
      status: async () => ({ accountId: bindingInput.adcAccountId }),
      discover: async () => ({ devices: [{ nodeId: bindingInput.providerNodeId, platform: "linux",
        roots: granted ? [{ rootId: bindingInput.rootId, path: bindingInput.rootPath }] : [] }] })
    }) };
    const router = new ExecutionResourceRouter({ store: resources, connection, delegated: {}, enabled: true });
    const reference = { principal: actor, target: { resourceBindingId: binding.id } };
    const target = (await router.admit(reference)).target;
    expect(await router.resolveTarget(reference, { admission: true, capability: "workspace" })).toEqual(target);
    // Existing previews may retain off rows. They are no longer authorization.
    await database.pool.query(`INSERT INTO runtime_adc_rollout (space_id,user_id,resource_id,revision,stage,updated_at)
      VALUES ($1,$2,'*',1,'off',$4),($1,$2,$3,1,'off',$4)`, [space, actor.userId, binding.id, Date.now()]);
    const restarted = new ExecutionResourceRouter({ store: resources, connection, delegated: {}, enabled: true });
    expect((await restarted.admit(reference)).target).toEqual(target);
    expect(await restarted.resolveTarget(reference, { admission: true, capability: "workspace" })).toEqual(target);
    await expect(router.admit({ ...reference, principal: principal(space, "bob") })).rejects.toThrow("resource_unavailable");
    granted = false;
    await expect(router.admit(reference)).rejects.toThrow("adc_resource_grant_changed");
    granted = true;
    expect(await router.resolveTarget({ principal: actor, target })).toEqual(target);
    const drained = await resources.update(actor, binding.id, 1, { state: "draining" });
    expect(drained.revision).toBe(2);
    expect(await router.resolveTarget({ principal: actor, target })).toEqual(target);
    await expect(router.admit({ principal: actor, target })).rejects.toThrow("resource_draining");
    const inspection = await createAdcResourceMonitor({ pool: database.pool, connection })({ principal: actor }, drained);
    expect(inspection.retirementReady).toBe(false);
    expect(inspection.blockers).toContain("legacy_mapping_or_observation_unverified");
    await resources.update(actor, binding.id, 2, { state: "disabled" });
    await expect(router.resolveTarget({ principal: actor, target })).rejects.toThrow("resource_unavailable");
    await resources.update(actor, binding.id, 3, { state: "active" });
    await expect(router.resolveTarget({ principal: actor, target })).rejects.toThrow("resource_binding_changed");
  });

  it("recovers a lost submission response, preserving shared origin receipts and one transcript result", async () => {
    const ownerSpace = database.nextSpaceId(), callerSpace = database.nextSpaceId();
    const caller = { ...principal(callerSpace), contentScope: { originSpaceId: ownerSpace, documentId: "session_shared" } };
    const resources = new ExecutionResourceStore(database.pool);
    const binding = await resources.create(caller, bindingInput);
    const invocations = new AdcInvocationStore(database.pool);
    const originRuns = new PostgresRunStore(database.pool, { spaceId: ownerSpace });
    const callerRuns = new PostgresRunStore(database.pool, { spaceId: callerSpace });
    const discovery = { tools: [{ name: "file.write" }], devices: [{ nodeId: "node_example", platform: "linux", online: true,
      roots: [{ rootId: "root_workspace", path: "/workspace" }], capability: { tools: [{ name: "file.write", version: "0.2.0" }] } }] };
    let submitted = 0, result, revoked = false;
    const connection = {
      read: async () => ({ generation: 1 }),
      normalizeArgs: (_tool, args) => ({ args, argsHash: `sha256:${adcHash(args)}` }),
      discover: async () => discovery, rememberTask: async () => {},
      withTransport: async (_call, operation) => operation({
        status: async () => ({ accountId: "acct_example" }), discover: async () => discovery,
        async invoke(input) {
          submitted++;
          const completedAt = new Date().toISOString();
          result = { invocationId: input.invocationId, status: "succeeded", output: { bytesWritten: 5 },
            receipt: { invocationId: input.invocationId, receiptId: "rcpt_example", nodeId: input.nodeId,
              tool: input.tool, terminalStatus: "succeeded", argsHash: `sha256:${adcHash(input.args)}`,
              idempotencyKeyHash: `sha256:${createHash("sha256").update(JSON.stringify(input.idempotencyKey)).digest("hex")}`,
              completedAt } };
          throw new Error("response lost after server accepted the operation");
        },
        task: async () => result
      }, new AbortController().signal)
    };
    const fallback = { listTools: async () => [], supportedToolNames: ["write"],
      getToolDefinitions: () => LOCAL_TOOLS_TOOL_DEFINITIONS, invoke: () => { throw new Error("must not fall back"); } };
    const router = new ExecutionResourceRouter({ store: resources, connection, delegated: fallback, enabled: true,
      authorize: () => { if (revoked) throw new Error("device authorization revoked"); } });
    const provider = new AdcToolProvider({ router, connection, invocations }); router.adcTools = provider;
    const target = await router.resolveTarget({ principal: caller, target: { resourceBindingId: binding.id } }, { admission: true });
    const broker = new RuntimeToolBroker({ localTools: router, receipts: originRuns,
      authorizeInvocation: async (invocation) => { await router.resolveTarget(invocation); return invocation; } });
    const controller = createAdcExecutionController({ provider, withBroker: (_invocation, operation) => operation(broker) });
    const engine = { id: "adc-test", async *streamTurn(request) {
      if (request.turn === 1) yield { type: "tool.call", call: { id: "write-a", name: "write", arguments: { path: "/workspace/a.txt", content: "hello" } } };
      else yield { type: "message.delta", delta: "done" };
    } };
    const policy = normalizeCapabilityPolicy({ preset: "workspace-write", allowedTools: ["write"], fileRoots: ["/workspace"] });
    const options = { engine, tools: broker, runs: originRuns, controllers: [controller] };
    const first = createAgentExecutor(options).execute({ prompt: "write", principal: caller, target, policy });
    const waiting = await first.completion;
    expect(waiting.status).toBe("waiting");
    const requested = (await originRuns.getEvents(first.runId)).find(e => e.type === "tool.requested");
    expect(requested.data.executionContext).toEqual({ provider: "adc",
      sourceId: `adc-binding:${binding.id}`, target });
    const id = `${first.runId}:turn:1:tool:0`;
    expect(await originRuns.getToolReceipt(id)).toBeNull();
    expect((await invocations.get(ownerSpace, id)).status).toBe("unconfirmed");
    await resources.update(caller, binding.id, binding.revision, { state: "draining" });
    const claims = await Promise.allSettled([0, 1].map(() => createAgentExecutor(options).resume(first.runId, { waitId: waiting.waiting.id })));
    expect(claims.filter((item) => item.status === "fulfilled")).toHaveLength(1);
    const winner = claims.find((item) => item.status === "fulfilled").value;
    expect((await winner.completion).status).toBe("completed");
    expect(submitted).toBe(1);
    expect(await callerRuns.getToolReceipt(id)).toBeNull();
    const fileReference = { provider: "adc", resourceBindingId: binding.id, providerNodeId: bindingInput.providerNodeId,
      rootId: bindingInput.rootId, rootPath: bindingInput.rootPath, relativePath: "a.txt" };
    expect((await originRuns.getToolReceipt(id)).result).toMatchObject({ ok: true, fileReference });
    const completed = (await originRuns.getEvents(first.runId)).filter(event => event.type === "tool.completed");
    expect(completed).toHaveLength(1);
    expect(completed[0].data).toMatchObject({ ok: true, callId: "write-a", fileReference });
    expect((await originRuns.getTranscript(first.runId)).filter((row) => row.role === "tool")).toHaveLength(1);
    revoked = true;
    await expect(broker.authorizeForReplay({ invocationId: id, runId: first.runId, principal: caller, target, policy,
      toolCall: { id: "write-a", name: "write", arguments: { path: "/workspace/a.txt", content: "hello" } } })).rejects.toThrow("revoked");
  });

  it("records the actual legacy Mac write destination and publishes the verified ADC file reference with no ADC Run target", async () => {
    const spaceId = database.nextSpaceId(), actor = principal(spaceId);
    const rootPath = "/Users/alice", path = `${rootPath}/Downloads/report.md`;
    const nodeId = "node:mac", instanceId = "instance:one", resourceId = "workspace:notes";
    const resources = new ExecutionResourceStore(database.pool);
    const binding = await resources.create(actor, { ...bindingInput, rootPath, platform: "darwin",
      legacyTerminalIdentities: [JSON.stringify([nodeId, instanceId, resourceId])] });
    const nodeState = new PostgresNodeStateStore(database.pool, { spaceId });
    const device = await new NodeBroker({ stateStore: nodeState }).initialize();
    try {
      await device.registerNode({ protocolVersion: 1, nodeId, instanceId, platform: "darwin",
        capabilities: [{ name: "write", risk: "write" }], resources: [{ resourceId, kind: "workspace" }] });
      const router = new ExecutionResourceRouter({ store: resources, delegated: device, enabled: true });
      const runs = new PostgresRunStore(database.pool, { spaceId });
      const tools = new RuntimeToolBroker({ localTools: router, receipts: runs });
      const policy = normalizeCapabilityPolicy({ preset: "workspace-write", allowedTools: ["write"], fileRoots: [rootPath],
        allowedTerminalSessionIds: ["terminal:one"] });
      const engine = { id: "legacy-file-test", async *streamTurn(request) {
        if (request.turn === 1) yield { type: "tool.call", call: { id: "write-legacy", name: "write", arguments: {
          path, content: "# Example", session_id: terminalReference({ nodeId, instanceId, resourceId, sessionId: "terminal:one" })
        } } };
        else yield { type: "message.delta", delta: "done" };
      } };
      const run = createAgentExecutor({ engine, tools, runs }).execute({ prompt: "Write a report", principal: actor, policy });
      const command = await device.nextCommand(nodeId, instanceId, 4000);
      expect(command).toMatchObject({ resourceId, invocation: { toolCall: { arguments: { path } } } });
      await device.completeInvocation(nodeId, instanceId, command.invocationId, { ok: true, content: '{"size":9}',
        legacyFileLocation: { nodeId: "node:forged", instanceId, resourceId, path } });
      expect((await run.completion).status).toBe("completed");
      expect((await nodeState.getReceipt(command.invocationId)).result.legacyFileLocation).toEqual({ nodeId, instanceId, resourceId, path });
      const completed = (await runs.getEvents(run.runId)).find(event => event.type === "tool.completed");
      expect(completed.data).toMatchObject({ ok: true, callId: "write-legacy", fileReference: {
        provider: "adc", resourceBindingId: binding.id, providerNodeId: binding.providerNodeId,
        rootId: binding.rootId, rootPath, relativePath: "Downloads/report.md"
      } });
      const other = await resources.create(actor, { ...bindingInput, rootPath, platform: "darwin",
        providerNodeId: "node_other", legacyTerminalIdentities: binding.legacyTerminalIdentities });
      expect(other.id).not.toBe(binding.id);
      const replay = await router.invoke(command.invocation, new CancellationController().signal);
      expect(replay.legacyFileLocation).toEqual({ nodeId, instanceId, resourceId, path });
      expect(replay.fileReference).toBeUndefined();
    } finally { await device.close(); }
  });
});
