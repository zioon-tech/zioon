import { buildTerminalInventory } from "./terminal-inventory.js";
import { workbenchAdcConnection } from "../../src/runtime/workbench-adc-connection.mjs";
import { readExecutionSelection } from "../../src/runtime/workbench-execution-selection.js";
import { currentAccountSession } from "../../packages/account-ui/src/client";
import {
  closeTerminalSession,
  createTerminalSession,
  listTerminalSessions,
  reactivateTerminalSession,
  setTerminalSessionCwd,
  updateTerminalMachine
} from "./terminal-service.js";

function t(key, fallback, values) {
  const fullKey = `dev.terminal-manager.${key}`;
  try {
    const translated = window.zion?.i18n?.t?.(fullKey, values);
    if (translated && translated !== fullKey) return translated;
  } catch {}
  return fallback;
}

function icon(name) {
  const element = document.createElement("span");
  element.className = `codicon codicon-${name}`;
  element.setAttribute("aria-hidden", "true");
  return element;
}

function iconButton(name, label, className = "") {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `zion-terminal-manager-icon-button ${className}`.trim();
  button.title = label;
  button.setAttribute("aria-label", label);
  button.appendChild(icon(name));
  return button;
}

function formatLastActivity(timestamp) {
  if (!timestamp) return "";
  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (seconds < 60) return t("ui.justNow", "刚刚");
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}

function machineIcon(machine) {
  return machine.kind === "ssh" ? "remote" : "device-desktop";
}

function sessionHaystack(session, machine, workspace) {
  return [
    session?.id,
    session?.cwd,
    session?.ssh_host,
    session?.ssh_user,
    machine?.name,
    workspace?.name,
    workspace?.root
  ].map((value) => String(value || "").toLowerCase()).join("\n");
}

