import { describe, it, expect, vi } from "vitest";
import { canReadPersonalAdcDeviceSummary, createAdcWorkspaceService } from "../src/adc-workspace-service.mjs";
import { createTerminalManagementService } from "../src/terminal-management-service.mjs";
import { AdcToolProvider } from "../src/adc-tool-provider.mjs";
import { LOCAL_TOOLS_TOOL_DEFINITIONS } from "../../../packages/local-tools-client/src/index.mjs";
import { ADC_TOOL_MAP } from "../src/adc-tool-compatibility.mjs";
import { createAdcExecutionController } from "../src/adc-execution-controller.mjs";
import { LocalToolsTerminalInventoryContextProvider } from "../../../extensions/dev.terminal-manager/runtime.js";

const target = { provider: "adc", resourceBindingId: "erb_example", revision: 1,
  providerNodeId: "node_mac", rootId: "root_workspace", connectionGeneration: 1 };
const resource = { id: target.resourceBindingId, label: "workspace", provider: "adc",
  providerNodeId: "node_mac", rootId: "root_workspace", rootPath: "/workspace", platform: "darwin",
  state: "active", revision: 1, connectionGeneration: 1 };
const call = { principal: { kind: "user", version: 1, grantId: "grant_run", userId: "alice", spaceId: "personal" },
  target, policy: { preset: "read-only", allowedTools: ["terminalInventory", "read"] } };
