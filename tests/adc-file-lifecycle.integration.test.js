import { afterEach, expect, it, vi } from "vitest";
import { bindWorkbenchCore, inspectorRuntime } from "../src/ui/workbench/runtime";
import { filePreviews } from "../extensions/dev.tools/file-preview.js";
import { registerFilesPanel, getProvider, openFileInInspector } from "../extensions/dev.tools/files-panel.js";

const mock = vi.hoisted(() => {
  const release = vi.fn(), data = new TextEncoder().encode("original");
  const connection = {
    feature: { maxFileChunkBytes: 1024 }, onClose: vi.fn(),
    stat: vi.fn(async () => ({ size: data.length, version: "v1", writable: true })),
    readChunk: vi.fn(async () => ({ bytes: data.length, data, version: "v1" }))
  };
  const browser = { assert: vi.fn(), retain: vi.fn(() => release),
    ticket: vi.fn(async () => ({ connection })), api: vi.fn(async () => ({ sessions: [] })) };
  return { release, browser };
});
vi.mock("../src/runtime/workbench-adc-workspace.mjs", () => ({
  workbenchAdcWorkspace: () => mock.browser, openAdcWorkspace: vi.fn()
}));
let registration;
afterEach(() => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  inspectorRuntime.getItems().forEach(item => inspectorRuntime.close(item.id));
  filePreviews.clear();
  registration?.dispose(); registration = null;
  delete window.zion; vi.restoreAllMocks(); vi.clearAllMocks();
});

it("retains the shared file authority until inspector close and preserves drafts on invalidation", async () => {
  const values = new Map(), states = new Map(), events = new Map();
  const subscribe = (map, name, handler) => {
    if (!map.has(name)) map.set(name, new Set());
    map.get(name).add(handler); return { dispose: () => map.get(name).delete(handler) };
  };
  window.zion = {
    state: { get: key => values.get(key), onDidChange: (key, fn) => subscribe(states, key, fn),
      set(key, value) { values.set(key, value); states.get(key)?.forEach(fn => fn(value)); } },
    events: { on: (key, fn) => subscribe(events, key, fn), emit: (key, value) => events.get(key)?.forEach(fn => fn(value)) },
    commands: { registerCommand: () => ({ dispose() {} }) },
    auxiliaryBar: { registerView: () => ({ dispose() {} }) },
    inspector: inspectorRuntime
  };
  bindWorkbenchCore(window.zion);
  registration = registerFilesPanel();
  await vi.waitFor(() => expect(mock.browser.api).toHaveBeenCalled());
  await Promise.resolve();
  const metadata = { id: "wss_a", rootPath: "/project", resourceBindingId: "erb_a", generation: "gen_a", mode: "read-write" };
  window.zion.state.set("adc.workspaces", [metadata]);
  const node = { provider: "adc", sourceId: "adc:wss_a", workspaceSessionId: "wss_a", name: "first.txt", path: "/project/first.txt" };
  const first = await openFileInInspector(node);
  const second = await openFileInInspector({ ...node, name: "second.txt", path: "/project/second.txt" });
  const provider = getProvider("adc:wss_a");
  expect(getProvider("adc:wss_a")).toBe(provider);
  inspectorRuntime.getItems().find(item => item.id === first).onChange("draft");
  filePreviews.get(first).saving = true;
  inspectorRuntime.close(second);
  expect(mock.release).not.toHaveBeenCalled();
  window.zion.state.set("adc.workspaces", []);
  expect(mock.release).toHaveBeenCalledOnce();
  expect(filePreviews.get(first)).toMatchObject({
    dirty: true, saving: false, connectionClosed: true, file: { content: "draft", version: "v1", writable: false }
  });
  expect(inspectorRuntime.getItems()[0]).toMatchObject({ editable: false, file: { content: "draft" } });
  expect(() => getProvider("adc:wss_a")).toThrow("已失效");
});
