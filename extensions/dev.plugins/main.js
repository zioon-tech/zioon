import { workbenchStorage as localStorage } from "../../src/runtime/workbench-space.ts";
import {
  createPluginDetailModel,
  getPluginHostStatus,
  getPluginOriginInfo,
  getPluginPresentation,
  getPluginStatus,
  renderPluginEditor
} from "./plugin-details.js";
import { openMarketplace } from "./marketplace.js";


const I18N_NS = "dev.plugins";
let nextFilterMenuId = 0;
const I18N_MESSAGES = {
  "zh-CN": {
    "category.plugins": "插件",
    "cmd.show": "显示插件",
    "ui.plugins": "插件",
    "ui.reload": "重新加载插件",
    "ui.refresh": "刷新",
    "ui.reloadAll": "重新加载",
    "ui.search": "搜索插件",
    "ui.marketplace": "插件市场",
    "ui.advancedTools": "高级工具",
    "ui.installPlugins": "安装插件",
    "ui.installDesc": "从账号目录添加插件，或导入已有 ZIP 包。",
    "ui.saveUrl": "保存 URL",
    "ui.dropZip": "拖拽 ZIP 插件包到此处进行安装",
    "ui.searchQuery": "搜索关键词",
    "ui.listAll": "列出全部",
    "ui.install": "安装",
    "ui.pluginActions": "插件操作",
    "ui.enablePlugin": "启用插件",
    "ui.disablePlugin": "停用插件",
    "ui.reloadPlugin": "重新加载插件",
    "ui.devMode": "开发模式",
    "ui.devDesc": "把本地插件目录映射成可热更新的开发会话，适合调试插件。",
    "ui.sourceDirectory": "选择设备目录",
    "ui.refreshSources": "刷新目录",
    "ui.legacySources": "选择保留的旧开发目录",
    "msg.legacySources": "保留了 {count} 个旧开发目录。选定设备后，用原目录重新启动即可迁移。",
    "msg.connectSource": "先在终端侧栏连接设备并打开目录。",
    "msg.developmentRuntime": "请连接支持插件开发的 Zioon Runtime。",
    "ui.startDev": "启动开发",
    "ui.stopDev": "停止开发",
    "ui.statsUnavailable": "查看和切换已安装插件。",
    "ui.installedCount": "已安装 {total}",
    "ui.stats": "共 {total} 个插件，已启用 {enabled} 个；Workbench 运行 {active} 个、异常 {errors} 个；Runtime 运行 {runtimeActive} 个。",
    "ui.systemUnavailable": "插件系统不可用",
    "ui.noMatching": "没有匹配的插件",
    "ui.noPlugins": "没有找到插件",
    "ui.managerUnavailable": "PluginManager 不可用",
    "ui.searchFailed": "搜索失败：{message}",
    "ui.searchError": "搜索出错",
    "ui.listFailed": "列表加载失败：{message}",
    "ui.listError": "列表加载出错",
    "pluginName.dev.terminal-enhanced": "增强终端",
    "pluginName.dev.toc": "目录",
    "pluginName.dev.roles": "角色",
    "pluginName.dev.terminal-manager": "终端管理器",
    "pluginName.dev.plugins": "插件管理器",
    "pluginName.dev.mail": "邮件",
    "pluginName.dev.task-panel": "任务面板",
    "pluginName.dev.fs-manager": "文件访问管理",
    "pluginName.dev.skills": "技能",
    "pluginName.dev.context-compression": "上下文压缩",
    "pluginName.dev.tools": "工具",
    "pluginName.dev.session-manager": "会话管理器",
    "pluginName.dev.langchain-chat": "聊天",
    "pluginName.dev.editor-config": "编辑器配置",
    "pluginName.dev.thinking": "思考过程",
    "pluginName.dev.sticky-user-header": "固定用户头部",
    "pluginName.dev.sticky-header": "固定头部",
    "pluginName.dev.slash-commands": "斜杠命令",
    "pluginName.dev.search-replace": "搜索和替换",
    "pluginName.dev.search-replace-plus": "搜索替换增强",
    "pluginName.dev.paste-image": "粘贴图片",
    "pluginName.dev.image-enhanced": "图片增强",
    "pluginName.dev.gutter-actions": "行号栏操作",
    "pluginName.dev.export-editor": "导出编辑器",
    "pluginName.zion.autocompletion": "自动补全",
    "pluginDescription.dev.terminal-enhanced": "提供增强终端面板、会话切换、命令历史和智能辅助能力。",
    "pluginDescription.dev.toc": "生成并展示当前文档目录，支持插入 Markdown 目录。",
    "pluginDescription.dev.roles": "配置角色前缀，并为不同角色的内容块提供高亮。",
    "pluginDescription.dev.terminal-manager": "管理本地和 SSH 终端会话，支持切换、重连和目录更新。",
    "pluginDescription.dev.plugins": "查看、启用、停用、安装和开发调试 Zion 插件。",
    "pluginDescription.dev.mail": "配置 SMTP 邮件发送、默认收件人和会话结束通知。",
    "pluginDescription.dev.task-panel": "管理任务和待办，并支持继续执行未完成任务。",
    "pluginDescription.dev.fs-manager": "管理文件和文件夹访问权限，供工具安全读取和写入。",
    "pluginDescription.dev.skills": "扫描和管理 Agent Skills，并把技能元数据以 user 角色消息注入聊天上下文。",
    "pluginDescription.dev.context-compression": "为 AI 对话提供多策略上下文压缩和统计能力。",
    "pluginDescription.dev.tools": "管理工具解析、开关和来自 AI 响应的工具调用。",
    "pluginDescription.dev.session-manager": "管理会话列表、文件夹、导入导出、克隆和切换。",
    "pluginDescription.dev.langchain-chat": "提供聊天运行、停止、重试和模型配置能力。",
    "pluginDescription.dev.editor-config": "配置编辑器外观、宽度、行号、折行和语法高亮等选项。",
    "pluginDescription.dev.thinking": "控制和展示模型思考过程相关内容。",
    "pluginDescription.dev.sticky-user-header": "滚动时固定当前 user 消息标题，帮助识别当前回答对应的问题。",
    "pluginDescription.dev.sticky-header": "兼容旧固定头部插件 id，并复用固定用户头部能力。",
    "pluginDescription.dev.slash-commands": "注册斜杠命令入口，用于快速触发常用动作。",
    "pluginDescription.dev.search-replace": "在编辑器中提供搜索、替换、跳转和全选匹配能力。",
    "pluginDescription.dev.search-replace-plus": "提供更强的搜索替换批量接受、回滚和 diff 操作。",
    "pluginDescription.dev.paste-image": "处理粘贴图片，并插入为 Markdown 图片。",
    "pluginDescription.dev.image-enhanced": "增强 Markdown 图片预览，提供打开、复制、下载和信息查看等操作。",
    "pluginDescription.dev.gutter-actions": "在编辑器行号栏提供快捷操作入口。",
    "pluginDescription.dev.export-editor": "把当前编辑器内容导出为 PNG 或 PDF。",
    "pluginDescription.zion.autocompletion": "提供编辑器自动补全能力。",
    "msg.enabled": "插件已启用。",
    "msg.disabled": "插件已停用。",
    "msg.toggleFailed": "切换插件失败：{message}",
    "msg.installerUnavailable": "安装器不可用。",
    "msg.managerUnavailable": "插件管理器不可用。",
    "msg.installed": "已安装 {name}。",
    "msg.installFailed": "安装失败：{message}",
    "msg.installError": "安装过程中发生错误，请查看控制台。",
    "msg.enterDevPath": "请输入本地插件目录绝对路径。",
    "msg.hotReloadUnavailable": "Hot reload 不可用",
    "msg.installerDevUnavailable": "Installer 不可用",
    "msg.devInstallFailed": "开发模式安装失败",
    "msg.devStarted": "开发模式已启动。",
    "msg.devStopped": "开发模式已停止。",
    "msg.startDevFailed": "启动开发模式失败：{message}",
    "msg.stopDevFailed": "停止开发模式失败：{message}",
    "msg.devConnected": "开发连接已建立：{url}",
    "msg.devSessionStopped": "开发会话已停止：{id}",
    "msg.devClosed": "开发连接已关闭：{id}",
    "msg.devStartedStatus": "开发会话已启动：{id} ({plugin})",
    "msg.devStartFailedShort": "启动开发模式失败",
    "msg.devStoppedShort": "开发会话已停止。"
  },
  "en-US": {
    "category.plugins": "Plugins",
    "cmd.show": "Show Plugins",
    "ui.plugins": "Plugins",
    "ui.reload": "Reload plugins",
    "ui.refresh": "Refresh",
    "ui.reloadAll": "Reload",
    "ui.search": "Search plugins",
    "ui.marketplace": "Marketplace",
    "ui.advancedTools": "Advanced Tools",
    "ui.installPlugins": "Install Plugins",
    "ui.installDesc": "Add plugins from your account catalog or import an existing ZIP archive.",
    "ui.saveUrl": "Save URL",
    "ui.dropZip": "Drop ZIP plugin package here to install",
    "ui.searchQuery": "Search query",
    "ui.listAll": "List All",
    "ui.install": "Install",
    "ui.pluginActions": "Plugin actions",
    "ui.enablePlugin": "Enable plugin",
    "ui.disablePlugin": "Disable plugin",
    "ui.reloadPlugin": "Reload plugin",
    "ui.devMode": "Development Mode",
    "ui.devDesc": "Map a local plugin directory into a hot-reload development session for debugging plugins.",
    "ui.sourceDirectory": "Select a device directory",
    "ui.refreshSources": "Refresh directories",
    "ui.legacySources": "Select a saved development directory",
    "msg.legacySources": "{count} previous development directories are preserved. Select a device and start the original directory to migrate.",
    "msg.connectSource": "Connect a device and open a directory in the terminal sidebar first.",
    "msg.developmentRuntime": "Connect to a Zioon Runtime that supports plugin development.",
    "ui.startDev": "Start Dev",
    "ui.stopDev": "Stop Dev",
    "ui.statsUnavailable": "View and toggle installed plugins.",
    "ui.installedCount": "{total} installed",
    "ui.stats": "{total} plugins, {enabled} enabled; Workbench {active} running, {errors} errors; Runtime {runtimeActive} running.",
    "ui.systemUnavailable": "Plugin system not available",
    "ui.noMatching": "No matching plugins",
    "ui.noPlugins": "No plugins found",
    "ui.managerUnavailable": "PluginManager not available",
    "ui.searchFailed": "Search failed: {message}",
    "ui.searchError": "Search error",
    "ui.listFailed": "List failed: {message}",
    "ui.listError": "List error",
    "pluginName.dev.terminal-enhanced": "Terminal Enhanced",
    "pluginName.dev.toc": "Table of Contents",
    "pluginName.dev.roles": "Roles",
    "pluginName.dev.terminal-manager": "Terminal Manager",
    "pluginName.dev.plugins": "Plugin Manager",
    "pluginName.dev.mail": "Mail",
    "pluginName.dev.task-panel": "Task Panel",
    "pluginName.dev.fs-manager": "File Access Manager",
    "pluginName.dev.skills": "Skills",
    "pluginName.dev.context-compression": "Context Compression",
    "pluginName.dev.tools": "Tools",
    "pluginName.dev.session-manager": "Session Manager",
    "pluginName.dev.langchain-chat": "Chat",
    "pluginName.dev.editor-config": "Editor Config",
    "pluginName.dev.thinking": "Thinking",
    "pluginName.dev.sticky-user-header": "Sticky User Header",
    "pluginName.dev.sticky-header": "Sticky Header",
    "pluginName.dev.slash-commands": "Slash Commands",
    "pluginName.dev.search-replace": "Search and Replace",
    "pluginName.dev.search-replace-plus": "Search/Replace Plus",
    "pluginName.dev.paste-image": "Paste Image",
    "pluginName.dev.image-enhanced": "Image Enhanced",
    "pluginName.dev.gutter-actions": "Gutter Actions",
    "pluginName.dev.export-editor": "Export Editor",
    "pluginName.zion.autocompletion": "Autocompletion",
    "pluginDescription.dev.terminal-enhanced": "Enhanced terminal panel with session switching, command history, and smart assistance.",
    "pluginDescription.dev.toc": "Generate and display the current document table of contents, with Markdown TOC insertion.",
    "pluginDescription.dev.roles": "Configure role prefixes and highlight content blocks by role.",
    "pluginDescription.dev.terminal-manager": "Manage local and SSH terminal sessions, including switching, reconnecting, and CWD updates.",
    "pluginDescription.dev.plugins": "View, enable, disable, install, and develop Zion plugins.",
    "pluginDescription.dev.mail": "Configure SMTP sending, default recipients, and run-finished notifications.",
    "pluginDescription.dev.task-panel": "Manage tasks and todos, with continuation support for unfinished work.",
    "pluginDescription.dev.fs-manager": "Manage file and folder access permissions for safe tool read/write operations.",
    "pluginDescription.dev.skills": "Scan and manage Agent Skills, and inject skill metadata into chat context as user messages.",
    "pluginDescription.dev.context-compression": "Provide multi-strategy context compression and statistics for AI conversations.",
    "pluginDescription.dev.tools": "Manage tool parsing, switches, and tool calls from AI assistant responses.",
    "pluginDescription.dev.session-manager": "Manage session lists, folders, import/export, cloning, and switching.",
    "pluginDescription.dev.langchain-chat": "Provide chat run, stop, retry, and model configuration capabilities.",
    "pluginDescription.dev.editor-config": "Configure editor appearance, width, line numbers, wrapping, and syntax highlighting.",
    "pluginDescription.dev.thinking": "Control and display model thinking-related content.",
    "pluginDescription.dev.sticky-user-header": "Keep the current user message header visible while scrolling to identify the active question.",
    "pluginDescription.dev.sticky-header": "Compatibility plugin for the old sticky header id, reusing sticky user header behavior.",
    "pluginDescription.dev.slash-commands": "Register slash command entries for quickly invoking common actions.",
    "pluginDescription.dev.search-replace": "Provide editor search, replace, navigation, and select-all matches.",
    "pluginDescription.dev.search-replace-plus": "Provide enhanced search/replace batch accept, revert, and diff operations.",
    "pluginDescription.dev.paste-image": "Handle pasted images and insert them as Markdown images.",
    "pluginDescription.dev.image-enhanced": "Enhance Markdown image previews with open, copy, download, and info actions.",
    "pluginDescription.dev.gutter-actions": "Provide quick action entry points in the editor gutter.",
    "pluginDescription.dev.export-editor": "Export the current editor content to PNG or PDF.",
    "pluginDescription.zion.autocompletion": "Provide editor autocompletion capabilities.",
    "msg.enabled": "Plugin enabled.",
    "msg.disabled": "Plugin disabled.",
    "msg.toggleFailed": "Failed to toggle plugin: {message}",
    "msg.installerUnavailable": "Installer not available.",
    "msg.managerUnavailable": "Plugin manager not available.",
    "msg.installed": "Installed {name}.",
    "msg.installFailed": "Install failed: {message}",
    "msg.installError": "An error occurred during installation. Check the console.",
    "msg.enterDevPath": "Enter an absolute path to a local plugin directory.",
    "msg.hotReloadUnavailable": "Hot reload not available",
    "msg.installerDevUnavailable": "Installer not available",
    "msg.devInstallFailed": "Development mode installation failed",
    "msg.devStarted": "Development mode started.",
    "msg.devStopped": "Development mode stopped.",
    "msg.startDevFailed": "Failed to start development mode: {message}",
    "msg.stopDevFailed": "Failed to stop development mode: {message}",
    "msg.devConnected": "Development connection established: {url}",
    "msg.devSessionStopped": "Development session stopped: {id}",
    "msg.devClosed": "Development connection closed: {id}",
    "msg.devStartedStatus": "Development session started: {id} ({plugin})",
    "msg.devStartFailedShort": "Failed to start development mode",
    "msg.devStoppedShort": "Development session stopped."
  }
};