function setup() {
  const router = { resolveTarget: vi.fn(async () => target) };
  const connection = { read: vi.fn(async () => ({ generation: 1 })),
    discover: vi.fn(async () => ({ devices: [{ nodeId: "node_mac", online: true, platform: "darwin",
      roots: [{ rootId: "root_workspace", path: "/workspace" }] }] })),
    workspace: vi.fn() };
  const store = { get: vi.fn(async () => resource), list: vi.fn(async () => [resource]) };
  const authorize = vi.fn();
  return { router, connection, store, authorize,
    service: createAdcWorkspaceService({ router, connection, store, authorize, enabled: true }) };
}
describe("ADC model workspace inventory", () => {
  it("lists the admitted workspace without a human terminal or legacy machine request", async () => {
    const fixture = setup(), legacy = vi.fn();
    const terminals = createTerminalManagementService({ fetchImpl: legacy });
    terminals.setAdcWorkspace(fixture.service);
    const inventory = await terminals.listInventory({ runContext: call });
    expect(inventory.machines).toEqual([expect.objectContaining({
      provider: "adc", name: "workspace", resourceBindingId: target.resourceBindingId, status: "online"
    })]);
    expect(inventory.sessions).toEqual([]);
    expect(fixture.router.resolveTarget).toHaveBeenCalledWith(call);
    expect(fixture.store.get).toHaveBeenCalledWith(call.principal, target.resourceBindingId);
    expect(fixture.store.list).not.toHaveBeenCalled();
    expect(fixture.authorize).not.toHaveBeenCalled();
    expect(fixture.connection.workspace).not.toHaveBeenCalled();
    expect(legacy).not.toHaveBeenCalled();
  });
  it("preserves the complete ADC target and grant policy through the actual terminal tool bridge", async () => {
    const fixture = setup(), terminals = createTerminalManagementService({ fetchImpl: vi.fn() });
    terminals.setAdcWorkspace(fixture.service);
    const provider = new LocalToolsTerminalInventoryContextProvider({ service: terminals });
    const result = JSON.parse((await provider.invokeInventoryTool({}, call)).content);
    expect(result.machines).toEqual([expect.objectContaining({ provider: "adc", name: "workspace", status: "online" })]);
    expect(fixture.router.resolveTarget.mock.calls[0][0]).toMatchObject({ target, policy: call.policy });
    const messages = await provider.contribute([], { request: call });
    expect(messages[0].content).toContain("No interactive terminal or session_id is required");
  });
  it("rejects revoked grants before returning inventory", async () => {
    const fixture = setup();
    fixture.router.resolveTarget.mockRejectedValue(new Error("grant revoked"));
    await expect(fixture.service.inventory(call)).rejects.toThrow("grant revoked");
    expect(fixture.connection.read).not.toHaveBeenCalled();
  });
  it("rechecks authority if revoked while discovering the device", async () => {
    const fixture = setup();
    fixture.router.resolveTarget.mockResolvedValueOnce(target).mockRejectedValueOnce(new Error("grant revoked"));
    await expect(fixture.service.inventory(call)).rejects.toThrow("grant revoked");
  });
  it("does not list resources for a model without a fixed ADC target", async () => {
    const fixture = setup();
    await expect(fixture.service.inventory({ ...call, target: undefined })).rejects.toThrow("adc_inventory_target_required");
    expect(fixture.store.list).not.toHaveBeenCalled();
  });
  it("keeps consent and tickets account-only", async () => {
    const fixture = setup();
    await expect(fixture.service.consent(call, { resourceBindingId: target.resourceBindingId, mode: "read-only", terminal: false }))
      .rejects.toThrow("adc_workspace_human_required");
    await expect(fixture.service.ticket(call, "workspace_session")).rejects.toThrow("adc_workspace_human_required");
    expect(fixture.connection.workspace).not.toHaveBeenCalled();
  });
  it("omits a root whose live grant no longer matches", async () => {
    const fixture = setup();
    fixture.connection.discover.mockResolvedValue({ devices: [{ nodeId: "node_mac", platform: "darwin",
      roots: [{ rootId: "root_workspace", path: "/other" }] }] });
    expect((await fixture.service.inventory(call)).machines).toEqual([]);
  });
  it("publishes only implemented ADC options and removes legacy session guidance", async () => {
    const provider = new AdcToolProvider({ connection: {
      discover: async () => ({ tools: Object.values(ADC_TOOL_MAP).map(name => ({ name })) })
    } });
    const tools = await provider.listTools({ policy: { allowedTools: Object.keys(ADC_TOOL_MAP) } });
    expect(tools).toHaveLength(7);
    for (const tool of tools) {
      expect(tool.inputSchema.properties).not.toHaveProperty("session_id");
      expect(tool.description).not.toContain("local-tools");
      expect(tool.description).not.toContain("session_id");
      expect(tool.description).toContain("No interactive terminal is required");
    }
    expect(tools.find(t => t.name === "grep").inputSchema.properties.glob.type).toBe("string");
    expect(tools.find(t => t.name === "grep").inputSchema.properties).not.toHaveProperty("multiline");
    expect(tools.find(t => t.name === "Bash").inputSchema.properties.cwd).toBeDefined();
    expect(LOCAL_TOOLS_TOOL_DEFINITIONS.find(t => t.name === "read").inputSchema.properties.session_id).toBeDefined();
  });
});
describe("ADC foreground tool completion", () => {
  it("waits for a queued read and persists one completed result", async () => {
    const result = { ok: true, content: "read from the device" }, task = vi.fn();
    const provider = {
      step: vi.fn().mockResolvedValueOnce({ pending: true, record: { status: "queued", adcInvocationId: "inv_one" } })
        .mockResolvedValueOnce({ pending: false, result }),
      connection: { withTransport: async (_call, operation) => operation({ task }, {}) }
    };
    const broker = { authorizeForReplay: vi.fn(), persistExternalResult: vi.fn(async (_invocation, value) => value) };
    const controller = createAdcExecutionController({ provider, withBroker: (_invocation, operation) => operation(broker) });
    const decision = await controller.handle({ invocation: { ...call, toolCall: { name: "read" } }, signal: {} });
    expect(decision).toEqual({ action: "replace-tool-result", result });
    expect(task).toHaveBeenCalledWith({ invocationId: "inv_one", waitMs: 1000 }, {});
    expect(broker.persistExternalResult).toHaveBeenCalledTimes(1);
  });
  it.each(["approval_required", "unknown_outcome"])("preserves %s for review without polling or approving", async status => {
    const task = vi.fn();
    const provider = {
      step: vi.fn(async () => ({ pending: true, reason: `adc_${status}`, record: { status, adcInvocationId: "inv_one" } })),
      connection: { withTransport: async (_call, operation) => operation({ task }, {}) }
    };
    const broker = { authorizeForReplay: vi.fn(), persistExternalResult: vi.fn() };
    const controller = createAdcExecutionController({ provider, withBroker: (_invocation, operation) => operation(broker) });
    expect((await controller.handle({ invocation: { ...call, toolCall: { name: "read" } }, signal: {} })).action).toBe("pause");
    expect(task).not.toHaveBeenCalled();
    expect(broker.persistExternalResult).not.toHaveBeenCalled();
  });
  it("retains durable waiting for a task that exceeds the foreground budget", async () => {
    const provider = { step: vi.fn(async () => ({ pending: true, reason: "adc_running",
      record: { status: "running", adcInvocationId: "inv_one" } })) };
    const controller = createAdcExecutionController({ provider, foregroundWaitMs: 0,
      withBroker: (_invocation, operation) => operation({ authorizeForReplay: vi.fn() }) });
    expect((await controller.handle({ invocation: { ...call, toolCall: { name: "read" } }, signal: {} })).reason).toBe("adc_running");
  });
});

