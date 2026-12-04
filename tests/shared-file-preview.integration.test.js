import { afterEach, expect, it, vi } from "vitest";
import { bindWorkbenchCore, getInspectorTextSessionId, inspectorRuntime } from "../src/ui/workbench/runtime";
import { initWorkbench } from "../src/ui/workbench/workbench";
import { workbenchStorage } from "../src/runtime/workbench-space";
import { filePreviews } from "../extensions/dev.tools/file-preview.js";
import { getProvider, openFileInInspector, openPathInInspector, registerFilesPanel } from "../extensions/dev.tools/files-panel.js";
import { registerContextPanel } from "../extensions/dev.tools/context-panel.js";
import { ToolCallCardWidget, ToolInlineWidget } from "../extensions/dev.tools/tool-calls.js";
import { workbenchAdcConnection } from "../src/runtime/workbench-adc-connection.mjs";
import * as Y from "yjs";
import { projectRunEventsToYDocument } from "../extensions/dev.session-manager/session-document-projector.js";
import { legacyTerminalIdentity } from "../src/chat/tool-execution-context.mjs";

const fixture = vi.hoisted(() => ({ browser: null, openWorkspace: vi.fn() }));
vi.mock("../src/runtime/workbench-adc-workspace.mjs", () => ({
  workbenchAdcWorkspace: () => fixture.browser,
  openAdcWorkspace: (...args) => fixture.openWorkspace(...args)
}));
const cleanups = [];
afterEach(() => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  filePreviews.forEach(record => { record.saving = false; });
  inspectorRuntime.getItems().forEach(item => inspectorRuntime.close(item.id));
  cleanups.splice(0).reverse().forEach(fn => fn());
  filePreviews.clear(); document.body.replaceChildren(); localStorage.clear();
  vi.restoreAllMocks(); vi.clearAllMocks(); delete window.zion;
});

async function setup({ mode = "read-write", render = false, rootPath = "/project" } = {}) {
  const metadata = { id: "wss_one", resourceBindingId: "binding_one", generation: "generation_one",
    rootPath, label: "project", mode, target: { providerNodeId: "node_original", rootId: "root_original" } };
  const values = new Map([["adc.workspaces", [metadata]], ["sessions.currentId", "session_one"]]);
  const states = new Map(), events = new Map(), commands = new Map(), views = new Map();
  const subscribe = (map, key, fn) => {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(fn); return { dispose: () => map.get(key).delete(fn) };
  };
  const state = {
    get: key => values.get(key),
    set(key, value) { values.set(key, value); states.get(key)?.forEach(fn => fn(value)); },
    update(key, fn) { this.set(key, fn(this.get(key))); },
    onDidChange: (key, fn) => subscribe(states, key, fn)
  };
  window.zion = {
    state, events: { emit: (key, value) => events.get(key)?.forEach(fn => fn(value)),
      on: (key, fn) => subscribe(events, key, fn) },
    commands: { registerCommand(id, fn) { commands.set(id, fn); return { dispose: () => commands.delete(id) }; },
      executeCommand: (id, ...args) => commands.get(id)?.(...args) },
    auxiliaryBar: { registerView(view) { views.set(view.id, view); return { dispose: () => views.delete(view.id) }; } },
    inspector: inspectorRuntime, notification: { show: vi.fn() }
  };
  bindWorkbenchCore(window.zion);
  let content = "original file", version = "v1";
  const connection = {
    feature: { maxFileChunkBytes: 4096 }, onClose: () => {},
    list: vi.fn(async () => ({ entries: [{ name: "note.txt", kind: "file" }], nextCursor: null })),
    stat: vi.fn(async () => ({ kind: "file", size: new TextEncoder().encode(content).length, version, writable: true })),
    readChunk: vi.fn(async () => {
      const data = new TextEncoder().encode(content); return { data, bytes: data.length, version };
    }),
    writeBytes: vi.fn(async (_path, data, options) => {
      if (options.ifMatch !== version) throw Object.assign(new Error("version changed"), { code: "conflict" });
      content = new TextDecoder().decode(data); version = `${version}+`;
      return { bytesWritten: data.length, version };
    })
  };
  const release = vi.fn();
  fixture.browser = {
    assert: vi.fn(), retain: vi.fn(() => release),
    api: vi.fn(async () => ({ sessions: state.get("adc.workspaces") })),
    ticket: vi.fn(async () => ({ connection }))
  };
  fixture.openWorkspace.mockImplementation(async (_binding, options) => {
    const upgraded = { ...metadata, id: options.mode === "read-only" ? "wss_files" : "wss_editing",
      mode: options.mode, terminal: false };
    state.set("adc.workspaces", [...state.get("adc.workspaces"), upgraded]);
    return { metadata: upgraded, connection };
  });
  const registration = registerFilesPanel(); cleanups.push(() => registration.dispose());
  const context = registerContextPanel(); cleanups.push(() => context.dispose());
  await Promise.resolve(); await Promise.resolve();
  const node = { sourceId: `adc:${metadata.id}`, provider: "adc", name: "note.txt", path: `${rootPath}/note.txt`, kind: "file" };
  if (render) {
    const host = document.createElement("main"); document.body.append(host);
    const workbench = initWorkbench(host); cleanups.push(() => workbench.dispose());
  }
  const item = id => inspectorRuntime.getItems().find(item => item.id === id);
  return { metadata, node, item, state, views, commands, connection, release, changeFile(next) { content = next; version = "external"; } };
}

