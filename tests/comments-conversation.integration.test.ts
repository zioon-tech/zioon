import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorCore } from "../src/editor/EditorCore";
import { EditorView } from "@codemirror/view";
import fs from "node:fs";
import { captureDocumentInput } from "../src/chat/document-input";
import { createChatRuntime } from "../src/chat/runtime";
import { parseMessages } from "../src/chat/doc";
import { createChatAnnotationsApi } from "../src/chat/annotations";
import { conversationLineRanges } from "../src/chat/session-document-format.js";
import { createSessionModelSelection } from "../extensions/dev.langchain-chat/session-model-selection.js";
import { installZionIcons } from "../src/ui/icons";
import { roles } from "../extensions/dev.roles/roles.js";

const originalZion = window.zion;
const originalIcons = window.zionIcons;
const cleanups: Array<() => void> = [];

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

async function createPanel(options: { resolveModel?: () => unknown; threads?: number; secondResolved?: boolean; summary?: string; storage?: any; cold?: boolean; seedDraft?: string; threadId?: string; body?: string; stateEvents?: boolean; onAttach?: (core: EditorCore) => void } = {}) {
  localStorage.clear();
  vi.resetModules();
  if (options.storage) vi.doMock("../extensions/dev.session-manager/storage/idb.js", () => options.storage);
  const source = "user 审阅这个结论\nassistant 需要核对的内容";
  const quote = "需要核对的内容";
  const sourceHost = document.createElement("div");
  document.body.appendChild(sourceHost);
  const sourceCore = new EditorCore(sourceHost, source, "panel-main");
  sourceCore.setSessionId("source-session");
  const sourceEditor = {
    panelId: "panel-main", sessionId: "source-session",
    getView: () => sourceCore.view,
  };
  const threadId = options.threadId || "thread-a";
  const thread = {
    id: threadId, sessionId: "source-session", parentSessionId: "source-session",
    threadSessionId: `comment:${threadId}`, panelId: "panel-main",
    anchorKind: "range", from: source.indexOf(quote), to: source.length,
    anchorText: quote, quote, body: options.body ?? "user 请解释这里的依据",
    summary: options.summary || "",
    createdAt: 1, updatedAt: 1, sourceContextText: source,
  };
  if (options.cold) {
    delete (thread as any).body;
    delete (thread as any).sourceContextText;
    delete (thread as any).summary;
  }
  if (options.seedDraft) localStorage.setItem("zion.comments.pendingDraft.thread-a",
    JSON.stringify({ ...thread, body: options.seedDraft }));
  localStorage.setItem("zion.comments.threads.v1", JSON.stringify([
    thread, ...(options.threads === 2 ? [{ ...thread, id: "thread-b", threadSessionId: "comment:thread-b", resolved: !!options.secondResolved }] : [])
  ]));
  const states = new Map<string, any>([
    ["ui.editorTabs.activeSessionId", "source-session"],
    ["chat.activeModel", { providerId: "test", modelId: "model" }],
    ["chat.thinkingVisible", true],
    ["sessions.ready", true], ["workbench.pluginsReady", true],
  ]);
  const commands = new Map<string, (...args: any[]) => any>();
  const stateListeners = new Map<string, Set<(...args: any[]) => void>>();
  const handlers = new Map<string, Set<(event: any) => void>>();
  const attached = new Map<string, EditorCore>();
  const emit = (name: string, event?: any) => {
    for (const fn of handlers.get(name) || []) fn(event);
  };
  let definition: any;
  let selectionItem: any;
  const llm = vi.fn(async () => {});
  const runs = new Map<string, any>();
  window.zion = {
    runs: {
      get: (id: string) => runs.get(id),
      start: (record: any) => runs.set(record.id, record),
      recordEvent: vi.fn(),
    },
    state: {
      get: (name: string) => states.get(name),
      set: (name: string, value: any) => {
        const previous = states.get(name);
        states.set(name, value);
        if (options.stateEvents && !Object.is(value, previous)) {
          for (const listener of stateListeners.get(name) || []) listener(value, previous);
        }
      },
      onDidChange: (name: string, listener: (...args: any[]) => void) => {
        const listeners = stateListeners.get(name) || new Set();
        listeners.add(listener); stateListeners.set(name, listeners);
        return { dispose: () => listeners.delete(listener) };
      },
    },
    commands: {
      registerCommand: (name: string, fn: (...args: any[]) => any) => {
        commands.set(name, fn);
        return { dispose: () => commands.delete(name) };
      },
      executeCommand: (name: string, ...args: any[]) => commands.get(name)?.(...args),
    },
    events: {
      emit,
      on: (name: string, fn: (event: any) => void) => {
        const set = handlers.get(name) || new Set();
        set.add(fn); handlers.set(name, set);
        return { dispose: () => set.delete(fn) };
      },
    },
    editor: {
      attachEditor: (core: EditorCore, panelId: string) => {
        attached.set(panelId, core);
        options.onAttach?.(core);
        return {
          panelId, sessionId: panelId.replace("comments:", "comment:"),
          getView: () => core.view, setSessionId: () => {},
          getValue: () => core.view.state.doc.toString(),
          getCursor: () => {
            const position = core.view.state.selection.main.head;
            const line = core.view.state.doc.lineAt(position);
            return { line: line.number - 1, ch: position - line.from };
          },
          addVisualExtension: (extension: any) => core.addExternalExtension(extension),
        };
      },
      detachEditor: (panelId: string) => attached.delete(panelId),
      getEditorForView: (view: any) => view === sourceCore.view ? sourceEditor : null,
      registerDecorator: () => ({ dispose() {} }),
      selectionToolbar: { registerItem: item => { selectionItem = item; return { dispose() {} }; } },
    },
    models: { getProvider: () => ({ resolve: options.resolveModel || (async () => ({})) }) },
    llm: { runStream: llm },
    chat: { isStreaming: (sid: string) => !!states.get(`chat.runs.${sid}`)?.streaming },
    panels: {
      list: () => [{ id: "panel-main", activeTabId: "source-session" }],
      getActivePanelId: () => "panel-main",
      getEditor: () => sourceEditor,
      getEditorBySession: () => sourceEditor,
      focus: () => {},
    },
    auxiliaryBar: {
      registerView: (view: any) => { definition = view; return { dispose() {} }; },
      activateView: () => {},
    },
    inspector: { registerTextEditorDecorator: () => ({ dispose() {} }) },
    menus: { register: () => ({ dispose() {} }) },
    activityBar: { registerItem: () => ({ dispose() {} }) },
    notification: { show: vi.fn() },
    window: { activeEditor: sourceEditor },
  } as any;
  const annotations = createChatAnnotationsApi({
    state: window.zion.state, events: window.zion.events, commands: window.zion.commands,
  });
  cleanups.push(() => annotations.dispose());
  const { activate } = await import("../extensions/dev.comments/main.js");
  const plugin = await activate({ subscriptions: [] });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const panel = definition.component.render(host);
  cleanups.push(() => { panel.dispose(); plugin.dispose(); sourceCore.dispose(); });
  const toggle = host.querySelector<HTMLButtonElement>(".zion-comments-quote-toggle")!;
  expect(toggle).toBeTruthy();
  toggle.click();
  await vi.waitFor(() => expect(attached.get(`comments:${threadId}`)).toBeTruthy());
  const editor = attached.get(`comments:${threadId}`)!;
  // Opening the editor may schedule a focus transaction in the next frame.
  await new Promise(resolve => setTimeout(resolve, 40));
  const send = () => host.querySelector<HTMLButtonElement>(".js-comments-run")!.click();
  const finish = (status: "completed" | "failed" = "completed") => {
    states.set("chat.runs.comment:thread-a", {
      runId: "run-comment", streaming: false, awaiting: status === "completed",
      error: status === "failed", aborted: false,
    });
    emit(status === "completed" ? "chat/runFinished" : "chat/runError", {
      sessionId: "comment:thread-a", runId: "run-comment", error: status === "failed" ? "upstream unavailable" : undefined,
    });
  };
  const runtime = createChatRuntime({
    state: window.zion.state, events: window.zion.events, getSessionId: () => "source-session"
  } as any);
  commands.set("chat.stop", sid => runtime.stopSession(sid));
  const sourceCode = fs.readFileSync("extensions/dev.langchain-chat/main.js", "utf8");
  const begin = sourceCode.indexOf("  const doRun = async");
  const end = sourceCode.indexOf("  // 注册命令", begin);
  const installSharedSubmit = (performRun: any, overrides: any = {}) => {
    const globals = {
      accountCan: () => true, getEd: (opts: any) => opts.editor,
      getSessionId: (opts: any) => opts?.sessionId || "source-session",
      getPanelSessionId: () => "source-session",
      getRunState: runtime.getRunState, interactivePreparations: new Map(), crypto,
      beginConversationViewportFollow() {}, window, runtime,
      pendingRecoveryRuns: new Map(), recoverInteractiveRuntimeRun() {}, performRun,
      captureDocumentInput, captureInteractiveRuntimeAccount: () => null,
      captureExecutionTarget: () => null, hydrateRemoteAnnotations: async (value: any) => value,
      parseMessages, conversationLineRanges, ...overrides
    };
    const factory = new Function(...Object.keys(globals), sourceCode.slice(begin, end) + "return doRun;");
    commands.set("chat.run", factory(...Object.values(globals)));
  };
  const installRuntimeSubmit = (events: any[], result: any = { status: "completed" }, fullPath: any = null) => {
    let mockRun = 0;
    const createHandle = vi.fn(fullPath?.createHandle || (async () => {
      const runId = fullPath ? `runtime-comment-${++mockRun}` : "runtime-comment";
      return {
        runId, attemptId: "attempt", model: { providerId: "plugin", modelId: "model" },
        events: (async function* () { for (const event of events) yield { runId, ...event }; })(),
        completion: Promise.resolve(result), detach: vi.fn(), abort: vi.fn(),
      };
    }));
    const start = sourceCode.indexOf("  const runInteractiveThroughRuntime = async");
    const stop = sourceCode.indexOf("  const pendingRecoveryRuns", start);
    const globals = {
      window, runtime, parseMessages, createInteractiveRuntimeHandle: createHandle,
      loadRuntimeModelProfiles: async () => [],
      findRuntimeModelProfile: () => null,
      mergeRuntimeModelProfileConfig: (value: any) => value,
      prepareInteractiveRuntimeMessages: async ({ messages }: any) => messages,
      resolveSessionTitleForRun: () => "comment",
      includeTerminalContextForRuntime: () => true,
      runtimeSkillsMetadata: () => ({}), markRuntimeReachable() {},
      interactiveRuntimeOwnerRuns: new Set(), interactiveRuntimeObservers: new Map(),
      resolveRunDisplayName: () => "comment",
      setRunState: runtime.setRunState, scheduleDocLineVisible() {},
      projectRunEventToSession: vi.fn(() => { throw new Error("Comment used main document writer"); }),
    };
    const throughRuntime = new Function(...Object.keys(globals), sourceCode.slice(start, stop) + "return runInteractiveThroughRuntime;")(...Object.values(globals));
    if (fullPath) {
      const performStart = sourceCode.indexOf("  const performRun = async");
      const performEnd = sourceCode.indexOf("  const doRun = async", performStart);
      const performGlobals = {
        window, getEd: (opts: any) => opts.editor,
        getSessionId: (opts: any) => opts.sessionId, getPanelSessionId: () => "source-session",
        ensureActiveModel() {}, defaultModelReady: Promise.resolve(),
        normalizeThinkingEffort: () => "auto", getResolvedModelSnapshot: (model: any) => model,
        getRunState: runtime.getRunState, captureDocumentInput,
        modelSelection: fullPath.modelSelection,
        readInteractiveRuntimeConfig: () => ({ mode: "runtime", baseUrl: fullPath.baseUrl || "http://runtime.test" }),
        loadRuntimeModelProfiles: async () => [],
        readChatBoolDefaultTrue: () => false,
        interactiveRuntimeEligibility: () => ({ eligible: true }),
        shouldUseInteractiveRuntime: async () => true,
        runInteractiveThroughRuntime: throughRuntime,
      };
      const perform = new Function(...Object.keys(performGlobals), sourceCode.slice(performStart, performEnd) + "return performRun;")(...Object.values(performGlobals));
      installSharedSubmit(perform);
    } else installSharedSubmit((opts: any, preparation: any) => throughRuntime({
      opts, preparation, ed: opts.editor, sid: opts.sessionId, panelId: opts.panelId,
      cursor: preparation.inputSnapshot.cursor, messages: preparation.inputSnapshot.messages,
      tools: [{ function: { name: "read" } }], runModel: { providerId: "plugin", modelId: "model" },
      requestSource: "comments", runtimeConfig: { baseUrl: "http://runtime.test" },
      documentAnchor: preparation.documentAnchor,
      reconstructHistory: async (messages: any) => messages, autoScrollAssistant: false,
    }));
    return createHandle;
  };
  const installRecovery = (events: any[], remoteRun: any) => {
    const observe = vi.fn(async ({ onRun, onEvent }: any) => {
      await onRun(remoteRun);
      for (const event of events) await onEvent({ runId: remoteRun.id, ...event });
      return { run: remoteRun };
    });
    const abort = vi.fn(async () => {});
    const start = sourceCode.indexOf("  const pendingRecoveryRuns");
    const stop = sourceCode.indexOf("  const recoverInteractiveRuntimeRuns", start);
    const globals = {
      window, runtime, interactivePreparations: new Map(),
      interactiveRuntimeOwnerRuns: new Set(), interactiveRuntimeObservers: new Map(),
      readInteractiveRuntimeConfig: () => ({ baseUrl: "http://runtime.test" }),
      observeInteractiveRuntimeRun: observe, abortInteractiveRuntimeRun: abort,
      setRunState: runtime.setRunState,
      projectRunEventToSession: vi.fn(() => { throw new Error("Comment used main document writer"); }),
    };
    const recover = new Function(...Object.keys(globals), sourceCode.slice(start, stop) + "return recoverInteractiveRuntimeRun;")(...Object.values(globals));
    return { recover, observe, abort };
  };
  return { host, editor, commands, states, send, finish, llm, emit, attached, selectionItem, installSharedSubmit, installRuntimeSubmit, installRecovery, runtime, sourceCore, annotations, runs };
}

