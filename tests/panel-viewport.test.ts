import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { captureEditorViewport, capturePersistedEditorViewport, restorePersistedEditorViewport, restoreEditorViewport, openWithEditorViewport, type EditorViewportState } from "../src/editor/viewport-state";
import { PanelManager, createPanelDomShell } from "../src/panel/PanelManager";
import { movePanelTab } from "../src/panel/tab-move";
import { SessionRuntime } from "../src/session/runtime";
import { SessionSync } from "../src/panel/SessionSync";
import { SessionDocumentRuntime } from "../src/session/document-runtime";
import { EditorCore } from "../src/editor/EditorCore";
import { appendConversationDraft } from "../src/chat/conversation-draft.js";

const doc = "user initial question\nassistant " +
  Array.from({ length: 400 }, (_, i) => `Message ${i}: ${"conversation history ".repeat(5)}`).join("\n");
const cleanups: Array<() => void> = [];

// jsdom does not lay out text. Keep real CodeMirror documents and selections,
// and supply a deterministic reflow/measurement boundary for viewport tests.
function editor(parent: HTMLElement, top: number, left = 0) {
  const panelId = parent.closest("[data-panel-id]")?.getAttribute("data-panel-id") ?? "panel-0";
  const core = new EditorCore(parent, doc, panelId);
  const view = core.view;
  view.scrollDOM.scrollTop = top;
  view.scrollDOM.scrollLeft = left;
  let reflow = 1, measuredReflow = 1, nativeMeasurements = false;
  const blockTemplate = view.lineBlockAt(0);
  const blockAt = (pos: number) => {
    const line = view.state.doc.lineAt(pos);
    const scale = nativeMeasurements ? measuredReflow : reflow;
    return { ...blockTemplate, from: line.from, to: line.to, top: (line.number - 1) * 20 * scale,
      bottom: line.number * 20 * scale, height: 20 * scale };
  };
  const blockAtHeight = (height: number) => {
    const scale = nativeMeasurements ? measuredReflow : reflow;
    const line = view.state.doc.line(Math.max(1, Math.min(view.state.doc.lines, Math.floor(height / (20 * scale)) + 1)));
    return blockAt(line.from);
  };
  vi.spyOn(view, "lineBlockAt").mockImplementation(pos => {
    (view as any).readMeasured();
    return blockAt(pos);
  });
  vi.spyOn(view, "lineBlockAtHeight").mockImplementation(height => {
    (view as any).readMeasured();
    return blockAtHeight(height);
  });
  const engine = (view as any).viewState;
  engine.scrollTop = view.scrollDOM.scrollTop;
  engine.scrollAnchorHeight = -1;
  Object.defineProperty(view.scrollDOM, "scrollHeight", { configurable: true, value: 100000 });
  Object.defineProperty(view.scrollDOM, "clientHeight", { configurable: true, value: 400 });
  const nativeScrollTop = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
  Object.defineProperty(view.scrollDOM, "scrollTop", {
    configurable: true,
    get: () => nativeScrollTop.get!.call(view.scrollDOM),
    set: value => nativeScrollTop.set!.call(view.scrollDOM, Math.max(0, Math.min(99600, value)))
  });
  vi.spyOn(engine, "lineBlockAt").mockImplementation(blockAt);
  vi.spyOn(engine, "lineBlockAtHeight").mockImplementation(blockAtHeight);
  // Only geometry is simulated. CodeMirror's actual measure loop, scroll
  // targets and native anchor correction run unchanged.
  vi.spyOn(engine, "measure").mockImplementation(() => {
    const changed = nativeMeasurements && measuredReflow !== reflow;
    measuredReflow = reflow;
    engine.scrollTop = view.scrollDOM.scrollTop;
    engine.editorHeight = 400;
    return changed ? 2 : 0;
  });
  const saved = captureEditorViewport(view)!;
  cleanups.push(() => core.dispose());
  return {
    view, core, saved,
    useNativeMeasurements() {
      nativeMeasurements = true;
    },
    setReflow(value: number) { reflow = value; },
    expected(state = saved) { return view.lineBlockAt(state.anchorPos).top + state.anchorOffset; },
    measure() {
      (view as any).measure(false);
    }
  };
}

function workspace(syncDocuments = false) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const initial = { id: "panel-0", tabs: [], activeTabId: null, editor: null, ...createPanelDomShell("panel-0") };
  const manager = new PanelManager({ host, initialPanel: initial, createPanelDom: createPanelDomShell });
  cleanups.push(() => { manager.dispose(); host.remove(); });
  const changes = new Set<(payload: any) => void>();
  if (syncDocuments) {
    const sync = new SessionSync({
      events: { on: (_event, listener) => { changes.add(listener); return { dispose: () => changes.delete(listener) }; } },
      getActivePanelId: () => manager.getActivePanelId(),
      listPanels: () => manager.listPanels(),
      getEditor: panelId => manager.getEditor(panelId)
    });
    cleanups.push(() => sync.dispose());
  }
  const addEditor = (panelId: string, tabId: string, top: number, left = 0) => {
    const panel = manager.getPanel(panelId)!;
    const fixture = editor(panel.editorHostEl, top, left);
    const proxy = { sessionId: tabId, getView: () => fixture.view, focus: () => {}, setSessionId: () => {} } as any;
    if (!panel.tabs.some(tab => tab.id === tabId)) panel.tabs.push({ id: tabId, title: tabId, isDirty: false });
    panel.activeTabId = tabId;
    manager.setPanelEditor(panelId, proxy);
    fixture.core.setSessionId(tabId);
    fixture.core.addExternalExtension(EditorView.updateListener.of(update => {
      if (update.docChanged) for (const listener of changes) listener({ panelId, view: fixture.view, update });
    }));
    return fixture;
  };
  return { host, manager, addEditor };
}

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  vi.restoreAllMocks();
});

