import { afterEach, expect, it, vi } from "vitest";
import { setAccountSession } from "../packages/account-ui/src/client";
import { workbenchStorage } from "../src/runtime/workbench-space.ts";
import { workbenchAdcConnection } from "../src/runtime/workbench-adc-connection.mjs";
import { bindWorkbenchCore, inspectorRuntime } from "../src/ui/workbench/runtime";
import { filePreviews } from "../extensions/dev.tools/file-preview.js";
import { getProvider, registerFilesPanel } from "../extensions/dev.tools/files-panel.js";
import { mountTerminalManagerSidebarViewInto } from "../extensions/dev.terminal-manager/session-tools.js";

const sdk = vi.hoisted(() => ({ connections: [] }));
vi.mock("../src/runtime/adc-workspace-sdk.mjs", () => ({
  createWorkspaceConnection: () => {
    const listeners = new Set();
    const data = new TextEncoder().encode("original file");
    const connection = {
      feature: { maxFileChunkBytes: 1024 },
      connect: vi.fn(async () => {}),
      onClose(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      close: vi.fn(() => [...listeners].forEach(fn => fn())),
      list: vi.fn(async () => ({ entries: [{ name: "README.md", kind: "file" }], nextCursor: null })),
      stat: vi.fn(async () => ({ size: data.length, version: "v1", writable: true })),
      readChunk: vi.fn(async () => ({ data, bytes: data.length, version: "v1" }))
    };
    sdk.connections.push(connection);
    return connection;
  }
}));
const cleanups = [];
afterEach(() => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  inspectorRuntime.getItems().forEach(item => inspectorRuntime.close(item.id));
  cleanups.splice(0).reverse().forEach(fn => fn());
  filePreviews.clear();
  document.body.replaceChildren();
  setAccountSession(null);
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete window.zion;
  sdk.connections = [];
});