afterEach(() => {
  for (const dispose of cleanups.splice(0).reverse()) dispose();
  document.body.replaceChildren();
  localStorage.clear();
  window.zion = originalZion;
  window.zionIcons = originalIcons;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.doUnmock("../extensions/dev.session-manager/storage/idb.js");
});

async function useRemoteModelSelection(h: Awaited<ReturnType<typeof createPanel>>, model: any) {
  const { readRemoteSessionMetadata } = await import("../extensions/dev.session-manager/storage/remote.js");
  h.states.set("chat.defaultModel", model);
  h.states.set("sessions.meta.source-session", { model });
  return createSessionModelSelection({
    state: window.zion.state, getSessionId: () => "source-session",
    loadMeta: async (id: string) => (await readRemoteSessionMetadata(id)).meta,
    patchMeta: async () => { throw new Error("A registered comment must already have its model"); },
  });
}

describe("comment editor shared navigation", () => {
  it.each(["MacIntel", "Win32"])("keeps role navigation aligned with the main editor on %s", async (platform) => {
    vi.spyOn(window.navigator, "platform", "get").mockReturnValue(platform);
    const body = "user first\nfirst body\nassistant second\nsecond body\nuser third";
    const h = await createPanel({ body, onAttach: core => core.addExternalExtension(roles()) });
    h.sourceCore.setValue(body);
    h.sourceCore.addExternalExtension(roles());
    for (const core of [h.sourceCore, h.editor]) {
      const view = core.view;
      view.focus();
      view.dispatch({ selection: { anchor: view.state.doc.line(4).from + 2 } });
      const modifiers = platform === "MacIntel" ? { altKey: true } : { ctrlKey: true };
      const up = new KeyboardEvent("keydown", {
        key: "ArrowUp", code: "ArrowUp", keyCode: 38,
        ...modifiers, bubbles: true, cancelable: true
      });
      view.contentDOM.dispatchEvent(up);
      expect(up.defaultPrevented).toBe(true);
      expect(view.state.selection.main.head).toBe(view.state.doc.line(3).from);
      const down = new KeyboardEvent("keydown", {
        key: "ArrowDown", code: "ArrowDown", keyCode: 40,
        ...modifiers, shiftKey: true, bubbles: true, cancelable: true
      });
      view.contentDOM.dispatchEvent(down);
      expect(down.defaultPrevented).toBe(true);
      expect(view.state.selection.main.anchor).toBe(view.state.doc.line(3).from);
      expect(view.state.selection.main.head).toBe(view.state.doc.line(5).from);
      expect(core.getValue()).toBe(body);
    }
  });
});

