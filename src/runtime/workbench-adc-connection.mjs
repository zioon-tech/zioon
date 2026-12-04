import { readWorkbenchRuntimeConfig } from "./workbench-runtime-config.ts";
import { currentWorkbenchSpace } from "./workbench-space.ts";
import { createRequestSignal } from "../../packages/runtime-client/src/request-signal.mjs";
/* global URL, window, fetch, location */
import { openAdcWorkspace, resetWorkbenchAdcWorkspace } from "./workbench-adc-workspace.mjs";
import { adcDeviceKey, adcDirectoryKey } from "./adc-directory-identity.mjs";
import { adcErrorMessage } from "./adc-error-message.mjs";
import { matchesAdcFileDirectory } from "./adc-file-source-identity.mjs";
export { adcDeviceKey, adcDirectoryKey };

const controllers = new WeakMap();
const scope = () => JSON.stringify([readWorkbenchRuntimeConfig().baseUrl, currentWorkbenchSpace()]);
export function trustedAdcUrl(value, origin, path) {
  const base = new URL(origin), url = new URL(value, base);
  if (base.username || base.password || base.search || base.hash
    || (base.protocol !== "https:" && !(base.protocol === "http:" && ["127.0.0.1", "localhost"].includes(base.hostname)))
    || url.origin !== base.origin || url.username || url.password || url.hash
    || (path && url.pathname !== path)) throw new Error("ADC 登录地址无效，请检查服务配置。");
  return url.href;
}

