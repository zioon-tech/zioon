import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PanelManager, createPanelDomShell } from "../src/panel/PanelManager";
import { movePanelTab } from "../src/panel/tab-move";
import { reconcileKeyedElements } from "../src/ui/keyed-elements";

const source = readFileSync("src/main.ts", "utf8");
const tree = ts.createSourceFile("main.ts", source, ts.ScriptTarget.Latest, true);
const names = new Set([
  "mountPanelSessionTabsBar", "isFilePanelTabId", "pickPreviousVisitedPanelTab",
  "ensurePanelDropPreview", "hidePanelDropPreview", "getPanelDropSideFromPoint", "showPanelDropPreview"
]);
// Execute the actual main.ts mount without starting the full workbench.
const code = ts.transpileModule(`
  let panelTabDragState = null;
  const PANEL_TAB_DND_MIME = "application/x-zion-panel-tab";
  const panelTabVisitHistory = new Map();
  let panelDropPreviewEl = null, panelDropPreviewLabelEl = null;
  ${tree.statements.filter(node => ts.isFunctionDeclaration(node) && names.has(node.name?.text || ""))
    .map(node => node.getText(tree)).join("\n")}
`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
const createMount = () => new Function("movePanelTab", "captureEditorViewport", "reconcileKeyedElements", "zionIconHtml",
  `${code}\nreturn mountPanelSessionTabsBar;`)(movePanelTab, () => null, reconcileKeyedElements, () => "");

let manager: PanelManager | null = null;
const ambientZion = window.zion;
afterEach(() => {
  manager?.listPanels().slice(1).forEach(panel => manager?.closePanel(panel.id));
  manager?.dispose();
  manager = null;
  document.body.replaceChildren();
  window.zion = ambientZion;
  vi.restoreAllMocks();
});

function fixture(targetIds = ["b", "c"]) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const listeners = new Map<string, Set<(payload: any) => void>>();
  const on = (name: string, listener: (payload: any) => void) => {
    const set = listeners.get(name) ?? new Set();
    listeners.set(name, set);
    set.add(listener);
    return { dispose: () => set.delete(listener) };
  };
  const emit = (name: string, payload: any) => listeners.get(name)?.forEach(listener => listener(payload));
  const initial = {
    id: "panel-0", tabs: ["a", "keep"].map(id => ({ id, title: id, isDirty: false })),
    activeTabId: "a", editor: null, ...createPanelDomShell("panel-0")
  };
  manager = new PanelManager({ host, initialPanel: initial, createPanelDom: createPanelDomShell, emit });
  const target = manager.splitPanelAt("panel-0", "right", { seedFromSource: false })!;
  target.tabs = targetIds.map(id => ({ id, title: id, isDirty: false }));
  target.activeTabId = targetIds[0] ?? null;
  const values = new Map();
  const openSession = (pid: string, sid: string, options: any) => {
    manager!.activateTab(pid, sid);
    if (options?.focus !== false) manager!.focusPanel(pid);
    return true;
  };
  window.zion = {
    events: { on, emit },
    state: { get: (key: string) => values.get(key), set: (key: string, value: any) => values.set(key, value), onDidChange: () => ({ dispose() {} }) },
    commands: { executeCommand: vi.fn() },
    panels: {
      list: () => manager!.listPanels(), getActivePanelId: () => manager!.getActivePanelId(),
      focus: (pid: string) => manager!.focusPanel(pid), openSession, openTab: openSession
    }
  } as any;
  const mount = createMount();
  const addGeometry = (pid: string, x: number) => {
    const panel = manager!.getPanel(pid)!;
    mount(panel.tabsBarEl, pid, manager);
    const viewport = panel.tabsBarEl.querySelector<HTMLElement>(".zion-panel-session-tabs-viewport")!;
    const root = viewport.querySelector<HTMLElement>(".zion-editor-session-tabs")!;
    Object.defineProperty(viewport, "clientWidth", { value: 300, configurable: true });
    vi.spyOn(viewport, "getBoundingClientRect").mockImplementation(() => new DOMRect(x, 0, 300, 30));
    vi.spyOn(panel.rootEl, "getBoundingClientRect").mockImplementation(() => new DOMRect(x, 0, 400, 600));
    const tab = (id: string) => root.querySelector<HTMLElement>(`[data-session-id="${id}"]`)!;
    panel.tabs.forEach((item, i) => vi.spyOn(tab(item.id), "getBoundingClientRect").mockImplementation(() => {
      const translate = Number(root.style.transform.match(/translateX\(([-\d.]+)px\)/)?.[1] || 0);
      return new DOMRect(x + i * 100 + translate, 0, 100, 28);
    }));
    return { panel, root, viewport, tab, marker: viewport.querySelector<HTMLElement>(".zion-panel-tab-insertion-marker")! };
  };
  const from = addGeometry(initial.id, 0), to = addGeometry(target.id, 500);
  const transfer = { effectAllowed: "", dropEffect: "", setData: vi.fn(), getData: () => "" };
  const drag = (element: HTMLElement, type: string, x: number, y = 15, relatedTarget?: HTMLElement) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, relatedTarget });
    Object.defineProperty(event, "dataTransfer", { value: transfer });
    element.dispatchEvent(event);
    return event;
  };
  const start = () => drag(from.tab("a"), "dragstart", 50);
  const shownMarkers = () => [...document.querySelectorAll<HTMLElement>(".zion-panel-tab-insertion-marker")].filter(el => !el.hidden);
  const ids = () => manager!.getPanel(target.id)!.tabs.map(tab => tab.id);
  return { from, to, drag, start, shownMarkers, ids, transfer };
}

