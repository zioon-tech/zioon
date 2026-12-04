import type { EditorView } from "@codemirror/view";
import { openWithEditorViewport, type EditorViewportState } from "../editor/viewport-state";
import type { PanelManager } from "./PanelManager";
import type { PanelTab } from "./types";

export function movePanelTab(opts: {
  manager: PanelManager;
  sourcePanelId: string;
  tabId: string;
  targetPanelId: string;
  targetTabId: string | null;
  position: "before" | "after";
  viewport?: EditorViewportState | null;
  captureViewport(panelId: string, tabId: string): EditorViewportState | null;
  getView(panelId: string, tabId: string): EditorView | null | undefined;
  openTab(panelId: string, tabId: string, focus: boolean): boolean | Promise<boolean>;
  removeSlot(panelId: string, tabId: string): void;
  tabsChanged(panelId: string): void;
  syncTabs(panelId: string): void;
  pickNextTab(panelId: string, tabId: string, tabs: PanelTab[], index: number): string | null;
}): void {
  const { manager, sourcePanelId, tabId, targetPanelId, targetTabId, position } = opts;
  const source = manager.getPanel(sourcePanelId), target = manager.getPanel(targetPanelId);
  if (!source || !target) return;
  const index = source.tabs.findIndex(tab => tab.id === tabId);
  if (index < 0 || (source === target && (!targetTabId || targetTabId === tabId))) return;
  const moving = source.tabs[index];
  const tabs = target.tabs.filter(tab => tab.id !== tabId);
  const targetIndex = tabs.findIndex(tab => tab.id === targetTabId);
  const insert = targetIndex < 0 ? tabs.length : targetIndex + (position === "after" ? 1 : 0);
  if (source === target && targetIndex < 0) return;
  const viewport = source === target ? null
    : target.tabs.some(tab => tab.id === tabId)
      ? opts.captureViewport(targetPanelId, tabId)
      : opts.viewport ?? opts.captureViewport(sourcePanelId, tabId);
  tabs.splice(insert, 0, moving);
  target.tabs = tabs;
  opts.tabsChanged(targetPanelId);
  if (source === target) {
    opts.syncTabs(sourcePanelId);
    return;
  }
  if (source.tabs.length <= 1) {
    manager.closePanel(sourcePanelId);
  } else {
    const remaining = source.tabs.filter(tab => tab.id !== tabId);
    const next = source.activeTabId === tabId
      ? opts.pickNextTab(sourcePanelId, tabId, remaining, index) : null;
    source.tabs = remaining;
    opts.removeSlot(sourcePanelId, tabId);
    if (next) void opts.openTab(sourcePanelId, next, false);
    opts.tabsChanged(sourcePanelId);
    opts.syncTabs(sourcePanelId);
  }
  void openWithEditorViewport({
    host: target.rootEl,
    state: viewport,
    open: () => opts.openTab(targetPanelId, tabId, true),
    getView: () => opts.getView(targetPanelId, tabId),
    isCurrent: () => manager.getPanel(targetPanelId) === target && target.activeTabId === tabId
      && manager.getEditor(targetPanelId)?.getView?.() === opts.getView(targetPanelId, tabId)
  });
}