describe("comment panel controls", () => {
  const click = (host: HTMLElement, selector: string) => host.querySelector<HTMLButtonElement>(selector)!.click();
  const rowIds = (host: HTMLElement) => Array.from(host.querySelectorAll<HTMLElement>(".zion-comments-row")).map(row => row.dataset.threadId);
  const selectFilter = (host: HTMLElement, key: string) => {
    click(host, ".js-comments-filter");
    document.querySelector<HTMLButtonElement>(`.zion-comments-menu [data-stat-filter="${key}"]`)!.click();
  };
  const toggleResolved = (host: HTMLElement, threadId?: string) => {
    click(host, `${threadId ? `[data-thread-id="${threadId}"] ` : ""}.js-comments-more`);
    document.querySelector<HTMLButtonElement>('.zion-comments-menu [data-comment-action="resolve"]')!.click();
  };
  it("accepts keyboard input after creating a selected comment and refreshing its panel", async () => {
    const h = await createPanel();
    const source = h.sourceCore.view;
    const text = source.state.doc.toString();
    const from = text.indexOf("需要核对的内容");
    source.focus();
    source.dispatch({ selection: { anchor: from, head: text.length } });
    const thread = h.selectionItem.run({
      view: source, from, to: text.length, selectionText: text.slice(from)
    });
    expect(thread?.id).toBeTruthy();
    await vi.waitFor(() => expect(h.attached.has(`comments:${thread.id}`)).toBe(true));
    const editor = h.attached.get(`comments:${thread.id}`)!;
    await vi.waitFor(() => expect(editor.view.state.doc.toString()).toBe("user "));
    await new Promise(resolve => setTimeout(resolve, 120));
    expect(document.activeElement).toBe(editor.view.contentDOM);
    expect(editor.view.hasFocus).toBe(true);
    expect(editor.view.state.selection.main.head).toBe("user ".length);
    h.emit("comments/changed");
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(h.attached.get(`comments:${thread.id}`)).toBe(editor);
    expect(document.activeElement).toBe(editor.view.contentDOM);
    expect(editor.view.state.selection.main.head).toBe("user ".length);
    const enter = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(editor.view.state.doc.toString()).toBe("user \n");
    expect(source.state.doc.toString()).toBe(text);
  });

  it("keeps the browser selection aligned with an existing draft when the panel refreshes", async () => {
    const h = await createPanel();
    const view = h.editor.view;
    view.focus();
    view.dispatch({ selection: { anchor: 10, head: 5 } });
    h.emit("comments/changed");
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(document.activeElement).toBe(view.contentDOM);
    expect(view.state.selection.main.anchor).toBe(10);
    expect(view.state.selection.main.head).toBe(5);
    const selection = document.getSelection()!;
    expect(view.posAtDOM(selection.anchorNode!, selection.anchorOffset)).toBe(10);
    expect(view.posAtDOM(selection.focusNode!, selection.focusOffset)).toBe(5);
  });

  it("keeps source focus when a comment refresh arrives after the user returns to the main editor", async () => {
    const h = await createPanel();
    h.editor.view.focus();
    h.sourceCore.view.focus();
    h.emit("comments/changed");
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(document.activeElement).toBe(h.sourceCore.view.contentDOM);
    expect(h.editor.view.hasFocus).toBe(false);
  });

  it.each([false, true])("deletes a comment and its saved records (pending archive write=%s)", async pendingWrite => {
    const disk = new Map<string, any>();
    const entered = deferred();
    const release = deferred();
    const h = await createPanel({ threads: 2, storage: {
      openSessionsDB: async () => ({}),
      idbGetKV: async (_db: string, key: string) => disk.get(key),
      idbSetKV: async (_db: string, key: string, value: any) => {
        if (pendingWrite && key === "zion.comments.threadRecord.thread-a") {
          entered.resolve();
          await release.promise;
        }
        disk.set(key, value);
      },
      idbDelKV: async (_db: string, key: string) => disk.delete(key)
    } });
    if (pendingWrite) await entered.promise;
    else await vi.waitFor(() => expect(disk.has("zion.comments.threadRecord.thread-a")).toBe(true));
    click(h.host, '[data-thread-id="thread-a"] .js-comments-more');
    const remove = document.querySelector<HTMLButtonElement>('[data-comment-action="delete"]');
    expect(remove).toBeTruthy();
    remove!.click();
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-b"]));
    release.resolve();
    if (pendingWrite) await new Promise(resolve => setTimeout(resolve, 60));
    expect(h.attached.has("comments:thread-a")).toBe(false);
    expect(JSON.parse(localStorage.getItem("zion.comments.threads.v1") || "[]").map(thread => thread.id)).toEqual(["thread-b"]);
    const sourceText = h.sourceCore.view.state.doc.toString();
    expect(h.commands.get("comments.getSourceAnchors")!({ sessionId: "source-session", sourceText }).map(anchor => anchor.id)).toEqual(["thread-b"]);
    await vi.waitFor(() => {
      expect(disk.has("zion.comments.threadRecord.thread-a")).toBe(false);
      expect(disk.has("zion.comments.threadPayload.thread-a")).toBe(false);
      expect(disk.get("zion.comments.threadRecordIds.v1")).not.toContain("thread-a");
    });
    await vi.waitFor(() => expect(document.activeElement).toBe(h.host.querySelector(".js-comments-filter")));
    h.emit("comments/changed");
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(rowIds(h.host)).toEqual(["thread-b"]);
    expect(h.sourceCore.view.state.doc.toString()).toBe(sourceText);
  });

  it("stops a deleted comment's active run and ignores its late completion", async () => {
    const h = await createPanel({ threads: 2 });
    const completion = deferred<any>();
    const run = vi.fn(() => completion.promise);
    const stop = vi.fn();
    h.commands.set("chat.run", run);
    h.commands.set("chat.stop", stop);
    h.send();
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    click(h.host, '[data-thread-id="thread-a"] .js-comments-more');
    document.querySelector<HTMLButtonElement>('[data-comment-action="delete"]')!.click();
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-b"]));
    expect(stop).toHaveBeenCalledWith("comment:thread-a");
    expect(h.attached.has("comments:thread-a")).toBe(false);
    completion.resolve({ status: "aborted" });
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(rowIds(h.host)).toEqual(["thread-b"]);
    expect(JSON.parse(localStorage.getItem("zion.comments.threads.v1") || "[]").some(thread => thread.id === "thread-a")).toBe(false);
  });

  it("filters resolved comments, keeps zero-count filters usable, and restores reopened comments", async () => {
    const h = await createPanel({ threads: 2, secondResolved: true });
    expect(rowIds(h.host)).toEqual(["thread-a", "thread-b"]);
    expect(h.host.querySelector(".js-comments-filter")?.textContent).toContain("All comments");
    selectFilter(h.host, "open");
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-a"]));
    expect(rowIds(h.host)).toEqual(["thread-a"]);
    expect(h.host.querySelector(".js-comments-filter")?.textContent).toContain("Open comments");
    toggleResolved(h.host);
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual([]));
    click(h.host, ".js-comments-filter");
    expect(document.querySelector<HTMLButtonElement>('[data-stat-filter="open"]')?.disabled).toBe(false);
    expect(document.querySelector('[data-stat-filter="resolved"] .zion-comments-filter-count')?.textContent).toBe("2");
    document.querySelector<HTMLButtonElement>('[data-stat-filter="resolved"]')!.click();
    await vi.waitFor(() => expect(rowIds(h.host)).toHaveLength(2));
    click(h.host, ".js-comments-filter");
    expect(document.activeElement).toBe(document.querySelector('[data-stat-filter="resolved"]'));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    selectFilter(h.host, "open");
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual([]));
    expect(h.host.querySelector(".zion-comments-empty-action")).toBeTruthy();
    selectFilter(h.host, "resolved");
    await vi.waitFor(() => expect(rowIds(h.host)).toHaveLength(2));
    toggleResolved(h.host, "thread-a");
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-b"]));
    expect(document.activeElement).toBe(h.host.querySelector(".js-comments-filter"));
    selectFilter(h.host, "open");
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-a"]));
    selectFilter(h.host, "all");
    await vi.waitFor(() => expect(rowIds(h.host)).toHaveLength(2));
    expect(h.attached.get("comments:thread-a")?.view.state.doc.toString()).toContain("请解释这里的依据");
  });

  it("reveals a resolved comment from its source anchor without a second comment list", async () => {
    const h = await createPanel({ threads: 2, secondResolved: true });
    selectFilter(h.host, "open");
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-a"]));
    window.dispatchEvent(new CustomEvent("zion:comments-thread-located", { detail: { threadId: "thread-b", source: "anchor" } }));
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-b"]));
    expect(h.host.querySelector(".js-comments-filter")?.textContent).toContain("Resolved");
  });

  it("opens a short preview into the existing draft and keeps sending in the header", async () => {
    const summary = "# Evidence\n\n**Confirmed** [source](https://example.com)\n\n" + "Full retained summary. ".repeat(30);
    const h = await createPanel({ summary });
    expect(h.host.querySelector(".zion-comments-composer-actions")).toBeNull();
    expect(h.host.querySelector(".zion-comments-editor-header .js-comments-run")).toBeTruthy();
    click(h.host, ".zion-comments-quote-toggle");
    await vi.waitFor(() => expect(h.host.querySelectorAll(".zion-comments-row.is-expanded")).toHaveLength(0));
    const preview = h.host.querySelector<HTMLButtonElement>(".zion-comments-summary")!;
    expect(preview.textContent).toContain("Evidence Confirmed source");
    expect(preview.textContent!.length).toBeLessThanOrEqual(180);
    expect(preview.querySelector("a, button")).toBeNull();
    expect(h.commands.get("comments.listThreadRelations")!()[0].summary).toBe(summary);
    expect(h.host.querySelector<HTMLButtonElement>(".js-comments-run")!.hidden).toBe(true);
    preview.click();
    await vi.waitFor(() => expect(h.host.querySelector('[data-thread-id="thread-a"].is-expanded')).toBeTruthy());
    expect(h.attached.get("comments:thread-a")?.view.state.doc.toString()).toContain("请解释这里的依据");
    expect(h.llm).not.toHaveBeenCalled();
  });

  it("reveals the reply once on preview expansion without restoring the old top position", async () => {
    const body = "user 问题\n\nassistant " + "完整的历史回答\n".repeat(80) + "\nuser 后续草稿";
    const parentRevealCounts = new Map<EditorCore, number>();
    const scrollWrites = new Map<EditorCore, number[]>();
    const h = await createPanel({
      body, stateEvents: true,
      onAttach(core) {
        let scrollTop = 0;
        const writes: number[] = [];
        scrollWrites.set(core, writes);
        Object.defineProperties(core.view.scrollDOM, {
          scrollHeight: { configurable: true, value: 1200 },
          clientHeight: { configurable: true, value: 300 },
          scrollTop: {
            configurable: true,
            get: () => scrollTop,
            set: (value: number) => { scrollTop = value; writes.push(value); },
          },
        });
        // A real geometry measurement moves only this editor's scroller.
        vi.spyOn(core.view, "coordsAtPos").mockReturnValue(new DOMRect(0, 1176, 1, 24));
        vi.spyOn(core.view.scrollDOM, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 300));
        core.addExternalExtension(EditorView.updateListener.of(update => {
          if (update.transactions.some(tr => tr.scrollIntoView)) {
            parentRevealCounts.set(core, (parentRevealCounts.get(core) || 0) + 1);
          }
        }));
      },
    });
    click(h.host, ".zion-comments-quote-toggle");
    await vi.waitFor(() => expect(h.host.querySelector(".zion-comments-row.is-expanded")).toBeNull());
    const list = h.host.querySelector<HTMLElement>(".zion-comments-list")!;
    list.scrollTop = 130;
    h.sourceCore.view.scrollDOM.scrollTop = 40;
    const preview = h.host.querySelector<HTMLButtonElement>(".zion-comments-summary")!;
    preview.focus();
    preview.click();
    await vi.waitFor(() => {
      const editor = h.attached.get("comments:thread-a")!;
      expect(editor).not.toBe(h.editor);
      expect(editor.view.state.selection.main.head).toBe(body.lastIndexOf("user ") + 5);
    });
    const editor = h.attached.get("comments:thread-a")!;
    await new Promise(resolve => setTimeout(resolve, 220));
    expect(editor.view.state.doc.toString()).toBe(body);
    expect(editor.view.scrollDOM.scrollTop).toBe(900);
    expect(parentRevealCounts.get(editor) || 0).toBe(0);
    const writes = scrollWrites.get(editor)!;
    expect(writes.slice(writes.indexOf(900))).not.toContain(0);
    expect(h.host.querySelector<HTMLElement>(".zion-comments-list")!.scrollTop).toBe(130);
    expect(h.sourceCore.view.scrollDOM.scrollTop).toBe(40);
    expect(document.activeElement).toBe(editor.view.contentDOM);
  });

  it("hydrates a cold preview before moving to its reply and never steals a later cursor move", async () => {
    const read = deferred<any>();
    const disk = new Map<string, any>();
    const storage = {
      openSessionsDB: async () => {},
      idbGetKV: async (_db: string, key: string) => key.endsWith("threadPayload.thread-a")
        ? read.promise : disk.get(key),
      idbSetKV: async (_db: string, key: string, value: any) => disk.set(key, value),
      idbDelKV: async (_db: string, key: string) => disk.delete(key),
    };
    const h = await createPanel({ cold: true, storage, stateEvents: true });
    click(h.host, ".zion-comments-quote-toggle");
    await vi.waitFor(() => expect(h.host.querySelector(".zion-comments-row.is-expanded")).toBeNull());
    click(h.host, ".zion-comments-summary");
    await vi.waitFor(() => expect(h.attached.get("comments:thread-a")).toBeTruthy());
    const editor = h.attached.get("comments:thread-a")!;
    expect(editor.view.state.doc.toString()).toBe("");
    const body = "user 原来的问题\nassistant 已保存的完整回答\n\nuser 继续讨论";
    read.resolve({ body });
    await vi.waitFor(() => expect(editor.view.state.selection.main.head).toBe(body.lastIndexOf("user ") + 5));
    expect(editor.view.state.doc.toString()).toBe(body);
    editor.view.dom.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    editor.view.dispatch({ selection: { anchor: 5 } });
    await new Promise(resolve => setTimeout(resolve, 220));
    expect(editor.view.state.selection.main.head).toBe(5);
    expect(editor.view.state.doc.toString()).toBe(body);
  });

  it("opens a retained running editor without creating a user turn inside its answer", async () => {
    const body = "user 问题\nassistant 正在继续回答";
    const h = await createPanel({ body, stateEvents: true });
    h.states.set("chat.runs.comment:thread-a", { streaming: true });
    h.editor.view.dispatch({ selection: { anchor: 5 } });
    click(h.host, ".zion-comments-quote-toggle");
    await vi.waitFor(() => expect(h.host.querySelector(".zion-comments-row.is-expanded")).toBeNull());
    click(h.host, ".zion-comments-summary");
    await vi.waitFor(() => expect(document.activeElement).toBe(h.editor.view.contentDOM));
    expect(h.attached.get("comments:thread-a")).toBe(h.editor);
    expect(h.editor.view.state.doc.toString()).toBe(body);
    expect(h.editor.view.state.selection.main.head).toBe(5);
  });

  it("fills focus mode with one editor, preserves drafts and cursors, and restores the list", async () => {
    const h = await createPanel({ threads: 2 });
    const style = document.createElement("style");
    style.textContent = fs.readFileSync("extensions/dev.comments/styles.css", "utf8");
    document.head.appendChild(style);
    cleanups.push(() => style.remove());
    const list = h.host.querySelector<HTMLElement>(".zion-comments-list")!;
    list.scrollTop = 170;
    h.editor.view.dispatch({
      changes: { from: h.editor.view.state.doc.length, insert: "\nuser 草稿 A" },
      selection: { anchor: 4, head: 8 },
    });
    Object.defineProperties(h.editor.view.scrollDOM, {
      scrollHeight: { configurable: true, value: 1200 },
      clientHeight: { configurable: true, value: 300 },
    });
    h.editor.view.scrollDOM.scrollTop = 123;
    const originalDraft = h.editor.view.state.doc.toString();
    click(h.host, ".js-comments-item-focus");
    await vi.waitFor(() => expect(h.host.querySelector(".zion-comments-panel.is-focused")).toBeTruthy());
    expect(rowIds(h.host)).toEqual(["thread-a"]);
    expect(h.host.querySelector(".zion-comments-quote-toggle")).toBeNull();
    expect(h.host.querySelector(".zion-comments-editor-header .js-comments-run")).toBeTruthy();
    expect(h.host.querySelector(".zion-comments-position")?.textContent).toBe("1 / 2");
    expect(h.host.querySelector<HTMLButtonElement>(".js-comments-previous")!.disabled).toBe(true);
    const focusedList = h.host.querySelector<HTMLElement>(".zion-comments-list")!;
    expect(focusedList.scrollTop).toBe(0);
    expect(focusedList.style.getPropertyValue("--zion-comments-end-spacer")).toBe("");
    expect(h.host.querySelector<HTMLElement>(".zion-comments-row")!.style.marginTop).toBe("");
    expect(getComputedStyle(focusedList).overflow).toBe("hidden");
    expect(getComputedStyle(h.editor.view.dom).maxHeight).toBe("none");
    expect(getComputedStyle(h.editor.view.dom).flex).toBe("1 1 0px");
    expect(getComputedStyle(h.editor.view.scrollDOM).overflow).toBe("auto");
    expect(getComputedStyle(h.editor.view.scrollDOM).maxHeight).toBe("none");
    expect(h.attached.get("comments:thread-a")).toBe(h.editor);
    click(h.host, ".js-comments-next");
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-b"]));
    expect(h.host.querySelector(".zion-comments-position")?.textContent).toBe("2 / 2");
    expect(h.host.querySelector<HTMLButtonElement>(".js-comments-next")!.disabled).toBe(true);
    expect(document.activeElement).toBe(h.host.querySelector(".js-comments-previous"));
    const second = h.attached.get("comments:thread-b")!;
    second.view.dispatch({
      changes: { from: second.view.state.doc.length, insert: "\nuser 草稿 B" },
      selection: { anchor: 6 },
    });
    click(h.host, ".js-comments-previous");
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-a"]));
    expect(h.attached.get("comments:thread-a")).toBe(h.editor);
    expect(h.editor.view.state.doc.toString()).toBe(originalDraft);
    expect(h.editor.view.state.selection.main.anchor).toBe(4);
    expect(h.editor.view.state.selection.main.head).toBe(8);
    expect(h.editor.view.scrollDOM.scrollTop).toBe(123);
    click(h.host, ".js-comments-next");
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-b"]));
    expect(h.attached.get("comments:thread-b")).toBe(second);
    expect(second.view.state.doc.toString()).toContain("草稿 B");
    expect(second.view.state.selection.main.head).toBe(6);
    click(h.host, ".js-comments-item-focus");
    await vi.waitFor(() => expect(h.host.querySelector(".zion-comments-panel.is-focused")).toBeNull());
    expect(rowIds(h.host)).toEqual(["thread-a", "thread-b"]);
    expect(h.host.querySelectorAll(".zion-comments-row.is-expanded")).toHaveLength(1);
    expect(h.host.querySelector('[data-thread-id="thread-a"].is-expanded')).toBeTruthy();
    expect(h.host.querySelector<HTMLElement>(".zion-comments-list")!.scrollTop).toBe(170);
    expect(h.editor.view.state.doc.toString()).toBe(originalDraft);
  });

  it("keeps focus independent of source scrolling and follows an explicitly opened anchor", async () => {
    const h = await createPanel({ threads: 2 });
    click(h.host, ".js-comments-item-focus");
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-a"]));
    click(h.host, ".js-comments-next");
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-b"]));
    h.sourceCore.view.scrollDOM.scrollTop = 360;
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    h.states.set("comments.activeThreadId", "");
    window.dispatchEvent(new CustomEvent("zion:comments-viewport-changed", { detail: { sessionId: "source-session" } }));
    h.emit("comments/changed");
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(rowIds(h.host)).toEqual(["thread-b"]);
    expect(h.host.querySelector<HTMLElement>(".zion-comments-list")!.scrollTop).toBe(0);
    expect(h.sourceCore.view.scrollDOM.scrollTop).toBe(360);
    window.dispatchEvent(new CustomEvent("zion:comments-thread-located", { detail: { threadId: "thread-a", source: "anchor" } }));
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-a"]));
    expect(h.host.querySelector(".zion-comments-panel.is-focused")).toBeTruthy();
    expect(h.host.querySelector(".zion-comments-position")?.textContent).toBe("1 / 2");
  });

  it("retains a running answer when switching focused comments and keeps stop available on return", async () => {
    const h = await createPanel({ threads: 2 });
    const answer = deferred<any>();
    const run = vi.fn(() => answer.promise);
    const stop = vi.fn();
    h.commands.set("chat.run", run);
    h.commands.set("chat.stop", stop);
    click(h.host, ".js-comments-item-focus");
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-a"]));
    h.send();
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    click(h.host, ".js-comments-next");
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-b"]));
    expect(h.editor.view.dom.isConnected).toBe(false);
    h.editor.view.dispatch({ changes: { from: h.editor.view.state.doc.length, insert: "\nassistant 回答继续" } });
    expect(h.host.textContent).not.toContain("回答继续");
    click(h.host, ".js-comments-previous");
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-a"]));
    expect(h.attached.get("comments:thread-a")).toBe(h.editor);
    expect(h.host.textContent).toContain("回答继续");
    expect(h.host.querySelector<HTMLButtonElement>(".js-comments-run")!.title).toBe("Stop Answer");
    expect(stop).not.toHaveBeenCalled();
    h.send();
    expect(stop).toHaveBeenCalledWith("comment:thread-a");
    answer.resolve({ status: "aborted" });
  });

  it("handles focused resolution and empty filters without losing the exit or navigation controls", async () => {
    const h = await createPanel({ threads: 2, secondResolved: true });
    selectFilter(h.host, "open");
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-a"]));
    click(h.host, ".js-comments-item-focus");
    await vi.waitFor(() => expect(h.host.querySelector(".zion-comments-panel.is-focused")).toBeTruthy());
    toggleResolved(h.host);
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual([]));
    expect(h.host.querySelector(".zion-comments-position")?.textContent).toBe("0 / 0");
    expect(h.host.querySelector<HTMLButtonElement>(".js-comments-previous")!.disabled).toBe(true);
    expect(h.host.querySelector<HTMLButtonElement>(".js-comments-next")!.disabled).toBe(true);
    expect(h.host.querySelector<HTMLButtonElement>(".js-comments-exit-focus")!.disabled).toBe(false);
    click(h.host, ".js-comments-exit-focus");
    await vi.waitFor(() => expect(h.host.querySelector(".zion-comments-panel.is-focused")).toBeNull());
    click(h.host, ".zion-comments-empty-action");
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-a", "thread-b"]));
    click(h.host, '[data-thread-id="thread-a"] .js-comments-item-focus');
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-a"]));
    expect(h.host.querySelector(".js-comments-filter")?.textContent).toContain("All comments");
    click(h.host, ".js-comments-next");
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-b"]));
    toggleResolved(h.host);
    await vi.waitFor(() => expect(h.host.querySelector(".zion-comments-row.is-resolved")).toBeNull());
    expect(rowIds(h.host)).toEqual(["thread-b"]);
    expect(h.host.querySelector(".zion-comments-position")?.textContent).toBe("2 / 2");
  });

  it("navigates and opens comments from the list using the same toolbar", async () => {
    const h = await createPanel({ threads: 2 });
    click(h.host, ".js-comments-next");
    await vi.waitFor(() => expect(h.host.querySelector('[data-thread-id="thread-b"].is-expanded')).toBeTruthy());
    expect(rowIds(h.host)).toHaveLength(2);
    expect(h.host.querySelector(".zion-comments-position")?.textContent).toBe("2 / 2");
    expect(h.attached.get("comments:thread-b")).toBeTruthy();
    click(h.host, '[data-thread-id="thread-b"] .js-comments-item-focus');
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-b"]));
  });

  it("focuses the clicked collapsed comment and moves resolution into its more menu", async () => {
    installZionIcons();
    const h = await createPanel({ threads: 2, secondResolved: true });
    const itemSelector = '[data-thread-id="thread-b"] .js-comments-item-focus';
    const itemFocus = h.host.querySelector<HTMLButtonElement>(itemSelector)!;
    expect(itemFocus.querySelector(".zion-icon-focus svg")).toBeTruthy();
    expect(h.host.querySelector(".js-comments-focus")).toBeNull();
    expect(h.host.querySelector(".js-comments-resolve")).toBeNull();
    itemFocus.click();
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-b"]));
    expect(h.host.querySelector(".zion-comments-panel.is-focused")).toBeTruthy();
    expect(h.host.querySelector(itemSelector)?.getAttribute("aria-pressed")).toBe("true");
    expect(h.host.querySelectorAll(".zion-comments-header button")).toHaveLength(3);
    expect(h.host.querySelector<HTMLButtonElement>(itemSelector)!.title).toBe("Exit focus mode");
    click(h.host, itemSelector);
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-a", "thread-b"]));
    expect(h.host.querySelector(".zion-comments-panel.is-focused")).toBeNull();
    expect(h.host.querySelector('[data-thread-id="thread-b"].is-expanded')).toBeNull();
    expect(h.host.querySelector('[data-thread-id="thread-a"].is-expanded')).toBeTruthy();
    expect(document.activeElement).toBe(h.host.querySelector(itemSelector));
    click(h.host, '[data-thread-id="thread-b"] .js-comments-more');
    const reopen = document.querySelector<HTMLButtonElement>('[data-comment-action="resolve"]')!;
    expect(reopen.textContent).toContain("Reopen comment");
    reopen.click();
    await vi.waitFor(() => expect(h.host.querySelector('[data-thread-id="thread-b"].is-resolved')).toBeNull());
    expect(document.activeElement).toBe(h.host.querySelector('[data-thread-id="thread-b"] .js-comments-more'));
  });

  it("positions the filter menu outside clipping panels and above a low viewport edge", async () => {
    const h = await createPanel();
    h.host.style.overflow = "hidden";
    h.host.style.width = "240px";
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.matches(".js-comments-filter")) return new DOMRect(window.innerWidth - 112, window.innerHeight - 48, 100, 28);
      if (this.matches(".zion-comments-menu")) return new DOMRect(0, 0, 260, 140);
      return originalRect.call(this);
    });
    click(h.host, ".js-comments-filter");
    const popup = document.querySelector<HTMLElement>(".zion-comments-menu")!;
    expect(popup.parentElement).toBe(document.body);
    expect(parseFloat(popup.style.left)).toBeGreaterThanOrEqual(8);
    expect(parseFloat(popup.style.left) + 260).toBeLessThanOrEqual(window.innerWidth - 8);
    expect(parseFloat(popup.style.top) + 140).toBeLessThan(window.innerHeight - 48);
    expect(document.activeElement).toBe(popup.querySelector('[aria-checked="true"]'));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.querySelector(".zion-comments-menu")).toBeNull();
    expect(document.activeElement).toBe(h.host.querySelector(".js-comments-filter"));
    click(h.host, ".js-comments-filter");
    expect(document.querySelectorAll(".zion-comments-overlay")).toHaveLength(1);
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(document.querySelector(".zion-comments-overlay")).toBeNull();
  });

  it("resolves only the selected source marker while retaining the discussion and active answer", async () => {
    const h = await createPanel({ threads: 2 });
    selectFilter(h.host, "open");
    await vi.waitFor(() => expect(h.host.querySelector(".js-comments-filter")?.textContent).toContain("Open comments"));
    const source = h.sourceCore.view.state.doc.toString();
    const anchors = () => h.commands.get("comments.getSourceAnchors")!({ sessionId: "source-session", sourceText: source });
    expect(anchors()).toHaveLength(2);
    const response = deferred<any>();
    const run = vi.fn(() => response.promise);
    const stop = vi.fn();
    h.commands.set("chat.run", run);
    h.commands.set("chat.stop", stop);
    h.send();
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    toggleResolved(h.host, "thread-a");
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-b"]));
    expect(anchors().map((anchor: any) => anchor.id)).toEqual(["thread-b"]);
    expect(stop).not.toHaveBeenCalled();
    expect(h.attached.get("comments:thread-a")).toBe(h.editor);
    expect(h.editor.view.state.doc.toString()).toContain("请解释这里的依据");
    expect(h.sourceCore.view.state.doc.toString()).toBe(source);
    response.resolve({ status: "aborted" });
    selectFilter(h.host, "resolved");
    await vi.waitFor(() => expect(rowIds(h.host)).toEqual(["thread-a"]));
    toggleResolved(h.host);
    await vi.waitFor(() => expect(anchors()).toHaveLength(2));
  });

  it("stops a collapsed preparation immediately without expanding it", async () => {
    installZionIcons();
    const model = deferred<any>();
    const h = await createPanel({ resolveModel: () => model.promise });
    const style = document.createElement("style");
    style.textContent = fs.readFileSync("src/styles.css", "utf8")
      + "\n" + fs.readFileSync("extensions/dev.comments/styles.css", "utf8");
    document.head.appendChild(style);
    cleanups.push(() => style.remove());
    const mainStop = document.createElement("button");
    mainStop.className = "zion-editor-header-action is-icon zion-editor-chat-runstop-button is-stop";
    mainStop.innerHTML = window.zionIcons!.html("square");
    document.body.appendChild(mainStop);
    const originalTheme = document.documentElement.dataset.theme;
    cleanups.push(() => {
      if (originalTheme) document.documentElement.dataset.theme = originalTheme;
      else delete document.documentElement.dataset.theme;
    });
    const perform = vi.fn();
    h.installSharedSubmit(perform);
    h.send();
    click(h.host, ".zion-comments-quote-toggle");
    await vi.waitFor(() => expect(h.host.querySelector(".zion-comments-row.is-expanded")).toBeNull());
    const stop = h.host.querySelector<HTMLButtonElement>(".zion-comments-actions .is-stop")!;
    expect(stop.title).toBe("Stop Answer");
    expect(stop.classList.contains("zion-editor-chat-runstop-button")).toBe(true);
    for (const theme of ["dark", "light"]) {
      document.documentElement.dataset.theme = theme;
      const commentStyle = getComputedStyle(stop);
      const mainStyle = getComputedStyle(mainStop);
      expect(commentStyle.borderRadius).toBe("999px");
      expect(commentStyle.width).toBe(mainStyle.width);
      expect(commentStyle.height).toBe(mainStyle.height);
      const iconStyle = getComputedStyle(stop.querySelector<HTMLElement>(".zion-icon")!);
      expect(iconStyle.width).toBe("13px");
      expect(iconStyle.height).toBe("13px");
    }
    if (originalTheme) document.documentElement.dataset.theme = originalTheme;
    else delete document.documentElement.dataset.theme;
    stop.click();
    model.resolve({});
    await vi.waitFor(() => expect(h.states.get("chat.runs.comment:thread-a")?.streaming).toBe(false));
    expect(h.host.querySelector(".zion-comments-row.is-expanded")).toBeNull();
    expect(perform).not.toHaveBeenCalled();
  });

  it("opens an unclipped actions menu with keyboard navigation, Escape and outside dismissal", async () => {
    const h = await createPanel();
    const more = h.host.querySelector<HTMLButtonElement>('.zion-comments-actions [aria-haspopup="menu"]')!;
    more.click();
    const menu = document.querySelector<HTMLElement>(".zion-comments-menu")!;
    expect(menu.parentElement).toBe(document.body);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    const items = menu.querySelectorAll<HTMLButtonElement>("button");
    expect(document.activeElement).toBe(items[0]);
    items[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(document.activeElement).toBe(items[1]);
    items[1].dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.querySelector(".zion-comments-menu")).toBeNull();
    expect(document.activeElement).toBe(more);
    expect(more.getAttribute("aria-expanded")).toBe("false");
    more.click();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(document.querySelector(".zion-comments-menu")).toBeNull();
    more.click();
    window.dispatchEvent(new Event("resize"));
    expect(document.querySelector(".zion-comments-menu")).toBeNull();
  });
});