function t(key, fallback, values) {
  const fullKey = `${I18N_NS}.${key}`;
  try {
    const translated = window.zion?.i18n?.t?.(fullKey, values);
    if (translated && translated !== fullKey) return translated;
  } catch {}
  return fallback;
}

function translateFullKey(key, fallback, values) {
  const fullKey = String(key || "");
  if (!fullKey) return fallback;
  try {
    const translated = window.zion?.i18n?.t?.(fullKey, values);
    if (translated && translated !== fullKey) return translated;
  } catch {}
  return fallback;
}

function getManifestMeta(plugin) {
  const manifest = plugin?.manifest || {};
  const zion = manifest?.zion || {};
  return { manifest, zion };
}

function getCurrentLocale() {
  try {
    return window.zion?.i18n?.getLocale?.() || "zh-CN";
  } catch {
    return "zh-CN";
  }
}

function prettifyPluginId(id) {
  return String(id || "")
    .replace(/^dev\./, "")
    .replace(/^zion\./, "")
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function getPluginDisplayName(plugin) {
  const id = String(plugin?.id || "");
  const { manifest, zion } = getManifestMeta(plugin);
  const rawName = String(zion.displayName || zion.name || manifest.displayName || plugin?.name || id || "").trim();
  if (zion.presentation?.displayName || manifest.presentation?.displayName) {
    return getPluginPresentation(plugin, { locale: getCurrentLocale() }).name;
  }
  const key = zion.displayNameKey || zion.nameKey || manifest.displayNameKey || manifest.nameKey;
  if (key) return translateFullKey(key, rawName || prettifyPluginId(id));
  const builtin = t(`pluginName.${id}`, "");
  if (builtin) return builtin;
  if (rawName && rawName !== id && !/^dev\./.test(rawName)) return rawName;
  return prettifyPluginId(id) || rawName || id;
}

function getPluginDescription(plugin) {
  const id = String(plugin?.id || "");
  const { manifest, zion } = getManifestMeta(plugin);
  const raw = String(plugin?.description || manifest.description || "").trim();
  if (zion.presentation?.description || manifest.presentation?.description) {
    return getPluginPresentation(plugin, { locale: getCurrentLocale() }).description;
  }
  const key = zion.descriptionKey || manifest.descriptionKey;
  if (key) return translateFullKey(key, raw);
  const builtin = t(`pluginDescription.${id}`, "");
  if (builtin) return builtin;
  if (/^Zion Next Plugin:\s*dev\./i.test(raw)) return "";
  return raw;
}

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (k === "style" && v && typeof v === "object") {
        Object.assign(el.style, v);
      } else if (k === "className") {
        el.className = String(v);
      } else if (k.startsWith("on") && typeof v === "function") {
        el.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (v != null) {
        el.setAttribute(k, String(v));
      }
    }
  }
  for (const c of children.flat()) {
    if (c == null) continue;
    if (typeof c === "string") {
      el.appendChild(document.createTextNode(c));
    } else {
      el.appendChild(c);
    }
  }
  return el;
}

