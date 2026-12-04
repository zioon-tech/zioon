import { afterEach, describe, expect, it, vi } from "vitest";
import { writeFile, mkdir } from "node:fs/promises";
import { Blob as NodeBlob } from "node:buffer";
import { URL as NodeURL } from "node:url";
import { join } from "node:path";
import * as Y from "yjs";
import { sandboxFilesHarness } from "./helpers/sandbox-files-harness.mjs";
import { createAgentExecutor, MemoryRunStore } from "../packages/runtime/src/index";
import { projectRunEventsToYDocument } from "../extensions/dev.session-manager/session-document-projector.js";
import { inspectorRuntime, bindWorkbenchCore } from "../src/ui/workbench/runtime";
import { initWorkbench } from "../src/ui/workbench/workbench";
import { initCommandPalette } from "../src/ui/workbench/commandPalette";
import { EventBus } from "../src/core/event-bus";
import { createChatAnnotationsApi } from "../src/chat/annotations";
import { projectRunEventToSession } from "../extensions/dev.langchain-chat/programmatic-session.js";
import { registerFilesPanel, openPathInInspector, getProvider } from "../extensions/dev.tools/files-panel.js";
import { registerContextPanel } from "../extensions/dev.tools/context-panel.js";
import { ToolInlineWidget } from "../extensions/dev.tools/tool-calls.js";
import { filePreviews } from "../extensions/dev.tools/file-preview.js";
import { fileReferenceSource } from "../packages/runtime-client/src/file-reference.mjs";
import { createContextFileResource } from "../extensions/dev.tools/context-file-resources.js";
import { restoreToolExecutionContexts } from "../src/chat/tool-execution-context.mjs";

vi.mock("../src/runtime/workbench-adc-workspace.mjs", () => ({
  workbenchAdcWorkspace: () => ({ assert() {}, api: async () => ({ sessions: [] }) }),
  openAdcWorkspace: async () => { throw new Error("Unexpected ADC open"); }
}));
const cleanups = [];
afterEach(async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  filePreviews.forEach(record => { record.saving = false; });
  inspectorRuntime.getItems().forEach(item => inspectorRuntime.close(item.id));
  for (const dispose of cleanups.splice(0).reverse()) await dispose();
  filePreviews.clear(); document.body.replaceChildren(); localStorage.clear();
  vi.unstubAllGlobals(); vi.restoreAllMocks(); delete window.zion;
});

