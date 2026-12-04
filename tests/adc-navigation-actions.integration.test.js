import { afterEach, expect, it, vi } from "vitest";
import { registerFilesPanel } from "../extensions/dev.tools/files-panel.js";
import { registerContextPanel } from "../extensions/dev.tools/context-panel.js";
import { workbenchStorage } from "../src/runtime/workbench-space";
import { createAdcFileProvider } from "../src/runtime/adc-file-provider.mjs";

const fixture = vi.hoisted(() => ({ browser: null, preview: vi.fn(async () => true) }));
vi.mock("../extensions/dev.tools/file-preview.js", () => ({
  filePreviews: new Map(), invalidateFilePreviews: vi.fn(),
  openFilePreview: (...args) => fixture.preview(...args)
}));
vi.mock("../src/runtime/workbench-adc-workspace.mjs", () => ({
  workbenchAdcWorkspace: () => fixture.browser,
  openAdcWorkspace: vi.fn(() => { throw new Error("Unexpected workspace or terminal creation"); })
}));
const disposables = [];
afterEach(() => {
  disposables.splice(0).reverse().forEach(item => item?.dispose());
  document.body.replaceChildren(); localStorage.clear(); delete window.zion; vi.restoreAllMocks(); fixture.preview.mockClear();
});

function setup() {
  const metadata = { id: "files-original", resourceBindingId: "binding-original", rootPath: "/project",
    label: "project", terminal: false, mode: "read-only", generation: "original" };
  const values = new Map([["adc.workspaces", [metadata]], ["terminal.sessions", []], ["sessions.currentId", "session"]]);
  const listeners = new Map(), stateListeners = new Map(), commands = new Map(), views = new Map();
  const subscribe = (map, key, fn) => {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(fn); return { dispose: () => map.get(key).delete(fn) };
  };
  const state = { get: key => values.get(key),
    set(key, value) { values.set(key, value); stateListeners.get(key)?.forEach(fn => fn(value)); },
    onDidChange: (key, fn) => subscribe(stateListeners, key, fn) };
  const executeCommand = vi.fn((id, ...args) => commands.get(id)?.(...args));
  window.zion = { state,
    commands: { executeCommand, registerCommand(id, fn) { commands.set(id, fn); return { dispose: () => commands.delete(id) }; } },
    events: { on: (key, fn) => subscribe(listeners, key, fn),
      emit: (key, value) => listeners.get(key)?.forEach(fn => fn(value)) },
    auxiliaryBar: { activateView: vi.fn(), registerView(view) { views.set(view.id, view); return { dispose() {} }; } },
    inspector: { open: vi.fn() }, notification: { show: vi.fn() }
  };
  const connection = { onClose: vi.fn(), stat: vi.fn(async path => ({ kind: path.endsWith(".html") ? "file" : "directory" })),
    list: vi.fn(async path => ({ entries: path === "" ? [
      { name: "reports", kind: "directory" }, { name: "sibling", kind: "directory" }
    ] : path === "reports" ? [{ name: "report (final).md", kind: "file" }] : [], nextCursor: null })) };
  fixture.browser = { assert: vi.fn(), retain: () => () => {},
    api: async () => ({ sessions: state.get("adc.workspaces") }), ticket: async () => ({ connection }) };
  disposables.push(registerFilesPanel(), registerContextPanel());
  return { metadata, state, executeCommand, views, connection };
}

function mountFiles(views) {
  const host = document.createElement("aside"); document.body.append(host);
  const mounted = views.get("dev.tools.files").component.render(host);
  disposables.push(mounted);
  return { host, mounted };
}

it("persists the added ADC subfolder, deduplicates it after reconnecting, and reveals sibling directories", async () => {
  const { state, executeCommand, views, metadata } = setup();
  const payload = { path: "/project/reports", sourceId: "adc-binding:binding-original" };
  await executeCommand("tools.files.addFolderSource", payload);
  await executeCommand("tools.files.addFolderSource", payload);
  const { host, mounted } = mountFiles(views);
  await vi.waitFor(() => expect(host.querySelector(".zion-files-row")?.title).toContain("reports"));
  expect([...host.querySelectorAll(".zion-files-row")].filter(row => row.dataset.depth === "0")).toHaveLength(1);
  mounted.dispose(); host.remove();
  state.set("adc.workspaces", [{ ...metadata, id: "reconnected", generation: "new" }]);
  const reloaded = mountFiles(views).host;
  await vi.waitFor(() => expect(reloaded.querySelector(".zion-files-row")?.title).toContain("reports"));
  await executeCommand("tools.files.revealPath", { ...payload, path: "/project/sibling", open: false });
  await vi.waitFor(() => expect(reloaded.querySelector(".zion-files-row.is-active .zion-files-name")?.textContent,
    `${reloaded.textContent}; errors: ${JSON.stringify(window.zion.notification.show.mock.calls)}`).toBe("sibling"));
  expect(executeCommand.mock.calls.some(([id]) => /^terminal\.|^fs\.openInFolder$/.test(id))).toBe(false);
  expect(window.zion.notification.show).not.toHaveBeenCalled();
});