function wrappedParagraph(fixture: ReturnType<typeof editor>, initialColumns = 80, text = "A".repeat(1000) + "\nend") {
  fixture.core.setValue(text, { source: "session-load" });
  let columns = initialColumns;
  const view = fixture.view;
  const rect = { left: 0, right: 800, top: 0, bottom: 400, width: 800, height: 400, x: 0, y: 0, toJSON() {} };
  vi.spyOn(view.scrollDOM, "getBoundingClientRect").mockReturnValue(rect);
  vi.spyOn(view.contentDOM, "getBoundingClientRect").mockReturnValue(rect);
  const blockAt = (pos: number) => {
    const line = view.state.doc.lineAt(pos), height = Math.ceil(1000 / columns) * 20;
    return { from: line.from, to: line.to, top: line.number === 1 ? 0 : height,
      bottom: line.number === 1 ? height : height + 20, height: line.number === 1 ? height : 20 } as any;
  };
  vi.mocked(view.lineBlockAt).mockImplementation(pos => {
    (view as any).readMeasured();
    return blockAt(pos);
  });
  vi.mocked(view.lineBlockAtHeight).mockImplementation(() => {
    (view as any).readMeasured();
    return blockAt(0);
  });
  vi.mocked((view as any).viewState.lineBlockAt).mockImplementation(blockAt);
  vi.mocked((view as any).viewState.lineBlockAtHeight).mockImplementation(() => blockAt(0));
  vi.spyOn(view, "posAtCoords").mockImplementation(({ y }) =>
    Math.floor((view.scrollDOM.scrollTop + y) / 20) * columns);
  vi.spyOn(view, "coordsAtPos").mockImplementation(pos => {
    const top = Math.floor(pos / columns) * 20 - view.scrollDOM.scrollTop;
    return { left: 8, right: 18, top, bottom: top + 20 };
  });
  fixture.useNativeMeasurements();
  fixture.core.addExternalExtension(EditorView.scrollHandler.of((view, range, options) => {
    // Supply jsdom's missing viewport geometry through the public handler,
    // retaining the actual native target and measurement cycle.
    const coords = view.coordsAtPos(range.head)!;
    view.scrollDOM.scrollTop += coords.top - options.yMargin;
    return true;
  }));
  return { setColumns(value: number) { columns = value; } };
}