async function setup({ render = false } = {}) {
  const f = await sandboxFilesHarness(); cleanups.push(() => f.close());
  vi.stubGlobal("Blob", NodeBlob);
  vi.stubGlobal("URL", NodeURL);
  const values = new Map([["runtime.mode", "runtime"], ["runtime.baseUrl", "http://files.test"],
    ["sessions.currentId", "session:file"], ["terminal.sessions", []]]);
  const states = new Map(), events = new Map(), commands = new Map(), views = new Map();
  const subscribe = (map, name, callback) => {
    if (!map.has(name)) map.set(name, new Set()); map.get(name).add(callback);
    return { dispose: () => map.get(name).delete(callback) };
  };
  const state = { get: name => values.get(name),
    set(name, value) { values.set(name, value); states.get(name)?.forEach(callback => callback(value)); },
    onDidChange: (name, callback) => subscribe(states, name, callback) };
  window.zion = { state, inspector: inspectorRuntime, notification: { show: vi.fn() },
    events: { emit: (name, data) => events.get(name)?.forEach(callback => callback(data)), on: (name, callback) => subscribe(events, name, callback) },
    commands: { registerCommand(name, callback) { commands.set(name, callback); return { dispose: () => commands.delete(name) }; },
      executeCommand: (name, ...args) => commands.get(name)?.(...args) },
    auxiliaryBar: { registerView(view) { views.set(view.id, view); return { dispose: () => views.delete(view.id) }; } } };
  const requests = [];
  let loseNextSave = false;
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, options = {}) => {
    const url = new URL(String(input)), operation = url.pathname.split("/").pop();
    if (!url.pathname.includes("/files/")) throw new Error(`Unexpected request: ${url.pathname}`);
    requests.push({ operation, input: options.body ? JSON.parse(options.body) : Object.fromEntries(url.searchParams) });
    try {
      const value = await f.api(operation, requests.at(-1).input, { method: options.method || "GET" });
      if (operation === "write" && loseNextSave) { loseNextSave = false; throw new Error("Lost response after durable save"); }
      return new Response(JSON.stringify(value), { status: 200 });
    } catch (error) {
      if (!error.statusCode) throw error;
      return new Response(JSON.stringify({ code: error.code, error: error.message }), { status: error.statusCode });
    }
  });
  bindWorkbenchCore(window.zion);
  const files = registerFilesPanel(), context = registerContextPanel();
  cleanups.push(() => files.dispose(), () => context.dispose());
  if (render) {
    const host = document.createElement("main"); document.body.append(host);
    const workbench = initWorkbench(host); cleanups.push(() => workbench.dispose());
  }
  await vi.waitFor(() => expect(state.get("sandbox.files.workspace")?.workspaceId).toBe("workspace:file-test"));
  const metadata = state.get("sandbox.files.workspace");
  const source = fileReferenceSource({ provider: "sandbox", accountId: f.principal.userId,
    workspaceId: "workspace:file-test", storage: "persistent", path: "/workspace" });
  return { ...f, state, commands, views, requests, fetcher, source, metadata,
    item: id => inspectorRuntime.getItems().find(item => item.id === id),
    loseNextSave() { loseNextSave = true; } };
}

