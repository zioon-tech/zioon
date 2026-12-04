import { describe, it, expect, vi, afterEach } from "vitest";
import { setAccountSession } from "../packages/account-ui/src/client";
import { captureExecutionTarget, readExecutionSelection, selectExecutionResource, installExecutionSelector } from "../src/runtime/workbench-execution-selection.js";
import { previewInteractiveRuntimeRequest } from "../extensions/dev.langchain-chat/runtime-backend.js";

const resource = { id: `erb_${"a".repeat(32)}`, label: "workspace", provider: "adc",
  rootPath: "/workspace", state: "active" };
let handle;
afterEach(() => {
  handle?.dispose(); handle = null;
  localStorage.clear(); document.body.replaceChildren(); setAccountSession(null);
  vi.unstubAllGlobals(); delete window.zion;
});
function account(userId = "alice") {
  setAccountSession({ user: { id: userId }, space: { id: `space-${userId}` }, scopes: [] });
}
function mount(fetcher) {
  account();
  const state = new Map([["ui.editorTabs.activeSessionId", "session-one"]]), actions = new Map();
  window.zion = { state: { get: key => state.get(key), onDidChange: () => ({ dispose() {} }) },
    commands: { registerCommand: (id, action) => { actions.set(id, action); return { dispose() {} }; } },
    bottomStatusBar: { registerItem: vi.fn(() => ({ dispose() {} })) },
    editorHeaderMenu: { register: vi.fn() },
    events: { emit: vi.fn(), on: () => ({ dispose() {} }) } };
  vi.stubGlobal("fetch", fetcher);
  handle = installExecutionSelector(window.zion);
  return { state, actions, open: actions.get("chat.selectExecutionLocation") };
}
const ok = value => new Response(JSON.stringify(value), { status: 200 });
describe("conversation execution location", () => {
  it("persists an explicit selection per account and conversation without auto-selecting another device", () => {
    account();
    expect(captureExecutionTarget("session-one")).toBeNull();
    selectExecutionResource(resource, "session-one");
    expect(readExecutionSelection("session-one")).toEqual({ resourceBindingId: resource.id, label: "workspace" });
    expect(captureExecutionTarget("session-two")).toBeNull();
    account("bob");
    expect(captureExecutionTarget("session-one")).toBeNull();
    account();
    expect(captureExecutionTarget("session-one")).toEqual({ resourceBindingId: resource.id });
    selectExecutionResource(null, "session-one");
    expect(captureExecutionTarget("session-one")).toBeNull();
  });
  it("freezes the selected target before asynchronous model resolution, including preview", async () => {
    account(); selectExecutionResource(resource, "session-one");
    const fetchImpl = vi.fn(async (url, options) => {
      if (String(url).endsWith("/v1/models")) {
        selectExecutionResource({ ...resource, id: `erb_${"b".repeat(32)}` }, "session-one");
        return ok({ activeProfileId: "test", profiles: [{ id: "test", providerId: "test", providerType: "openai", model: "model" }] });
      }
      expect(JSON.parse(options.body).target).toEqual({ resourceBindingId: resource.id });
      return ok({ preview: { runId: "preview" } });
    });
    await previewInteractiveRuntimeRequest({ messages: [{ role: "user", content: "read workspace" }], tools: [],
      selectedModel: { providerId: "test", modelId: "model" }, selectedModelConfig: {},
      workbenchSessionId: "session-one", baseUrl: "http://runtime.test", fetchImpl });
  });
  it("forwards the old action to the terminal sidebar and mounts no duplicate controls", async () => {
    const fetcher = vi.fn();
    const { open } = mount(fetcher);
    window.zion.commands.executeCommand = vi.fn();
    await open();
    expect(window.zion.commands.executeCommand).toHaveBeenCalledWith("terminal.openManager");
    expect(window.zion.bottomStatusBar.registerItem).not.toHaveBeenCalled();
    expect(window.zion.editorHeaderMenu.register).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("lets a self-contained Studio package select through host commands with captured account and session", () => {
    const { actions, state } = mount(async () => ok({ enabled: true, resources: [resource] }));
    const selection = actions.get("chat.captureExecutionLocation")();
    actions.get("chat.applyExecutionLocation")({ selection, resource });
    expect(captureExecutionTarget("session-one")).toEqual({ resourceBindingId: resource.id });
    state.set("ui.editorTabs.activeSessionId", "session-two");
    expect(() => actions.get("chat.applyExecutionLocation")({ selection, resource })).toThrow("账户或对话已变化");
    state.set("ui.editorTabs.activeSessionId", "session-one"); account("bob");
    expect(() => actions.get("chat.applyExecutionLocation")({ selection, resource })).toThrow("账户或对话已变化");
    expect(captureExecutionTarget("session-one")).toBeNull();
  });
  it("leaves the target fixed until the user explicitly clears it", () => {
    const { actions, state } = mount(vi.fn());
    selectExecutionResource(resource, "session-one");
    state.set("adc.connectionIdentity", "different-account");
    expect(captureExecutionTarget("session-one")).toEqual({ resourceBindingId: resource.id });
    const selection = actions.get("chat.captureExecutionLocation")();
    actions.get("chat.applyExecutionLocation")({ selection, resource: null });
    expect(captureExecutionTarget("session-one")).toBeNull();
  });
});