describe("independent panel viewports", () => {
  it("restores a serialized visible character after refresh with different wrapping", () => {
    const { addEditor } = workspace();
    const original = addEditor("panel-0", "session-a", 85, 37);
    wrappedParagraph(original);
    original.view.dispatch({ selection: { anchor: 997, head: 1001 } });
    const saved = JSON.parse(JSON.stringify(capturePersistedEditorViewport(original.view)));
    expect(saved).toMatchObject({ anchorKind: "text", anchorPos: 320, anchorOffset: 5, sessionId: "session-a" });
    expect(saved.doc).toBeUndefined();
    expect(saved.effect).toBeUndefined();

    const refreshed = addEditor("panel-0", "session-a", 0);
    wrappedParagraph(refreshed, 40);
    expect(restorePersistedEditorViewport(refreshed.view, saved)).toBe(true);
    refreshed.measure();
    expect(refreshed.view.scrollDOM.scrollTop).toBe(165);
    expect(refreshed.view.scrollDOM.scrollLeft).toBe(37);
    expect(refreshed.view.state.selection.main.anchor).toBe(997);
    expect(refreshed.view.state.selection.main.head).toBe(1001);
    refreshed.measure();
    expect(refreshed.view.scrollDOM.scrollTop).toBe(165);
  });

  it("finishes refresh hydration at the restored position before revealing the pane", async () => {
    const { manager, addEditor } = workspace();
    const original = addEditor("panel-0", "session-a", 85);
    wrappedParagraph(original);
    const saved = JSON.parse(JSON.stringify(capturePersistedEditorViewport(original.view)));
    const refreshed = addEditor("panel-0", "session-a", 0);
    wrappedParagraph(refreshed, 40);
    const text = refreshed.core.getValue();
    refreshed.core.setValue("", { source: "session-load" });
    const host = manager.getPanel("panel-0")!.editorHostEl;
    const runtime = new SessionDocumentRuntime({
      getGlobalSessionId: () => "session-a", setGlobalSessionId() {},
      getPanelSessionId: () => "session-a",
      getTargetEditor: () => ({
        getView: () => refreshed.view,
        getValue: () => refreshed.core.getValue(),
        setValue: (text: string) => refreshed.core.setValue(text, { source: "session-load" }),
        setSessionId: (id: string) => refreshed.core.setSessionId(id)
      }) as any,
      persistPreviousSession() {}, setLastActiveId() {},
      loadDocument: () => text, applyAnnotations() {},
      restoreUiState() { restorePersistedEditorViewport(refreshed.view, saved); }
    });
    const switching = runtime.switchSession({ id: "session-a", panelId: "panel-0" });
    expect(host.classList.contains("is-session-loading")).toBe(true);
    refreshed.measure();
    expect(await switching).toBe(true);
    expect(host.classList.contains("is-session-loading")).toBe(false);
    expect(refreshed.view.scrollDOM.scrollTop).toBe(165);
    refreshed.measure();
    expect(refreshed.view.scrollDOM.scrollTop).toBe(165);
  });

  it("accepts legacy block snapshots and preserves native snapshots through refresh reflow", () => {
    const { addEditor } = workspace();
    const refreshed = addEditor("panel-0", "session-a", 0);
    refreshed.useNativeMeasurements();
    const anchor = refreshed.view.state.doc.line(35).from;
    restorePersistedEditorViewport(refreshed.view, {
      anchorPos: anchor, anchorOffset: 15, scrollTop: 695, scrollLeft: 19,
      selectionAnchor: 20, selectionHead: 25
    });
    refreshed.measure();
    expect(refreshed.view.scrollDOM.scrollTop).toBe(695);
    expect(refreshed.view.scrollDOM.scrollLeft).toBe(19);
    expect(refreshed.view.state.selection.main.head).toBe(25);
    const saved = JSON.parse(JSON.stringify(capturePersistedEditorViewport(refreshed.view)));
    const next = addEditor("panel-0", "session-a", 0);
    next.useNativeMeasurements();
    restorePersistedEditorViewport(next.view, saved);
    next.setReflow(2);
    next.measure();
    expect(next.view.scrollDOM.scrollTop).toBe(next.view.lineBlockAt(saved.anchorPos).top + saved.anchorOffset);
    expect(next.view.scrollDOM.scrollLeft).toBe(19);
  });

  it("ignores stale sessions and lets user input cancel refresh restoration", () => {
    const { addEditor } = workspace();
    const refreshed = addEditor("panel-0", "session-a", 0);
    wrappedParagraph(refreshed, 40);
    const saved = { anchorKind: "text", anchorPos: 320, anchorOffset: 5, scrollTop: 85, sessionId: "session-b" };
    expect(restorePersistedEditorViewport(refreshed.view, saved)).toBe(false);
    expect(restorePersistedEditorViewport(refreshed.view, { ...saved, sessionId: "session-a" }, {
      isCurrent: () => false
    })).toBe(false);
    expect(refreshed.view.scrollDOM.scrollTop).toBe(0);
    restorePersistedEditorViewport(refreshed.view, { ...saved, sessionId: "session-a" });
    refreshed.view.dom.dispatchEvent(new Event("wheel", { bubbles: true }));
    refreshed.view.scrollDOM.scrollTop = 210;
    refreshed.measure();
    expect(refreshed.view.scrollDOM.scrollTop).toBe(210);
  });

  it("keeps the same text inside a wrapped paragraph through repeated width changes", () => {
    const { manager, addEditor } = workspace();
    const source = addEditor("panel-0", "session-a", 80);
    const wrapped = wrappedParagraph(source);
    const originalText = 320;
    for (const width of [40, 70, 32, 80, 50, 80]) {
      const created = manager.splitPanelAt("panel-0", "right", { seedFromSource: false })!;
      wrapped.setColumns(width);
      source.measure();
      expect(source.view.scrollDOM.scrollTop).toBe(Math.floor(originalText / width) * 20);
      manager.closePanel(created.id);
      source.measure();
      expect(source.view.scrollDOM.scrollTop).toBe(Math.floor(originalText / width) * 20);
    }
    expect(source.view.scrollDOM.scrollTop).toBe(80);
  });

  it("keeps the first visible content anchor through repeated layouts in CodeMirror's actual measurement loop", () => {
    const { manager, addEditor } = workspace();
    const source = addEditor("panel-0", "session-a", 735, 42);
    source.useNativeMeasurements();
    const snapshot = source.view.scrollSnapshot().value;
    const anchor = snapshot.range.head, offset = -snapshot.yMargin;
    for (const scale of [2, 1, 1.5, 1, 2.5, 1]) {
      const created = manager.splitPanelAt("panel-0", "right", { seedFromSource: false })!;
      source.setReflow(scale);
      source.measure();
      expect(source.view.scrollDOM.scrollTop).toBe(source.view.lineBlockAt(anchor).top + offset);
      expect(source.view.scrollDOM.scrollLeft).toBe(42);
      manager.closePanel(created.id);
      source.measure();
      expect(source.view.scrollDOM.scrollTop).toBe(source.view.lineBlockAt(anchor).top + offset);
    }
    expect(source.view.scrollDOM.scrollTop).toBe(735);
  });

  it("preserves each panel's content anchor and horizontal offset when a third panel is split or closed", () => {
    const { manager, addEditor } = workspace();
    const first = addEditor("panel-0", "shared", 315, 28);
    manager.splitPanelAt("panel-0", "right", { seedFromSource: false });
    first.measure();
    const second = addEditor("panel-1", "shared", 987, 64);
    const third = manager.splitPanelAt("panel-1", "down", { seedFromSource: false })!;
    first.setReflow(2);
    second.setReflow(1.5);
    first.measure(); second.measure();
    expect(first.view.scrollDOM.scrollTop).toBe(first.expected());
    expect(second.view.scrollDOM.scrollTop).toBe(second.expected());
    expect(first.view.scrollDOM.scrollLeft).toBe(28);
    expect(second.view.scrollDOM.scrollLeft).toBe(64);

    const firstPosition = captureEditorViewport(first.view)!;
    const secondPosition = captureEditorViewport(second.view)!;
    manager.closePanel(third.id);
    first.setReflow(1); second.setReflow(1);
    first.measure(); second.measure();
    expect(first.view.scrollDOM.scrollTop).toBe(first.expected(firstPosition));
    expect(second.view.scrollDOM.scrollTop).toBe(second.expected(secondPosition));
  });

  it("captures a split's source before DOM reattachment and gives the new view the same selection and content anchor", () => {
    const { manager, addEditor } = workspace();
    const source = addEditor("panel-0", "session-a", 633, 32);
    source.view.dispatch({ selection: { anchor: 120, head: 80 } });
    let splitViewport: EditorViewportState | null | undefined;
    let target: ReturnType<typeof editor>;
    manager.on("panel/created", ({ panelId, sourceViewport }) => {
      splitViewport = sourceViewport;
      // A browser can reset scroll while reattaching. This must not become the
      // split's source of truth.
      source.view.scrollDOM.scrollTop = 0;
      target = addEditor(panelId, "session-a", 0);
      target.setReflow(2);
      restoreEditorViewport(target.view, sourceViewport, { selection: true });
    });
    manager.splitPanelAt("panel-0", "right");
    source.measure(); target!.measure();
    expect(splitViewport?.scrollTop).toBe(633);
    expect(target!.view.state.selection.main).toMatchObject({ anchor: 120, head: 80 });
    expect(target!.view.scrollDOM.scrollTop).toBe(target!.expected(splitViewport!));
    expect(target!.view.scrollDOM.scrollLeft).toBe(32);
    expect(source.view.scrollDOM.scrollTop).toBe(633);
  });

  it("does not overwrite a user's later wheel or scrollbar movement", () => {
    const { manager, addEditor } = workspace();
    const source = addEditor("panel-0", "session-a", 401);
    manager.splitPanelAt("panel-0", "down", { seedFromSource: false });
    source.setReflow(2);
    source.view.dom.dispatchEvent(new WheelEvent("wheel", { deltaY: 80, bubbles: true }));
    source.view.scrollDOM.scrollTop = 722;
    source.measure();
    expect(source.view.scrollDOM.scrollTop).toBe(722);

    manager.maximizePanel("panel-0");
    source.view.scrollDOM.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    source.view.scrollDOM.scrollTop = 850;
    source.view.scrollDOM.dispatchEvent(new Event("scroll"));
    source.measure();
    expect(source.view.scrollDOM.scrollTop).toBe(850);
  });

  it("ignores a pending restore after a different tab or document replaces the active view", () => {
    const { manager, addEditor } = workspace();
    const first = addEditor("panel-0", "session-a", 355);
    manager.splitPanelAt("panel-0", "right", { seedFromSource: false });
    manager.activateTab("panel-0", "session-b");
    first.setReflow(2); first.measure();
    expect(first.view.scrollDOM.scrollTop).toBe(355);
    restoreEditorViewport(first.view, first.saved);
    first.core.setSessionId("session-b");
    first.view.dispatch({ changes: { from: 0, to: first.view.state.doc.length, insert: "new document" } });
    first.view.scrollDOM.scrollTop = 0;
    first.measure();
    expect(first.view.scrollDOM.scrollTop).toBe(0);
  });

  it("keeps the original anchor across repeated layout renders before measurement", () => {
    const { manager, addEditor } = workspace();
    const source = addEditor("panel-0", "session-a", 451);
    manager.splitPanelAt("panel-0", "right", { seedFromSource: false });
    source.view.scrollDOM.scrollTop = 0; // transient reattachment state
    manager.maximizePanel("panel-0");
    source.setReflow(2);
    source.measure();
    expect(source.view.scrollDOM.scrollTop).toBe(source.expected());
    manager.restorePanelLayout();
    source.setReflow(1);
    source.measure();
    expect(source.view.scrollDOM.scrollTop).toBe(451);
  });
});