describe("ADC device counts without a directory", () => {
  const request = { ...call, target: undefined };
  function fixture() {
    const connection = {
      read: vi.fn(async () => ({ connection: {}, generation: 1 })),
      discover: vi.fn(async () => ({ devices: [
        { nodeId: "node_one", online: true, roots: [{ path: "/private" }] },
        { nodeId: "node_one", online: true },
        { nodeId: "node_two", online: false }
      ] }))
    };
    const accounts = {
      validateGrant: vi.fn(async () => ({ principal: call.principal, scopes: ["runtime.read"] })),
      personalSpace: vi.fn(async () => ({ id: "personal", kind: "personal" }))
    };
    const service = createAdcWorkspaceService({ enabled: true, connection,
      canReadDeviceSummary: ctx => canReadPersonalAdcDeviceSummary(accounts, ctx) });
    const terminals = createTerminalManagementService({ nodeBroker: { registeredTargets: () => [] } });
    terminals.setAdcWorkspace(service);
    const tool = new LocalToolsTerminalInventoryContextProvider({ service: terminals });
    const invoke = async (ctx = request, filter = {}) => JSON.parse((await tool.invokeInventoryTool(filter, ctx)).content);
    return { connection, accounts, invoke };
  }
  it("returns only deduplicated counts and does not expose paths, IDs or a routable target", async () => {
    const { invoke, connection } = fixture();
    const result = await invoke();
    expect(result.adcDevices).toEqual({ status: "connected", total: 2, online: 1 });
    expect(result.machines).toEqual([]);
    expect(result.nodes).toEqual([]);
    expect(JSON.stringify(result)).not.toMatch(/node_one|node_two|\/private/);
    expect(connection.discover).toHaveBeenCalledOnce();
  });
  it("does not read personal connections for shared, delegated or filtered requests", async () => {
    const { invoke, connection, accounts } = fixture();
    expect((await invoke({ ...request, principal: { ...request.principal, contentScope: { documentId: "shared" } } })).adcDevices).toBeUndefined();
    expect((await invoke({ ...request, principal: { ...request.principal, kind: "service" } })).adcDevices).toBeUndefined();
    expect((await invoke(request, { status: "connected" })).adcDevices).toBeUndefined();
    accounts.personalSpace.mockResolvedValue({ kind: "personal", id: "another-space" });
    expect((await invoke()).adcDevices).toBeUndefined();
    expect(connection.read).not.toHaveBeenCalled();
  });
  it("distinguishes connection failure from zero devices and refuses changed connections", async () => {
    const { invoke, connection } = fixture();
    connection.read.mockResolvedValueOnce({ generation: 1 });
    expect((await invoke()).adcDevices).toEqual({ status: "not_connected" });
    connection.discover.mockRejectedValueOnce(new Error("network error"));
    expect((await invoke()).adcDevices).toEqual({ status: "unavailable" });
    connection.read.mockResolvedValueOnce({ generation: 1, connection: {} }).mockResolvedValueOnce({ generation: 2, connection: {} });
    expect((await invoke()).adcDevices).toEqual({ status: "unavailable" });
  });
});