async function setup() {
  const metadata = { id: "wss_files", resourceBindingId: `erb_${"a".repeat(32)}`, label: "workspace",
    rootPath: "/project", generation: "node-generation", mode: "read-write", terminal: false,
    expiresAt: Date.now() + 600000 };
  const terminalMetadata = { ...metadata, id: "wss_terminal", terminal: true };
  const serverWorkspaces = [metadata, terminalMetadata], workspaceCreations = [];
  let status = { connected: true, serviceOrigin: "http://127.0.0.1:18987",
    accountId: "adc_alice", generation: 1, devices: [{ nodeId: "node_mac", platform: "darwin",
      label: "My Mac", online: true, roots: [{ rootId: "root_a", path: "/project", writable: true }] }] };
  const terminal = { id: "adc-terminal-existing", provider: "adc", active: true, type: "local",
    nodeId: "adc:node_mac", cwd: "/project", rootPath: "/project",
    workspaceSessionId: terminalMetadata.id, resourceBindingId: metadata.resourceBindingId };
  const values = new Map([["runtime.mode", "runtime"], ["runtime.baseUrl", "http://127.0.0.1:18866"],
    ["adc.workspaces", [metadata, terminalMetadata]], ["terminal.sessions", [terminal]], ["terminal.activeSessionId", terminal.id]]);
  const states = new Map(), events = new Map(), commands = new Map(), views = new Map();
  const subscribe = (map, key, fn) => {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(fn);
    return { dispose: () => map.get(key).delete(fn) };
  };
  window.zion = {
    state: { get: key => values.get(key), set(key, value) {
      values.set(key, value); states.get(key)?.forEach(fn => fn(value));
    }, onDidChange: (key, fn) => subscribe(states, key, fn) },
    events: { on: (key, fn) => subscribe(events, key, fn),
      emit: (key, value) => events.get(key)?.forEach(fn => fn(value)) },
    commands: { registerCommand(id, fn) { commands.set(id, fn); return { dispose: () => commands.delete(id) }; },
      executeCommand: async (id, ...args) => commands.get(id)?.(...args) },
    auxiliaryBar: { registerView(view) { views.set(view.id, view); return { dispose: () => views.delete(view.id) }; } },
    inspector: inspectorRuntime
  };
  bindWorkbenchCore(window.zion);
  setAccountSession({ user: { id: "alice" }, space: { id: "personal", kind: "personal" }, scopes: [] });
  vi.stubGlobal("fetch", vi.fn(async (url, options = {}) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/adc/connection")) return Response.json(status);
    if (path === "/v1/execution-resources") return Response.json({ resources: [] });
    if (path.endsWith("/machines")) return Response.json({ machines: [] });
    if (path.endsWith("/local-tools/sessions")) return Response.json({ sessions: [terminal], nodes: [] });
    if (path === "/v1/adc-workspaces") return Response.json({ sessions: [...serverWorkspaces], terminals: [terminal] });
    if (path === "/v1/adc-workspaces/sessions" && options.method === "POST") {
      const input = JSON.parse(options.body); workspaceCreations.push(input);
      const files = { ...metadata, id: "wss_independent", terminal: false, mode: input.mode };
      serverWorkspaces.push(files);
      return Response.json({ origin: status.serviceOrigin,
        session: { sessionId: files.id }, metadata: files, ticket: "isolated-fixture-ticket" });
    }
    if (path.endsWith("/ticket")) {
      const selected = serverWorkspaces.find(workspace => path.includes(workspace.id)) || metadata;
      return Response.json({ origin: status.serviceOrigin,
        session: { sessionId: selected.id }, metadata: selected, ticket: "isolated-fixture-ticket" });
    }
    throw new Error(`Unexpected fixture request ${options.method || "GET"} ${path}`);
  }));
  cleanups.push(() => workbenchAdcConnection().invalidate());
  workbenchStorage.setItem("zion.devTools.files.source", "terminal:active");
  const registration = registerFilesPanel();
  cleanups.push(() => registration.dispose());
  const files = document.createElement("aside"); document.body.append(files);
  const mounted = views.get("dev.tools.files").component.render(files);
  cleanups.push(() => mounted.dispose());
  await vi.waitFor(() => expect(files.querySelector(".zion-files-row.is-directory")).toBeTruthy());
  files.querySelector(".zion-files-row.is-directory .zion-files-row-main").click();
  await vi.waitFor(() => expect(files.querySelector(".zion-files-row.is-file")).toBeTruthy());
  files.querySelector(".zion-files-row.is-file .zion-files-row-main").click();
  await vi.waitFor(() => expect([...filePreviews.values()].some(tab => tab.file?.content === "original file")).toBe(true));
  const tab = [...filePreviews.values()].find(tab => tab.file?.content === "original file");
  inspectorRuntime.getItems().find(item => item.id === tab.id).onChange("unsaved draft");
  expect(files.querySelector(".zion-files-preview-pane")).toBeNull();
  const sidebar = () => {
    const container = document.createElement("nav"); document.body.append(container);
    const view = mountTerminalManagerSidebarViewInto(container);
    cleanups.push(() => view.dispose());
    return { container, view };
  };
  return { metadata, terminalMetadata, values, files, previews: filePreviews, tab, sidebar, serverWorkspaces, workspaceCreations, changeAccount() {
    status = { ...status, accountId: "adc_bob", generation: 2 };
  } };
}

it("shows one device directory for read, edit and terminal connections, with no active-terminal duplicate", async () => {
  const { metadata, terminalMetadata, values, files } = await setup();
  window.zion.state.set("adc.directories", [{ resourceBindingId: metadata.resourceBindingId,
    rootPath: metadata.rootPath, name: "workspace", nodeLabel: "My Mac" }]);
  window.zion.state.set("adc.workspaces", [metadata,
    { ...metadata, id: "wss_read", mode: "read-only" }, terminalMetadata]);
  await vi.waitFor(() => {
    const picker = files.querySelector(".zion-files-source-select");
    expect([...picker.options].map(option => option.textContent)).toEqual(["Files on this computer", "My Mac · workspace"]);
    expect(picker.value).toBe(`adc-binding:${metadata.resourceBindingId}`);
  });
  window.zion.state.set("terminal.activeSessionId", null);
  window.zion.state.set("terminal.sessions", []);
  await vi.waitFor(() => expect(files.querySelector(".zion-files-source-select").options).toHaveLength(2));
  expect(values.get("adc.workspaces")).toHaveLength(3);
});