function mountContext(views) {
  const host = document.createElement("aside"); document.body.append(host);
  const view = views.get("dev.tools.context").component.render(host);
  cleanups.push(() => view.dispose());
  return host;
}

function setToolObservations(state, tools) {
  state.set("sessions.annotations.session_one", { tools });
  window.zion.commands.registerCommand("zion.chatCards.getSessionAnnotations",
    () => state.get("sessions.annotations.session_one"));
}

it("opens original zterminal1 requests without executionContext, repairs absolute Local duplicates and keeps drafts", async () => {
  const { metadata, state, views, commands } = await setup({ rootPath: "/" });
  state.set("runtime.baseUrl", "http://127.0.0.1:18867");
  state.set("terminal.sessions", []);
  state.set("adc.workspaces", []);
  const legacy = "zterminal1:node%3Aalgo-zengqian:instance%3Afda27009-3d15-4c5b-bee9-c0f55471a322:workspace%3Aalgo-zengqian:2c9c7390ef87";
  const paths = ["/root/censor/ffmpeg813-runtime-validation/full-file-final.log",
    "/root/censor/ffmpeg813-runtime-validation/full-file-fixed.log",
    "/root/censor/ffmpeg813-runtime-validation/exact-test/face_blur.py"];
  const runId = "run_legacy_original";
  const tools = paths.map((path, index) => ({ id: `tool:${runId}:call_${index}`, runId, name: "read",
    args: { path, session_id: legacy }, ok: true, result: { path, content: "historical content" },
    executionContext: { sourceId: `terminal:${legacy}`, terminalSession: { id: legacy, type: "local" } } }));
  setToolObservations(state, tools);
  state.set("sessions.contextResources.session_one", paths.flatMap(path => [
    { kind: "file", path, sourceId: "local", sourceExplicit: true, source: "openFilePreview" },
    { kind: "file", path, sourceId: `terminal:${legacy}`, sourceExplicit: true, source: "openFilePreview" }
  ]));
  const resource = { id: metadata.resourceBindingId, provider: "adc", state: "active",
    adcAccountId: "original_account", providerNodeId: "original_node", rootId: "root_device",
    platform: "linux", rootPath: "/", legacyTerminalIdentities: [legacyTerminalIdentity(legacy)] };
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
    const path = new URL(String(input)).pathname;
    if (path === "/v1/execution-resources")
      return new Response(JSON.stringify({ resources: [resource] }));
    expect(path).toBe(`/v1/runs/${runId}/events`);
    return new Response(JSON.stringify({ runId, events: tools.map((tool, index) => ({
      type: "tool.requested", sequence: index + 1,
      data: { name: "read", callId: `call_${index}`, arguments: tool.args }
    })) }));
  });
  const context = mountContext(views);
  await vi.waitFor(() => expect(context.querySelectorAll(".is-file")).toHaveLength(3));
  expect(fetcher).toHaveBeenCalledTimes(2);
  for (const row of context.querySelectorAll(".is-file .zion-context-tree-main")) {
    row.click();
    await vi.waitFor(() => expect(inspectorRuntime.getActiveItem()?.path).toBe(row.closest(".is-file").title));
    await vi.waitFor(() => expect(inspectorRuntime.getActiveItem()?.file?.content).toBe("original file"));
  }
  expect(fixture.openWorkspace).toHaveBeenCalledOnce();
  expect(state.get("terminal.sessions")).toEqual([]);
  const draft = inspectorRuntime.getActiveItem();
  draft.onChange("未保存的原文件草稿");
  await commands.get("tools.context.openFilePreview")({ path: draft.path, sourceId: "local", sessionId: "session_one" });
  expect(inspectorRuntime.getActiveItem().id).toBe(draft.id);
  expect(inspectorRuntime.getActiveItem().file.content).toBe("未保存的原文件草稿");
  expect(inspectorRuntime.getItems()).toHaveLength(3);
  expect(window.zion.notification.show).not.toHaveBeenCalled();
});

it("reopens an expired terminal workspace through its durable resource binding", async () => {
  const { state, metadata } = await setup();
  state.set("adc.workspaces", []);
  state.set("terminal.sessions", [{ id: "adc-terminal-expired", provider: "adc",
    resourceBindingId: metadata.resourceBindingId, workspaceSessionId: "expired_workspace" }]);
  await openFileInInspector({ sourceId: "terminal:adc-terminal-expired", path: "/project/note.txt",
    kind: "file", name: "note.txt" });
  expect(inspectorRuntime.getActiveItem().file.content).toBe("original file");
  expect(fixture.openWorkspace).toHaveBeenCalledWith(metadata.resourceBindingId,
    { terminal: false, mode: "read-only" });
});

it("keeps a registered browser file separate from the same path observed on ADC", async () => {
  const { state, views } = await setup();
  state.set("fs.allowed", [{ path: "/project", handle: {} }]);
  setToolObservations(state, [{ id: "remote", name: "read", ok: true, args: { path: "/project/note.txt" },
    executionContext: { sourceId: "adc-binding:binding_one" } }]);
  state.set("sessions.contextResources.session_one", [
    { kind: "file", path: "/project/note.txt", sourceId: "local", sourceExplicit: true, source: "openFilePreview" }
  ]);
  expect(mountContext(views).querySelectorAll(".is-file")).toHaveLength(2);
});