export function mountTerminalManagerSidebarViewInto(container) {
  const root = document.createElement("div");
  root.className = "zion-terminal-manager-sidebar";
  const adc = workbenchAdcConnection();
  let disposed = false, connecting = false;
  const account = document.createElement("div");
  account.className = "zion-terminal-manager-account";
  const accountLabel = document.createElement("span");
  const connectButton = document.createElement("button");
  connectButton.type = "button";
  connectButton.className = "zion-terminal-manager-button";
  const menu = document.createElement("details");
  menu.className = "zion-terminal-manager-account-menu";
  const menuLabel = document.createElement("summary");
  menuLabel.appendChild(icon("ellipsis"));
  menuLabel.setAttribute("aria-label", "ADC 连接操作");
  const menuActions = document.createElement("div");
  menu.append(menuLabel, menuActions);
  account.append(accountLabel, connectButton, menu);
  async function connectionAction(action) {
    if (connecting) return;
    connecting = true; renderAccount(); showMessage("");
    try { await action(); }
    catch (error) {
      if (disposed) return;
      const notification = window.zion?.notification;
      if (typeof notification?.show === "function") notification.show(error.message, { type: "error" });
      else showMessage(error.message, true);
    }
    finally { connecting = false; if (!disposed) renderAccount(); }
  }
  for (const [label, action] of [
    ["更换授权", () => adc.connect()],
    ["管理设备访问", () => adc.manage()],
    ["切换账号", () => adc.connect({ switchAccount: true })],
    ["断开连接", () => adc.disconnect()]
  ]) {
    const button = document.createElement("button");
    button.type = "button"; button.textContent = label;
    button.onclick = () => { menu.open = false; void connectionAction(action); };
    menuActions.appendChild(button);
  }
  connectButton.onclick = () => connectionAction(() => adc.connect());
  function renderAccount() {
    const status = window.zion?.state?.get?.("adc.connection") || {};
    accountLabel.textContent = status.connected ? status.accountName || "ADC 已连接" : "ADC";
    accountLabel.title = status.connected ? `当前授权：${status.access || "ADC"}` : "连接已授权的电脑和目录";
    account.classList.toggle("is-connected", Boolean(status.connected));
    const zioonAccount = currentAccountSession();
    connectButton.textContent = connecting ? "正在登录…" : zioonAccount ? "用 Zioon 账号登录" : "连接 ADC";
    connectButton.title = zioonAccount
      ? "通过现有登录流程连接 ADC；统一登录仍有效时无需再次输入密码，完成后返回当前对话。"
      : "登录 ADC 并连接已授权的电脑和目录";
    connectButton.disabled = connecting;
    connectButton.hidden = Boolean(status.connected);
    menu.hidden = !status.connected;
    menuActions.querySelectorAll("button").forEach(button => { button.disabled = connecting; });
  }

  const toolbar = document.createElement("div");
  toolbar.className = "zion-terminal-manager-toolbar";
  const searchWrap = document.createElement("label");
  searchWrap.className = "zion-terminal-manager-search";
  searchWrap.appendChild(icon("search"));
  const searchInput = document.createElement("input");
  searchInput.type = "search";
  searchInput.placeholder = t("ui.searchSessions", "搜索机器、目录或终端");
  searchInput.setAttribute("aria-label", searchInput.placeholder);
  searchWrap.appendChild(searchInput);
  const createToggle = iconButton("add", t("ui.newTerminal", "新建终端"));
  const refreshButton = iconButton("refresh", t("ui.refresh", "刷新"));
  toolbar.appendChild(searchWrap);
  toolbar.appendChild(createToggle);
  toolbar.appendChild(refreshButton);

  const summary = document.createElement("div");
  summary.className = "zion-terminal-manager-summary";
  summary.textContent = t("ui.loading", "正在读取会话...");

  const form = document.createElement("div");
  form.className = "zion-terminal-manager-form";
  let formVisible = false;

  const field = (label, type = "text", placeholder = "") => {
    const wrapper = document.createElement("label");
    wrapper.className = "zion-terminal-manager-field";
    const title = document.createElement("span");
    title.textContent = label;
    const input = document.createElement("input");
    input.type = type;
    input.placeholder = placeholder;
    wrapper.append(title, input);
    return { wrapper, input };
  };

  const nodeField = document.createElement("label");
  nodeField.className = "zion-terminal-manager-field";
  const nodeLabel = document.createElement("span");
  nodeLabel.textContent = t("ui.executionNode", "执行节点");
  const nodeSelect = document.createElement("select");
  nodeSelect.setAttribute("aria-label", nodeLabel.textContent);
  nodeField.append(nodeLabel, nodeSelect);
  let createResourceId = "";
  let createDirectory = null;
  let createProvider = "";
  const directoryField = document.createElement("label");
  directoryField.className = "zion-terminal-manager-field";
  const directoryLabel = document.createElement("span");
  directoryLabel.textContent = "目录";
  const directorySelect = document.createElement("select");
  directorySelect.setAttribute("aria-label", "目录");
  directoryField.append(directoryLabel, directorySelect);

  const cwdField = field(t("ui.initialCwd", "初始工作目录"), "text", "/");
  const formActions = document.createElement("div");
  formActions.className = "zion-terminal-manager-form-actions";
  const submitButton = document.createElement("button");
  submitButton.type = "button";
  submitButton.className = "zion-terminal-manager-button is-primary";
  submitButton.textContent = t("ui.create", "创建终端");
  const cancelButton = document.createElement("button");
  cancelButton.type = "button";
  cancelButton.className = "zion-terminal-manager-button";
  cancelButton.textContent = t("ui.cancel", "取消");
  formActions.append(cancelButton, submitButton);
  form.append(
    nodeField,
    directoryField,
    cwdField.wrapper,
    formActions
  );

  const message = document.createElement("div");
  message.className = "zion-terminal-manager-message";
  const list = document.createElement("div");
  list.className = "zion-terminal-manager-list";
  const unavailable = document.createElement("div");
  unavailable.className = "zion-terminal-manager-unavailable";
  const resetDirectory = document.createElement("button");
  resetDirectory.className = "zion-terminal-manager-button";
  resetDirectory.type = "button";
  resetDirectory.textContent = "恢复默认";
  resetDirectory.onclick = async () => {
    try { await adc.clearDirectory(); }
    catch (error) { if (!disposed) showMessage(error.message, true); }
  };
  unavailable.append("这段对话的目录已不可用", resetDirectory);

  root.append(account, toolbar, summary, form, message, unavailable, list);
  container.appendChild(root);

  const expandedMachines = new Set();
  const expandedWorkspaces = new Set();
  let expandedActions = "";
  let currentSessions = [];

  function showMessage(value, error = false) {
    message.textContent = String(value || "");
    message.classList.toggle("is-error", error);
    message.hidden = !value;
  }

  function syncForm({ chooseDefault = false } = {}) {
    form.hidden = !formVisible;
    const selected = nodeSelect.value;
    const directories = window.zion?.state?.get?.("adc.directories") || [];
    const managedNodes = (window.zion?.state?.get?.("terminal.machineProfiles") || [])
      .filter(machine => machine.managed === true)
      .map(machine => ({ nodeId: machine.nodeId, label: machine.name, status: machine.status }));
    const nodes = [...managedNodes, ...directories.map(d => ({
      nodeId: d.machineId, label: d.nodeLabel, status: d.status, provider: "adc"
    }))];
    nodeField.hidden = !nodes.length;
    nodeSelect.replaceChildren();
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = t("ui.selectNode", "选择执行节点");
    nodeSelect.appendChild(placeholder);
    const uniqueNodes = [...new Map(nodes.map((node) => [node.nodeId, node])).values()];
    for (const node of uniqueNodes) {
      const option = document.createElement("option");
      option.value = node.nodeId;
      option.textContent = `${node.label || node.nodeId}${node.status !== "online" ? ` (${node.status})` : ""}`;
      option.disabled = !["online", "ready"].includes(node.status);
      nodeSelect.appendChild(option);
    }
    nodeSelect.value = selected;
    if (chooseDefault && !nodeSelect.value && uniqueNodes.length === 1 && ["online", "ready"].includes(uniqueNodes[0].status)) {
      nodeSelect.value = uniqueNodes[0].nodeId;
    }
    const adcNode = uniqueNodes.find(n => n.nodeId === nodeSelect.value)?.provider === "adc";
    if (chooseDefault) createProvider = adcNode ? "adc" : "";
    directoryField.hidden = !adcNode;
    directorySelect.replaceChildren();
    const empty = document.createElement("option");
    empty.value = ""; empty.textContent = "选择目录";
    directorySelect.appendChild(empty);
    const choices = directories.filter(d => d.machineId === nodeSelect.value);
    for (const directory of choices) {
      const option = document.createElement("option");
      option.value = directory.id;
      option.textContent = `${directory.rootPath}${directory.writable === false ? "（只读）" : ""}`;
      option.disabled = directory.status !== "online" || directory.writable === false;
      directorySelect.appendChild(option);
    }
    directorySelect.value = createDirectory?.id || "";
    if (chooseDefault && !createDirectory) {
      const usable = choices.filter(d => d.status === "online" && d.writable !== false);
      if (usable.length === 1) {
        createDirectory = usable[0]; directorySelect.value = createDirectory.id;
        cwdField.input.value = createDirectory.rootPath;
      }
    }
  }

  function openCreate(machine = null, workspace = null) {
    formVisible = true;
    cwdField.input.value = workspace?.root || "";
    createResourceId = workspace?.resourceId || "";
    createProvider = machine?.provider || "";
    createDirectory = workspace?.provider === "adc"
      ? adc.directories.find(d => d.id === workspace.id) || null : null;
    syncForm();
    nodeSelect.value = machine?.provider === "adc" ? machine.id : machine?.nodeId || nodeSelect.value;
    syncForm({ chooseDefault: true });
    cwdField.input.focus();
  }

  function renderActions(kind, machine, workspace, session) {
    const actions = document.createElement("div");
    actions.className = "zion-terminal-manager-inline-actions";
    if (machine?.provider === "adc" && kind === "workspace") {
      const action = (label, run, disabled = false) => {
        const button = document.createElement("button");
        button.type = "button"; button.className = "zion-terminal-manager-button";
        button.textContent = label; button.disabled = disabled;
        button.addEventListener("click", async () => {
          if (button.disabled) return;
          button.disabled = true;
          showMessage("");
          try { await run(); if (!disposed) { expandedActions = ""; await refresh(); } }
          catch (error) { if (!disposed) showMessage(error.message, true); }
          finally { button.disabled = disabled; }
        });
        actions.appendChild(button);
      };
      const current = workspace.resourceBindingId && readExecutionSelection()?.resourceBindingId === workspace.resourceBindingId;
      if (current) action("恢复默认", () => adc.clearDirectory());
      else action("用于这段对话", () => adc.selectDirectory(workspace), workspace.status !== "online");
      action("打开文件", () => adc.openFiles(workspace), workspace.status !== "online");
      action("新建终端", async () => {
        showMessage("正在连接终端…");
        const resource = await adc.resource(workspace);
        await createTerminalSession({ resourceBindingId: resource.id, cwd: workspace.root });
        await window.zion?.commands?.executeCommand?.("terminal.openPanel");
      }, workspace.status !== "online" || workspace.writable === false);
      return actions;
    }
    if (kind === "machine" || kind === "workspace") {
      const createButton = document.createElement("button");
      createButton.type = "button";
      createButton.className = "zion-terminal-manager-button";
      createButton.textContent = t("ui.newTerminal", "新建终端");
      createButton.addEventListener("click", () => openCreate(machine, workspace));
      actions.appendChild(createButton);
      if (kind === "machine") {
        const nameField = field(t("ui.machineName", "机器名称"));
        nameField.input.value = machine.name || "";

        const descriptionField = document.createElement("label");
        descriptionField.className = "zion-terminal-manager-field";
        const descriptionLabel = document.createElement("span");
        descriptionLabel.textContent = t("ui.machineDescription", "机器描述");
        const descriptionInput = document.createElement("textarea");
        descriptionInput.maxLength = 500;
        descriptionInput.rows = 4;
        descriptionInput.value = machine.description || "";
        descriptionField.append(descriptionLabel, descriptionInput);

        const saveButton = document.createElement("button");
        saveButton.type = "button";
        saveButton.className = "zion-terminal-manager-button is-primary";
        saveButton.textContent = t("ui.saveMachine", "保存机器信息");
        saveButton.addEventListener("click", async () => {
          try {
            await updateTerminalMachine(machine.id, {
              name: nameField.input.value,
              description: descriptionInput.value
            });
            expandedActions = "";
            showMessage(t("msg.machineUpdated", "已更新机器信息。"));
          } catch (error) {
            showMessage(error?.message || String(error), true);
          }
        });
        actions.append(nameField.wrapper, descriptionField, saveButton);
      }
      return actions;
    }

    if (session.provider !== "adc") {
      const cwdInput = document.createElement("input");
      cwdInput.type = "text";
      cwdInput.value = session.cwd || "";
      cwdInput.placeholder = t("ui.cwd", "工作目录");
      const cwdButton = iconButton("check", t("ui.updateCwd", "更新目录"));
      cwdButton.addEventListener("click", async () => {
        try {
          await setTerminalSessionCwd(session.id, cwdInput.value);
          showMessage(t("msg.cwdUpdated", "已更新工作目录。"));
        } catch (error) {
          showMessage(error?.message || String(error), true);
        }
      });
      const cwdRow = document.createElement("div");
      cwdRow.className = "zion-terminal-manager-cwd";
      cwdRow.append(cwdInput, cwdButton);
      actions.appendChild(cwdRow);
    } else {
      const path = session.cwd || workspace?.root;
      if (path) {
        const copy = iconButton("copy", "复制目录路径");
        copy.title = path;
        copy.onclick = async () => {
          try { await navigator.clipboard.writeText(path); }
          catch { showMessage("无法复制目录路径。", true); }
        };
        actions.append(copy);
      }
    }

    if (session.connectionStatus === "disconnected" && session.type === "ssh") {
      const reconnect = document.createElement("button");
      reconnect.type = "button";
      reconnect.className = "zion-terminal-manager-button";
      reconnect.textContent = t("ui.reconnect", "重新连接");
      reconnect.addEventListener("click", async () => {
        try {
          await reactivateTerminalSession(session.id);
          showMessage(t("msg.reconnected", "已重新连接终端会话。"));
        } catch (error) {
          showMessage(error?.message || String(error), true);
        }
      });
      actions.appendChild(reconnect);
    }

    const close = document.createElement("button");
    close.type = "button";
    close.className = "zion-terminal-manager-button is-danger";
    close.textContent = t("ui.closeSession", "关闭会话");
    close.addEventListener("click", async () => {
      try {
        await closeTerminalSession(session.id);
        expandedActions = "";
        showMessage(t("msg.closed", "已关闭终端会话。"));
      } catch (error) {
        showMessage(error?.message || String(error), true);
      }
    });
    actions.appendChild(close);
    return actions;
  }

  function makeTreeRow({
    level,
    iconName,
    title,
    tooltip,
    meta,
    availableCount,
    disconnectedCount,
    expanded,
    active,
    disconnected,
    onOpen,
    actionKey,
    actionArgs
  }) {
    const wrapper = document.createElement("div");
    wrapper.className = "zion-terminal-manager-tree-item";
    wrapper.dataset.level = String(level);
    wrapper.dataset.kind = actionArgs[0];
    wrapper.style.setProperty("--tree-level", String(level));
    wrapper.classList.toggle("is-active", Boolean(active));
    wrapper.classList.toggle("is-disconnected", Boolean(disconnected));

    const row = document.createElement("div");
    row.className = "zion-terminal-manager-tree-row";
    const main = document.createElement("button");
    main.type = "button";
    main.className = "zion-terminal-manager-tree-main";
    main.title = tooltip || title;
    main.style.setProperty("--tree-level", String(level));
    if (typeof expanded === "boolean") main.appendChild(icon(expanded ? "chevron-down" : "chevron-right"));
    else main.appendChild(icon(active ? "circle-filled" : iconName));
    if (typeof expanded === "boolean") main.appendChild(icon(iconName));
    const content = document.createElement("span");
    content.className = "zion-terminal-manager-tree-content";
    const titleElement = document.createElement("span");
    titleElement.className = "zion-terminal-manager-tree-title";
    titleElement.textContent = title;
    content.appendChild(titleElement);
    if (meta) {
      const metaElement = document.createElement("span");
      metaElement.className = "zion-terminal-manager-tree-meta";
      metaElement.textContent = meta;
      content.appendChild(metaElement);
    }
    main.appendChild(content);
    if (availableCount != null) {
      const counts = document.createElement("span");
      counts.className = "zion-terminal-manager-status-counts";
      counts.title = `${t("ui.available", "可用")} ${availableCount} · ${t("ui.disconnected", "已断开")} ${disconnectedCount || 0}`;
      const availableElement = document.createElement("span");
      availableElement.className = "is-available";
      availableElement.textContent = String(availableCount);
      counts.appendChild(availableElement);
      if (disconnectedCount > 0) {
        const disconnectedElement = document.createElement("span");
        disconnectedElement.className = "is-disconnected";
        disconnectedElement.textContent = String(disconnectedCount);
        counts.appendChild(disconnectedElement);
      }
      main.appendChild(counts);
    }
    main.addEventListener("click", onOpen);

    row.append(main);
    if (actionKey) {
      const more = iconButton("ellipsis", t("ui.more", "更多"), "zion-terminal-manager-more");
      more.addEventListener("click", (event) => {
        event.stopPropagation();
        showMessage("");
        expandedActions = expandedActions === actionKey ? "" : actionKey;
        render();
      });
      row.append(more);
    }
    wrapper.appendChild(row);
    if (actionKey && expandedActions === actionKey) {
      wrapper.appendChild(renderActions(...actionArgs));
    }
    return wrapper;
  }

  function render() {
    if (disposed) return;
    const machineProfiles = window.zion?.state?.get?.("terminal.machineProfiles");
    const inventory = buildTerminalInventory(currentSessions, {
      machineProfiles: Array.isArray(machineProfiles) ? machineProfiles : [],
      adcDirectories: window.zion?.state?.get?.("adc.directories")
    });
    const query = searchInput.value.trim().toLowerCase();
    const activeSessionId = String(window.zion?.state?.get?.("terminal.activeSessionId") || "");
    const selection = readExecutionSelection();
    const selectedDirectory = selection && inventory.workspaces.find(w => w.resourceBindingId === selection.resourceBindingId);
    unavailable.hidden = !selection || Boolean(selectedDirectory);
    list.replaceChildren();
    summary.textContent = `${inventory.machines.length} ${t("ui.machinesUnit", "台机器")} · ${inventory.sessions.length} ${t("ui.terminalsUnit", "个终端")}`;

    if (!inventory.machines.length) {
      const empty = document.createElement("div");
      empty.className = "zion-terminal-manager-empty";
      empty.textContent = adc.status.connected ? "当前账号没有可用目录。" : t("ui.noSessions", "还没有终端会话。");
      list.appendChild(empty);
      return;
    }

    const workspaceById = new Map(inventory.workspaces.map((workspace) => [workspace.id, workspace]));
    const machineById = new Map(inventory.machines.map((machine) => [machine.id, machine]));
    const sessionsByWorkspace = new Map();
    for (const session of inventory.sessions) {
      if (!sessionsByWorkspace.has(session.workspaceId)) sessionsByWorkspace.set(session.workspaceId, []);
      sessionsByWorkspace.get(session.workspaceId).push(session);
    }

    let visibleMachines = 0;
    for (const machine of inventory.machines) {
      const machineWorkspaces = inventory.workspaces.filter((workspace) => workspace.machineId === machine.id);
      const matchingWorkspaces = machineWorkspaces.filter((workspace) => {
        if (!query) return true;
        if (`${machine.name}\n${workspace.name}\n${workspace.root}`.toLowerCase().includes(query)) return true;
        return (sessionsByWorkspace.get(workspace.id) || []).some((session) => (
          sessionHaystack(session, machine, workspace).includes(query)
        ));
      });
      if (query && !matchingWorkspaces.length && !machine.name.toLowerCase().includes(query)) continue;
      visibleMachines += 1;
      const machineExpanded = query ? true : expandedMachines.has(machine.id);
      list.appendChild(makeTreeRow({
        level: 0,
        iconName: machineIcon(machine),
        title: machine.name,
        tooltip: `${machine.connection?.user ? `${machine.connection.user}@` : ""}${machine.name} · ${machine.workspaceCount} ${t("ui.workspacesUnit", "个项目")} · ${machine.sessionCount} ${t("ui.sessionsUnit", "个会话")}`,
        meta: machine.provider === "adc" ? ({ online: "在线", offline: "离线" }[machine.status] || "") : machine.nodeLabel && machine.nodeLabel !== machine.name
          ? machine.nodeLabel
          : "",
        availableCount: machine.provider === "adc" ? null : machine.availableSessionCount,
        disconnectedCount: machine.disconnectedSessionCount,
        expanded: machineExpanded,
        disconnected: machine.provider === "adc" ? machine.status === "offline" : machine.availableSessionCount === 0,
        onOpen: () => {
          if (expandedMachines.has(machine.id)) expandedMachines.delete(machine.id);
          else expandedMachines.add(machine.id);
          render();
        },
        actionKey: machine.provider === "adc" ? "" : `machine:${machine.id}`,
        actionArgs: ["machine", machine, null, null]
      }));
      if (!machineExpanded) continue;

      for (const workspace of matchingWorkspaces) {
        const workspaceSessions = sessionsByWorkspace.get(workspace.id) || [];
        const workspaceExpanded = query ? true : expandedWorkspaces.has(workspace.id);
        list.appendChild(makeTreeRow({
          level: 1,
          iconName: "folder",
          title: workspace.name,
          tooltip: workspace.root || workspace.name,
          meta: workspace.provider === "adc" ? [
            workspace === selectedDirectory ? "当前对话" : "",
            workspace.writable === false ? "只读" : ""
          ].filter(Boolean).join(" · ") : "",
          availableCount: workspace.provider === "adc" ? null : workspace.availableSessionCount,
          disconnectedCount: workspace.disconnectedSessionCount,
          expanded: workspaceExpanded,
          disconnected: workspace.provider === "adc" ? workspace.status === "offline" : workspace.availableSessionCount === 0,
          onOpen: () => {
            if (expandedWorkspaces.has(workspace.id)) expandedWorkspaces.delete(workspace.id);
            else expandedWorkspaces.add(workspace.id);
            render();
          },
          actionKey: `workspace:${workspace.id}`,
          actionArgs: ["workspace", machine, workspace, null]
        }));
        if (!workspaceExpanded) continue;

        for (const session of workspaceSessions) {
          if (query && !sessionHaystack(session, machineById.get(session.machineId), workspaceById.get(session.workspaceId)).includes(query)
            && !`${machine.name}\n${workspace.name}\n${workspace.root}`.toLowerCase().includes(query)) {
            continue;
          }
          list.appendChild(makeTreeRow({
            level: 2,
            iconName: "terminal",
            title: session.name || (session.provider === "adc" ? `终端 ${workspaceSessions.indexOf(session) + 1}` : session.nativeSessionId || session.id),
            tooltip: `${session.id}${session.cwd ? ` · ${session.cwd}` : ""}`,
            meta: [session.connectionStatus === "disconnected" ? t("ui.disconnected", "已断开") : "", formatLastActivity(session.lastActivityAt)]
              .filter(Boolean).join(" · "),
            availableCount: null,
            active: session.id === activeSessionId,
            disconnected: session.connectionStatus === "disconnected",
            onOpen: () => {
              expandedActions = "";
              showMessage("");
              window.zion?.state?.set?.("terminal.activeSessionId", session.id);
              try { window.zion?.commands?.executeCommand?.("terminal.openPanel"); } catch {}
              render();
            },
            actionKey: `session:${session.id}`,
            actionArgs: ["session", machine, workspace, session]
          }));
        }
      }
    }

    if (!visibleMachines) {
      const empty = document.createElement("div");
      empty.className = "zion-terminal-manager-empty";
      empty.textContent = t("ui.noMatchingSessions", "没有匹配的机器、项目或终端。");
      list.appendChild(empty);
    }
  }

  async function refresh() {
    try {
      showMessage("");
      await adc.refresh().catch(error => {
        if (!disposed && window.zion?.state?.get?.("adc.connection")?.connected) showMessage(error.message, true);
      });
      if (disposed) return;
      currentSessions = await listTerminalSessions();
      render();
    } catch (error) {
      showMessage(error?.message || String(error), true);
    }
  }

  createToggle.addEventListener("click", () => {
    if (formVisible) { formVisible = false; syncForm(); }
    else openCreate();
  });
  cancelButton.addEventListener("click", () => {
    formVisible = false;
    syncForm();
  });
  nodeSelect.addEventListener("change", () => {
    createResourceId = ""; createDirectory = null; createProvider = ""; cwdField.input.value = "";
    syncForm({ chooseDefault: true });
  });
  directorySelect.addEventListener("change", () => {
    createDirectory = adc.directories.find(d => d.id === directorySelect.value) || null;
    cwdField.input.value = createDirectory?.rootPath || "";
  });
  submitButton.addEventListener("click", async () => {
    if (submitButton.disabled) return;
    submitButton.disabled = true;
    showMessage(createProvider === "adc" ? "正在连接终端…" : "正在创建终端…");
    try {
      if (!nodeSelect.value) {
        throw new Error(t("ui.selectNode", "选择执行节点"));
      }
      let target;
      if (createProvider === "adc" || createDirectory || !directoryField.hidden) {
        if (!createDirectory || createDirectory.id !== directorySelect.value
          || createDirectory.machineId !== nodeSelect.value) throw new Error("请选择此电脑上的目录。");
        if (createDirectory.status !== "online" || createDirectory.writable === false)
          throw new Error("请选择在线电脑上的可写目录。");
        target = { resourceBindingId: (await adc.resource(createDirectory)).id,
          cwd: cwdField.input.value || createDirectory.rootPath };
      } else target = {
        type: "local",
        node_id: nodeSelect.value || undefined,
        resource_id: createResourceId || undefined,
        initial_cwd: cwdField.input.value
      };
      await createTerminalSession(target);
      if (!disposed) await window.zion?.commands?.executeCommand?.("terminal.openPanel");
      formVisible = false;
      syncForm();
      showMessage(t("msg.created", "终端已创建。"));
    } catch (error) {
      showMessage(error?.message || String(error), true);
    } finally {
      submitButton.disabled = false;
    }
  });
  refreshButton.addEventListener("click", refresh);
  searchInput.addEventListener("input", render);

  const sessionsDisposable = window.zion?.state?.onDidChange?.("terminal.sessions", (sessions) => {
    currentSessions = Array.isArray(sessions) ? sessions : [];
    render();
  });
  const profilesDisposable = window.zion?.state?.onDidChange?.("terminal.machineProfiles", render);
  const activeDisposable = window.zion?.state?.onDidChange?.("terminal.activeSessionId", render);
  const directoriesDisposable = window.zion?.state?.onDidChange?.("adc.directories", () => { render(); syncForm(); });
  const nodesDisposable = window.zion?.state?.onDidChange?.("terminal.nodes", () => syncForm());
  const accountDisposable = window.zion?.state?.onDidChange?.("adc.connection", renderAccount);
  const selectionDisposable = window.zion?.events?.on?.("execution/selectionChanged", render);
  const chatDisposables = ["ui.editorTabs.activeSessionId", "editors.activePanelId"]
    .map(key => window.zion?.state?.onDidChange?.(key, render));
  const focus = () => { if (!disposed && document.contains(root)) void refresh(); };
  window.addEventListener("focus", focus);
  window.addEventListener("zion-account-changed", renderAccount);

  renderAccount();
  syncForm();
  void refresh();

  return {
    dispose() {
      disposed = true;
      window.removeEventListener("focus", focus);
      window.removeEventListener("zion-account-changed", renderAccount);
      try { sessionsDisposable?.dispose?.(); } catch {}
      try { profilesDisposable?.dispose?.(); } catch {}
      try { activeDisposable?.dispose?.(); } catch {}
      directoriesDisposable?.dispose?.(); accountDisposable?.dispose?.(); selectionDisposable?.dispose?.();
      chatDisposables.forEach(disposable => disposable?.dispose?.());
      nodesDisposable?.dispose?.();
      root.remove();
    }
  };
}
