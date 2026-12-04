import { createAdcWorkspaceBrowser } from "./adc-workspace-client.mjs";
import { readWorkbenchRuntimeConfig } from "./workbench-runtime-config.ts";
import { currentWorkbenchSpace } from "./workbench-space.ts";
const identity = () => JSON.stringify([currentWorkbenchSpace(),
  window.zion?.state?.get?.("adc.workspaceEpoch") || 0]);
let browser, key;
const pending = new Map();
export function resetWorkbenchAdcWorkspace() {
  // First discovery fills in connection details; only actual invalidation
  // changes the identity of already open file/terminal connections.
  const state = window.zion?.state;
  state?.set?.("adc.workspaceEpoch", (state?.get?.("adc.workspaceEpoch") || 0) + 1);
  browser?.dispose(); browser = undefined; key = undefined; pending.clear();
  window.zion?.state?.set?.("adc.workspaces", []);
  window.zion?.events?.emit?.("adc/workspacesChanged", { sessions: [], terminals: [] });
}
export function workbenchAdcWorkspace() {
  const config = readWorkbenchRuntimeConfig();
  if (config.mode === "browser") throw new Error("请先连接 Zioon Runtime。");
  const next = `${config.baseUrl}:${identity()}`;
  if (next !== key) {
    browser?.dispose();
    browser = createAdcWorkspaceBrowser({ runtimeBaseUrl: config.baseUrl, identity,
      onSessionClosed(id) {
        const sessions = (window.zion?.state?.get?.("adc.workspaces") || []).filter(s => s.id !== id);
        window.zion?.state?.set?.("adc.workspaces", sessions);
        window.zion?.events?.emit?.("adc/workspaceClosed", { id });
      } });
    key = next;
  }
  return browser;
}

export function openAdcWorkspace(resourceBindingId, { terminal = false, mode = "read-only" } = {}) {
  const browser = workbenchAdcWorkspace();
  const requestKey = `${key}:${resourceBindingId}:${mode}:${terminal}`;
  if (pending.has(requestKey)) return pending.get(requestKey);
  const work = (async () => {
    const workspace = await browser.reuse(resourceBindingId, { terminal, mode })
      || await browser.open({ resourceBindingId, terminal, mode });
    browser.assert();
    const listed = await browser.api("/v1/adc-workspaces");
    window.zion?.state?.set?.("adc.workspaces", listed.sessions);
    window.zion?.events?.emit?.("adc/workspacesChanged", listed);
    return workspace;
  })();
  pending.set(requestKey, work);
  work.finally(() => { if (pending.get(requestKey) === work) pending.delete(requestKey); }).catch(() => {});
  return work;
}