it("reopens an original file with the renewed authorization and preserves its draft and single tab", async () => {
  const { metadata, node, state, commands, views } = await setup();
  const id = await openFileInInspector(node);
  inspectorRuntime.getActiveItem().onChange("保留原草稿");
  state.set("adc.workspaces", []);
  expect(filePreviews.get(id).connectionClosed).toBe(true);
  const recover = vi.spyOn(workbenchAdcConnection(), "recoverFileResource").mockResolvedValue({ id: "binding_current" });
  fixture.openWorkspace.mockImplementation(async binding => {
    if (binding === metadata.resourceBindingId) throw Object.assign(new Error("授权已变化"),
      { code: "adc_connection_generation_changed" });
    const current = { ...metadata, id: "wss_current", resourceBindingId: binding,
      generation: "generation_current", mode: "read-only", terminal: false };
    state.set("adc.workspaces", [current]); return { metadata: current };
  });
  setToolObservations(state, [{ id: "original_call", name: "read", args: { path: "note.txt" },
    executionContext: { sourceId: `adc-binding:${metadata.resourceBindingId}` } }]);
  const host = mountContext(views);
  expect(await commands.get("tools.context.openFilePreview")({
    path: "note.txt", sourceId: `adc-binding:${metadata.resourceBindingId}`, toolCallId: "original_call"
  })).toBe(true);
  expect(recover).toHaveBeenCalledWith(metadata.resourceBindingId);
  expect(inspectorRuntime.getActiveItem().id).toBe(id);
  expect(inspectorRuntime.getActiveItem().file.content).toBe("保留原草稿");
  expect(inspectorRuntime.getItems()).toHaveLength(1);
  expect(filePreviews.get(id).connectionClosed).toBe(false);
  await vi.waitFor(() => expect(host.querySelectorAll(".is-file")).toHaveLength(1));
  expect(window.zion.notification.show).not.toHaveBeenCalled();
  expect(window.showToast).toBeUndefined();
});

it("opens a file with known authority while unrelated historical source loading is still pending", async () => {
  const { state, commands, views } = await setup();
  state.set("runtime.baseUrl", "http://127.0.0.1:18866");
  setToolObservations(state, [
    { id: "known", name: "read", args: { path: "note.txt" }, executionContext: { sourceId: "adc-binding:binding_one" } },
    { id: "unrelated", runId: "run_unavailable", name: "read", args: { path: "other.txt" } }
  ]);
  const fetcher = vi.fn(() => new Promise(() => {})); vi.stubGlobal("fetch", fetcher);
  cleanups.push(() => vi.unstubAllGlobals());
  mountContext(views);
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalled());
  await commands.get("tools.context.openFilePreview")({ path: "note.txt", toolCallId: "known" });
  expect(inspectorRuntime.getActiveItem().file.content).toBe("original file");
});

