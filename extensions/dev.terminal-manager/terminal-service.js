import { workbenchStorage as localStorage } from "../../src/runtime/workbench-space.ts";
import { workbenchAdcWorkspace, openAdcWorkspace } from "../../src/runtime/workbench-adc-workspace.mjs";
import { workbenchAdcConnection } from "../../src/runtime/workbench-adc-connection.mjs";
import { adcRelativePath } from "../../src/runtime/adc-file-provider.mjs";
import {
  buildTerminalInventory,
  DEFAULT_MACHINE_DESCRIPTION,
  normalizeTerminalSession
} from "./terminal-inventory.js";
import {
  runtimeDeviceServiceBaseUrl
} from "../../src/runtime/workbench-runtime-config.ts";

function text(value) {
  return String(value ?? "").trim();
}

export function readTerminalServiceBaseUrl() {
  const runtimeBase = runtimeDeviceServiceBaseUrl("local-tools");
  if (runtimeBase) return runtimeBase;
  throw new Error("请先连接 Zioon Runtime，再从设备目录打开终端。");
}

async function request(path, options = {}) {
  const response = await fetch(`${readTerminalServiceBaseUrl()}${path}`, options);
  const raw = await response.text().catch(() => "");
  let data = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {}
  if (!response.ok) {
    const detail = text(data?.detail || data?.error || raw);
    throw new Error(`HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
  }
  return data;
}

function currentMachineProfiles() {
  const profiles = window.zion?.state?.get?.("terminal.machineProfiles");
  return Array.isArray(profiles) ? profiles : [];
}

export function publishTerminalSessions(sessions, machineProfiles = currentMachineProfiles()) {
  const inventory = buildTerminalInventory(sessions, { machineProfiles });
  const projection = buildTerminalInventory(sessions, { machineProfiles,
    adcDirectories: window.zion?.state?.get?.("adc.directories") });
  window.zion?.state?.set?.("terminal.machineProfiles", machineProfiles);
  window.zion?.state?.set?.("terminal.sessions", inventory.sessions);
  window.zion?.state?.set?.("terminal.inventory", {
    version: inventory.version,
    revision: inventory.revision,
    generatedAt: inventory.generatedAt,
    machines: projection.machines,
    workspaces: projection.workspaces
  });
  return inventory;
}

function currentSessions() {
  const sessions = window.zion?.state?.get?.("terminal.sessions");
  return Array.isArray(sessions) ? sessions : [];
}

function inventoryNeedsSessionHints(inventory, sessions = []) {
  const workspaces = Array.isArray(inventory?.workspaces) ? inventory.workspaces : [];
  if (!workspaces.length) return false;
  if (!Array.isArray(sessions) || !sessions.length) return false;
  return workspaces.some((workspace) => Number(workspace?.availableSessionCount || 0) > 0 && !text(workspace?.preferredSessionId));
}

export async function listTerminalSessions() {
  const [data, machineProfiles] = await Promise.all([
    request("/sessions", { method: "GET" }),
    listTerminalMachineProfiles().catch(() => currentMachineProfiles())
  ]);
  window.zion?.state?.set?.("terminal.nodes", Array.isArray(data?.nodes) ? data.nodes : []);
  return publishTerminalSessions(
    Array.isArray(data?.sessions) ? data.sessions : [],
    machineProfiles
  ).sessions;
}

export async function ensureTerminalSessions() {
  const sessions = currentSessions();
  const inventory = window.zion?.state?.get?.("terminal.inventory");
  if (sessions.length) {
    if (!Array.isArray(inventory?.machines) || inventoryNeedsSessionHints(inventory, sessions)) {
      return publishTerminalSessions(sessions).sessions;
    }
    return sessions;
  }
  if (Array.isArray(inventory?.machines)) return sessions;
  try {
    return await listTerminalSessions();
  } catch {
    return sessions;
  }
}

export async function listTerminalMachineProfiles() {
  const data = await request("/machines", { method: "GET" });
  const profiles = Array.isArray(data?.machines) ? data.machines : [];
  window.zion?.state?.set?.("terminal.machineProfiles", profiles);
  return profiles;
}

export async function getTerminalMachine(machineId) {
  const id = text(machineId);
  if (!id) throw new Error("Missing machine_id");
  await ensureTerminalSessions();
  const inventory = window.zion?.state?.get?.("terminal.inventory");
  const machine = Array.isArray(inventory?.machines)
    ? inventory.machines.find((item) => item?.id === id)
    : null;
  if (!machine) throw new Error("Machine not found");
  return machine;
}

export async function updateTerminalMachine(machineId, updates = {}) {
  const id = text(machineId);
  if (!id) throw new Error("Missing machine_id");
  const current = await getTerminalMachine(id);
  const description = text(updates.description) || DEFAULT_MACHINE_DESCRIPTION;
  const data = await request(`/machines/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: text(updates.name) || current.name || id,
      kind: current.kind,
      description: Array.from(description).slice(0, 500).join("")
    })
  });
  if (!data?.machine) throw new Error("Invalid machine response");
  const profiles = currentMachineProfiles().filter((profile) => profile?.id !== id);
  profiles.push(data.machine);
  publishTerminalSessions(currentSessions(), profiles);
  return getTerminalMachine(id);
}