function mountPluginsSidebarViewInto(container) {
  const pluginManager = window.zion && window.zion.plugins;
  const pluginCatalog = window.zion && window.zion.pluginCatalog;

  const root = h("div", { className: "zion-plugin-manager" });
  const searchRow = h("div", { className: "zion-plugin-manager-search" });

  const searchInput = h("input", {
    type: "search",
    placeholder: t("ui.search", "Search plugins"),
    "aria-label": t("ui.search", "Search plugins")
  });
  const filterLabel = h("span", { className: "zion-plugin-manager-filter-label", hidden: "" });
  const filterMenuId = `zion-plugin-filter-${++nextFilterMenuId}`;
  const filterButton = h("button", {
    className: "zion-plugin-manager-filter",
    type: "button",
    title: "筛选插件",
    "aria-label": "筛选插件",
    "aria-haspopup": "menu",
    "aria-expanded": "false",
    "aria-controls": filterMenuId
  }, h("span", { className: "codicon codicon-filter", "aria-hidden": "true" }), filterLabel);
  searchRow.append(searchInput, filterButton);
  root.appendChild(searchRow);

  const filterMenu = h("div", {
    id: filterMenuId,
    className: "zion-plugin-manager-filter-menu",
    role: "menu",
    "aria-label": "筛选插件",
    hidden: ""
  });
  root.appendChild(filterMenu);

  const message = h("div", { className: "zion-plugin-manager-message" });
  root.appendChild(message);

  const list = h("div", { className: "zion-plugin-manager-list" });
  root.appendChild(list);

  const toolsPanel = h("details", { className: "zion-plugin-manager-tools" });

  const toolsSummaryLabel = h("span", {}, t("ui.advancedTools", "高级工具"));
  const toolsSummary = h("summary", { className: "zion-plugin-manager-tools-summary" },
    h("span", { className: "codicon codicon-chevron-right", "aria-hidden": "true" }),
    toolsSummaryLabel
  );

  const toolsContent = h("div", { className: "zion-plugin-manager-tools-content" });
  toolsPanel.appendChild(toolsSummary);
  toolsPanel.appendChild(toolsContent);

  const serviceBox = h("section", { className: "zion-plugin-manager-tools-section" });
  const serviceTitle = h("div", { className: "zion-plugin-manager-tools-title" },
    t("ui.installPlugins", "安装插件")
  );

  const serviceDesc = h("div", { className: "zion-plugin-manager-tools-description" },
    t("ui.installDesc", "从账号目录添加插件，或导入已有 ZIP 包。")
  );

  const dropZone = h("div", { className: "zion-plugin-manager-drop-zone" },
    t("ui.dropZip", "拖拽 ZIP 插件包到此处进行安装")
  );

  const actionRow = h("div", { className: "zion-plugin-manager-tools-row is-search" });

  const queryInput = h("input", {
    type: "text",
    placeholder: t("ui.searchQuery", "Search query"),
    className: "zion-plugin-manager-tools-input"
  });

  const searchBtn = h("button", {
    className: "zion-plugin-manager-tools-button is-icon",
    type: "button",
    title: t("ui.search", "Search"),
    "aria-label": t("ui.search", "Search")
  }, h("span", { className: "codicon codicon-search", "aria-hidden": "true" }));

  const listBtn = h("button", {
    className: "zion-plugin-manager-tools-button is-icon",
    type: "button",
    title: t("ui.listAll", "List All"),
    "aria-label": t("ui.listAll", "List All")
  }, h("span", { className: "codicon codicon-list-tree", "aria-hidden": "true" }));

  const resultsList = h("div", { className: "zion-plugin-manager-tools-results" });

  actionRow.appendChild(queryInput);
  actionRow.appendChild(searchBtn);
  actionRow.appendChild(listBtn);

  serviceBox.appendChild(serviceTitle);
  serviceBox.appendChild(serviceDesc);
  serviceBox.appendChild(dropZone);
  serviceBox.appendChild(actionRow);
  serviceBox.appendChild(resultsList);

  const devBox = h("section", { className: "zion-plugin-manager-tools-section" });

  const devTitle = h("div", { className: "zion-plugin-manager-tools-title" },
    t("ui.devMode", "开发模式")
  );

  const devDesc = h("div", { className: "zion-plugin-manager-tools-description" },
    t("ui.devDesc", "把本地插件目录映射成可热更新的开发会话，适合调试插件。")
  );

  const devRow = h("div", { className: "zion-plugin-manager-tools-row is-development" });
  const sourceRow = h("div", { className: "zion-plugin-manager-tools-row" });
  const sourceSelect = h("select", { className: "zion-plugin-manager-tools-input", "aria-label": t("ui.sourceDirectory", "选择设备目录") });
  const reloadSources = h("button", { type: "button", className: "zion-plugin-manager-tools-button" }, t("ui.refreshSources", "刷新目录"));
  const legacySelect = h("select", { className: "zion-plugin-manager-tools-input", "aria-label": t("ui.legacySources", "选择保留的旧开发目录"), hidden: true });
  sourceRow.append(sourceSelect, reloadSources);

  const devPathInput = h("input", {
    type: "text",
    placeholder: "/absolute/path/to/your-plugin",
    className: "zion-plugin-manager-tools-input"
  });

  const devStartBtn = h("button", {
    className: "zion-plugin-manager-tools-button",
    type: "button"
  }, t("ui.startDev", "Start Dev"));

  const devStopBtn = h("button", {
    className: "zion-plugin-manager-tools-button",
    type: "button",
    disabled: true
  }, t("ui.stopDev", "Stop Dev"));

  devRow.appendChild(devPathInput);
  devRow.appendChild(devStartBtn);
  devRow.appendChild(devStopBtn);

  const devStatus = h("div", { className: "zion-plugin-manager-tools-status" });

  devBox.appendChild(devTitle);
  devBox.appendChild(devDesc);
  devBox.appendChild(sourceRow);
  devBox.appendChild(legacySelect);
  devBox.appendChild(devRow);
  devBox.appendChild(devStatus);
  toolsContent.appendChild(serviceBox);
  toolsContent.appendChild(devBox);
  root.appendChild(toolsPanel);

  function showMessage(text, tone = "info") {
    const value = String(text || "").trim();
    if (!value) {
      message.className = "zion-plugin-manager-message";
      message.textContent = "";
      return;
    }
    message.className = `zion-plugin-manager-message is-visible${tone === "error" ? " is-error" : ""}`;
    message.textContent = value;
  }

  function renderEmpty(text) {
    list.innerHTML = "";
    list.appendChild(h("div", { className: "zion-plugin-manager-empty" }, text));
  }

  function renderStats() {
    const searchLabel = t("ui.search", "Search plugins");
    if (!pluginManager || typeof pluginManager.getStats !== "function") {
      searchInput.title = t("ui.statsUnavailable", "查看和切换已安装插件。");
      list.setAttribute("aria-label", getCurrentLocale() === "en-US" ? "Installed plugins" : "已安装插件");
      return;
    }
    const s = pluginManager.getStats();
    const installedLabel = t("ui.installedCount",
      getCurrentLocale() === "en-US" ? `${s.total} installed` : `已安装 ${s.total}`, s);
    searchInput.title = `${searchLabel} · ${installedLabel}`;
    list.setAttribute("aria-label", installedLabel);
  }

  let selectedPluginId = "";
  let activeFilter = "all";

  const developmentEntries = () => window.zion?.state?.get?.("plugins.developmentEntries") || [];
  const developmentStatuses = () => window.zion?.state?.get?.("plugins.development") || {};
  const developmentStatusLabel = (id) => {
    const status = developmentStatuses()[id]?.status;
    const labels = getCurrentLocale() === "en-US"
      ? { connecting: "Connecting to source", online: "Source online", offline: "Source offline",
          "source-missing": "Source directory unavailable", "access-denied": "Source access denied", "load-error": "Development UI load failed",
          "migration-required": "Select an ADC directory to migrate", "source-unavailable": "Source device unavailable; using last successful build" }
      : { connecting: "正在连接源码设备", online: "源码设备在线", offline: "源码设备离线",
          "source-missing": "源码目录不可用", "access-denied": "无权访问源码设备", "load-error": "开发插件加载失败",
          "migration-required": "选择 ADC 目录以迁移", "source-unavailable": "源码设备不可用，保留上次成功构建" };
    return labels[status] || "";
  };
  const allPlugins = () => {
    const installed = pluginManager?.list?.() || [];
    const known = new Set(installed.map((plugin) => plugin.id));
    const account = window.zion?.state?.get?.("plugins.accountEntries") || { entries: [] };
    const accountPlugins = account.entries.flatMap(entry => {
      const plugin = entry.installedRelease?.artifact?.plugin;
      if (!plugin || known.has(plugin.id)) return [];
      known.add(plugin.id);
      return [{ id: plugin.id, name: plugin.name, version: plugin.version, origin: "account",
        state: "installed", enabled: entry.installation.enabled, accountPlaceholder: true,
        accountInstallation: { accountId: account.accountId, listingId: entry.id },
        manifest: { ...plugin, zion: plugin } }];
    });
    return [...installed, ...accountPlugins, ...developmentEntries().filter((source) => !known.has(source.pluginId)).map((source) => ({
      id: source.pluginId, name: source.name, version: source.version, origin: "dev",
      sourceDir: source.directory, sourceNodeId: source.nodeId, devId: source.devId,
      state: "installed", enabled: false, developmentPlaceholder: true,
      manifest: { name: source.name, version: source.version,
        zion: { id: source.pluginId, name: source.name, version: source.version } }
    }))];
  };
  const getPluginById = (pluginId) => {
    if (!pluginManager || typeof pluginManager.list !== "function") return null;
    return allPlugins().find((candidate) => String(candidate?.id || "") === String(pluginId || "")) || null;
  };

  const getRuntimePluginById = (pluginId) => {
    const plugins = window.zion?.state?.get?.("runtime.connection")?.runtimePlugins;
    return Array.isArray(plugins)
      ? plugins.find((plugin) => String(plugin?.id || "") === String(pluginId || "")) || null
      : null;
  };

  const isDevelopmentPlugin = (plugin) => {
    try {
      const sessions = window.zion?.state?.get?.("plugins.devSessions") || {};
      if (Object.values(sessions).some((session) => session?.pluginId === plugin?.id)) return true;
      const saved = JSON.parse(localStorage.getItem("zion.plugins.devSessionsInfo") || "{}");
      return !!saved?.[plugin?.id];
    } catch {
      return false;
    }
  };

  const getDisplayOrigin = (plugin) => {
    const source = isDevelopmentPlugin(plugin)
      ? { ...plugin, origin: "dev" }
      : plugin;
    return getPluginOriginInfo(source, getCurrentLocale());
  };

  const matchesFilter = (plugin) => {
    if (activeFilter === "enabled") return !!plugin?.enabled;
    if (activeFilter === "disabled") return !plugin?.enabled;
    if (activeFilter === "error") return plugin?.state === "error" || !!plugin?.error;
    if (activeFilter === "builtin") return getDisplayOrigin(plugin).id === "builtin";
    if (activeFilter === "external") return getDisplayOrigin(plugin).id === "external";
    if (activeFilter === "development") return getDisplayOrigin(plugin).id === "dev";
    return true;
  };

  const filterOptions = [
    ["all", "全部", "All"],
    ["enabled", "启用", "Enabled"],
    ["disabled", "停用", "Disabled"],
    ["error", "异常", "Errors"],
    ["builtin", "内置", "Built in"],
    ["external", "ZIP", "ZIP"],
    ["development", "开发中", "Development"]
  ];

  let filterMenuOpen = false;
  const syncFilterButton = () => {
    const localeIndex = getCurrentLocale() === "en-US" ? 2 : 1;
    const title = localeIndex === 2 ? "Filter plugins" : "筛选插件";
    const label = filterOptions.find(([id]) => id === activeFilter)?.[localeIndex] || "";
    filterLabel.textContent = label;
    filterLabel.hidden = activeFilter === "all";
    filterButton.title = activeFilter === "all" ? title : `${title}${localeIndex === 2 ? ": " : "："}${label}`;
    filterButton.setAttribute("aria-label", filterButton.title);
    filterButton.setAttribute("aria-expanded", String(filterMenuOpen));
    filterButton.classList.toggle("is-active", activeFilter !== "all");
    filterButton.classList.toggle("is-open", filterMenuOpen);
    filterMenu.setAttribute("aria-label", title);
  };
  const focusFilterOption = (index) => {
    const options = Array.from(filterMenu.querySelectorAll('[role="menuitemradio"]'));
    if (!options.length) return;
    const nextIndex = (index + options.length) % options.length;
    options.forEach((option, i) => { option.tabIndex = i === nextIndex ? 0 : -1; });
    options[nextIndex].focus({ preventScroll: true });
  };
  const closeFilterMenu = (restoreFocus = false) => {
    if (!filterMenuOpen) return;
    filterMenuOpen = false;
    filterMenu.hidden = true;
    root.appendChild(filterMenu);
    document.removeEventListener("pointerdown", dismissFilterMenu, true);
    document.removeEventListener("focusin", dismissFilterMenu, true);
    document.removeEventListener("keydown", onFilterKeyDown, true);
    window.removeEventListener("resize", positionFilterMenu);
    window.removeEventListener("scroll", positionFilterMenu, true);
    syncFilterButton();
    if (restoreFocus && filterButton.isConnected) filterButton.focus({ preventScroll: true });
  };
  const positionFilterMenu = (event) => {
    const target = event?.target;
    if (!filterMenuOpen || (target instanceof Node && filterMenu.contains(target))) return;
    const rect = filterButton.getBoundingClientRect();
    const margin = 8;
    const width = Math.min(180, Math.max(0, window.innerWidth - margin * 2));
    filterMenu.style.width = `${width}px`;
    filterMenu.style.maxHeight = `${Math.max(0, window.innerHeight - margin * 2)}px`;
    const height = filterMenu.getBoundingClientRect().height || filterOptions.length * 28 + 8;
    const below = rect.bottom + 4;
    const top = below + height <= window.innerHeight - margin ? below : rect.top - height - 4;
    filterMenu.style.left = `${Math.max(margin, Math.min(rect.right - width, window.innerWidth - width - margin))}px`;
    filterMenu.style.top = `${Math.max(margin, Math.min(top, window.innerHeight - height - margin))}px`;
  };
  const dismissFilterMenu = (event) => {
    if (filterMenu.contains(event.target) || filterButton.contains(event.target)) return;
    closeFilterMenu();
  };
  const onFilterKeyDown = (event) => {
    if (!filterMenuOpen) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeFilterMenu(true);
      return;
    }
    if (!filterMenu.contains(event.target)) return;
    if (event.key === "Tab") {
      closeFilterMenu(true);
      return;
    }
    const options = Array.from(filterMenu.querySelectorAll('[role="menuitemradio"]'));
    const index = options.indexOf(document.activeElement);
    const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: options.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    focusFilterOption(next);
  };
  const openFilterMenu = (focusLast = false) => {
    if (filterMenuOpen) return;
    closeRowMenus();
    filterMenuOpen = true;
    filterMenu.hidden = false;
    document.body.appendChild(filterMenu);
    syncFilterButton();
    positionFilterMenu();
    document.addEventListener("pointerdown", dismissFilterMenu, true);
    document.addEventListener("focusin", dismissFilterMenu, true);
    document.addEventListener("keydown", onFilterKeyDown, true);
    window.addEventListener("resize", positionFilterMenu);
    window.addEventListener("scroll", positionFilterMenu, true);
    const selected = filterOptions.findIndex(([id]) => id === activeFilter);
    focusFilterOption(focusLast ? filterOptions.length - 1 : Math.max(0, selected));
  };
  const renderFilterMenu = () => {
    const locale = getCurrentLocale();
    const focusedId = filterMenu.contains(document.activeElement) ? document.activeElement.dataset.filterId : null;
    filterMenu.innerHTML = "";
    for (const [id, zhLabel, enLabel] of filterOptions) {
      const option = h("button", {
        className: `zion-plugin-manager-filter-option${activeFilter === id ? " is-active" : ""}`,
        type: "button",
        role: "menuitemradio",
        "aria-checked": String(activeFilter === id),
        "data-filter-id": id,
        tabindex: "-1"
      },
      h("span", { className: "zion-plugin-manager-filter-check codicon codicon-check", "aria-hidden": "true" }),
      locale === "en-US" ? enLabel : zhLabel);
      option.onclick = () => {
        activeFilter = id;
        renderFilterMenu();
        renderList();
        closeFilterMenu(true);
      };
      filterMenu.appendChild(option);
    }
    syncFilterButton();
    if (filterMenuOpen) {
      positionFilterMenu();
      focusFilterOption(Math.max(0, filterOptions.findIndex(([id]) => id === (focusedId || activeFilter))));
    }
  };

  const runPluginCommand = async (command) => {
    if (!command) return;
    try {
      await Promise.resolve(window.zion?.commands?.executeCommand?.(command));
    } catch (error) {
      showMessage(error?.message || String(error), "error");
    }
  };

  const refreshOpenDetails = (pluginId) => {
    const latest = getPluginById(pluginId);
    if (!latest) return;
    const tabId = `file:plugin-detail:${pluginId}`;
    const isOpen = window.zion?.panels?.list?.().some((panel) =>
      panel?.tabs?.some?.((tab) => String(tab?.id || "") === tabId)
    );
    if (isOpen) openPluginEditor(latest, false);
  };

  const togglePlugin = async (plugin, enabled) => {
    if (!pluginManager) return;
    if (plugin.developmentPlaceholder) return;
    try {
      await pluginCatalog.setEnabled(String(plugin.id), enabled);
      showMessage(enabled ? t("msg.enabled", "插件已启用。") : t("msg.disabled", "插件已停用。"));
      doRefresh();
      refreshOpenDetails(String(plugin.id));
    } catch (error) {
      showMessage(t("msg.toggleFailed", "切换插件失败：{message}", {
        message: error?.message || "未知错误"
      }), "error");
      throw error;
    }
  };

  const reloadPlugin = async (plugin) => {
    if (plugin.developmentPlaceholder) return;
    try {
      if (plugin.accountPlaceholder) {
        await window.zion.pluginAccountSync.refresh();
      } else if (typeof pluginManager?.hotReloadFromInfo === "function") {
        await pluginManager.hotReloadFromInfo(plugin, { enabled: !!plugin.enabled });
      } else {
        await Promise.resolve(window.zion?.commands?.executeCommand?.("zion.reloadPlugins"));
      }
      doRefresh();
      refreshOpenDetails(String(plugin.id));
    } catch (error) {
      showMessage(error?.message || String(error), "error");
    }
  };

  const createDetailModel = (plugin) => createPluginDetailModel(plugin, {
    locale: getCurrentLocale(),
    fallbackName: getPluginDisplayName(plugin),
    fallbackDescription: getPluginDescription(plugin),
    runtimePlugin: getRuntimePluginById(plugin.id),
    runCommand: runPluginCommand,
    onToggle: (enabled) => togglePlugin(plugin, enabled),
    onReload: () => reloadPlugin(plugin)
  });

  const closeRowMenus = (except = null) => {
    list.querySelectorAll(".zion-plugin-manager-row-menu[open]").forEach((menu) => {
      if (menu !== except) menu.open = false;
    });
  };

  const createMenuItem = ({ label, iconName, tone = "", onClick }) => {
    const item = h("button", {
      className: `zion-plugin-manager-row-menu-item${tone ? ` is-${tone}` : ""}`,
      type: "button"
    }, h("span", { className: `codicon codicon-${iconName}`, "aria-hidden": "true" }), h("span", {}, label));
    item.onclick = async (event) => {
      event.preventDefault();
      event.stopPropagation();
      item.disabled = true;
      try {
        await onClick?.();
      } finally {
        item.disabled = false;
      }
    };
    return item;
  };

  const createRowActionsMenu = (plugin, presentation) => {
    const menu = h("details", { className: "zion-plugin-manager-row-menu" });
    const summary = h("summary", {
      className: "zion-plugin-manager-row-menu-trigger",
      title: t("ui.pluginActions", "插件操作"),
      "aria-label": `${presentation.name}: ${t("ui.pluginActions", "插件操作")}`
    }, h("span", { className: "codicon codicon-kebab-vertical", "aria-hidden": "true" }));
    const body = h("div", { className: "zion-plugin-manager-row-menu-popover" });
    const isEnabled = !!plugin?.enabled;
    if (plugin.developmentPlaceholder) {
      body.appendChild(h("div", { className: "zion-plugin-manager-row-description" },
        developmentStatusLabel(plugin.id) || t("ui.waitSource", "等待源码设备连接")));
      menu.append(summary, body);
      return menu;
    }

    summary.onclick = (event) => {
      event.stopPropagation();
      closeRowMenus(menu);
    };
    summary.onkeydown = (event) => {
      event.stopPropagation();
    };
    menu.onclick = (event) => event.stopPropagation();
    menu.ontoggle = () => {
      if (menu.open) closeRowMenus(menu);
    };

    body.appendChild(createMenuItem({
      label: isEnabled ? t("ui.disablePlugin", "停用插件") : t("ui.enablePlugin", "启用插件"),
      iconName: isEnabled ? "debug-stop" : "play",
      tone: isEnabled ? "danger" : "primary",
      onClick: async () => {
        menu.open = false;
        await togglePlugin(plugin, !isEnabled);
      }
    }));
    body.appendChild(createMenuItem({
      label: t("ui.reloadPlugin", "重新加载插件"),
      iconName: "refresh",
      onClick: async () => {
        menu.open = false;
        await reloadPlugin(plugin);
      }
    }));
    if (plugin.origin === "account") body.appendChild(createMenuItem({
      label: getCurrentLocale() === "en-US" ? "Remove from account" : "从账号卸载",
      iconName: "trash", tone: "danger",
      onClick: async () => { await pluginCatalog.uninstall(plugin.id); doRefresh(); }
    }));
    menu.append(summary, body);
    return menu;
  };

  function openPluginEditor(plugin, focus = true) {
    if (!plugin || typeof window.zion?.panels?.openFileTab !== "function") return false;
    const presentation = getPluginPresentation(plugin, {
      locale: getCurrentLocale(),
      fallbackName: getPluginDisplayName(plugin),
      fallbackDescription: getPluginDescription(plugin)
    });
    const result = window.zion.panels.openFileTab({
      id: `file:plugin-detail:${plugin.id}`,
      ownerId: "plugins.manager",
      title: presentation.name,
      path: String(plugin.id),
      displayPath: `plugin://${plugin.id}`,
      language: "plugin",
      meta: { pluginId: plugin.id, icon: presentation.icon },
      focus,
      render: (host) => renderPluginEditor(host, createDetailModel(getPluginById(plugin.id) || plugin))
    });
    if (focus && result !== false) {
      selectedPluginId = String(plugin.id);
      renderList();
    }
    return result;
  }

  function renderList() {
    if (!pluginManager || typeof pluginManager.list !== "function") {
      renderEmpty(t("ui.systemUnavailable", "Plugin system not available"));
      return;
    }

    const q = (searchInput.value || "").trim().toLowerCase();
    const filtered = allPlugins()
      .filter(matchesFilter)
      .filter((plugin) => {
        if (!q) return true;
        const id = String(plugin?.id || "").toLowerCase();
        const name = getPluginDisplayName(plugin).toLowerCase();
        const desc = getPluginDescription(plugin).toLowerCase();
        return id.includes(q) || name.includes(q) || desc.includes(q);
      })
      .sort((a, b) => {
        const aError = a?.state === "error" || a?.error ? 0 : 1;
        const bError = b?.state === "error" || b?.error ? 0 : 1;
        return aError - bError || getPluginDisplayName(a).localeCompare(getPluginDisplayName(b), getCurrentLocale());
      });

    list.innerHTML = "";

    if (!filtered.length) {
      renderEmpty(q ? t("ui.noMatching", "No matching plugins") : t("ui.noPlugins", "No plugins found"));
      return;
    }

    for (const plugin of filtered) {
      const presentation = getPluginPresentation(plugin, {
        locale: getCurrentLocale(),
        fallbackName: getPluginDisplayName(plugin),
        fallbackDescription: getPluginDescription(plugin)
      });
      const status = getPluginHostStatus(
        plugin,
        getRuntimePluginById(plugin.id),
        getCurrentLocale()
      );
      const origin = getDisplayOrigin(plugin);
      const row = h("div", {
        className: `zion-plugin-manager-row${selectedPluginId === plugin.id ? " is-selected" : ""}`,
        role: "button",
        tabindex: "0",
        "aria-label": `${presentation.name}: ${origin.label}, ${status.label}`,
        "data-status": status.id,
        "data-origin": origin.id,
        "data-tone": status.tone,
        title: `${origin.title} · ${status.label}`
      });
      row.onclick = () => openPluginEditor(plugin, true);
      row.onkeydown = (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        openPluginEditor(plugin, true);
      };

      const icon = h("span", { className: "zion-plugin-manager-row-icon" },
        h("span", { className: `codicon codicon-${presentation.icon}` })
      );
      const copy = h("div", { className: "zion-plugin-manager-row-copy" },
        h("div", { className: "zion-plugin-manager-row-title" },
          h("span", { className: "zion-plugin-manager-row-name" }, presentation.name)
        ),
        h("div", { className: "zion-plugin-manager-row-meta" }, `${origin.shortLabel} · ${plugin.id} · v${plugin.version || "0.0.0"}`),
        h("div", { className: "zion-plugin-manager-row-description" },
          developmentStatusLabel(plugin.id) || plugin?.error?.message || presentation.description || status.label
        )
      );
      const controls = h("div", { className: "zion-plugin-manager-row-controls" });

      controls.appendChild(createRowActionsMenu(plugin, presentation));
      row.append(icon, copy, controls);
      list.appendChild(row);
    }
  }

  root.addEventListener("click", (event) => {
    if (event.target?.closest?.(".zion-plugin-manager-row-menu")) return;
    closeRowMenus();
  });

  filterButton.onclick = () => {
    if (filterMenuOpen) closeFilterMenu(true);
    else openFilterMenu();
  };
  filterButton.onkeydown = (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    openFilterMenu(event.key === "ArrowUp");
  };
  renderFilterMenu();

  const doRefresh = () => {
    renderStats();
    renderList();
  };

  dropZone.ondragover = (e) => {
    e.stopPropagation();
    e.preventDefault();
    dropZone.style.background = "rgba(0,0,0,0.08)";
  };
  dropZone.ondragleave = () => {
    dropZone.style.background = "transparent";
  };
  dropZone.ondrop = async (e) => {
    e.stopPropagation();
    e.preventDefault();
    dropZone.style.background = "transparent";
    try {
      const files = e.dataTransfer && e.dataTransfer.files;
      if (!files || files.length === 0) return;
      if (!pluginCatalog) throw new Error(t("msg.installerUnavailable", "安装器不可用。"));
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        if (!f.name.toLowerCase().endsWith(".zip")) continue;
        const imported = await pluginCatalog.importFile(f);
        doRefresh();
        showMessage(t("msg.installed", "已添加 {name} 到账号。", { name: imported.name }));
      }
    } catch (err) {
      showMessage(err?.message || t("msg.installError", "安装过程中发生错误。"), "error");
    }
  };

  const showCatalog = async (query = "") => {
    resultsList.replaceChildren();
    try {
      const { entries } = await window.zion.pluginCatalog.list(query);
      for (const item of entries) {
        const row = h("div", { className: "zion-plugin-manager-tools-row" });
        const label = h("span", {}, `${item.name} · v${item.version}`);
        const button = h("button", { type: "button", className: "zion-plugin-manager-tools-button" }, t("ui.install", "Install"));
        button.onclick = async () => {
          button.disabled = true;
          try {
            await window.zion.pluginCatalog.install(item.id);
            showMessage(t("msg.installed", "已添加 {name} 到账号。", { name: item.name }));
            doRefresh();
          } catch (error) { showMessage(error.message, "error"); }
          finally { button.disabled = false; }
        };
        row.append(label, button); resultsList.append(row);
      }
      if (!entries.length) resultsList.append(h("div", {}, t("ui.noMatching", "No plugins matched")));
    } catch (error) { showMessage(error.message, "error"); }
  };
  searchBtn.onclick = () => showCatalog(queryInput.value);
  listBtn.onclick = () => showCatalog();

  const development = () => {
    if (!window.zion.pluginDevelopment?.start) throw new Error(t("msg.developmentRuntime", "请连接支持插件开发的 Zioon Runtime。"));
    return window.zion.pluginDevelopment;
  };
  let sourceResources = [];
  const refreshSources = async () => {
    reloadSources.disabled = true;
    try {
      const selected = sourceSelect.value;
      sourceResources = await development().resources();
      sourceSelect.replaceChildren(h("option", { value: "" }, t("ui.sourceDirectory", "选择设备目录")));
      for (const resource of sourceResources)
        sourceSelect.append(h("option", { value: `adc:${resource.id}` }, `${resource.label} · ${resource.rootPath}`));
      if ([...sourceSelect.options].some(option => option.value === selected)) sourceSelect.value = selected;
      const old = [...development().legacySources(), ...developmentEntries()
        .filter(record => !record.nodeId.startsWith("adc:"))
        .map(record => ({ pluginId: record.pluginId, dir: record.directory }))];
      legacySelect.replaceChildren(h("option", { value: "" }, t("ui.legacySources", "选择保留的旧开发目录")));
      for (const record of old.filter(record => record.dir))
        legacySelect.append(h("option", { value: record.dir }, `${record.pluginId} · ${record.dir}`));
      legacySelect.hidden = old.length === 0;
      if (old.length) devStatus.textContent = t("msg.legacySources", `保留了 ${old.length} 个旧开发目录。选定设备后，用原目录重新启动即可迁移。`, { count: old.length });
      else if (!sourceResources.length) devStatus.textContent = t("msg.connectSource", "先在终端侧栏连接设备并打开目录。");
    } catch (error) { devStatus.textContent = error.message; }
    finally { reloadSources.disabled = false; }
  };
  reloadSources.onclick = refreshSources;
  legacySelect.onchange = () => { if (legacySelect.value) devPathInput.value = legacySelect.value; };
  sourceSelect.onchange = () => {
    const resource = sourceResources.find(item => `adc:${item.id}` === sourceSelect.value);
    if (resource && !devPathInput.value) devPathInput.value = resource.rootPath;
  };
  void refreshSources();
  devStopBtn.disabled = false;

  devStartBtn.onclick = async () => {
    const p = devPathInput.value.trim();
    if (!p) {
      showMessage(t("msg.enterDevPath", "请输入本地插件目录绝对路径。"), "error");
      return;
    }
    devStartBtn.disabled = true;
    try {
      const result = await development().start(p, sourceSelect.value);
      devStatus.textContent = t("msg.devStartedStatus", `开发模式已启动：${result.source.pluginId}`, { id: result.source.pluginId, plugin: result.source.name });
      doRefresh();
      showMessage(t("msg.devStarted", "开发模式已启动。"));
    } catch (e) {
      devStatus.textContent = t("msg.devStartFailedShort", "启动开发模式失败");
      showMessage(t("msg.startDevFailed", "启动开发模式失败：{message}", { message: e?.message || e }), "error");
    } finally { devStartBtn.disabled = false; }
  };

  devStopBtn.onclick = async () => {
    devStopBtn.disabled = true;
    try {
      await development().stop();
      doRefresh();
      devStatus.textContent = t("msg.devStoppedShort", "开发会话已停止。");
      showMessage(t("msg.devStopped", "开发模式已停止。"));
    } catch (e) {
      showMessage(t("msg.stopDevFailed", "停止开发模式失败：{message}", { message: e?.message || e }), "error");
    } finally { devStopBtn.disabled = false; }
  };

  searchInput.addEventListener("input", () => {
    try {
      renderList();
    } catch {}
  });

  function refreshI18n() {
    searchInput.placeholder = t("ui.search", "Search plugins");
    searchInput.setAttribute("aria-label", searchInput.placeholder);
    renderFilterMenu();
    toolsSummaryLabel.textContent = t("ui.advancedTools", "高级工具");
    serviceTitle.textContent = t("ui.installPlugins", "安装插件");
    serviceDesc.textContent = t("ui.installDesc", "从账号目录添加插件，或导入已有 ZIP 包。");
    dropZone.textContent = t("ui.dropZip", "拖拽 ZIP 插件包到此处进行安装");
    queryInput.placeholder = t("ui.searchQuery", "Search query");
    searchBtn.title = t("ui.search", "Search");
    searchBtn.setAttribute("aria-label", searchBtn.title);
    listBtn.title = t("ui.listAll", "List All");
    listBtn.setAttribute("aria-label", listBtn.title);
    devTitle.textContent = t("ui.devMode", "开发模式");
    devDesc.textContent = t("ui.devDesc", "把本地插件目录映射成可热更新的开发会话，适合调试插件。");
    devStartBtn.textContent = t("ui.startDev", "Start Dev");
    devStopBtn.textContent = t("ui.stopDev", "Stop Dev");
    doRefresh();
  }

  container.appendChild(root);
  doRefresh();

  const disposers = [];
  const sidebarVisibilityDisposable = window.zion?.state?.onDidChange?.("ui.sideBar.visible", (visible) => {
    if (visible === false) closeFilterMenu();
  });
  if (sidebarVisibilityDisposable) disposers.push(() => sidebarVisibilityDisposable.dispose?.());
  const i18nDisp = window.zion?.events?.on?.("i18n/changed", refreshI18n);
  if (i18nDisp) disposers.push(() => i18nDisp.dispose?.());
  if (pluginManager && typeof pluginManager.on === "function" && typeof pluginManager.off === "function") {
    const events = [
      "installed",
      "uninstalled",
      "enabled",
      "disabled",
      "activated",
      "deactivated",
      "updated",
      "hotReloaded",
      "error"
    ];
    const handler = () => {
      try {
        doRefresh();
      } catch {}
    };
    for (const ev of events) {
      try {
        pluginManager.on(ev, handler);
        disposers.push(() => {
          try {
            pluginManager.off(ev, handler);
          } catch {}
        });
      } catch {}
    }
  }
  const runtimeConnectionDisposable = window.zion?.state?.onDidChange?.(
    "runtime.connection",
    () => {
      try {
        doRefresh();
        if (selectedPluginId) refreshOpenDetails(selectedPluginId);
      } catch {}
    }
  );
  if (runtimeConnectionDisposable) {
    disposers.push(() => runtimeConnectionDisposable.dispose?.());
  }
  for (const key of ["plugins.development", "plugins.developmentEntries", "plugins.accountEntries"]) {
    const subscription = window.zion?.state?.onDidChange?.(key, () => doRefresh());
    if (subscription) disposers.push(() => subscription.dispose?.());
  }

  return {
    dispose: () => {
      closeFilterMenu();
      try {
        for (const d of disposers.splice(0)) {
          try {
            d();
          } catch {}
        }
      } catch {}
      try {
        root.remove();
      } catch {}
    }
  };
}