it("restores persisted tool cards from Runtime requests and opens all four closed-terminal records with zero terminals", async () => {
  const rootPath = "/private/var/folders/test/T/workspace";
  const { metadata, state, views, connection } = await setup({ rootPath });
  state.set("runtime.baseUrl", "http://127.0.0.1:18866");
  state.set("terminal.sessions", []);
  state.set("adc.workspaces", []);
  state.set("adc.directories", [{ resourceBindingId: metadata.resourceBindingId, rootPath }]);
  const paths = ["README.md", "adc-acceptance-20261126/instructions.md",
    "adc-acceptance-20261126/notes.md", "adc-acceptance-20261126/input/orders.csv"];
  const runId = "run_original";
  const executionContext = { provider: "adc", sourceId: "adc-binding:binding_one",
    target: { provider: "adc", resourceBindingId: "binding_one", rootId: "root_preview", providerNodeId: "node_original" } };
  const events = paths.flatMap((path, index) => [
    { type: "tool.requested", sequence: index * 2 + 1, data: {
      callId: `call_${index}`, name: "read", arguments: { path }, executionContext } },
    { type: "tool.completed", sequence: index * 2 + 2, data: {
      callId: `call_${index}`, name: "read", ok: true, result: JSON.stringify({ content: "original file" }) } }
  ]);
  const projectedDocument = new Y.Doc();
  projectRunEventsToYDocument(projectedDocument, { runId, events });
  const serialized = Y.encodeStateAsUpdate(projectedDocument);
  const restoredDocument = new Y.Doc(); Y.applyUpdate(restoredDocument, serialized);
  const projected = [...restoredDocument.getMap("cards").values()];
  expect(projected).toHaveLength(4);
  expect(projected.every(card => card.executionContext.sourceId === executionContext.sourceId)).toBe(true);
  // Actual historical projection stored all the card fields except source.
  setToolObservations(state, projected.map(({ executionContext, ...card }) => card));
  state.set("sessions.contextResources.session_one", [
    ...paths.map(path => ({ kind: "file", path: `${rootPath}/${path}`,
      observedPaths: [`${rootPath}/${path}`, path], sourceId: "terminal:adc-terminal-closed",
      deviceKey: "terminal:adc-terminal-closed", sourceExplicit: true, source: "openFilePreview" })),
    { kind: "file", path: "README.md", sourceId: "local", sourceExplicit: false, source: "read" }
  ]);
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
    expect(String(input)).toBe("http://127.0.0.1:18866/v1/runs/run_original/events?after=0&restore_file_sources=1");
    return new Response(JSON.stringify({ runId, events }), { headers: { "content-type": "application/json" } });
  });
  const context = mountContext(views);
  await vi.waitFor(() => expect(state.get("sessions.annotations.session_one")?.tools.every(tool =>
    tool.executionContext?.sourceId?.startsWith("adc-binding:"))).toBe(true));
  await vi.waitFor(() => expect(context.querySelectorAll(".is-file")).toHaveLength(4));
  expect(fetch).toHaveBeenCalledOnce();
  for (const row of context.querySelectorAll(".is-file .zion-context-tree-main")) {
    row.click();
    await vi.waitFor(() => expect(inspectorRuntime.getActiveItem()?.path).toBe(row.closest(".is-file").title));
    await vi.waitFor(() => expect(inspectorRuntime.getActiveItem()?.file?.content).toBe("original file"));
  }
  expect(inspectorRuntime.getItems()).toHaveLength(4);
  expect(state.get("terminal.sessions")).toEqual([]);
  expect(fixture.openWorkspace).toHaveBeenCalledOnce();
  expect(fixture.openWorkspace).toHaveBeenCalledWith("binding_one", { terminal: false, mode: "read-only" });
  const card = projected[0];
  const inline = new ToolInlineWidget(card.id, card.name, card.args, true, true, null, card.result, "session_one").toDOM();
  globalThis.document.body.append(inline);
  inline.querySelector(".zion-tool-open-file-button").click();
  await vi.waitFor(() => expect(connection.stat.mock.calls.length).toBeGreaterThan(4));
  expect(inspectorRuntime.getItems()).toHaveLength(4);
  expect(fetch).toHaveBeenCalledOnce();
  projectedDocument.destroy(); restoredDocument.destroy();
});

it("opens the actual card eye buttons with zero terminals and repairs earlier conversation-ID sources", async () => {
  const { metadata, state, views, connection } = await setup();
  state.set("terminal.sessions", []);
  state.set("adc.workspaces", []);
  state.set("adc.directories", [{ id: "directory", resourceBindingId: metadata.resourceBindingId,
    rootPath: metadata.rootPath, label: "project" }]);
  const args = { path: "adc-acceptance/notes.md", session_id: "workspace" };
  const executionContext = { provider: "adc", sourceId: "adc-binding:binding_one" };
  setToolObservations(state, [{ id: "call_one", name: "read", args, ok: true, result: "content", executionContext }]);
  state.set("sessions.contextResources.session_one", [
    { kind: "file", path: args.path, sourceId: "terminal:session_one", source: "openFilePreview" },
    { kind: "file", path: `/project/${args.path}`, sourceId: "adc-binding:binding_one", source: "link" }
  ]);
  const createTerminal = vi.fn(() => { throw new Error("must not create a terminal for a file"); });
  window.zion.commands.registerCommand("terminal.createSession", createTerminal);
  const context = mountContext(views);
  expect(context.querySelectorAll(".is-file")).toHaveLength(1);
  const inline = new ToolInlineWidget("call_one", "read", args, true, true, null, "content", "session_one").toDOM();
  document.body.append(inline); inline.querySelector(".zion-tool-open-file-button").click();
  await vi.waitFor(() => expect(inspectorRuntime.getActiveItem()?.file?.content).toBe("original file"));
  expect(inspectorRuntime.getActiveItem().path).toBe(`/project/${args.path}`);
  expect(fixture.openWorkspace).toHaveBeenCalledWith("binding_one", { terminal: false, mode: "read-only" });
  expect(createTerminal).not.toHaveBeenCalled();
  expect(state.get("terminal.sessions")).toEqual([]);
  await vi.waitFor(() => expect(state.get("sessions.contextResources.session_one")).toHaveLength(1));
  const saved = state.get("sessions.contextResources.session_one")[0];
  expect(saved.sourceIds).not.toContain("terminal:session_one");
  expect(saved.path).toBe(`/project/${args.path}`);
  const id = inspectorRuntime.getActiveItemId();
  const expanded = new ToolCallCardWidget("call_one", "read", args, "content", true, "session_one").toDOM();
  document.body.append(expanded); expanded.querySelector(".zion-tool-open-file-button").click();
  await vi.waitFor(() => expect(connection.stat.mock.calls.length).toBeGreaterThan(1));
  expect(inspectorRuntime.getActiveItemId()).toBe(id);
  expect(inspectorRuntime.getItems()).toHaveLength(1);
  expect(createTerminal).not.toHaveBeenCalled();
  expect([...context.querySelectorAll(".is-folder .zion-context-tree-label")].some(label => label.textContent === "Terminal")).toBe(false);
});