export function resolveTerminalCreatePayload(args = {}) {
  const inventory = window.zion?.state?.get?.("terminal.inventory");
  const machineId = text(args.machine_id || args.machineId);
  const workspaceId = text(args.workspace_id || args.workspaceId);
  let machine = Array.isArray(inventory?.machines)
    ? inventory.machines.find((item) => item.id === machineId)
    : null;
  const workspace = Array.isArray(inventory?.workspaces)
    ? inventory.workspaces.find((item) => item.id === workspaceId)
    : null;
  if (machineId && !machine) throw new Error("Unknown machine_id");
  if (workspaceId && !workspace) throw new Error("Unknown workspace_id");
  if (machine && workspace && machine.id !== workspace.machineId) {
    throw new Error("machine_id and workspace_id refer to different machines");
  }
  machine ||= inventory?.machines?.find((item) => item.id === workspace?.machineId);
  machine ||= inventory?.machines?.find((item) => item.nodeId && item.nodeId === args.node_id);
  if (args.node_id && machine?.nodeId && args.node_id !== machine.nodeId) {
    throw new Error("node_id conflicts with machine/workspace");
  }

  const nodeId = text(machine?.nodeId || args.node_id);
  const type = text(machine?.kind || args.type || "local") === "ssh" ? "ssh" : "local";
  const payload = {
    type,
    ...((machine?.nodeId || args.node_id) ? { node_id: machine?.nodeId || args.node_id } : {}),
    ...((workspace?.resourceId || args.resource_id) ? { resource_id: workspace?.resourceId || args.resource_id } : {}),
    initial_cwd: text(workspace?.root || args.initial_cwd || args.cwd) || undefined
  };
  if (machine?.provider === "adc" || workspace?.provider === "adc" || args.resourceBindingId || nodeId.startsWith("adc:")) {
    const bindingId = workspace?.resourceBindingId || args.resourceBindingId || machine?.resourceBindingId;
    if (!bindingId) throw new Error("请选择这台 ADC 设备上的具体目录。");
    if (workspace?.resourceBindingId && args.resourceBindingId && workspace.resourceBindingId !== args.resourceBindingId)
      throw new Error("ADC 目录与终端目标不一致。");
    const directory = (window.zion?.state?.get?.("adc.directories") || [])
      .find(d => d.resourceBindingId === bindingId);
    if (nodeId && directory && nodeId !== `adc:${directory.providerNodeId}`)
      throw new Error("ADC 设备与终端目录不一致。");
    return { resourceBindingId: bindingId, cwd: text(args.cwd || args.initial_cwd || workspace?.root) };
  }
  if (Array.isArray(window.zion?.state?.get?.("adc.directories"))) {
    if (!machine?.managed) throw new Error("请选择 ADC 设备目录或云工作区。");
    if (args.type === "ssh") throw new Error("云工作区只支持本地终端。");
    payload.type = "local";
  }
  if (type === "ssh") {
    payload.ssh_host = text(machine?.connection?.host || args.ssh_host) || undefined;
    payload.ssh_user = text(machine?.connection?.user || args.ssh_user) || undefined;
    payload.ssh_port = Number(machine?.connection?.port || args.ssh_port || 22) || 22;
  }
  return payload;
}