describe("comment reveal and viewport ownership", () => {
  function installGeometry(h: Awaited<ReturnType<typeof createPanel>>) {
    const heights = new Map<string, number>();
    const rowHeight = (row: HTMLElement) => heights.get(row.dataset.threadId!) || 240;
    const contentTop = (row: HTMLElement) => {
      let top = 0;
      for (const sibling of row.parentElement!.children) {
        if (!(sibling instanceof HTMLElement) || !sibling.matches(".zion-comments-row")) continue;
        top += parseFloat(sibling.style.marginTop) || 0;
        if (sibling === row) return top;
        top += rowHeight(sibling);
      }
      return top;
    };
    const original = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.matches(".zion-comments-list")) return new DOMRect(800, 100, 320, 600);
      const row = this.closest<HTMLElement>(".zion-comments-row");
      if (row && (this === row || this.matches(".zion-comments-editor-header"))) {
        const list = row.parentElement!;
        return new DOMRect(800, 100 + contentTop(row) - list.scrollTop, 320,
          this === row ? rowHeight(row) : 36);
      }
      return original.call(this);
    });
    const originalHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.matches(".zion-comments-list") ? 600 : originalHeight?.get?.call(this) || 0;
    });
    const originalScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.matches(".zion-comments-list") ? 3000 : originalScrollHeight?.get?.call(this) || 0;
    });
    const view = h.sourceCore.view;
    Object.defineProperties(view.scrollDOM, {
      clientHeight: { configurable: true, value: 600 },
      scrollHeight: { configurable: true, value: 3000 },
      scrollTo: { configurable: true, value: (options: ScrollToOptions) => {
        view.scrollDOM.scrollTop = options.top || 0;
      } }
    });
    view.scrollDOM.scrollTop = 200;
    vi.spyOn(view.scrollDOM, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 700, 600));
    vi.spyOn(view, "lineBlockAt").mockReturnValue({ top: 600, height: 24 } as any);
    vi.spyOn(view, "coordsAtPos").mockImplementation(() => new DOMRect(0, 700 - view.scrollDOM.scrollTop, 1, 24));
    const viewport = (panelId = "panel-main") => window.dispatchEvent(new CustomEvent("zion:comments-viewport-changed", {
      detail: { panelId, sessionId: "source-session", view }
    }));
    return { heights, viewport };
  }

  function frames() {
    let id = 0;
    const queued = new Map<number, FrameRequestCallback>();
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => {
      queued.set(++id, callback); return id;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(id => { queued.delete(id); });
    return async () => {
      const batch = [...queued.values()];
      queued.clear();
      for (const callback of batch) callback(performance.now());
      await Promise.resolve();
    };
  }

  function locate(threadId = "thread-a") {
    window.dispatchEvent(new CustomEvent("zion:comments-thread-located", { detail: { threadId, source: "source-range" } }));
  }

  it("uses one source scroll when revealing an expanded comment quote", async () => {
    const h = await createPanel();
    installGeometry(h);
    const nextFrame = frames();
    const view = h.sourceCore.view;
    const automaticReveals: boolean[] = [];
    h.sourceCore.addExternalExtension(EditorView.updateListener.of(update => {
      for (const transaction of update.transactions) automaticReveals.push(transaction.scrollIntoView);
    }));
    const scroll = vi.spyOn(view.scrollDOM, "scrollTo").mockImplementation(options => {
      view.scrollDOM.scrollTop = (options as ScrollToOptions).top || 0;
    });
    h.host.querySelector<HTMLElement>(".zion-comments-quote-text")!.click();
    await nextFrame();
    await nextFrame();
    expect(automaticReveals.filter(Boolean)).toHaveLength(0);
    expect(scroll).toHaveBeenCalledOnce();
    expect(scroll).toHaveBeenCalledWith({ top: 468, behavior: "auto" });
    expect(view.state.selection.main.head).toBe(view.state.doc.toString().indexOf("需要核对的内容"));
    expect(document.activeElement).toBe(view.contentDOM);
  });

  it("upgrades a queued background render for an explicit expand or collapse", async () => {
    const h = await createPanel();
    const nextFrame = frames();
    h.emit("comments/changed");
    h.host.querySelector<HTMLButtonElement>(".zion-comments-quote-toggle")!.click();
    await nextFrame();
    expect(h.host.querySelector(".zion-comments-row.is-expanded")).toBeNull();
    await nextFrame();
    await nextFrame();
    h.emit("comments/changed");
    h.host.querySelector<HTMLButtonElement>(".zion-comments-quote-toggle")!.click();
    await nextFrame();
    expect(h.host.querySelector(".zion-comments-row.is-expanded")).toBeTruthy();
  });

  it.each(["source", "comment", "menu"])("abandons delayed control focus after the user moves to %s", async target => {
    const h = await createPanel();
    installGeometry(h);
    const nextFrame = frames();
    h.host.querySelector<HTMLButtonElement>(".js-comments-filter")!.click();
    document.querySelector<HTMLButtonElement>('[data-stat-filter="open"]')!.click();
    await nextFrame();
    let expected: Element;
    if (target === "menu") {
      const filter = h.host.querySelector<HTMLButtonElement>(".js-comments-filter")!;
      filter.click();
      expected = document.activeElement!;
      expect(expected.closest(".zion-comments-menu")).toBeTruthy();
    } else {
      const view = target === "source" ? h.sourceCore.view : h.attached.get("comments:thread-a")!.view;
      view.contentDOM.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      view.focus();
      expected = view.contentDOM;
    }
    await nextFrame();
    await nextFrame();
    expect(document.activeElement).toBe(expected);
  });

  it("lets navigation replace a pending toggle position without pulling back to the old row", async () => {
    const h = await createPanel({ threads: 2 });
    installGeometry(h);
    const nextFrame = frames();
    h.host.querySelector<HTMLButtonElement>('[data-thread-id="thread-a"] .zion-comments-quote-toggle')!.click();
    h.host.querySelector<HTMLButtonElement>(".js-comments-next")!.click();
    await nextFrame();
    await nextFrame();
    await nextFrame();
    const header = h.host.querySelector<HTMLElement>('[data-thread-id="thread-b"] .zion-comments-editor-header')!.getBoundingClientRect();
    expect(header.top + header.height / 2).toBe(512);
    expect(h.host.querySelector('[data-thread-id="thread-b"].is-expanded')).toBeTruthy();
    expect(h.sourceCore.view.scrollDOM.scrollTop).toBe(200);
  });

  it.each(["control", "new-comment"])("lets an external anchor supersede an older focus request (%s)", async pending => {
    const h = await createPanel({ threads: 2 });
    installGeometry(h);
    const nextFrame = frames();
    if (pending === "control") {
      h.host.querySelector<HTMLButtonElement>(".js-comments-filter")!.click();
      document.querySelector<HTMLButtonElement>('[data-stat-filter="open"]')!.click();
    } else {
      h.sourceCore.view.focus();
      const text = h.sourceCore.view.state.doc.toString();
      const from = text.indexOf("需要核对的内容");
      h.selectionItem.run({ view: h.sourceCore.view, from, to: text.length, selectionText: text.slice(from) });
    }
    await nextFrame();
    await new Promise(resolve => setTimeout(resolve, 0));
    const expected = document.activeElement;
    locate("thread-b");
    await nextFrame();
    await nextFrame();
    await nextFrame();
    expect(document.activeElement).toBe(expected);
  });

  it.each(["none", "pointer", "keyboard"])("waits for source tab activation and respects a later intent (%s)", async cancel => {
    const h = await createPanel();
    installGeometry(h);
    const nextFrame = frames();
    const activation = deferred();
    window.zion.panels.list = () => [{ id: "panel-main", activeTabId: "other-session" }];
    window.zion.panels.openSession = vi.fn(() => activation.promise);
    const scroll = vi.spyOn(h.sourceCore.view.scrollDOM, "scrollTo");
    h.host.querySelector<HTMLElement>(".zion-comments-quote-text")!.click();
    await nextFrame();
    expect(scroll).not.toHaveBeenCalled();
    if (cancel === "pointer") document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    if (cancel === "keyboard") h.attached.get("comments:thread-a")!.view.focus();
    activation.resolve();
    await Promise.resolve();
    await nextFrame();
    await nextFrame();
    expect(scroll).toHaveBeenCalledTimes(cancel === "none" ? 1 : 0);
  });

  it.each([false, true])("uses a single anchor scroll and honors reduced motion (%s)", async reduced => {
    const h = await createPanel();
    installGeometry(h);
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: reduced })));
    const scroll = vi.spyOn(h.sourceCore.view.scrollDOM, "scrollTo");
    h.commands.get("comments.revealThread")!("thread-a", { focus: false });
    await Promise.resolve();
    expect(scroll).toHaveBeenCalledOnce();
    expect(scroll).toHaveBeenCalledWith({ top: 468, behavior: reduced ? "auto" : "smooth" });
  });

  it("positions a new comment before showing it and retains keyboard focus across refresh", async () => {
    const hiddenFocusAttempts: EditorCore[] = [];
    const h = await createPanel({ stateEvents: true, onAttach(core) {
      const focus = core.view.focus.bind(core.view);
      // Browsers reject focus inside visibility:hidden; jsdom accepts it.
      // Model the browser restriction so the positioning phase is covered.
      vi.spyOn(core.view, "focus").mockImplementation(() => {
        if (core.view.dom.closest(".zion-comments-list.is-positioning")) {
          hiddenFocusAttempts.push(core);
          return;
        }
        focus();
      });
    } });
    installGeometry(h);
    const nextFrame = frames();
    const text = h.sourceCore.view.state.doc.toString();
    const from = text.indexOf("需要核对的内容");
    h.sourceCore.view.focus();
    const thread = h.selectionItem.run({ view: h.sourceCore.view, from, to: text.length, selectionText: text.slice(from) });
    await nextFrame();
    // Flush hydration microtasks between paint frames, as a browser does.
    await new Promise(resolve => setTimeout(resolve, 0));
    const list = h.host.querySelector<HTMLElement>(".zion-comments-list")!;
    expect(list.classList.contains("is-positioning")).toBe(true);
    expect(document.activeElement).toBe(h.sourceCore.view.contentDOM);
    const comment = h.attached.get(`comments:${thread.id}`)!;
    expect(comment.view.state.doc.toString()).toBe("user ");
    expect(comment.view.state.selection.main.head).toBe("user ".length);
    const changesAfterShow: string[] = [];
    comment.addExternalExtension(EditorView.updateListener.of(update => {
      if (!list.classList.contains("is-positioning") && update.docChanged) {
        changesAfterShow.push(update.view.state.doc.toString());
      }
    }));
    const measure = vi.spyOn(comment.view, "requestMeasure");
    await nextFrame();
    expect(list.classList.contains("is-positioning")).toBe(false);
    const header = list.querySelector<HTMLElement>(`[data-thread-id="${thread.id}"] .zion-comments-editor-header`)!.getBoundingClientRect();
    expect(header.top + header.height / 2).toBe(512);
    const position = list.scrollTop;
    await nextFrame();
    h.emit("comments/changed");
    await nextFrame();
    await nextFrame();
    expect(h.host.querySelector<HTMLElement>(".zion-comments-list")!.scrollTop).toBe(position);
    expect(document.activeElement).toBe(h.attached.get(`comments:${thread.id}`)!.view.contentDOM);
    expect(hiddenFocusAttempts).toEqual([]);
    expect(changesAfterShow).toEqual([]);
    // Focus must not schedule a second caret-reveal measurement.
    expect(measure.mock.calls.some(([request]) => request?.key === comment.view.scrollDOM)).toBe(false);
    const enter = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(h.attached.get(`comments:${thread.id}`)!.view.state.doc.toString()).toBe("user \n");
    expect(window.zion.notification.show).not.toHaveBeenCalled();
  });

  it("cancels a new comment's automatic focus when the user scrolls before it appears", async () => {
    const h = await createPanel({ stateEvents: true });
    installGeometry(h);
    const nextFrame = frames();
    h.sourceCore.view.focus();
    const text = h.sourceCore.view.state.doc.toString();
    const from = text.indexOf("需要核对的内容");
    const thread = h.selectionItem.run({ view: h.sourceCore.view, from, to: text.length, selectionText: text.slice(from) });
    await nextFrame();
    await new Promise(resolve => setTimeout(resolve, 0));
    const list = h.host.querySelector<HTMLElement>(".zion-comments-list")!;
    expect(list.classList.contains("is-positioning")).toBe(true);
    list.dispatchEvent(new WheelEvent("wheel", { deltaY: 24, bubbles: true }));
    list.scrollTop = 321;
    await nextFrame();
    await nextFrame();
    expect(list.classList.contains("is-positioning")).toBe(false);
    expect(list.scrollTop).toBe(321);
    expect(document.activeElement).toBe(h.sourceCore.view.contentDOM);
    expect(h.attached.get(`comments:${thread.id}`)!.view.hasFocus).toBe(false);
  });

  it("lets a wheel gesture cancel a queued reveal and prevents later refreshes from replaying it", async () => {
    const h = await createPanel();
    installGeometry(h);
    const nextFrame = frames();
    locate();
    await nextFrame();
    const list = h.host.querySelector<HTMLElement>(".zion-comments-list")!;
    list.dispatchEvent(new WheelEvent("wheel", { deltaY: 24, bubbles: true }));
    list.scrollTop = 321;
    list.dispatchEvent(new Event("scroll"));
    await nextFrame();
    await nextFrame();
    expect(list.scrollTop).toBe(321);
    h.emit("comments/changed");
    await nextFrame();
    await nextFrame();
    expect(h.host.querySelector<HTMLElement>(".zion-comments-list")!.scrollTop).toBe(321);
  });

  it("creates and focuses a comment from a second panel displaying the same session", async () => {
    const h = await createPanel({ stateEvents: true });
    const text = h.sourceCore.view.state.doc.toString();
    const sourceHost = document.createElement("div");
    document.body.appendChild(sourceHost);
    const second = new EditorCore(sourceHost, text, "panel-second");
    second.setSessionId("source-session");
    cleanups.push(() => second.dispose());
    const firstEditor = window.zion.panels.getEditor("panel-main");
    const secondEditor = { panelId: "panel-second", sessionId: "source-session", getView: () => second.view };
    window.zion.panels.list = () => [
      { id: "panel-main", activeTabId: "source-session" },
      { id: "panel-second", activeTabId: "source-session" }
    ];
    window.zion.panels.getEditor = id => id === "panel-second" ? secondEditor : firstEditor;
    window.zion.panels.getEditorBySession = id => window.zion.panels.getEditor(id);
    window.zion.editor.getEditorForView = view => view === second.view ? secondEditor : firstEditor;
    window.zion.window.activeEditor = secondEditor;
    second.view.focus();
    const from = text.indexOf("需要核对的内容");
    const thread = h.selectionItem.run({ view: second.view, from, to: text.length, selectionText: text.slice(from) });
    expect(thread.panelId).toBe("panel-second");
    await vi.waitFor(() => expect(h.attached.has(`comments:${thread.id}`)).toBe(true));
    const comment = h.attached.get(`comments:${thread.id}`)!;
    await vi.waitFor(() => expect(document.activeElement).toBe(comment.view.contentDOM));
    expect(comment.view.state.doc.toString()).toBe("user ");
    expect(h.host.querySelector(`[data-thread-id="${thread.id}"].is-expanded`)).toBeTruthy();
    const list = h.host.querySelector<HTMLElement>(".zion-comments-list")!;
    list.dispatchEvent(new WheelEvent("wheel", { deltaY: 24, bubbles: true }));
    list.scrollTop = 280;
    list.dispatchEvent(new Event("scroll"));
    h.sourceCore.view.scrollDOM.scrollTop = 450;
    window.dispatchEvent(new CustomEvent("zion:comments-viewport-changed", {
      detail: { panelId: "panel-main", sessionId: "source-session", view: h.sourceCore.view }
    }));
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(list.scrollTop).toBe(280);
  });

  it("follows source scroll directly, compensates row height changes, and ignores another panel", async () => {
    const observers: Array<{ callback: ResizeObserverCallback; disconnected: boolean }> = [];
    vi.stubGlobal("ResizeObserver", function (callback: ResizeObserverCallback) {
      const observer = { callback, disconnected: false };
      observers.push(observer);
      return { observe() {}, unobserve() {}, disconnect() { observer.disconnected = true; } } as any;
    });
    const h = await createPanel({ threads: 2 });
    const geometry = installGeometry(h);
    const nextFrame = frames();
    locate("thread-b");
    await nextFrame();
    await nextFrame();
    const list = h.host.querySelector<HTMLElement>(".zion-comments-list")!;
    const before = list.scrollTop;
    h.sourceCore.view.scrollDOM.scrollTop += 40;
    geometry.viewport();
    await nextFrame();
    expect(list.scrollTop).toBe(before + 40);
    geometry.heights.set("thread-a", 340);
    for (const observer of observers.filter(item => !item.disconnected)) {
      observer.callback([{ target: list.firstElementChild }] as any, {} as ResizeObserver);
    }
    await nextFrame();
    expect(list.scrollTop).toBe(before + 140);
    const sourceBefore = h.sourceCore.view.scrollDOM.scrollTop;
    h.sourceCore.view.scrollDOM.scrollTop += 50;
    geometry.viewport("panel-other");
    await nextFrame();
    expect(list.scrollTop).toBe(before + 140);
    h.sourceCore.view.scrollDOM.scrollTop = sourceBefore;
    h.emit("comments/changed");
    await nextFrame();
    await nextFrame();
    expect(h.host.querySelector<HTMLElement>(".zion-comments-list")!.scrollTop).toBe(before + 140);
  });

  it("cancels delayed editor focus when the user returns to the source before hydration", async () => {
    const read = deferred<any>();
    const h = await createPanel({ cold: true, storage: {
      openSessionsDB: async () => ({}),
      idbGetKV: async (_db: unknown, key: string) => key.endsWith("threadPayload.thread-a") ? read.promise : undefined,
      idbSetKV: async () => {}, idbDelKV: async () => {}
    } });
    h.host.querySelector<HTMLButtonElement>(".zion-comments-quote-toggle")!.click();
    await vi.waitFor(() => expect(h.host.querySelector(".zion-comments-row.is-expanded")).toBeNull());
    h.host.querySelector<HTMLButtonElement>(".zion-comments-summary")!.click();
    await vi.waitFor(() => expect(h.attached.has("comments:thread-a")).toBe(true));
    h.sourceCore.view.focus();
    read.resolve({ body: "user 问题\nassistant 回答\nuser 草稿" });
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(document.activeElement).toBe(h.sourceCore.view.contentDOM);
    expect(h.attached.get("comments:thread-a")!.view.state.selection.main.head).toBe(0);
  });
});