it("keeps ADC file previews usable after closing the terminal workspace", async () => {
  const { metadata, node, state, connection } = await setup();
  const terminalWorkspace = { ...metadata, terminal: true };
  state.set("adc.workspaces", [terminalWorkspace]);
  state.set("terminal.sessions", [{ id: "term_one", provider: "adc", workspaceSessionId: metadata.id,
    resourceBindingId: metadata.resourceBindingId, cwd: "/project" }]);
  const id = await openPathInInspector(node.path, "terminal:term_one");
  expect(fixture.openWorkspace).toHaveBeenCalledWith("binding_one", { terminal: false, mode: "read-only" });
  const filesWorkspace = state.get("adc.workspaces").find(workspace => workspace.terminal === false);
  state.set("terminal.sessions", []);
  state.set("adc.workspaces", [filesWorkspace]);
  expect(filePreviews.get(id).connectionClosed).not.toBe(true);
  expect(await openPathInInspector(node.path, `adc:${filesWorkspace.id}`)).toBe(id);
  expect(inspectorRuntime.getActiveItem().file.content).toBe("original file");
  expect(connection.readChunk).toHaveBeenCalled();
});

it("does not append a file record when ADC rejects establishing its file connection", async () => {
  const { state } = await setup();
  state.set("adc.workspaces", []);
  const args = { path: "src/note.txt" };
  setToolObservations(state, [{ id: "call_denied", name: "read", args, executionContext: { sourceId: "adc-binding:binding_one" } }]);
  fixture.openWorkspace.mockRejectedValueOnce(new Error("ADC 文件授权已失效"));
  const toast = window.zion.notification.show;
  const inline = new ToolInlineWidget("call_denied", "read", args, true, true, null, "content", "session_one").toDOM();
  document.body.append(inline); inline.querySelector(".zion-tool-open-file-button").click();
  await vi.waitFor(() => expect(toast).toHaveBeenCalledWith("ADC 文件授权已失效", { type: "error" }));
  expect(state.get("sessions.contextResources.session_one")).toBeUndefined();
  expect(inspectorRuntime.getItems()).toHaveLength(0);
});

it("never treats a conversation ID as a terminal source when a card lacks execution metadata", async () => {
  const { state } = await setup();
  setToolObservations(state, [{ id: "call_unknown", name: "read", args: { path: "note.txt" }, ok: true, result: "content" }]);
  const toast = window.zion.notification.show;
  const inline = new ToolInlineWidget("call_unknown", "read", { path: "note.txt" }, true, true, null, "content", "session_one").toDOM();
  document.body.append(inline); inline.querySelector(".zion-tool-open-file-button").click();
  await vi.waitFor(() => expect(inspectorRuntime.getActiveItem()?.file?.kind).toBe("source-selection"));
  expect(state.get("sessions.contextResources.session_one")).toBeUndefined();
  expect(fixture.openWorkspace).not.toHaveBeenCalled();
  expect(inspectorRuntime.getItems()).toHaveLength(1);
});

it("opens a compact reloaded card by its recorded file identity while its file connection is still being established", async () => {
  const { metadata, state, connection, views } = await setup({ rootPath: "/Users/test/project" });
  state.set("adc.workspaces", [{ ...metadata, id: "different", resourceBindingId: "binding_different",
    target: { ...metadata.target, providerNodeId: "node_other" } }]);
  state.set("terminal.sessions", []);
  const unexpected = vi.fn(() => { throw new Error("File preview must not call this"); });
  for (const name of ["terminal.refreshSessions", "terminal.createSession", "terminal.executeCommand", "fs.getEntries"])
    window.zion.commands.registerCommand(name, unexpected);
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(unexpected);
  const fileReference = { provider: "adc", resourceBindingId: metadata.resourceBindingId,
    ...metadata.target, rootPath: metadata.rootPath, relativePath: "dir/note.txt" };
  const events = [
    { type: "tool.requested", sequence: 1, data: { name: "write", callId: "write-1", detailAvailable: true } },
    { type: "tool.completed", sequence: 2, data: { name: "write", callId: "write-1", ok: true, fileReference } },
  ];
  const original = new Y.Doc(), reloaded = new Y.Doc();
  projectRunEventsToYDocument(original, { runId: "run_recorded", events });
  Y.applyUpdate(reloaded, Y.encodeStateAsUpdate(original));
  const [stored] = reloaded.getMap("cards").values();
  expect(stored).toMatchObject({ ok: true, args: {}, fileReference });
  setToolObservations(state, [stored]);
  const context = mountContext(views);
  let completeConnection;
  fixture.openWorkspace.mockImplementationOnce(() => new Promise(resolve => { completeConnection = resolve; }));
  const inline = new ToolInlineWidget(stored.id, "write", {}, true, true, null, "", "session_one").toDOM();
  document.body.append(inline);
  inline.querySelector(".zion-tool-open-file-button").click();
  await vi.waitFor(() => expect(inspectorRuntime.getActiveItem()?.file?.kind).toBe("loading"));
  expect(connection.stat).not.toHaveBeenCalled();
  expect(inspectorRuntime.getActiveItem().path).toBe(`${metadata.rootPath}/dir/note.txt`);
  const workspace = { ...metadata, terminal: false };
  state.set("adc.workspaces", [...state.get("adc.workspaces"), workspace]);
  completeConnection({ metadata: workspace });
  await vi.waitFor(() => expect(inspectorRuntime.getActiveItem()?.file?.content).toBe("original file"));
  expect(connection.stat).toHaveBeenCalledTimes(1);
  expect(connection.readChunk).toHaveBeenCalledWith("dir/note.txt", 0, expect.any(Number));
  expect(fixture.openWorkspace).toHaveBeenCalledWith(metadata.resourceBindingId, { terminal: false, mode: "read-only" });
  context.querySelector(".is-file .zion-context-tree-main").click();
  await vi.waitFor(() => expect(connection.readChunk).toHaveBeenCalledTimes(2));
  expect(inspectorRuntime.getItems()).toHaveLength(1);
  expect(fetch).not.toHaveBeenCalled();
  expect(unexpected).not.toHaveBeenCalled();
  original.destroy(); reloaded.destroy();
});