/** One shared controller. Tokens stay with the Runtime account connection. */
export function workbenchAdcConnection(zion = window.zion) {
  if (controllers.has(zion)) return controllers.get(zion);
  let epoch = 0, refreshPending, status = {}, directories = [], active = false;
  const registrations = new Map();
  async function api(path, body) {
    const config = readWorkbenchRuntimeConfig(), snapshot = scope(), generation = epoch;
    if (config.mode === "browser") throw new Error("请先连接 Zioon Runtime。");
    const timeout = createRequestSignal(undefined, 45_000);
    try {
      const response = await fetch(`${config.baseUrl.replace(/\/$/, "")}${path}`, {
        method: body === undefined ? "GET" : "POST", credentials: "include", redirect: "error",
        signal: timeout.signal, headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      });
      const value = await response.json();
      if (snapshot !== scope() || generation !== epoch) throw new Error("账户或 ADC 连接已变化，请重试。");
      if (!response.ok) throw Object.assign(new Error(adcErrorMessage({ ...value, status: response.status })),
        { code: value.code, status: response.status });
      return value;
    } finally { timeout.dispose(); }
  }
  const command = input => api("/v1/adc/connection", input);
  function clear({ keepFileAliases = false } = {}) {
    epoch++; registrations.clear(); directories = []; refreshPending = undefined;
    if (!keepFileAliases) zion.state?.set?.("adc.fileBindingAliases", []);
    resetWorkbenchAdcWorkspace();
    zion.state?.set?.("adc.directories", []);
    const sessions = zion.state?.get?.("terminal.sessions");
    zion.state?.set?.("terminal.sessions", (sessions || []).filter(s => s.provider !== "adc"));
    const profiles = zion.state?.get?.("terminal.machineProfiles");
    zion.state?.set?.("terminal.machineProfiles", (profiles || []).filter(p => p.provider !== "adc"));
    if (String(zion.state?.get?.("terminal.activeSessionId") || "").startsWith("adc-terminal-"))
      zion.state?.set?.("terminal.activeSessionId", null);
    zion.events?.emit?.("adc/connectionChanged", {});
  }
  async function refresh() {
    if (refreshPending) return refreshPending;
    const work = (async () => {
      const result = await command({ action: "status" });
      const identity = JSON.stringify([scope(), result.serviceOrigin, result.accountId || status.accountId || "",
        result.generation ?? 1]);
      const previousIdentity = zion.state?.get?.("adc.connectionIdentity");
      if (previousIdentity !== identity) {
        // The file view can restore a server-validated workspace before this
        // sidebar first discovers the account. Initialization is not a switch.
        if (previousIdentity || !result.connected) {
          const previous = previousIdentity ? JSON.parse(previousIdentity) : [];
          const keepFileAliases = result.connected && previous.slice(0, 3).every((part, index) =>
            part === JSON.parse(identity)[index]);
          clear({ keepFileAliases });
        }
        zion.state?.set?.("adc.connectionIdentity", identity);
      }
      status = result;
      zion.state?.set?.("adc.connection", result);
      if (!result.connected) {
        directories = []; zion.state?.set?.("adc.directories", []); return result;
      }
      const listed = await api("/v1/execution-resources");
      directories = (result.devices || []).flatMap(node => (node.roots || []).map(root => {
        const resource = (listed.resources || []).find(r => r.provider === "adc" && r.state === "active"
          && r.adcAccountId === result.accountId && r.connectionGeneration === result.generation
          && r.providerNodeId === node.nodeId && r.rootId === root.rootId
          && r.rootPath === root.path && r.platform === node.platform);
        return {
          id: adcDirectoryKey(result.serviceOrigin, result.accountId, node.nodeId, root.rootId),
          machineId: adcDeviceKey(result.serviceOrigin, result.accountId, node.nodeId),
          provider: "adc", origin: result.serviceOrigin, adcAccountId: result.accountId,
          connectionGeneration: result.generation, providerNodeId: node.nodeId, rootId: root.rootId,
          rootPath: root.path, root: root.path, name: root.label || root.path.split("/").filter(Boolean).pop() || root.path,
          nodeLabel: node.label || node.nodeId, platform: node.platform,
          status: node.online === true ? "online" : node.online === false ? "offline" : "unknown",
          writable: root.writable, resourceBindingId: resource?.id || "", resource,
          connectionIdentity: identity
        };
      }));
      zion.state?.set?.("adc.directories", directories);
      return result;
    })();
    refreshPending = work;
    work.finally(() => { if (refreshPending === work) refreshPending = undefined; }).catch(() => {});
    return work;
  }
  function assertDirectory(directory) {
    if (directory.connectionIdentity !== zion.state?.get?.("adc.connectionIdentity")
      || !directories.some(d => d.id === directory.id && d.rootPath === directory.rootPath)) {
      throw new Error("目录所属的 ADC 连接已变化，请刷新后重新选择。");
    }
  }
  async function resource(directory) {
    assertDirectory(directory);
    if (registrations.has(directory.id)) return registrations.get(directory.id);
    const work = (async () => {
      const value = directory.resource || await api("/v1/execution-resources", {
        provider: "adc", providerNodeId: directory.providerNodeId, rootId: directory.rootId
      });
      assertDirectory(directory);
      return value;
    })();
    registrations.set(directory.id, work);
    work.finally(() => registrations.delete(directory.id)).catch(() => {});
    return work;
  }
  async function confirmChange(action) {
    const ensureIdle = () => {
      if ((status.tasks || []).some(t => t.status === "unknown_outcome"))
        throw new Error("有任务的结果待确认，请先检查任务记录。");
      if ((status.tasks || []).some(t => ["queued", "running", "approval_required"].includes(t.status)))
        throw new Error("请先完成或取消未结束的任务。");
    };
    const result = await refresh(); ensureIdle();
    const { workspaceImpact } = result;
    if (!workspaceImpact && result.connected) {
      const listed = await api("/v1/adc-workspaces");
      if (listed.terminals?.length || listed.sessions?.length)
        throw new Error("当前本地服务尚未加载连接切换更新。重启后可直接继续。");
    }
    const { terminals = 0, files = 0 } = workspaceImpact || {};
    const generation = result.generation ?? 1;
    if (!terminals && !files) return { proceed: true, connectionChange: { expectedGeneration: generation } };
    const effects = [terminals ? `关闭 ${terminals} 个终端` : "", files ? "断开文件连接" : ""].filter(Boolean).join("，");
    const note = action === "断开连接"
      ? "未保存的文件修改仍会留在当前编辑器中。"
      : `${files ? "如有未保存的文件修改，请先保存。" : ""}如果取消登录，现有终端会保留。`;
    return { proceed: window.confirm(`${action}${action === "断开连接" ? "后" : "成功后"}会${effects}。${note}\n\n继续吗？`),
      connectionChange: { closeWorkspaces: true, expectedGeneration: generation } };
  }
  function showCleanupResult(result) {
    if (result?.unclosedWorkspaces)
      zion.notification?.show?.(`${result.unclosedWorkspaces} 个旧连接未能确认关闭，将在到期后失效。`, { type: "warning" });
  }
  const controller = {
    api, refresh, resource, get status() { return status; }, get directories() { return directories; },
    async recoverFileResource(bindingId) {
      await refresh();
      const listed = await api("/v1/execution-resources");
      const original = (listed.resources || []).find(binding => binding.id === bindingId);
      const directory = directories.find(directory => matchesAdcFileDirectory(original, directory));
      if (!status.connected || !directory)
        throw new Error("原文件的账号、设备或目录已不在当前授权中，请重新授权原设备目录。");
      return resource(directory);
    },
    async connect({ switchAccount = false } = {}) {
      if (active) throw new Error("正在连接 ADC，请稍候。");
      active = true;
      try {
        const { proceed, connectionChange } = await confirmChange(switchAccount ? "切换账号" : "更换授权");
        if (!proceed) return;
        const redirect = new URL(location.href);
        for (const name of [...redirect.searchParams.keys()])
          if (!["space", "zionSession"].includes(name)) redirect.searchParams.delete(name);
        redirect.hash = "";
        const result = await command({ action: "connect", redirectUri: redirect.href, ...connectionChange });
        const url = trustedAdcUrl(result.authorizeUrl, result.serviceOrigin, "/api/auth/oauth2/authorize");
        if (switchAccount) {
          const switchUrl = new URL("/login", result.serviceOrigin);
          switchUrl.searchParams.set("return_to", new URL(url).pathname + new URL(url).search);
          switchUrl.searchParams.set("switch_account", "1");
          location.assign(switchUrl.href);
        } else location.assign(url);
        return result;
      } finally { active = false; }
    },
    async finish(code, state) {
      const result = await command({ action: "finish", code, state });
      clear(); showCleanupResult(result); return refresh();
    },
    async disconnect() {
      if (active) return;
      active = true;
      try {
        const { proceed, connectionChange } = await confirmChange("断开连接");
        if (!proceed) return;
        const result = await command({ action: "disconnect", ...connectionChange });
        clear(); status = {}; showCleanupResult(result); return refresh();
      } finally { active = false; }
    },
    manage() {
      const url = trustedAdcUrl(status.links?.access || "/app/agents", status.serviceOrigin, "/app/agents");
      window.open(url, "_blank", "noopener,noreferrer");
    },
    async selectDirectory(directory) {
      const selection = await zion.commands?.executeCommand?.("chat.captureExecutionLocation");
      if (!selection?.scope) throw new Error("请先打开一段会话。");
      const selected = await resource(directory);
      await api(`/v1/execution-resources/${selected.id}/dry-run`, { capability: "tools" });
      assertDirectory(directory);
      await zion.commands.executeCommand("chat.applyExecutionLocation", { selection, resource: selected });
      return selected;
    },
    async clearDirectory() {
      const selection = await zion.commands?.executeCommand?.("chat.captureExecutionLocation");
      if (!selection?.scope) throw new Error("请先打开一段对话。");
      await zion.commands.executeCommand("chat.applyExecutionLocation", { selection, resource: null });
    },
    async openFiles(directory) {
      const selected = await resource(directory);
      const opened = await openAdcWorkspace(selected.id);
      assertDirectory(directory);
      await zion.commands?.executeCommand?.("tools.files.openSource", `adc:${opened.metadata.id}`);
      return opened;
    },
    invalidate() { clear(); status = {}; zion.state?.set?.("adc.connection", {}); }
  };
  controllers.set(zion, controller);
  return controller;
}