export async function createTerminalSession(args = {}) {
  const payload = resolveTerminalCreatePayload(args);
  const adc = payload.resourceBindingId;
  let data;
  if (adc) {
    let workspace;
    try { workspace = await openAdcWorkspace(adc, { terminal: true, mode: "read-write" }); }
    catch (error) {
      // Only an explicit missing OAuth permission starts reauthorization.
      // The user chooses the account and consents; terminal creation is retried
      // from the selected directory after returning, never across accounts.
      if (error.code !== "adc_workspace_reauthorization_required") throw error;
      const login = await workbenchAdcConnection().connect();
      if (login) error.message = "正在前往 ADC 更新授权，完成登录后请重新新建终端。";
      throw error;
    }
    try {
      data = { session: await workbenchAdcWorkspace().createTerminal(workspace, {
        cwd: adcRelativePath(workspace.metadata.rootPath, payload.cwd || "")
      }) };
    } catch (error) { await workbenchAdcWorkspace().close(workspace.metadata.id).catch(() => {}); throw error; }
  } else data = await request("/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const session = normalizeTerminalSession(data?.session);
  if (!session) return null;
  const next = currentSessions().filter((item) => item?.id !== session.id);
  next.push(session);
  publishTerminalSessions(next);
  window.zion?.state?.set?.("terminal.activeSessionId", session.id);
  return session;
}

export async function getTerminalSession(sessionId) {
  const id = text(sessionId);
  if (!id) throw new Error("Missing session_id");
  const data = id.startsWith("adc-terminal-")
    ? await workbenchAdcWorkspace().api(`/v1/adc-workspaces/terminals/${encodeURIComponent(id)}`)
    : await request(`/sessions/${encodeURIComponent(id)}`, { method: "GET" });
  return normalizeTerminalSession(data?.session || data);
}

export async function closeTerminalSession(sessionId) {
  const id = text(sessionId);
  if (!id) throw new Error("Missing session_id");
  if (id.startsWith("adc-terminal-")) {
    const session = await getTerminalSession(id);
    if (workbenchAdcWorkspace().consumers(session.workspaceSessionId).includes("files")
      && !window.confirm("关闭此终端也会断开关联的文件连接。未保存内容会保留，是否继续？")) return false;
    await workbenchAdcWorkspace().close(session.workspaceSessionId);
  } else await request(`/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
  const next = currentSessions().filter((session) => session?.id !== id);
  publishTerminalSessions(next);
  if (window.zion?.state?.get?.("terminal.activeSessionId") === id) {
    window.zion?.state?.set?.("terminal.activeSessionId", next[0]?.id || null);
  }
  return true;
}

export async function reactivateTerminalSession(sessionId) {
  const id = text(sessionId);
  if (!id) throw new Error("Missing session_id");
  const data = id.startsWith("adc-terminal-") ? { session: await getTerminalSession(id) } : await request(`/sessions/${encodeURIComponent(id)}/activate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" }
  });
  const session = normalizeTerminalSession(data?.session);
  if (!session) return null;
  const next = currentSessions().filter((item) => item?.id !== id);
  next.push(session);
  publishTerminalSessions(next);
  return session;
}

function shellQuote(value) {
  return `'${String(value || "").replace(/'/g, `'\"'\"'`)}'`;
}

export async function setTerminalSessionCwd(sessionId, cwd) {
  const id = text(sessionId);
  const nextCwd = text(cwd);
  if (!id) throw new Error("Missing session_id");
  if (!nextCwd) throw new Error("Missing cwd");
  if (id.startsWith("adc-terminal-")) throw new Error("请在此 ADC 终端中使用 cd 切换目录；执行目标仍保持原目录范围。");
  await request(`/sessions/${encodeURIComponent(id)}/exec`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ command: `cd -- ${shellQuote(nextCwd)}` })
  });
  const next = currentSessions().map((session) => (
    session?.id === id ? { ...session, cwd: nextCwd } : session
  ));
  publishTerminalSessions(next);
  return true;
}