it("never falls back to browser or terminal for a tool file without a known device", async () => {
  const { state, views, connection } = await setup({ rootPath: "/Users/test/project" });
  const path = "/Users/test/project/note.txt";
  setToolObservations(state, [{ id: "old_tool", name: "write", ok: true, args: { path } }]);
  const unexpected = vi.fn(() => { throw new Error("File preview must not guess a source"); });
  for (const name of ["terminal.refreshSessions", "terminal.createSession", "terminal.executeCommand", "fs.getEntries"])
    window.zion.commands.registerCommand(name, unexpected);
  const context = mountContext(views);
  context.querySelector(".is-file .zion-context-tree-main").click();
  await vi.waitFor(() => expect(inspectorRuntime.getActiveItem()?.file?.kind).toBe("source-selection"));
  expect(inspectorRuntime.getItems()).toHaveLength(1);
  expect(connection.stat).not.toHaveBeenCalled();
  expect(unexpected).not.toHaveBeenCalled();
});

it("shows the screenshot's relative and absolute observations once and opens their real ADC content", async () => {
  const rootPath = "/private/var/folders/test/T/workspace";
  const { metadata, state, views, commands, connection } = await setup({ rootPath });
  const paths = ["adc-acceptance/input/orders.csv", "adc-acceptance/instructions.md", "adc-acceptance/notes.md"];
  setToolObservations(state, paths.map((path, index) => ({ id: `c${index}`, name: "read", args: { path }, ok: true, result: "content" })));
  paths.forEach(path => commands.get("tools.context.addResource")({
    kind: "file", path: `${rootPath}/${path}`, sourceId: `adc:${metadata.id}`
  }));
  commands.get("tools.context.addResource")({ kind: "folder", path: rootPath, sourceId: `adc:${metadata.id}` });
  const context = mountContext(views);
  expect(context.querySelectorAll(".is-file")).toHaveLength(3);
  expect(context.querySelector('[data-key="files"] .zion-context-tree-meta').textContent).toBe("3f");
  expect([...context.querySelectorAll(".is-folder .zion-context-tree-label")].map(el => el.textContent))
    .not.toEqual(expect.arrayContaining(["private", "var", "folders", "test", "T"]));
  for (const row of context.querySelectorAll(".is-file .zion-context-tree-main")) {
    row.click();
    await vi.waitFor(() => expect(inspectorRuntime.getActiveItem()?.path).toBe(row.closest(".is-file").title));
    await vi.waitFor(() => expect(inspectorRuntime.getActiveItem()?.file?.content).toBe("original file"));
  }
  expect(inspectorRuntime.getItems()).toHaveLength(3);
  expect(connection.stat.mock.calls.map(([path]) => path)).toEqual(expect.arrayContaining(paths));
  const notes = inspectorRuntime.getItems().find(item => item.path.endsWith("/notes.md"));
  notes.onChange("draft");
  await commands.get("tools.context.openFilePreview")({ path: paths[2] });
  expect(inspectorRuntime.getActiveItemId()).toBe(notes.id);
  expect(inspectorRuntime.getItems()).toHaveLength(3);
  expect(inspectorRuntime.getActiveItem().file.content).toBe("draft");
  const saved = JSON.parse(JSON.stringify(state.get("sessions.contextResources.session_one")));
  expect(saved.find(item => item.path.endsWith("/notes.md")).observedPaths).toContain(paths[2]);
  state.set("sessions.contextResources.session_one", saved);
  window.zion.events.emit("dev.tools.context/resourcesChanged", {});
  await vi.waitFor(() => expect(context.querySelectorAll(".is-file")).toHaveLength(3));
});

it("rerenders and resolves ADC relative tools when workspace metadata arrives later", async () => {
  const { metadata, state, views, connection } = await setup();
  state.set("adc.workspaces", []);
  setToolObservations(state, [{ id: "c", name: "read", args: { path: "note.txt" }, ok: true, result: "content",
    executionContext: { provider: "adc", sourceId: "adc-binding:binding_one" } }]);
  const context = mountContext(views);
  expect(context.querySelector(".is-file").title).toBe("note.txt");
  state.set("adc.workspaces", [metadata]);
  await vi.waitFor(() => expect(context.querySelector(".is-file").title).toBe("/project/note.txt"));
  context.querySelector(".is-file .zion-context-tree-main").click();
  await vi.waitFor(() => expect(connection.stat).toHaveBeenCalledWith("note.txt"));
  await vi.waitFor(() => expect(inspectorRuntime.getActiveItem().file.content).toBe("original file"));
});