describe("mounted panel tab dragging", () => {
  it.each([[520, "1px", ["a", "b", "c"]], [580, "100px", ["b", "a", "c"]], [760, "200px", ["b", "c", "a"]]] as const)(
    "shows the actual insertion boundary at x=%s", (x, markerX, expected) => {
      const f = fixture();
      f.start();
      const event = f.drag(f.to.root, "dragover", x);
      expect(event.defaultPrevented).toBe(true);
      expect(f.transfer.dropEffect).toBe("move");
      expect(f.shownMarkers()).toEqual([f.to.marker]);
      expect(f.to.marker.style.left).toBe(markerX);
      expect(document.querySelector(".zion-panel-drop-preview.show")).toBeNull();
      f.drag(f.to.root, "drop", x);
      expect(f.ids()).toEqual(expected);
      expect(f.shownMarkers()).toHaveLength(0);
      expect(manager!.listPanels()).toHaveLength(2);
    }
  );

  it.each(["viewport", "new-button"])("appends from the header %s without creating a split", where => {
    const f = fixture();
    const target = where === "viewport" ? f.to.viewport
      : f.to.panel.tabsBarEl.querySelector<HTMLElement>("[data-zion-panel-tabs-new-session-button]")!;
    f.start();
    f.drag(target, "dragover", 810);
    expect(f.to.marker.style.left).toBe("200px");
    expect(document.querySelector(".zion-panel-drop-preview.show")).toBeNull();
    f.drag(target, "drop", 810);
    expect(f.ids()).toEqual(["b", "c", "a"]);
    expect(manager!.listPanels()).toHaveLength(2);
  });

  it("accepts an empty tab bar with the same insertion feedback", () => {
    const f = fixture([]);
    f.start();
    f.drag(f.to.viewport, "dragover", 600);
    expect(f.to.marker.style.left).toBe("1px");
    f.drag(f.to.viewport, "drop", 600);
    expect(f.ids()).toEqual(["a"]);
  });

  it("recomputes the drop from its final coordinates", () => {
    const f = fixture();
    f.start();
    f.drag(f.to.tab("b"), "dragover", 520);
    f.drag(f.to.root, "drop", 760);
    expect(f.ids()).toEqual(["b", "c", "a"]);
  });

  it("clears the previous panel's marker and clears cancellation globally", () => {
    const f = fixture();
    f.start();
    f.drag(f.to.root, "dragover", 580);
    f.drag(f.from.root, "dragover", 180);
    expect(f.shownMarkers()).toEqual([f.from.marker]);
    f.drag(f.from.tab("a"), "dragend", 180);
    expect(f.shownMarkers()).toHaveLength(0);
    expect(document.querySelector(".is-dragging")).toBeNull();
  });

  it("reorders within the source panel when dropped in its trailing whitespace", () => {
    const f = fixture();
    f.start();
    f.drag(f.from.root, "dragover", 260);
    f.drag(f.from.root, "drop", 260);
    expect(f.from.panel.tabs.map(tab => tab.id)).toEqual(["keep", "a"]);
  });

  it("positions the marker in viewport coordinates after scrolling the tab strip", () => {
    const f = fixture(["b", "c", "d", "e", "f", "g"]);
    Object.defineProperty(f.to.root, "scrollWidth", { value: 600, configurable: true });
    f.to.viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: 150, bubbles: true, cancelable: true }));
    expect(f.to.root.style.transform).toBe("translateX(-150px)");
    f.start();
    f.drag(f.to.root, "dragover", 570);
    expect(f.to.marker.style.left).toBe("50px");
    f.drag(f.to.root, "drop", 570);
    expect(f.ids()).toEqual(["b", "c", "a", "d", "e", "f", "g"]);
  });

  it("switches between tab insertion and body split previews without leaving either behind", () => {
    const f = fixture();
    f.start();
    f.drag(f.to.root, "dragover", 580);
    f.drag(f.to.panel.editorHostEl, "dragover", 880, 300);
    expect(f.shownMarkers()).toHaveLength(0);
    expect(document.querySelector(".zion-panel-drop-preview.show")).not.toBeNull();
    f.drag(f.to.root, "dragover", 580);
    expect(document.querySelector(".zion-panel-drop-preview.show")).toBeNull();
    f.drag(f.from.tab("a"), "dragend", 50);
    expect(f.shownMarkers()).toHaveLength(0);
  });
});