it("routes the context folder action and right-click addition through ADC files without success popups", async () => {
  const { state, executeCommand, views } = setup();
  const resource = { kind: "folder", path: "/project/reports", sourceId: "adc-binding:binding-original", sourceExplicit: true };
  state.set("sessions.contextResources.session", [resource]);
  const host = document.createElement("aside"); document.body.append(host);
  disposables.push(views.get("dev.tools.context").component.render(host));
  await vi.waitFor(() => expect(host.querySelector(".zion-context-tree-row.is-folder")).not.toBeNull());
  const row = [...host.querySelectorAll(".zion-context-tree-row.is-folder")].find(row => row.title === resource.path);
  expect(row).toBeDefined();
  row.querySelector(".zion-context-icon-button").click();
  await vi.waitFor(() => expect(executeCommand.mock.calls.some(([id, payload]) =>
    id === "tools.files.revealPath" && payload.path === resource.path && payload.open === false)).toBe(true));
  row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  const add = [...document.querySelectorAll(".zion-files-context-popover button")].find(button => /Add|添加/.test(button.textContent));
  expect(add).toBeDefined(); add.click();
  await vi.waitFor(() => expect(executeCommand.mock.calls.some(([id]) => id === "tools.files.addFolderSource")).toBe(true));
  expect(executeCommand.mock.calls.some(([id]) => id === "fs.openInFolder")).toBe(false);
});

it("uses a generated file's original Run root and preserves the precise URL in the inspector", async () => {
  const { state, executeCommand } = setup();
  state.set("sessions.annotations.session", { tools: [{ id: "bash", runId: "run-original", name: "Bash", ok: true,
    executionContext: { sourceId: "adc-binding:binding-original",
      adcWorkspace: { resourceBindingId: "binding-original", rootPath: "/project" } } }] });
  window.zion.commands.registerCommand("zion.chatCards.getSessionAnnotations", () => state.get("sessions.annotations.session"));
  const url = "https://example.com/a_(b)#L12";
  expect(await executeCommand("tools.context.openUrlPreview", { url })).toBe(true);
  expect(window.zion.inspector.open).toHaveBeenCalledWith(expect.objectContaining({ url, path: url }));
  expect(await executeCommand("tools.context.openFilePreview", {
    path: "/project/generated.html", sessionId: "session", runId: "run-original"
  })).toBe(true);
  expect(fixture.preview).toHaveBeenCalledWith(expect.objectContaining({
    provider: "adc", resourceBindingId: "binding-original", path: "/project/generated.html"
  }), expect.any(Object), expect.any(Object));
  // Missing / sibling roots cannot be promoted into a new device permission.
  await expect(executeCommand("tools.files.addFolderSource", {
    path: "/outside", sourceId: "adc-binding:binding-original"
  })).rejects.toThrow("所选 ADC 工作区");
  expect(workbenchStorage.getItem("zion.devTools.files.source") || "").not.toContain("terminal:");
});

it("constructs subfolder roots only within the authorized directory and preserves literal filenames", async () => {
  const { metadata } = setup();
  const provider = createAdcFileProvider(metadata, `adc:${metadata.id}`, { browser: fixture.browser });
  disposables.push(provider);
  const roots = await provider.listRoots({ paths: ["/project/reports", "/project/reports"] });
  expect(roots).toHaveLength(1);
  expect(roots[0]).toMatchObject({ kind: "directory", path: "/project/reports", relativePath: "reports" });
  expect((await provider.listChildren(roots[0])).children[0].path).toBe("/project/reports/report (final).md");
  await expect(provider.listRoots({ paths: ["/project/../private"] })).rejects.toThrow();
});