it("does not open an empty browser preview for an ambiguous device path", async () => {
  const { metadata, state, commands, views, connection } = await setup();
  state.set("adc.workspaces", [metadata, { ...metadata, id: "wss_other", resourceBindingId: "binding_other" }]);
  setToolObservations(state, [{ id: "c", name: "read", args: { path: "src/note.txt" }, ok: true, result: "content" }]);
  for (const id of ["wss_one", "wss_other"])
    commands.get("tools.context.addResource")({ kind: "file", path: "/project/src/note.txt", sourceId: `adc:${id}` });
  const toast = window.zion.notification.show;
  const context = mountContext(views);
  const unresolved = [...context.querySelectorAll(".is-file")].find(row => row.title.includes("位置未确认"));
  expect(unresolved).toBeTruthy(); unresolved.querySelector(".zion-context-tree-main").click();
  await vi.waitFor(() => expect(inspectorRuntime.getActiveItem()?.file?.kind).toBe("source-selection"));
  expect(inspectorRuntime.getItems()).toHaveLength(1);
  expect(connection.stat).not.toHaveBeenCalled();
  expect(await commands.get("tools.context.openFilePreview")({ path: "src/note.txt" })).toBe(false);
  expect(inspectorRuntime.getItems()).toHaveLength(1);
});

it("keeps recorded cwd and aliases across context resource persistence and terminal directory changes", async () => {
  const { state, commands } = await setup();
  commands.get("tools.context.addResource")({ kind: "file", path: "src/note.txt", sourceId: "terminal:old",
    executionContext: { sourceId: "terminal:old",
      terminalSession: { id: "old", provider: "adc", resourceBindingId: "binding_one", cwd: "/project" } } });
  const stored = JSON.parse(JSON.stringify(state.get("sessions.contextResources.session_one")));
  expect(stored[0]).toMatchObject({ path: "/project/src/note.txt", pathResolved: true, deviceKey: "adc:binding_one" });
  expect(stored[0].observedPaths).toContain("src/note.txt");
  state.set("terminal.sessions", [{ id: "old", provider: "adc", workspaceSessionId: "wss_one", resourceBindingId: "binding_one", cwd: "/new" }]);
  state.set("sessions.contextResources.session_one", stored);
  commands.get("tools.context.addResource")({ kind: "file", path: "/project/src/note.txt", sourceId: "adc:wss_one" });
  expect(state.get("sessions.contextResources.session_one")).toHaveLength(1);
  await commands.get("tools.context.openFilePreview")({ path: "src/note.txt" });
  expect(inspectorRuntime.getActiveItem()).toMatchObject({ path: "/project/src/note.txt", file: { content: "original file" } });
});

it("opens actual Files and Context clicks in the same inspector without auxiliary preview DOM", async () => {
  const { node, item, views, commands } = await setup();
  workbenchStorage.setItem("zion.devTools.files.source", node.sourceId);
  const files = document.createElement("aside"), context = document.createElement("aside");
  document.body.append(files, context);
  const filesView = views.get("dev.tools.files").component.render(files);
  cleanups.push(() => filesView.dispose());
  await vi.waitFor(() => expect(files.querySelector(".is-directory .zion-files-row-main")).toBeTruthy());
  files.querySelector(".is-directory .zion-files-row-main").click();
  await vi.waitFor(() => expect(files.querySelector(".is-file .zion-files-row-main")).toBeTruthy());
  files.querySelector(".is-file .zion-files-row-main").click();
  await vi.waitFor(() => expect(inspectorRuntime.getActiveItem()?.file?.content).toBe("original file"));
  const id = inspectorRuntime.getActiveItemId();
  item(id).onChange("unsaved draft");
  commands.get("tools.context.addResource")({ kind: "file", path: node.path, sourceId: node.sourceId, sessionId: "session_one" });
  const contextView = views.get("dev.tools.context").component.render(context);
  cleanups.push(() => contextView.dispose());
  const row = context.querySelector(".is-file .zion-context-tree-main");
  expect(row).toBeTruthy(); row.click();
  await vi.waitFor(() => expect(inspectorRuntime.getActiveItemId()).toBe(id));
  expect(inspectorRuntime.getItems()).toHaveLength(1);
  expect(item(id)).toMatchObject({ editable: true, autoSave: false, dirty: true, file: { content: "unsaved draft" } });
  expect(files.querySelector("[class*='preview'], [class*='split-resizer']")).toBeNull();
  expect(context.querySelector("[class*='preview'], [class*='split-resizer']")).toBeNull();
});

it("opens the Context command without a mounted auxiliary view and separates devices at the same path", async () => {
  const { metadata, node, state, commands } = await setup();
  await commands.get("tools.context.openFilePreview")({ path: node.path, sourceId: `adc-binding:${metadata.resourceBindingId}` });
  expect(inspectorRuntime.getItems()[0].file.content).toBe("original file");
  state.set("adc.workspaces", [metadata, { ...metadata, id: "wss_other", resourceBindingId: "binding_other" }]);
  await openPathInInspector(node.path, "adc:wss_other");
  expect(inspectorRuntime.getItems()).toHaveLength(2);
  expect(filePreviews.size).toBe(2);
  expect(new Set(inspectorRuntime.getItems().map(getInspectorTextSessionId)).size).toBe(2);
});