function movingWorkspace(sourceTabs = ["moving", "remaining"], options: { draftOnLoad?: boolean; sharedPeer?: boolean } = {}) {
  const setup = workspace(options.sharedPeer);
  const { manager, addEditor } = setup;
  const moving = addEditor("panel-0", "moving", 735, 42);
  moving.view.dispatch({ selection: { anchor: 180, head: 150 } });
  const hidden = new Map<string, EditorViewportState>();
  const editors = new Map<string, ReturnType<typeof editor>>([["panel-0:moving", moving]]);
  for (const tab of sourceTabs.filter(id => id !== "moving")) {
    const next = editor(manager.getPanel("panel-0")!.editorHostEl, 219);
    editors.set(`panel-0:${tab}`, next);
    manager.getPanel("panel-0")!.tabs.push({ id: tab, title: tab, isDirty: false });
  }
  const target = manager.splitPanelAt("panel-0", "right", { seedFromSource: false })!;
  moving.measure();
  const peerSession = options.sharedPeer ? "moving" : "existing";
  const existing = addEditor(target.id, peerSession, 1061, 84);
  editors.set(`${target.id}:${peerSession}`, existing);
  const opened: Array<{ panelId: string; tabId: string; focus: boolean }> = [];
  const runtime = new SessionRuntime({
    getActivePanelId: () => manager.getActivePanelId(),
    getPanel: id => manager.getPanel(id),
    listPanels: () => manager.listPanels(),
    getEditor: id => manager.getEditor(id),
    focusPanel: id => manager.focusPanel(id),
    activatePanelTab: (id, tab) => manager.activateTab(id, tab),
    switchSessionDocument: ({ panelId, id }) => {
      const current = manager.getEditor(panelId)?.getView();
      if (current) hidden.set(`${panelId}:${(manager.getEditor(panelId) as any).sessionId}`, captureEditorViewport(current)!);
      let fixture = editors.get(`${panelId}:${id}`);
      if (!fixture) {
        fixture = addEditor(panelId, id, 0);
        editors.set(`${panelId}:${id}`, fixture);
      }
      manager.setPanelEditor(panelId, { sessionId: id, getView: () => fixture!.view, focus: () => {}, setSessionId: () => {} } as any);
      restoreEditorViewport(fixture.view, hidden.get(`${panelId}:${id}`));
      if (options.draftOnLoad) appendConversationDraft(fixture.view);
      return true;
    }
  });
  cleanups.push(() => runtime.dispose());
  manager.on("panel/closed", ({ panelId }) => {
    for (const [key, fixture] of editors) if (key.startsWith(`${panelId}:`)) fixture.view.destroy();
  });
  const move = (tabId = "moving", targetPanelId = target.id, viewport?: EditorViewportState | null) => movePanelTab({
    manager, sourcePanelId: "panel-0", tabId, targetPanelId,
    targetTabId: null, position: "after", viewport,
    captureViewport: (pid, sid) => hidden.get(`${pid}:${sid}`) ?? captureEditorViewport(editors.get(`${pid}:${sid}`)?.view),
    getView: (pid, sid) => editors.get(`${pid}:${sid}`)?.view,
    openTab: (panelId, tabId, focus) => {
      opened.push({ panelId, tabId, focus });
      return runtime.openPanelSession(panelId, tabId, { focus });
    },
    removeSlot: (pid, sid) => editors.get(`${pid}:${sid}`)?.view.destroy(),
    tabsChanged: () => {},
    syncTabs: () => {},
    pickNextTab: (_pid, _sid, tabs) => tabs[0]?.id ?? null
  });
  return { ...setup, moving, existing, target, editors, hidden, opened, move };
}