export async function activate(ctx) {
  ctx.subscriptions.push(window.zion.commands.registerCommand("zion.marketplace.show", openMarketplace));
  if (new URLSearchParams(window.location.search).has("marketplace")) {
    window.location.assign("https://marketplace.zioon.tech/");
  }
  try {
    const disp = window.zion.i18n?.registerNamespace?.(I18N_NS, I18N_MESSAGES);
    if (disp) ctx.subscriptions.push(disp);
  } catch {}

  try {
    const dispCmd = window.zion.commands.registerCommand("zion.plugins.show", () => {
      try {
        window.zion.activityBar.activateItem("plugins.activity");
      } catch {}
    });
    ctx.subscriptions.push(dispCmd);
  } catch {}

  try {
    const dispItem = window.zion.activityBar.registerItem({
      id: "plugins.activity",
      pluginId: "dev.plugins",
      icon: "$(extensions)",
      tooltip: "Plugins",
      tooltipKey: "dev.plugins.ui.plugins",
      sideBarViewId: "plugins.manager",
      order: 20
    });
    const dispView = window.zion.sideBar.registerView({
      id: "plugins.manager",
      pluginId: "dev.plugins",
      title: "Plugins",
      titleKey: "dev.plugins.ui.plugins",
      icon: "$(extensions)",
      order: 20,
      location: "sidebar",
      headerActions: [
        {
          id: "plugins.marketplace",
          title: "Marketplace",
          titleKey: "dev.plugins.ui.marketplace",
          ariaLabel: "Marketplace",
          ariaLabelKey: "dev.plugins.ui.marketplace",
          icon: "storefront",
          text: "Marketplace",
          textKey: "dev.plugins.ui.marketplace",
          onClick: openMarketplace
        },
        {
          id: "plugins.reload",
          title: "Reload plugins",
          titleKey: "dev.plugins.ui.reload",
          ariaLabel: "Reload plugins",
          ariaLabelKey: "dev.plugins.ui.reload",
          icon: "$(loading)",
          onClick: () => {
            try {
              window.zion.commands.executeCommand("zion.reloadPlugins");
            } catch {}
          }
        }
      ],
      component: {
        render: (container) => mountPluginsSidebarViewInto(container)
      }
    });
    ctx.subscriptions.push(dispItem, dispView);
  } catch {}
}