describe("comment first-send admission", () => {
  it("registers a new comment before resolving its model and preserves it on the next turn", async () => {
    const h = await createPanel();
    let stored: any = null;
    const writes: any[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      if (init?.method === "PUT") {
        const input = JSON.parse(String(init.body));
        writes.push(input);
        if (stored) return Response.json({ conflict: true, session_revision: 2 });
        stored = { meta: input.meta, text: "existing server transcript" };
        return Response.json({ ok: true, session_revision: 1 });
      }
      return stored ? Response.json(stored)
        : Response.json({ code: "document_not_found", error: "Document not found or unavailable" }, { status: 404 });
    });
    const model = { providerId: "deepseek", modelId: "deepseek-flash" };
    const selection = await useRemoteModelSelection(h, model);
    cleanups.push(() => selection.dispose());
    const request = h.installRuntimeSubmit([
      { sequence: 1, type: "message.delta", data: { delta: "第一轮已回答" } },
      { sequence: 2, type: "run.completed", data: {} },
    ], { status: "completed" }, { modelSelection: selection });
    const source = h.sourceCore.view.state.doc.toString();
    h.send();
    await vi.waitFor(() => expect(h.editor.view.state.doc.toString()).toContain("第一轮已回答"));
    await vi.waitFor(() => expect(h.runtime.getRunState("comment:thread-a")?.streaming).toBe(false));
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ expected_session_revision: 0, meta: { model, parentSessionId: "source-session" } });
    expect(writes[0]).not.toHaveProperty("text");
    expect(request.mock.calls[0][0].selectedModel).toEqual(model);
    stored.meta.model = { providerId: "deepseek", modelId: "deepseek-v4-pro" };
    h.editor.view.dispatch({ changes: { from: h.editor.view.state.doc.length, insert: "继续解释" } });
    await new Promise(resolve => setTimeout(resolve, 20));
    h.send();
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(h.runtime.getRunState("comment:thread-a")?.streaming).toBe(false));
    expect(request.mock.calls[1][0].selectedModel).toEqual(stored.meta.model);
    expect(writes).toHaveLength(1);
    expect(stored.text).toBe("existing server transcript");
    expect(h.sourceCore.view.state.doc.toString()).toBe(source);
  });

  it("keeps a concurrent first sender's model and never retries the creation as an overwrite", async () => {
    const h = await createPanel();
    let stored: any = null;
    const winner = { providerId: "other", modelId: "winner" };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      if (init?.method === "PUT") {
        stored = { meta: { model: winner }, text: "concurrent answer" };
        return Response.json({ ok: false, conflict: true, session_revision: 7 });
      }
      return stored ? Response.json(stored)
        : Response.json({ code: "document_not_found" }, { status: 404 });
    });
    const selection = await useRemoteModelSelection(h, { providerId: "test", modelId: "default" });
    cleanups.push(() => selection.dispose());
    const request = h.installRuntimeSubmit([], { status: "completed" }, { modelSelection: selection });
    h.send();
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    expect(request.mock.calls[0][0].selectedModel).toEqual(winner);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(1);
    expect(stored.text).toBe("concurrent answer");
  });

  it("does not create a document or dispatch a model request when access is denied", async () => {
    const h = await createPanel();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ code: "forbidden", error: "访问已被撤销" }, { status: 403 })
    );
    const selection = await useRemoteModelSelection(h, { providerId: "test", modelId: "default" });
    cleanups.push(() => selection.dispose());
    const request = h.installRuntimeSubmit([], undefined, { modelSelection: selection });
    h.send();
    await vi.waitFor(() => expect(h.host.querySelector(".zion-comments-run-error")?.textContent).toContain("访问已被撤销"));
    expect(request).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  });

  it("can stop while the first comment document is being registered", async () => {
    const h = await createPanel();
    let writeSignal: AbortSignal | undefined;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      if (init?.method === "PUT") {
        writeSignal = init.signal!;
        return new Promise((_resolve, reject) => writeSignal!.addEventListener("abort",
          () => reject(new DOMException("Aborted", "AbortError")), { once: true }));
      }
      return Response.json({ code: "document_not_found" }, { status: 404 });
    });
    const selection = await useRemoteModelSelection(h, { providerId: "test", modelId: "default" });
    cleanups.push(() => selection.dispose());
    const request = h.installRuntimeSubmit([], undefined, { modelSelection: selection });
    h.send();
    await vi.waitFor(() => expect(writeSignal).toBeTruthy());
    h.send();
    await vi.waitFor(() => expect(writeSignal!.aborted).toBe(true));
    expect(request).not.toHaveBeenCalled();
    expect(h.host.querySelector(".zion-comments-run-error")?.textContent || "").toBe("");
    expect(h.editor.view.state.doc.toString()).toBe("user 请解释这里的依据");
  });

  it.runIf(!!process.env.ZIOON_COMMENTS_PREVIEW_SESSION_FILE)(
    "sends two real DeepSeek turns through performRun and authenticated Runtime admission",
    async () => {
      const session = JSON.parse(fs.readFileSync(process.env.ZIOON_COMMENTS_PREVIEW_SESSION_FILE!, "utf8"));
      const sid = `comment:smoke-${crypto.randomUUID()}`;
      const h = await createPanel({ threadId: sid.slice("comment:".length) });
      h.states.set("runtime.baseUrl", session.origin);
      const nativeFetch = globalThis.fetch;
      const writes: string[] = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init = {}) => {
        const headers = new Headers(init.headers);
        headers.set("authorization", `Bearer ${session.token}`);
        headers.set("origin", session.origin);
        if (init.method === "PUT") writes.push(String(input));
        return nativeFetch(input, { ...init, headers });
      });
      const model = { providerId: "deepseek", modelId: "deepseek-flash", profileId: "workbench.deepseek.deepseek-flash" };
      const selection = await useRemoteModelSelection(h, model);
      cleanups.push(() => selection.dispose());
      const { createInteractiveRuntimeHandle } = await import("../extensions/dev.langchain-chat/runtime-backend.js");
      const request = h.installRuntimeSubmit([], undefined, {
        modelSelection: selection, createHandle: createInteractiveRuntimeHandle, baseUrl: session.origin
      });
      const { readRemoteSession, readRemoteSessionMetadata } = await import("../extensions/dev.session-manager/storage/remote.js");
      await expect(readRemoteSessionMetadata(sid)).rejects.toMatchObject({ status: 404 });
      const parentId = process.env.ZIOON_COMMENTS_PREVIEW_PARENT_SESSION || session.parentSessionId;
      expect(parentId).toBeTruthy();
      const parentBefore = await readRemoteSession(parentId);
      const setInput = (text: string, replace = false) => h.editor.view.dispatch({
        changes: { from: replace ? 0 : h.editor.view.state.doc.length, to: h.editor.view.state.doc.length, insert: text },
        selection: { anchor: (replace ? 0 : h.editor.view.state.doc.length) + text.length }
      });
      setInput("user 只回复：评论首轮通过。", true);
      h.send();
      await vi.waitFor(() => {
        expect(h.host.querySelector(".zion-comments-run-error")?.textContent || "").toBe("");
        expect(h.editor.view.state.doc.toString()).toMatch(/assistant[\s\S]*评论首轮通过/);
        expect(h.runtime.getRunState(sid)?.streaming).toBe(false);
      }, { timeout: 60000 });
      setInput("只回复：评论第二轮通过。");
      await new Promise(resolve => setTimeout(resolve, 30));
      h.send();
      await vi.waitFor(() => {
        expect(h.host.querySelector(".zion-comments-run-error")?.textContent || "").toBe("");
        expect(h.editor.view.state.doc.toString()).toMatch(/assistant[\s\S]*评论第二轮通过/);
        expect(h.runtime.getRunState(sid)?.streaming).toBe(false);
      }, { timeout: 60000 });
      expect(request).toHaveBeenCalledTimes(2);
      expect(writes.filter(url => url.includes(encodeURIComponent(sid)))).toHaveLength(1);
      expect((await readRemoteSessionMetadata(sid)).meta.model).toMatchObject(model);
      const parentAfter = await readRemoteSession(parentId);
      expect(parentAfter.text).toBe(parentBefore.text);
      expect(parentAfter.meta.model).toEqual(parentBefore.meta.model);
      console.log(JSON.stringify({ sessionId: sid, firstTurn: "completed", secondTurn: "completed", parentUnchanged: true }));
    }, 150000
  );
});