async function finishMove() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

describe("tab viewport transfer", () => {
  it("retains the reference text across six actual tab moves and keeps the peer viewport independent", async () => {
    const { manager, addEditor } = workspace(true);
    let moving = addEditor("panel-0", "shared", 80);
    wrappedParagraph(moving);
    const peerPanel = manager.splitPanelAt("panel-0", "right", { seedFromSource: false })!;
    moving.measure();
    const peer = addEditor(peerPanel.id, "other-session", 147, 19);
    let width = 80, text = moving.core.getValue();
    const runtime = new SessionRuntime({
      getActivePanelId: () => manager.getActivePanelId(),
      getPanel: id => manager.getPanel(id), listPanels: () => manager.listPanels(),
      getEditor: id => manager.getEditor(id), focusPanel: id => manager.focusPanel(id),
      activatePanelTab: (id, tab) => manager.activateTab(id, tab),
      switchSessionDocument: ({ panelId, id }) => {
        moving = addEditor(panelId, id, 0);
        wrappedParagraph(moving, width, text);
        appendConversationDraft(moving.view);
        return true;
      }
    });
    cleanups.push(() => runtime.dispose());
    let currentId = "panel-0";
    const widths = [40, 70, 32, 80, 50, 80];
    for (const [index, columns] of widths.entries()) {
      const viewport = captureEditorViewport(moving.view)!;
      text = moving.core.getValue(); width = columns;
      const target = manager.splitPanelAt(peerPanel.id, index % 2 ? "right" : "down", { seedFromSource: false })!;
      movePanelTab({
        manager, sourcePanelId: currentId, targetPanelId: target.id,
        tabId: "shared", targetTabId: null, position: "after", viewport,
        captureViewport: () => viewport, getView: pid => manager.getEditor(pid)?.getView(),
        openTab: (pid, sid, focus) => runtime.openPanelSession(pid, sid, { focus }),
        removeSlot: () => {}, tabsChanged: () => {}, syncTabs: () => {}, pickNextTab: () => null
      });
      await finishMove();
      moving.measure(); peer.measure();
      expect(manager.getPanel(currentId)).toBeNull();
      expect(manager.listPanels()).toHaveLength(2);
      expect(moving.view.scrollDOM.scrollTop).toBe(Math.floor(320 / columns) * 20);
      expect(peer.view.scrollDOM.scrollTop).toBe(147);
      expect(peer.view.scrollDOM.scrollLeft).toBe(19);
      currentId = target.id;
    }
    expect(moving.view.scrollDOM.scrollTop).toBe(80);
  });

  it("preserves the original top viewport after scrolling, splitting right, then dragging the right tab below with real focus changes", async () => {
    const nativeScrollTop = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!.set!;
    const { manager, addEditor } = workspace(true);
    const top = addEditor("panel-0", "shared", 735, 42);
    top.view.focus();
    const original = captureEditorViewport(top.view)!;
    let right!: ReturnType<typeof editor>;
    manager.on("panel/created", ({ panelId, sourceViewport, seedFromSource }) => {
      if (seedFromSource) {
        right = addEditor(panelId, "shared", 0);
        restoreEditorViewport(right.view, sourceViewport, { selection: true });
        right.view.focus();
      } else {
        // A browser's layout reset bypasses JavaScript scrollTop setters.
        nativeScrollTop.call(top.view.scrollDOM, 0);
      }
    });
    const rightPanel = manager.splitPanelAt("panel-0", "right")!;
    top.measure(); right.measure();
    expect(top.view.scrollDOM.scrollTop).toBe(735);
    expect(document.activeElement).toBe(right.view.contentDOM);
    const dragged = captureEditorViewport(right.view)!;
    rightPanel.tabsBarEl.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    const bottomPanel = manager.splitPanelAt("panel-0", "down", { seedFromSource: false })!;
    let bottom!: ReturnType<typeof editor>;
    const runtime = new SessionRuntime({
      getActivePanelId: () => manager.getActivePanelId(),
      getPanel: id => manager.getPanel(id),
      listPanels: () => manager.listPanels(),
      getEditor: id => manager.getEditor(id),
      focusPanel: id => manager.focusPanel(id),
      activatePanelTab: (id, tab) => manager.activateTab(id, tab),
      switchSessionDocument: ({ panelId, id }) => {
        bottom = addEditor(panelId, id, 0);
        appendConversationDraft(bottom.view);
        return true;
      }
    });
    cleanups.push(() => runtime.dispose());
    movePanelTab({
      manager, sourcePanelId: rightPanel.id, targetPanelId: bottomPanel.id,
      tabId: "shared", targetTabId: null, position: "after", viewport: dragged,
      captureViewport: () => dragged,
      getView: pid => manager.getEditor(pid)?.getView(),
      openTab: (pid, sid, focus) => runtime.openPanelSession(pid, sid, { focus }),
      removeSlot: () => {}, tabsChanged: () => {}, syncTabs: () => {},
      pickNextTab: () => null
    });
    await finishMove();
    bottom.view.focus();
    top.setReflow(2); bottom.setReflow(2);
    top.measure(); bottom.measure();
    expect(manager.getPanel(rightPanel.id)).toBeNull();
    expect(manager.getActivePanelId()).toBe(bottomPanel.id);
    expect(document.activeElement).toBe(bottom.view.contentDOM);
    expect(top.view.state.doc.eq(bottom.view.state.doc)).toBe(true);
    expect(top.view.scrollDOM.scrollTop).toBe(top.expected(original));
    expect(bottom.view.scrollDOM.scrollTop).toBe(bottom.expected(dragged));
    expect(top.view.scrollDOM.scrollLeft).toBe(42);
  });

  it("keeps both viewports when an only-tab panel is dragged below its peer and loading appends the next user row", async () => {
    const { manager, editors, moving, existing, target, move } = movingWorkspace(["moving"], {
      draftOnLoad: true, sharedPeer: true
    });
    const savedMoving = captureEditorViewport(moving.view)!;
    const savedPeer = captureEditorViewport(existing.view)!;
    const length = moving.view.state.doc.length;
    const bottom = manager.splitPanelAt(target.id, "down", { seedFromSource: false })!;
    existing.view.scrollDOM.scrollTop = 0; // transient DOM/layout reset
    move("moving", bottom.id, savedMoving);
    await finishMove();
    const moved = editors.get(`${bottom.id}:moving`)!;
    moved.view.scrollDOM.scrollTop = 0;
    existing.setReflow(2); moved.setReflow(2);
    existing.measure(); moved.measure();
    expect(manager.getPanel("panel-0")).toBeNull();
    expect(moved.view.state.doc.length).toBe(length + 6);
    expect(existing.view.state.doc.eq(moved.view.state.doc)).toBe(true);
    expect(existing.view.scrollDOM.scrollTop).toBe(existing.expected(savedPeer));
    expect(moved.view.scrollDOM.scrollTop).toBe(moved.expected(savedMoving));
    expect(moved.view.state.selection.main).toMatchObject({ anchor: 180, head: 150 });
    expect(moved.view.scrollDOM.scrollLeft).toBe(42);
  });

  it("maps a pending content anchor through document edits instead of discarding it", () => {
    const { manager, addEditor } = workspace();
    const fixture = addEditor("panel-0", "moving", 735);
    const saved = captureEditorViewport(fixture.view)!;
    const initialPosition = saved.anchorPos;
    manager.splitPanelAt("panel-0", "down", { seedFromSource: false });
    fixture.view.scrollDOM.scrollTop = 0;
    fixture.view.dispatch({ changes: { from: 0, insert: "new header\n" } });
    fixture.setReflow(2); fixture.measure();
    const position = initialPosition + "new header\n".length;
    const expected = fixture.view.lineBlockAt(position).top + saved.anchorOffset;
    expect(fixture.view.scrollDOM.scrollTop).toBe(expected);
  });

  it("keeps a saved hidden tab's content anchor after background document updates", () => {
    const { manager, addEditor } = workspace();
    const fixture = addEditor("panel-0", "moving", 735);
    const saved = captureEditorViewport(fixture.view)!;
    const initialPosition = saved.anchorPos;
    fixture.view.dom.style.display = "none";
    fixture.view.dispatch({ changes: { from: 0, insert: "new header\n" } });
    fixture.view.dom.style.display = "";
    restoreEditorViewport(fixture.view, saved);
    fixture.setReflow(2); fixture.measure();
    expect(fixture.view.scrollDOM.scrollTop).toBe(
      fixture.view.lineBlockAt(initialPosition + "new header\n".length).top + saved.anchorOffset
    );
  });

  it("preserves an in-flight anchor through an identical full-document setValue", () => {
    const { manager, addEditor } = workspace();
    const fixture = addEditor("panel-0", "moving", 735);
    const saved = captureEditorViewport(fixture.view)!;
    manager.splitPanelAt("panel-0", "down", { seedFromSource: false });
    fixture.core.setValue(fixture.core.getValue(), { source: "session-load" });
    fixture.view.scrollDOM.scrollTop = 0;
    fixture.setReflow(2); fixture.measure();
    expect(fixture.view.scrollDOM.scrollTop).toBe(fixture.expected(saved));
  });

  it("moves the active tab's viewport and restores the remaining source tab from its own cached state", async () => {
    const { manager, target, editors, hidden, opened, move, moving } = movingWorkspace();
    const saved = captureEditorViewport(moving.view)!;
    hidden.set("panel-0:remaining", captureEditorViewport(editors.get("panel-0:remaining")!.view)!);
    editors.get("panel-0:remaining")!.view.scrollDOM.scrollTop = 0;
    move();
    await finishMove();
    const targetView = editors.get(`${target.id}:moving`)!;
    targetView.setReflow(2); targetView.measure();
    editors.get("panel-0:remaining")!.measure();
    expect(targetView.view.scrollDOM.scrollTop).toBe(targetView.expected(saved));
    expect(targetView.view.scrollDOM.scrollLeft).toBe(42);
    expect(targetView.view.state.selection.main).toMatchObject({ anchor: 180, head: 150 });
    expect(editors.get("panel-0:remaining")!.view.scrollDOM.scrollTop).toBe(219);
    expect(manager.getPanel("panel-0")!.activeTabId).toBe("remaining");
    expect(opened).toEqual([
      { panelId: "panel-0", tabId: "remaining", focus: false },
      { panelId: target.id, tabId: "moving", focus: true }
    ]);
  });

  it("captures a tab before closing its only source panel", async () => {
    const { manager, target, editors, moving, move, existing } = movingWorkspace(["moving"]);
    const saved = captureEditorViewport(moving.view)!;
    move();
    await finishMove();
    const moved = editors.get(`${target.id}:moving`)!;
    moved.measure(); existing.measure();
    expect(manager.getPanel("panel-0")).toBeNull();
    expect(moved.view.scrollDOM.scrollTop).toBe(735);
    expect(moved.view.scrollDOM.scrollLeft).toBe(42);
    expect(moved.view.state.selection).toEqual(saved.selection);
    expect(existing.view.scrollDOM.scrollTop).toBe(1061);
  });

  it("moves a hidden tab using its saved viewport instead of the visible tab's viewport", async () => {
    const { manager, target, editors, hidden, move } = movingWorkspace();
    const background = editors.get("panel-0:remaining")!;
    background.view.dispatch({ selection: { anchor: 20, head: 20 } });
    hidden.set("panel-0:remaining", captureEditorViewport(background.view)!);
    background.view.scrollDOM.scrollTop = 0;
    move("remaining");
    await finishMove();
    const moved = editors.get(`${target.id}:remaining`)!;
    moved.measure();
    expect(moved.view.scrollDOM.scrollTop).toBe(219);
    expect(moved.view.state.selection.main.head).toBe(20);
    expect(manager.getPanel("panel-0")!.activeTabId).toBe("moving");
    expect(editors.get("panel-0:moving")!.view.scrollDOM.scrollTop).toBe(735);
  });

  it("uses the dragged tab's pre-split snapshot when dropping at a panel edge", async () => {
    const { manager, editors, moving, move } = movingWorkspace();
    const saved = captureEditorViewport(moving.view)!;
    const created = manager.splitPanelAt("panel-1", "down", { seedFromSource: false })!;
    moving.view.scrollDOM.scrollTop = 0;
    move("moving", created.id, saved);
    await finishMove();
    const moved = editors.get(`${created.id}:moving`)!;
    moved.measure();
    expect(moved.view.scrollDOM.scrollTop).toBe(735);
  });

  it("reorders tabs within one panel without activating or restoring any editor", () => {
    const { manager, moving } = movingWorkspace();
    const openTab = vi.fn();
    const captureViewport = vi.fn();
    movePanelTab({
      manager, sourcePanelId: "panel-0", targetPanelId: "panel-0", tabId: "moving",
      targetTabId: "remaining", position: "after", captureViewport,
      getView: () => moving.view, openTab, removeSlot: vi.fn(),
      tabsChanged: vi.fn(), syncTabs: vi.fn(), pickNextTab: () => null
    });
    expect(manager.getPanel("panel-0")!.tabs.map(tab => tab.id)).toEqual(["remaining", "moving"]);
    expect(manager.getPanel("panel-0")!.activeTabId).toBe("moving");
    expect(moving.view.scrollDOM.scrollTop).toBe(735);
    expect(openTab).not.toHaveBeenCalled();
    expect(captureViewport).not.toHaveBeenCalled();
  });

  it("keeps the destination's own viewport when it already has the same session open", async () => {
    const { addEditor, target, editors, move } = movingWorkspace();
    const destination = addEditor(target.id, "moving", 1441, 97);
    destination.view.dispatch({ selection: { anchor: 50, head: 50 } });
    editors.set(`${target.id}:moving`, destination);
    move();
    await finishMove(); destination.measure();
    expect(destination.view.scrollDOM.scrollTop).toBe(1441);
    expect(destination.view.scrollDOM.scrollLeft).toBe(97);
    expect(destination.view.state.selection.main.head).toBe(50);
    expect(target.tabs.filter(tab => tab.id === "moving")).toHaveLength(1);
  });

  it.each(["wheel", "keydown"])("cancels async restoration after user %s in the target panel", async eventType => {
    const { manager, addEditor } = workspace();
    const source = addEditor("panel-0", "session-a", 735);
    const target = manager.splitPanelAt("panel-0", "right", { seedFromSource: false })!;
    const next = addEditor(target.id, "session-a", 129);
    let resolve!: (value: boolean) => void;
    const opening = openWithEditorViewport({
      host: target.rootEl, state: source.saved, getView: () => next.view, isCurrent: () => true,
      open: () => new Promise<boolean>(done => { resolve = done; })
    });
    next.view.dom.dispatchEvent(new Event(eventType, { bubbles: true }));
    resolve(true);
    await opening; next.measure();
    expect(next.view.scrollDOM.scrollTop).toBe(129);
  });

  it("does not cancel a target restore when another panel is scrolled", async () => {
    const { manager, addEditor } = workspace();
    const source = addEditor("panel-0", "session-a", 735);
    const target = manager.splitPanelAt("panel-0", "right", { seedFromSource: false })!;
    const next = addEditor(target.id, "session-a", 0);
    let resolve!: (value: boolean) => void;
    const opening = openWithEditorViewport({
      host: target.rootEl, state: source.saved, getView: () => next.view, isCurrent: () => true,
      open: () => new Promise<boolean>(done => { resolve = done; })
    });
    source.view.dom.dispatchEvent(new WheelEvent("wheel", { deltaY: 80, bubbles: true }));
    source.view.scrollDOM.scrollTop = 901;
    resolve(true);
    await opening; next.measure(); source.measure();
    expect(next.view.scrollDOM.scrollTop).toBe(735);
    expect(source.view.scrollDOM.scrollTop).toBe(901);
  });

  it("does not apply the moved viewport after loading fails or a different tab wins", async () => {
    const { manager, addEditor } = workspace();
    const source = addEditor("panel-0", "session-a", 735);
    const target = manager.splitPanelAt("panel-0", "right", { seedFromSource: false })!;
    const next = addEditor(target.id, "session-a", 129);
    const options = { host: target.rootEl, state: source.saved, getView: () => next.view };
    await openWithEditorViewport({ ...options, open: () => false, isCurrent: () => true });
    await openWithEditorViewport({ ...options, open: () => true, isCurrent: () => false });
    next.measure();
    expect(next.view.scrollDOM.scrollTop).toBe(129);
  });
});
