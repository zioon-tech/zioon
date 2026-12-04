import { describe, expect, it, vi } from "vitest";
import { createAdcWorkspaceService } from "../src/adc-workspace-service.mjs";

function fixture(reason) {
  const target = { resourceBindingId: "erb_directory", providerNodeId: "node_a", rootId: "root_a", connectionGeneration: 1 };
  const state = { generation: 1, workspaces: { consents: { wsc_pending: {
    target, mode: "read-only", terminal: false, expiresAt: Date.now() + 300000
  } }, sessions: {}, terminals: {} } };
  const workspace = vi.fn(async () => { throw Object.assign(new Error("ADC denied"), { error: { details: { reason } } }); });
  const service = createAdcWorkspaceService({ enabled: true, authorize: async () => {},
    router: { resolveTarget: async () => target }, store: { get: async () => ({ rootPath: "/workspace" }) },
    connection: { read: async () => state, workspace } });
  return { service, state, workspace, call: { principal: { kind: "account" } } };
}
describe("ADC human consent error propagation", () => {
  it.each(["pending", "denied", "expired", "identity_changed"])("retains the actionable %s reason across Runtime", async reason => {
    const code = `adc_workspace_consent_${reason}`, { service, call } = fixture(code);
    await expect(service.exchange(call, "wsc_pending")).rejects.toMatchObject({ code, statusCode: 403 });
  });
  it("rejects expired local consent without issuing a remote request", async () => {
    const { service, state, workspace, call } = fixture("unused");
    state.workspaces.consents.wsc_pending.expiresAt = Date.now() - 1;
    await expect(service.exchange(call, "wsc_pending")).rejects.toMatchObject({ code: "adc_workspace_consent_expired" });
    expect(workspace).not.toHaveBeenCalled();
  });
});

describe("ADC direct owner workspace", () => {
  it("lists an empty disconnected inventory without trying an authenticated device request", async () => {
    const discover = vi.fn(async () => { throw new Error("Connect ADC from the Zion sidebar."); });
    const service = createAdcWorkspaceService({ enabled: true, authorize: async () => {},
      store: { list: async () => [] }, connection: { read: async () => ({ generation: 1 }), discover } });
    expect(await service.inventory({ principal: { kind: "account" } }))
      .toEqual({ sessions: [], machines: [], nodes: [] });
    expect(discover).not.toHaveBeenCalled();
  });
  function directFixture() {
    const { service, state, workspace, call } = fixture("unused");
    const target = state.workspaces.consents.wsc_pending.target;
    workspace.mockResolvedValue({ session: { sessionId: "wss_direct", nodeId: target.providerNodeId,
      rootId: target.rootId, mode: "read-write", terminal: true, generation: "generation_direct",
      expiresAt: new Date(Date.now() + 3600000).toISOString() }, ticket: "not-durable" });
    const connection = { origin: "https://adc.example", read: async () => state, workspace,
      mutate: async (_call, operation) => operation({ read: async () => state, write: async next => Object.assign(state, next) }) };
    return { state, workspace, call, target, service: createAdcWorkspaceService({ enabled: true, authorize: async () => {},
      router: { resolveTarget: async () => target }, store: { get: async () => ({ rootPath: "/workspace", label: "My directory" }) },
      connection }) };
  }
  const input = { resourceBindingId: "erb_directory", mode: "read-write", terminal: true };
  it("opens an owner session directly and stores only metadata", async () => {
    const { service, workspace, call, state } = directFixture();
    const opened = await service.open(call, input);
    expect(workspace).toHaveBeenCalledWith(call, "open", {
      nodeId: "node_a", rootId: "root_a", mode: "read-write", terminal: true, ttlSeconds: 3600
    });
    expect(opened.metadata.rootPath).toBe("/workspace");
    expect(state.workspaces.sessions.wss_direct).toBeTruthy();
    expect(JSON.stringify(state)).not.toContain("not-durable");
  });
  it("requests reauthorization for an explicit legacy OAuth scope rejection", async () => {
    const { service, workspace, call, state } = directFixture();
    workspace.mockRejectedValue(Object.assign(new Error("Workspace requires a user-bound OAuth connection with adc:workspace."), {
      statusCode: 403, error: { code: "denied", message: "Workspace requires a user-bound OAuth connection with adc:workspace." }
    }));
    await expect(service.open(call, input)).rejects.toMatchObject({
      statusCode: 403, code: "adc_workspace_reauthorization_required"
    });
    expect(workspace).toHaveBeenCalledOnce();
    expect(state.workspaces.sessions).toEqual({});
  });
  it("preserves unrelated permission failures without calling them missing OAuth scope", async () => {
    const { service, workspace, call } = directFixture();
    const failure = Object.assign(new Error("Workspace permission or PTY capability is unavailable."), {
      statusCode: 403, error: { code: "denied", message: "Workspace permission or PTY capability is unavailable." }
    });
    workspace.mockRejectedValue(failure);
    await expect(service.open(call, input)).rejects.toBe(failure);
  });
  it("does not allow model principals to create human sessions", async () => {
    const { service, workspace } = directFixture();
    await expect(service.open({ principal: { kind: "agent" } }, input)).rejects.toMatchObject({ code: "adc_workspace_human_required" });
    expect(workspace).not.toHaveBeenCalled();
  });
  it("rejects a different device in the ADC response", async () => {
    const { service, workspace, call, state } = directFixture();
    const response = await workspace();
    response.session.nodeId = "foreign_node"; workspace.mockResolvedValue(response);
    await expect(service.open(call, input)).rejects.toMatchObject({ code: "adc_workspace_response_invalid" });
    expect(state.workspaces.sessions).toEqual({});
  });
  it("rejects connection changes during remote session creation", async () => {
    const { service, workspace, call, state } = directFixture();
    const response = await workspace();
    workspace.mockImplementation(async () => { state.generation++; return response; });
    await expect(service.open(call, input)).rejects.toMatchObject({ code: "adc_connection_generation_changed" });
    expect(state.workspaces.sessions).toEqual({});
  });
});