it("keeps same-path directories on different devices distinct and collapses validated authorization aliases", async () => {
  const { metadata, terminalMetadata, files } = await setup();
  window.zion.state.set("adc.fileBindingAliases", [{ from: "binding_old", to: metadata.resourceBindingId, generation: metadata.generation }]);
  window.zion.state.set("adc.directories", [
    { resourceBindingId: metadata.resourceBindingId, rootPath: "/project", name: "workspace", nodeLabel: "My Mac" },
    { resourceBindingId: "binding_linux", rootPath: "/project", name: "workspace", nodeLabel: "Linux" }
  ]);
  window.zion.state.set("adc.workspaces", [metadata, terminalMetadata,
    { ...metadata, id: "wss_old", resourceBindingId: "binding_old" },
    { ...metadata, id: "wss_linux", resourceBindingId: "binding_linux" }]);
  await vi.waitFor(() => expect([...files.querySelector(".zion-files-source-select").options].map(option => option.textContent))
    .toEqual(["Files on this computer", "My Mac · workspace", "Linux · workspace"]));
  expect(files.querySelector(".zion-files-source-select").value).toBe(`adc-binding:${metadata.resourceBindingId}`);
});

it("restores the selected ADC directory through an independent file connection when only its terminal connection exists", async () => {
  const { metadata, terminalMetadata, files, serverWorkspaces, workspaceCreations } = await setup();
  window.zion.state.set("adc.directories", [{ resourceBindingId: metadata.resourceBindingId,
    rootPath: metadata.rootPath, name: "workspace", nodeLabel: "My Mac" }]);
  serverWorkspaces.splice(0, serverWorkspaces.length, terminalMetadata);
  window.zion.state.set("adc.workspaces", [terminalMetadata]);
  // File selection must establish terminal:false; it cannot use the PTY as its
  // file authority just because that is the only workspace already connected.
  await vi.waitFor(() => expect(workspaceCreations).toEqual([{
    resourceBindingId: metadata.resourceBindingId, mode: "read-only", terminal: false
  }]));
  await vi.waitFor(() => expect(files.querySelector(".zion-files-row.is-directory")).toBeTruthy());
  expect(files.querySelector(".zion-files-source-select").value).toBe(`adc-binding:${metadata.resourceBindingId}`);
});

it("keeps a restored file tree and draft when the terminal sidebar first initializes and remounts", async () => {
  const { metadata, terminalMetadata, values, files, previews, tab, sidebar } = await setup();
  const provider = getProvider(`adc:${metadata.id}`);
  const first = sidebar();
  await vi.waitFor(() => expect(first.container.querySelector(".is-connected")).toBeTruthy());
  await vi.waitFor(() => expect(values.get("adc.connectionIdentity")).toBeTruthy());
  expect(values.get("adc.workspaces")).toEqual([metadata, terminalMetadata]);
  expect(previews.get(tab.id)).toMatchObject({ dirty: true, file: { content: "unsaved draft", writable: true } });
  expect(previews.get(tab.id).connectionClosed).not.toBe(true);
  first.view.dispose();
  const second = sidebar();
  await vi.waitFor(() => expect(second.container.querySelector(".is-connected")).toBeTruthy());
  await workbenchAdcConnection().refresh();
  expect(files.querySelector(".zion-files-row.is-file")).toBeTruthy();
  expect(getProvider(`adc:${metadata.id}`)).toBe(provider);
  expect(sdk.connections[0].close).not.toHaveBeenCalled();
});

it("still invalidates the old file authority and preserves its draft after an actual ADC account change", async () => {
  const { values, previews, tab, changeAccount } = await setup();
  await workbenchAdcConnection().refresh();
  changeAccount();
  await workbenchAdcConnection().refresh();
  expect(values.get("adc.workspaces")).toEqual([]);
  expect(previews.get(tab.id)).toMatchObject({ dirty: true, connectionClosed: true,
    file: { content: "unsaved draft", writable: false } });
  expect(sdk.connections[0].close).toHaveBeenCalled();
});