describe("sandbox conversation file preview", () => {
  it("opens the original tool file after Y-document reload through the real file service and saves from the central editor", async () => {
    const f = await setup({ render: true });
    let turn = 0;
    const executor = createAgentExecutor({ runs: new MemoryRunStore(),
      tools: { listTools: async () => f.broker.getToolDefinitions(), invoke: (input, signal) => f.broker.invoke(input, signal) },
      engine: { id: "preview-test", async *streamTurn() {
        if (turn++ === 0) yield { type: "tool.call", call: { id: "write-file", name: "write",
          arguments: { path: "/workspace/note.txt", content: "original\n" } } };
        else yield { type: "text.delta", text: "done" };
      } } });
    const run = executor.execute({ prompt: "write", principal: f.principal, policy: f.policy,
      model: { providerId: "test", modelId: "preview-test" } });
    const events = []; for await (const event of run.events) events.push(event);
    const original = new Y.Doc(), reloaded = new Y.Doc();
    projectRunEventsToYDocument(original, { runId: run.runId, events });
    Y.applyUpdate(reloaded, Y.encodeStateAsUpdate(original));
    const [card] = reloaded.getMap("cards").values();
    expect(card.fileReference.path).toBe("/workspace/note.txt");
    f.state.set("sessions.annotations.session:file", { tools: [card] });
    window.zion.commands.registerCommand("zion.chatCards.getSessionAnnotations", () => ({ tools: [card] }));
    const unexpectedTerminal = vi.fn(() => { throw new Error("File browsing must not create/use terminal"); });
    for (const name of ["terminal.createSession", "terminal.executeCommand", "terminal.refreshSessions"])
      window.zion.commands.registerCommand(name, unexpectedTerminal);
    const widget = new ToolInlineWidget(card.id, "write", {}, true, true, null, "", "session:file").toDOM();
    document.body.append(widget); widget.querySelector(".zion-tool-open-file-button").click();
    await vi.waitFor(() => expect(inspectorRuntime.getActiveItem()?.file.content).toBe("original\n"));
    const id = inspectorRuntime.getActiveItem().id;
    expect(await openPathInInspector("/workspace/note.txt", f.source, { fileReference: card.fileReference })).toBe(id);
    expect(inspectorRuntime.getItems()).toHaveLength(1);
    await f.item(id).actions.find(action => action.id === "edit").run();
    await vi.waitFor(() => expect(inspectorRuntime.getTextEditor(id)?.getView()).toBeTruthy());
    const editor = inspectorRuntime.getTextEditor(id).getView();
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: "edited after reload\n" } });
    await f.item(id).onSave();
    expect((await f.api("read", { path: "/workspace/note.txt" })).content).toBe("edited after reload\n");
    expect(filePreviews.get(id).dirty).toBe(false);
    expect(unexpectedTerminal).not.toHaveBeenCalled();
  }, 30000);

  it("retains drafts on conflicts and confirms a lost save response by replaying the same operation", async () => {
    const f = await setup();
    await writeFile(join(f.root, "draft.txt"), "original");
    const id = await openPathInInspector("/workspace/draft.txt", f.source);
    await f.item(id).actions.find(action => action.id === "edit").run();
    f.item(id).onChange("my draft");
    await writeFile(join(f.root, "draft.txt"), "external");
    await f.item(id).onSave();
    expect(filePreviews.get(id)).toMatchObject({ dirty: true, conflict: true, file: { content: "my draft" } });
    await f.item(id).actions.find(action => action.id === "compare").run();
    f.item(id).actions.find(action => action.id === "use-version").run();
    f.loseNextSave(); await f.item(id).onSave();
    expect(filePreviews.get(id).dirty).toBe(true);
    expect((await f.api("read", { path: "/workspace/draft.txt" })).content).toBe("my draft");
    const before = f.provider.exec.mock.calls.length;
    await f.item(id).onSave();
    expect(f.provider.exec.mock.calls.length).toBe(before);
    expect(filePreviews.get(id).dirty).toBe(false);
    const writes = f.requests.filter(request => request.operation === "write");
    expect(writes.at(-1).input.operation_id).toBe(writes.at(-2).input.operation_id);
  }, 30000);

  it("loads binary image/PDF bytes, HTML/CSS relative assets, Markdown images and no-terminal directories", async () => {
    const f = await setup();
    await mkdir(join(f.root, "docs"));
    const pixel = new Uint8Array([137, 80, 78, 71, 0, 10, 255]);
    await writeFile(join(f.root, "docs", "pixel.png"), pixel);
    await writeFile(join(f.root, "docs", "a.pdf"), Buffer.from("%PDF-1.7\0test"));
    await writeFile(join(f.root, "docs", "unknown.bin"), new Uint8Array([0, 255, 1]));
    await writeFile(join(f.root, "docs", "style.css"), '.hero{background:url("./pixel.png")}');
    await writeFile(join(f.root, "docs", "index.html"), '<link rel="stylesheet" href="style.css"><img src="pixel.png">');
    await writeFile(join(f.root, "docs", "note.md"), "![pixel](./pixel.png)");
    const provider = getProvider(f.source), roots = await provider.listRoots();
    expect(roots.map(root => root.path)).toContain("/workspace");
    expect((await provider.listChildren(roots[0])).children.map(node => node.name)).toContain("docs");
    const image = await provider.readFile(provider.node("/workspace/docs/pixel.png"));
    expect(image.kind).toBe("image"); expect(new Uint8Array(await image.blob.arrayBuffer())).toEqual(pixel);
    const pdf = await provider.readFile(provider.node("/workspace/docs/a.pdf"));
    expect(pdf.kind).toBe("pdf");
    expect((await provider.readFile(provider.node("/workspace/docs/unknown.bin"))).kind).toBe("binary");
    const created = vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:resource-${Math.random()}`);
    const revoked = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const id = await openPathInInspector("/workspace/docs/index.html", f.source);
    const html = await f.item(id).file.prepareHtmlPreview(f.item(id).file.content);
    expect(html).toMatch(/href="blob:resource-/); expect(html).toMatch(/src="blob:resource-/);
    const markdownId = await openPathInInspector("/workspace/docs/note.md", f.source);
    const article = document.createElement("article"); article.innerHTML = '<img src="./pixel.png">'; document.body.append(article);
    await f.item(markdownId).file.hydrateMarkdownPreview(article);
    expect(article.querySelector("img").src).toMatch(/^blob:resource-/);
    inspectorRuntime.close(id); inspectorRuntime.close(markdownId);
    expect(revoked.mock.calls.length).toBe(created.mock.calls.length);
    expect(f.state.get("terminal.sessions")).toEqual([]);
  }, 30000);

  it("keeps source identity isolated and restores only an actual sandbox completion", async () => {
    const account = "account:original", workspaceId = "workspace:original";
    const context = { provider: "sandbox", sourceId: "sandbox:account%3Aoriginal:workspace%3Aoriginal",
      sandboxWorkspace: { accountId: account, workspaceId, sandboxId: "old", epoch: 1, rootPath: "/workspace" } };
    const resource = createContextFileResource({ path: "note.txt", executionContext: context });
    expect(resource.fileReference).toMatchObject({ accountId: account, workspaceId, path: "/workspace/note.txt" });
    const other = createContextFileResource({ path: "note.txt", executionContext: { ...context,
      sandboxWorkspace: { ...context.sandboxWorkspace, accountId: "account:other" } } });
    expect(other.resourceKey).not.toBe(resource.resourceKey);
    const tools = [{ id: "tool:run:call", runId: "run", toolCallId: "call", name: "read" }];
    const restored = restoreToolExecutionContexts(tools, [{ runId: "run", type: "tool.completed",
      data: { callId: "call", ok: true, executionContext: context, fileReference: resource.fileReference } }]);
    expect(restored[0].fileReference).toEqual(resource.fileReference);
  });

  it("preserves input typed during saving and uses one stable tab when an ordinary cloud path is reopened", async () => {
    const f = await setup();
    await writeFile(join(f.root, "typing.txt"), "original");
    const id = await openPathInInspector("/workspace/typing.txt", f.source);
    await f.item(id).actions.find(action => action.id === "edit").run();
    f.item(id).onChange("submitted draft");
    const original = f.fetcher.getMockImplementation();
    let release;
    f.fetcher.mockImplementation(async (input, options) => {
      const response = await original(input, options);
      if (String(input).endsWith("/files/write")) await new Promise(resolve => { release = resolve; });
      return response;
    });
    const saved = f.item(id).onSave();
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    f.item(id).onChange("newer input typed while saving");
    release(); await saved;
    expect(filePreviews.get(id)).toMatchObject({ dirty: true, savedContent: "submitted draft",
      file: { content: "newer input typed while saving" } });
    expect(await openPathInInspector("/workspace/typing.txt", f.source)).toBe(id);
    expect(inspectorRuntime.getItems()).toHaveLength(1);
    expect(f.item(id).file.content).toBe("newer input typed while saving");
  }, 30000);

  it("does not revive a closed loading tab from a delayed byte response and keeps oversized text read-only", async () => {
    const f = await setup();
    await writeFile(join(f.root, "slow.txt"), "late response");
    const original = f.fetcher.getMockImplementation();
    let release;
    f.fetcher.mockImplementation(async (input, options) => {
      const response = await original(input, options);
      if (String(input).includes("/files/bytes")) await new Promise(resolve => { release = resolve; });
      return response;
    });
    const opening = openPathInInspector("/workspace/slow.txt", f.source);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    const id = inspectorRuntime.getActiveItem().id;
    inspectorRuntime.close(id); release(); await opening;
    expect(filePreviews.has(id)).toBe(false);
    expect(inspectorRuntime.getItems()).toHaveLength(0);
    f.fetcher.mockImplementation(original);
    await writeFile(join(f.root, "large.txt"), "x".repeat(4 * 1024 * 1024 + 1));
    const large = await openPathInInspector("/workspace/large.txt", f.source);
    expect(f.item(large).file).toMatchObject({ truncated: true, writable: false, canEdit: false });
    expect(f.item(large).actions.some(action => action.id === "edit")).toBe(false);
  }, 30000);

  it("lets the user confirm an unknown historical source once and remembers its verified file reference", async () => {
    const f = await setup({ render: true });
    await writeFile(join(f.root, "legacy.txt"), "historical file");
    const payload = { path: "/workspace/legacy.txt", sessionId: "session:file", toolCallId: "old-call", runId: "old-run" };
    expect(await f.commands.get("tools.context.openFilePreview")(payload)).toBe(false);
    expect(inspectorRuntime.getActiveItem().file.kind).toBe("source-selection");
    const select = document.querySelector('select[aria-label="文件来源"]');
    expect(select.value).toBe("");
    select.value = f.source; select.dispatchEvent(new Event("change", { bubbles: true }));
    const button = [...document.querySelectorAll("button")].find(button => button.textContent === "打开文件");
    button.click();
    await vi.waitFor(() => expect(f.state.get("sessions.contextResources.session:file")?.[0]?.fileReference?.path).toBe("/workspace/legacy.txt"));
    const saved = f.state.get("sessions.contextResources.session:file");
    f.state.set("sessions.contextResources.session:file", JSON.parse(JSON.stringify(saved)));
    expect(await f.commands.get("tools.context.openFilePreview")(payload)).toBe(true);
    expect(inspectorRuntime.getItems()).toHaveLength(1);
    expect(inspectorRuntime.getActiveItem().file.content).toBe("historical file");
  }, 30000);

  it("persists completion provenance and Bash artifacts through live forwarding and annotation replay", async () => {
    const values = new Map(), events = new EventBus();
    const state = { get: key => values.get(key), set: (key, value) => values.set(key, value) };
    const commands = { registerCommand: () => ({ dispose() {} }), executeCommand: () => null };
    const zion = { state, events, commands }, annotations = createChatAnnotationsApi(zion);
    const reference = { provider: "sandbox", accountId: "account:original", workspaceId: "workspace:original",
      path: "/workspace/report.html", storage: "persistent" };
    const executionContext = { provider: "sandbox", sourceId: fileReferenceSource(reference),
      sandboxWorkspace: { accountId: reference.accountId, workspaceId: reference.workspaceId, sandboxId: "old", epoch: 1, rootPath: "/workspace" } };
    try {
      const requested = { runId: "run:live", type: "tool.requested", data: { callId: "call", name: "Bash", arguments: { command: "make report" } } };
      const completed = { runId: "run:live", type: "tool.completed", data: { callId: "call", ok: true,
        executionContext, artifacts: [{ id: "artifact", fileReference: reference }] } };
      await projectRunEventToSession(zion, "live", requested, { documentWriter: false });
      await projectRunEventToSession(zion, "live", completed, { documentWriter: false });
      const stored = JSON.parse(JSON.stringify(state.get("sessions.annotations.live").tools[0]));
      expect(stored).toMatchObject({ executionContext, artifacts: [{ fileReference: reference }] });
      await projectRunEventToSession(zion, "live", requested, { documentWriter: false, replay: true });
      expect(state.get("sessions.annotations.live").tools[0].executionContext).toEqual(executionContext);
      await projectRunEventToSession(zion, "live", completed, { documentWriter: false, replay: true });
      expect(state.get("sessions.annotations.live").tools[0]).toMatchObject({ executionContext,
        artifacts: [{ fileReference: reference }] });
    } finally { annotations.dispose(); }
  });

  it("uses the same independent cloud source in Files and the command palette with zero terminals", async () => {
    const f = await setup();
    const sources = await f.commands.get("tools.files.listSources")();
    expect(sources.filter(source => source.id === f.source)).toHaveLength(1);
    initCommandPalette();
    await f.commands.get("commandPalette.openFilesPicker")();
    const choices = [...document.querySelectorAll(".zion-cmdk-item")];
    const cloud = choices.filter(choice => choice.textContent.includes("云工作区"));
    expect(cloud).toHaveLength(1);
    cloud[0].click();
    expect(f.state.get("terminal.sessions")).toEqual([]);
  }, 30000);
});