describe("comment conversation UI", () => {
  it("prepares the next user turn after an answer without requiring collapse and reopen", async () => {
    const h = await createPanel();
    h.commands.set("chat.run", async (options: any) => {
      const view = options.editor.getView();
      view.dispatch({ changes: { from: view.state.doc.length, insert: "\nassistant 这是第一轮回答。" } });
      if (options.autoInsertUserPrompt !== false)
        view.dispatch({ changes: { from: view.state.doc.length, insert: "\nuser " } });
      h.finish();
      return { status: "completed" };
    });
    h.send();
    await vi.waitFor(() => expect(h.editor.view.state.doc.toString()).toMatch(/\nuser\s*$/));
    expect(h.editor.view.state.doc.toString()).toContain("assistant 这是第一轮回答。");
  });

  it("does not submit twice while preparing the comment's source context", async () => {
    const model = deferred<any>();
    const h = await createPanel({ resolveModel: () => model.promise });
    const run = vi.fn(async () => ({ status: "completed" }));
    h.installSharedSubmit(run);
    h.send();
    h.editor.view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    model.resolve({});
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  });

  it("does not summarize a failed response as if it had finished successfully", async () => {
    const h = await createPanel();
    const run = vi.fn(async () => {
      h.finish("failed");
      return { status: "failed", error: "upstream unavailable" };
    });
    h.commands.set("chat.run", run);
    h.send();
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(h.llm).not.toHaveBeenCalled();
  });

  it("captures the independent comment input before slow context preparation", async () => {
    const model = deferred<any>();
    const h = await createPanel({ resolveModel: () => model.promise });
    const perform = vi.fn(async (_opts, preparation) => ({ status: "completed", snapshot: preparation.inputSnapshot }));
    h.installSharedSubmit(perform);
    h.send();
    h.editor.view.dispatch({ changes: { from: h.editor.view.state.doc.length, insert: " 后来输入" } });
    model.resolve({});
    await vi.waitFor(() => expect(perform).toHaveBeenCalledOnce());
    const snapshot = perform.mock.calls[0][1].inputSnapshot;
    expect(snapshot.content).toBe("user 请解释这里的依据");
    expect(snapshot.messages.at(-1).content).toBe("请解释这里的依据");
    expect(snapshot.messages.some((m: any) => m.content.includes("被评论片段"))).toBe(true);
    expect(h.editor.view.state.doc.toString()).toContain("后来输入");
  });

  it("stops preparation without dispatching a model request", async () => {
    const model = deferred<any>();
    const h = await createPanel({ resolveModel: () => model.promise });
    const perform = vi.fn();
    h.installSharedSubmit(perform);
    h.send();
    h.send(); // The same action becomes Stop while preparing.
    model.resolve({});
    await vi.waitFor(() => expect(h.states.get("chat.runs.comment:thread-a")?.streaming).toBe(false));
    expect(perform).not.toHaveBeenCalled();
    expect(h.llm).not.toHaveBeenCalled();
  });

  it("reuses the running editor after collapse and reopen", async () => {
    const answer = deferred<any>();
    const h = await createPanel();
    h.commands.set("chat.run", () => answer.promise);
    h.send();
    const toggle = () => h.host.querySelector<HTMLButtonElement>(".zion-comments-quote-toggle")!.click();
    toggle();
    toggle();
    expect(h.attached.get("comments:thread-a")).toBe(h.editor);
    h.editor.view.dispatch({ changes: { from: h.editor.view.state.doc.length, insert: "\nassistant continued" } });
    expect(h.host.textContent).toContain("continued");
    h.finish();
    answer.resolve({ status: "completed" });
  });

  it.each(["user newer draft", ""])("keeps a draft edited before delayed storage hydration (%s)", async text => {
    const read = deferred<any>();
    const disk = new Map<string, any>();
    const storage = {
      openSessionsDB: async () => {},
      idbGetKV: async (_db: string, key: string) => key.endsWith("threadPayload.thread-a")
        ? read.promise : disk.get(key),
      idbSetKV: async (_db: string, key: string, value: any) => disk.set(key, value),
      idbDelKV: async (_db: string, key: string) => disk.delete(key),
    };
    const h = await createPanel({ storage, cold: true });
    h.editor.view.dispatch({ changes: { from: 0, to: h.editor.view.state.doc.length, insert: "temporary" } });
    h.editor.view.dispatch({ changes: { from: 0, to: h.editor.view.state.doc.length, insert: text } });
    await new Promise(resolve => setTimeout(resolve, 300));
    read.resolve({ body: "user old stored draft" });
    await new Promise(resolve => setTimeout(resolve, 30));
    const toggle = () => h.host.querySelector<HTMLButtonElement>(".zion-comments-quote-toggle")!.click();
    toggle(); toggle();
    expect(h.attached.get("comments:thread-a")!.view.state.doc.toString().trim()).toBe(text);
  });

  it("retries failed storage writes and synchronously journals every editor on pagehide", async () => {
    const disk = new Map<string, any>();
    let fail = false;
    const storage = {
      openSessionsDB: async () => {},
      idbGetKV: async (_db: string, key: string) => disk.get(key),
      idbSetKV: async (_db: string, key: string, value: any) => {
        if (fail && key.includes("threadPayload.")) throw new Error("quota");
        disk.set(key, value);
      },
      idbDelKV: async (_db: string, key: string) => disk.delete(key),
    };
    const h = await createPanel({ storage, threads: 2 });
    h.host.querySelector<HTMLButtonElement>('[data-thread-id="thread-b"] .zion-comments-quote-toggle')!.click();
    await vi.waitFor(() => expect(h.attached.get("comments:thread-b")).toBeTruthy());
    const second = h.attached.get("comments:thread-b")!;
    fail = true;
    for (const [editor, text] of [[h.editor, "user draft A"], [second, "user draft B"]] as const) {
      editor.view.dispatch({ changes: { from: 0, to: editor.view.state.doc.length, insert: text } });
    }
    window.dispatchEvent(new Event("pagehide"));
    expect(JSON.parse(localStorage.getItem("zion.comments.pendingDraft.thread-a")!).body).toBe("user draft A");
    expect(JSON.parse(localStorage.getItem("zion.comments.pendingDraft.thread-b")!).body).toBe("user draft B");
    await new Promise(resolve => setTimeout(resolve, 30));
    fail = false;
    window.dispatchEvent(new Event("pagehide"));
    await vi.waitFor(() => expect(disk.get("zion.comments.threadPayload.thread-a")?.body).toBe("user draft A"));
    expect(disk.get("zion.comments.threadPayload.thread-b").body).toBe("user draft B");
    expect(localStorage.getItem("zion.comments.pendingDraft.thread-a")).toBeNull();
  });

  it("restores a draft left by page exit before IDB committed", async () => {
    const disk = new Map<string, any>();
    const h = await createPanel({
      seedDraft: "user recovered after reload",
      storage: {
        openSessionsDB: async () => {},
        idbGetKV: async (_db: string, key: string) => disk.get(key),
        idbSetKV: async (_db: string, key: string, value: any) => disk.set(key, value),
        idbDelKV: async (_db: string, key: string) => disk.delete(key),
      },
    });
    expect(h.editor.view.state.doc.toString()).toBe("user recovered after reload");
  });

  it("sends through the shared Runtime path and projects text, reasoning and tools only into the comment", async () => {
    const disk = new Map<string, any>();
    const h = await createPanel({
      storage: {
        openSessionsDB: async () => {},
        idbGetKV: async (_db: string, key: string) => disk.get(key),
        idbSetKV: async (_db: string, key: string, value: any) => disk.set(key, value),
        idbDelKV: async (_db: string, key: string) => disk.delete(key),
      },
    });
    const parentBefore = h.sourceCore.view.state.doc.toString();
    const request = h.installRuntimeSubmit([
      { sequence: 1, type: "run.started", data: {} },
      { sequence: 2, type: "reasoning.delta", data: { delta: "检查依据", reasoningSegmentId: "reason" } },
      { sequence: 3, type: "reasoning.completed", data: { content: "检查依据", reasoningSegmentId: "reason" } },
      { sequence: 4, type: "tool.requested", data: { callId: "read-1", name: "read", args: { path: "notes.md" } } },
      { sequence: 5, type: "tool.completed", data: { callId: "read-1", name: "read", result: "evidence", ok: true } },
      { sequence: 6, type: "message.delta", data: { delta: "这是核对后的回答。" } },
      { sequence: 7, type: "run.completed", data: {} },
    ]);
    h.send();
    await vi.waitFor(() => expect(h.editor.view.state.doc.toString()).toContain("这是核对后的回答。"));
    await vi.waitFor(() => expect(h.editor.view.state.doc.toString()).toMatch(/\nuser\s*$/));
    const input = (request.mock.calls[0] as any)[0];
    expect(input.tools[0].function.name).toBe("read");
    expect(input.workbenchSessionId).toBe("comment:thread-a");
    expect(input.sessionHistory).toEqual([{ role: "user", content: "请解释这里的依据" }]);
    expect(input.metadata.requestSource).toBe("comments");
    expect(h.sourceCore.view.state.doc.toString()).toBe(parentBefore);
    const payload = disk.get("zion.comments.threadPayload.thread-a");
    expect(payload.chatAnnotations.tools[0]).toMatchObject({ name: "read", result: "evidence" });
    expect(payload.chatAnnotations.thinking[0].text).toBe("检查依据");
    expect(payload.runtimeProjection.projection.lastSequence).toBe(7);
    const restored = await h.commands.get("comments.createRuntimeProjection")!({
      runRecord: payload.runtimeRun
    });
    const previous = h.editor.view.state.doc.toString();
    await restored.project({ runId: "runtime-comment", sequence: 6, type: "message.delta", data: { delta: "这是核对后的回答。" } });
    expect(h.editor.view.state.doc.toString()).toBe(previous);
    restored.dispose();
  });

  it("recovers a missing terminal stream event from the Runtime completion result", async () => {
    const h = await createPanel();
    h.installRuntimeSubmit([
      { sequence: 1, type: "run.started", data: {} },
      { sequence: 2, type: "message.delta", data: { delta: "partial " } },
    ], { status: "completed", output: "partial final" });
    h.send();
    await vi.waitFor(() => expect(h.editor.view.state.doc.toString()).toContain("partial final"));
    expect(h.editor.view.state.doc.toString()).toMatch(/\nuser\s*$/);
  });

  it("keeps a single card writer across mid-reasoning reload and duplicate event replay", async () => {
    const h = await createPanel();
    const create = h.commands.get("comments.createRuntimeProjection")!;
    const runRecord = {
      id: "reasoning-run", sessionId: "comment:thread-a", status: "running",
      metadata: { backend: "runtime", requestSource: "comments" },
    };
    let projection = await create({ runRecord });
    await projection.project({ runId: runRecord.id, sequence: 1, type: "run.started", data: {} });
    await projection.project({
      runId: runRecord.id, sequence: 2, type: "reasoning.delta",
      data: { delta: "前半段", reasoningSegmentId: "explicit-segment" },
    });
    projection.dispose();
    projection = await create({ runRecord });
    expect(projection.afterSequence).toBe(2);
    const delta = {
      runId: runRecord.id, sequence: 3, type: "reasoning.delta",
      data: { delta: "后半段", reasoningSegmentId: "explicit-segment" },
    };
    await projection.project(delta);
    await projection.project(delta);
    const thinking = h.annotations.getSessionAnnotations("comment:thread-a").thinking!;
    expect(thinking).toHaveLength(1);
    expect(thinking[0]).toMatchObject({
      id: "thinking:reasoning-run:explicit-segment", text: "前半段后半段",
    });
    projection.dispose();
  });

  it.each([
    [],
    [{ type: "message.delta", data: { delta: "请补充依据\n" } }],
    [{ type: "reasoning.delta", data: { delta: "需要核对", reasoningSegmentId: "before-wait" } }],
    [{ type: "tool.requested", data: { callId: "before-wait-tool", name: "read", args: {} } }],
  ])("reloads multi-turn waiting without consuming resume events and replies to the same Run (%j)", async (...prelude) => {
    const h = await createPanel();
    h.editor.view.dispatch({ changes: {
      from: 0, to: h.editor.view.state.doc.length,
      insert: "user 第一问\nassistant 第一答\nuser 第二问",
    }, selection: { anchor: "user 第一问\nassistant 第一答\nuser 第二问".length } });
    const waiting = { id: "wait-1", reason: "请补充依据", kind: "input" };
    const waitingSequence = 2 + prelude.length;
    h.installRuntimeSubmit([
      { sequence: 1, type: "run.started", data: {} },
      ...prelude.map((event: any, index: number) => ({ ...event, sequence: 2 + index })),
      { sequence: waitingSequence, type: "run.waiting", data: { waiting } },
    ], { status: "waiting", waiting });
    h.send();
    await vi.waitFor(() => expect(h.runtime.getRunState("comment:thread-a")?.waiting?.id).toBe(waiting.id));
    expect(h.host.querySelector(".zion-comments-run-waiting")?.textContent).toBe(waiting.reason);
    await vi.waitFor(() => expect(h.editor.view.state.doc.toString()).toMatch(/第二问[\s\S]*assistant[\s\S]*\nuser\s*$/));
    const [record] = await h.commands.get("comments.listRuntimeRuns")!();
    expect(record).toMatchObject({
      source: { pluginId: "dev.comments", kind: "comment", id: "thread-a" },
      executionMode: "interactive-runtime", trigger: "user",
    });
    // Older clients did not persist source identity in the thread reference.
    const olderRecord = { ...record }; delete olderRecord.source;
    h.runs.clear();
    for (let i = 0; i < 3; i++) {
      const recovery = h.installRecovery([], { id: record.id, status: "waiting", waiting });
      await recovery.recover(olderRecord);
      expect(recovery.observe.mock.calls[0][0].afterSequence).toBe(waitingSequence);
    }
    expect(h.runs.get(record.id).source).toEqual(record.source);
    const reply = "补充的依据";
    h.editor.view.dispatch({
      changes: { from: h.editor.view.state.doc.length, insert: reply },
      selection: { anchor: h.editor.view.state.doc.length + reply.length },
    });
    const recovery = h.installRecovery([
      { sequence: waitingSequence + 1, type: "attempt.started", data: {} },
      { sequence: waitingSequence + 2, type: "reasoning.delta", data: { delta: "已核对", reasoningSegmentId: "resume" } },
      { sequence: waitingSequence + 3, type: "tool.requested", data: { callId: "resume-tool", name: "read", args: {} } },
      { sequence: waitingSequence + 4, type: "tool.completed", data: { callId: "resume-tool", result: "确认", ok: true } },
      { sequence: waitingSequence + 5, type: "message.delta", data: { delta: "继续回答" } },
      { sequence: waitingSequence + 6, type: "run.completed", data: {} },
    ], { id: record.id, status: "completed" });
    const respond = vi.fn(async () => ({ status: "running" }));
    h.installSharedSubmit(vi.fn(), {
      respondInteractiveRuntimeRun: respond,
      recoverInteractiveRuntimeRun: recovery.recover,
      readInteractiveRuntimeConfig: () => ({ baseUrl: "http://runtime.test" }),
    });
    h.editor.view.dispatch({ selection: { anchor: 0 } });
    h.send();
    await vi.waitFor(() => expect(h.host.querySelector(".zion-comments-run-error")?.textContent).toContain("本轮回答后的输入区"));
    expect(respond).not.toHaveBeenCalled();
    h.editor.view.dispatch({ selection: { anchor: h.editor.view.state.doc.length } });
    h.send();
    await vi.waitFor(() => expect(respond).toHaveBeenCalledWith(expect.objectContaining({
      runtimeRunId: record.id, waitId: waiting.id, input: reply,
    })));
    await vi.waitFor(() => expect(h.editor.view.state.doc.toString()).toContain("继续回答"));
    expect(h.editor.view.state.doc.toString()).toMatch(/user 补充的依据[\s\S]*assistant[\s\S]*继续回答[\s\S]*\nuser\s*$/);
    expect(h.annotations.getSessionAnnotations("comment:thread-a").thinking?.find(item => item.segmentKey === "resume")?.text).toBe("已核对");
    expect(h.annotations.getSessionAnnotations("comment:thread-a").tools?.find(item => item.toolCallId === "resume-tool")?.result).toBe("确认");
    expect(h.sourceCore.view.state.doc.toString()).not.toContain(reply);
  });

  it("stops the waiting Run after recovery", async () => {
    const h = await createPanel();
    const record = {
      id: "waiting-stop", sessionId: "comment:thread-a", status: "waiting",
      metadata: { backend: "runtime", requestSource: "comments" },
    };
    const recovery = h.installRecovery([
      { sequence: 1, type: "run.waiting", data: { waiting: { id: "wait-stop" } } },
    ], { id: record.id, status: "waiting", waiting: { id: "wait-stop" } });
    await recovery.recover(record);
    h.runtime.stopSession(record.sessionId);
    await vi.waitFor(() => expect(recovery.abort).toHaveBeenCalledWith(expect.objectContaining({
      runtimeRunId: record.id, reason: "user",
    })));
  });

  it.each(["ready", "event"])("releases the accepted Run after a local projection %s failure", async (phase) => {
    const h = await createPanel();
    const errors: any[] = [];
    window.zion.events.on("chat/runError", event => errors.push(event));
    const create = h.commands.get("comments.createRuntimeProjection")!;
    h.commands.set("comments.createRuntimeProjection", async (options: any) => {
      if (phase === "ready") throw new Error("保存暂时不可用");
      const projection = await create(options);
      return { ...projection, project: async () => { throw new Error("保存暂时不可用"); } };
    });
    const request = h.installRuntimeSubmit([
      { sequence: 1, type: "run.started", data: {} },
    ], deferred().promise);
    h.send();
    await vi.waitFor(() => expect(h.host.querySelector(".zion-comments-run-error")?.textContent).toContain("保存暂时不可用"));
    expect(h.runtime.getRunState("comment:thread-a")).toMatchObject({
      runId: "runtime-comment", streaming: false, error: true,
    });
    expect(errors.map(error => error.runId)).toEqual(["runtime-comment"]);
    expect(h.runs.get("runtime-comment").status).toBe("interrupted");
    const handle = await request.mock.results[0].value;
    expect(handle.detach).toHaveBeenCalled();
    expect(handle.abort).not.toHaveBeenCalled();
  });
});