it("keeps manual editing in the central renderer and writes the original version only on Save", async () => {
  const { node, connection } = await setup({ render: true });
  const id = await openFileInInspector(node);
  await vi.waitFor(() => expect(inspectorRuntime.getTextEditor(id)?.getView()).toBeTruthy());
  const view = inspectorRuntime.getTextEditor(id).getView();
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "edited" } });
  await new Promise(resolve => setTimeout(resolve, 350));
  expect(connection.writeBytes).not.toHaveBeenCalled();
  expect(inspectorRuntime.getTextEditor(id).getView()).toBe(view);
  const save = [...document.querySelectorAll(".zion-inspector-toolbar-action")].find(button => button.title === "保存");
  expect(save).toBeTruthy(); save.click();
  await vi.waitFor(() => expect(connection.writeBytes).toHaveBeenCalledOnce());
  expect(connection.writeBytes.mock.calls[0][2]).toMatchObject({ ifMatch: "v1" });
  expect(filePreviews.get(id)).toMatchObject({ dirty: false, file: { content: "edited", version: "v1+" } });
  const currentView = inspectorRuntime.getTextEditor(id).getView();
  currentView.dispatch({ changes: { from: 0, to: currentView.state.doc.length, insert: "keyboard save" } });
  currentView.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(connection.writeBytes).toHaveBeenCalledTimes(2));
  expect(filePreviews.get(id).file.content).toBe("keyboard save");
});

it("does not autosave a manual draft when switching or closing inspector tabs", async () => {
  const { node, item, connection } = await setup({ render: true });
  const first = await openFileInInspector(node);
  item(first).onChange("draft");
  await openFileInInspector({ ...node, name: "other.txt", path: "/project/other.txt" });
  vi.spyOn(window, "confirm").mockReturnValue(false);
  inspectorRuntime.close(first);
  expect(item(first)).toBeTruthy();
  expect(connection.writeBytes).not.toHaveBeenCalled();
  window.confirm.mockReturnValue(true);
  inspectorRuntime.close(first);
  expect(filePreviews.has(first)).toBe(false);
});

it("upgrades read-only files through ADC and keeps the same inspector identity", async () => {
  const { node, item, connection } = await setup({ mode: "read-only" });
  const id = await openFileInInspector(node);
  expect(item(id).editable).toBe(false);
  await item(id).actions.find(action => action.id === "edit").run();
  expect(fixture.openWorkspace).toHaveBeenCalledWith("binding_one", { mode: "read-write" });
  expect(connection.writeBytes).not.toHaveBeenCalled();
  expect(item(id).editable).toBe(true);
  expect(filePreviews.get(id).node.workspaceSessionId).toBe("wss_editing");
  await openPathInInspector(node.path, node.sourceId);
  expect(inspectorRuntime.getItems()).toHaveLength(1);
  expect(item(id).editable).toBe(true);
});

it("preserves a conflicting draft, compares the device version, then saves only the acknowledged version", async () => {
  const { node, item, connection, changeFile } = await setup();
  const id = await openFileInInspector(node);
  item(id).onChange("draft"); changeFile("external content");
  await item(id).onSave();
  expect(filePreviews.get(id)).toMatchObject({ dirty: true, conflict: true, file: { content: "draft", version: "v1" } });
  await item(id).onSave();
  expect(connection.writeBytes).toHaveBeenCalledOnce();
  await item(id).actions.find(action => action.id === "compare").run();
  expect(item(`${id}:comparison`)).toMatchObject({ editable: false, file: { content: "external content" } });
  item(id).actions.find(action => action.id === "use-version").run();
  await item(id).onSave();
  expect(connection.writeBytes.mock.calls[1][2]).toMatchObject({ ifMatch: "external" });
  expect(filePreviews.get(id).dirty).toBe(false);
});

it("retains the draft after disconnect and does not let a late read revive its authority", async () => {
  const { metadata, node, item, state, connection } = await setup();
  let finish;
  connection.readChunk.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const opening = openFileInInspector(node);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  const id = inspectorRuntime.getActiveItemId();
  state.set("adc.workspaces", []);
  const data = new TextEncoder().encode("original file"); finish({ data, bytes: data.length, version: "v1" });
  await opening;
  expect(item(id).editable).toBe(false);
  expect(filePreviews.get(id).connectionClosed).toBe(true);
  state.set("adc.workspaces", [metadata]);
  const reopened = await openFileInInspector(node);
  item(reopened).onChange("draft");
  state.set("adc.workspaces", []);
  state.set("adc.workspaces", [metadata]);
  const fresh = await openFileInInspector(node);
  expect(fresh).not.toBe(reopened);
  expect(item(reopened).file.content).toBe("draft");
  expect(item(fresh).file.content).toBe("original file");
});

it("releases a file provider when its last inspector file closes", async () => {
  const { node, release } = await setup();
  const id = await openFileInInspector(node);
  getProvider(node.sourceId);
  expect(release).not.toHaveBeenCalled();
  inspectorRuntime.close(id);
  expect(filePreviews.size).toBe(0);
  expect(release).toHaveBeenCalledOnce();
});
