import { currentAccountSession } from "../../packages/account-ui/src/client";
import { workbenchStorage } from "./workbench-space.ts";
import { readWorkbenchRuntimeConfig } from "./workbench-runtime-config.ts";

export function activeExecutionSession(zion = globalThis.window?.zion) {
  const panelId = zion?.panels?.getActivePanelId?.();
  return zion?.panels?.list?.().find(p => p.id === panelId)?.activeTabId
    || zion?.state?.get?.("ui.editorTabs.activeSessionId") || "";
}

function selectionKey(sessionId) {
  const account = currentAccountSession();
  if (!sessionId || !account?.user?.id || !account?.space?.id) return null;
  return `zion.execution.session:${JSON.stringify([
    readWorkbenchRuntimeConfig().baseUrl, account.user.id, account.space.id, sessionId
  ])}`;
}

export function readExecutionSelection(sessionId = activeExecutionSession()) {
  const key = selectionKey(sessionId);
  if (!key) return null;
  try {
    const value = JSON.parse(workbenchStorage.getItem(key) || "null");
    return /^erb_[a-f0-9]{32}$/.test(value?.resourceBindingId)
      ? { resourceBindingId: value.resourceBindingId, label: String(value.label || "设备目录"),
        ...(value.connectionIdentity ? { connectionIdentity: value.connectionIdentity } : {}) } : null;
  } catch { return null; }
}

export function captureExecutionTarget(sessionId) {
  const selected = readExecutionSelection(sessionId);
  return selected ? { resourceBindingId: selected.resourceBindingId } : null;
}

export function selectExecutionResource(resource, sessionId = activeExecutionSession(), zion = globalThis.window?.zion) {
  const key = selectionKey(sessionId);
  if (!key) throw new Error("请先登录并打开一段对话。");
  if (resource) {
    if (!/^erb_[a-f0-9]{32}$/.test(resource.id)) throw new Error("设备目录无效。");
    workbenchStorage.setItem(key, JSON.stringify({ resourceBindingId: resource.id, label: resource.label,
      connectionIdentity: zion?.state?.get?.("adc.connectionIdentity") || "" }));
  } else workbenchStorage.removeItem(key);
  zion?.events?.emit?.("execution/selectionChanged", { sessionId });
}

/** The terminal sidebar owns the UI. Keep these host commands for plugins
 * and capture the chat identity before any asynchronous directory lookup. */
export function installExecutionSelector(zion = window.zion) {
  const current = () => activeExecutionSession(zion);
  const register = (id, action) => zion.commands?.registerCommand?.(id, action);
  const subscriptions = [
    register("chat.selectExecutionLocation", () => zion.commands?.executeCommand?.("terminal.openManager")),
    register("chat.captureExecutionLocation", () => {
      const sessionId = current();
      return { sessionId, scope: selectionKey(sessionId) };
    }),
    register("chat.applyExecutionLocation", ({ selection, resource }) => {
      if (!selection?.scope || selection.sessionId !== current()
        || selection.scope !== selectionKey(selection.sessionId)
        || zion.state?.get?.("workbench.accessChanged")) throw new Error("账户或对话已变化，请重新选择目录。");
      selectExecutionResource(resource, selection.sessionId, zion);
    })
  ];
  return { dispose() { subscriptions.forEach(s => s?.dispose?.()); } };
}
