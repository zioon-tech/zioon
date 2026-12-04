import { workbenchStorage as localStorage } from "../../src/runtime/workbench-space.ts";
import "./styles.css";
import { createElement } from "react";
import { installToolCallCards } from "./tool-calls.js";
import { filterToolsForRuntime, installToolSwitcher } from "./tool-switcher.js";
import { registerChangesPanel } from "./changes-panel.js";
import { registerFilesPanel } from "./files-panel.js";
import { registerContextPanel } from "./context-panel.js";
import { getCurrentSessionChangeState, getSessionChangeState } from "./session-change-state.js";
import { ToolsSettingsPage, buildToolRows } from "./ToolsSettingsPage.jsx";
import { createHttpRuntimeClient } from "../../src/runtime/http-runtime-client.ts";
import {
  readWorkbenchRuntimeConfig
} from "../../src/runtime/workbench-runtime-config.ts";
import { currentAccountSession } from "../../packages/account-ui/src/client";

const I18N_NS = "dev.tools";
const DEFAULT_RUNTIME_INTERACTION_PROFILE_ID = "interactive.default";
const RUNTIME_WORKSPACE_WRITE_TOOLS = new Set([
  "write",
  "edit",
  "memoryManage",
  "agentsManage",
  "identityManage",
  "projectAutomationManage",
  "sessionCreate",
  "sessionUpdate",
  "sessionDelete"
]);
const RUNTIME_TRUSTED_AUTOMATION_TOOLS = new Set([
  "Bash",
  "sandboxBash",
  "sandboxWrite",
  "sendMail",
  "todoWrite",
  "mcpCall",
  "extensionsCall",
  "schedulerManage",
  "modelsManage",
  "toolsManage",
  "pluginsManage",
  "terminalManage",
  "mailManage"
]);
const I18N_MESSAGES = {
  "zh-CN": {
    "category.tools": "工具",
    "cmd.parseFromContent": "从内容解析工具",
    "settings.title": "工具",
    "settings.description": "启用工具与工具入口",
    "settings.section": "工具",
    "settings.manager": "工具",
    "cmd.openChanges": "打开变更面板",
    "cmd.openFiles": "打开文件面板",
    "cmd.openContext": "打开上下文面板",
    "cmd.openFilesPicker": "文件：打开...",
    "cmd.openFilesPicker.description": "选择本地文件夹或打开某个终端会话的当前目录",
    "status.tools": "工具：{count}",
    "status.toolsRuntime": "工具：{runtime}/{count}",
    "status.tooltip": "管理已启用工具",
    "status.tooltipRuntime": "Runtime 当前可执行 {runtime}/{count} 个已启用工具",
    "switcher.title": "选择工具",
    "switcher.search": "搜索工具...",
    "switcher.footer": "Enter：切换 • Esc：关闭 • ↑↓：导航",
    "switcher.parameters": "参数",
    "switcher.noDescription": "无描述",
    "switcher.none": "（无）",
    "switcher.noTools": "未找到工具",
    "switcher.preview": "预览",
    "switcher.previewTitle": "预览工具详情",
    "call.title": "调用 {name}",
    "call.status": "工具调用状态：{label}",
    "call.revert": "回退",
    "call.accept": "接受",
    "call.revertEdit": "回退编辑操作",
    "call.acceptEdit": "接受编辑操作",
    "call.revertWrite": "回退写入操作",
    "call.acceptWrite": "接受写入操作",
    "call.remove": "移除该工具记录",
    "call.inlineTitle": "调用 {name}（点击展开/收起）",
    "call.inlineTitleWithSummary": "调用 {name}：{summary}（点击展开/收起）",
    "call.inlineAria": "调用 {name}（点击展开或收起工具调用卡片）",
    "call.toggle": "展开/收起工具调用卡片",
    "call.openInContext": "在 Context 中打开",
    "call.patchTruncated": "patch 过长，已截断显示前 {count} 行",
    "files.title": "文件",
    "files.stats": "{dirs} 个文件夹 · {files} 个文件",
    "files.source": "来源",
    "files.sourceLocal": "本机文件",
    "files.sourceDevice": "设备",
    "files.sort": "排序",
    "files.sortLabel": "排序：{sort}",
    "files.sortName": "名称",
    "files.sortModified": "修改时间",
    "files.sortSize": "大小",
    "files.refresh": "刷新",
    "files.addFolder": "添加文件夹",
    "files.openManager": "打开管理器",
    "files.more": "更多操作",
    "files.moreActions": "更多操作",
    "files.open": "打开预览",
    "files.openInFolder": "在文件夹中打开",
    "files.preview": "预览",
    "files.download": "下载",
    "files.downloadFailed": "下载文件失败",
    "files.refreshFolder": "刷新文件夹",
    "files.copyPath": "复制路径",
    "files.copied": "路径已复制",
    "files.kind": "类型",
    "files.kindFile": "文件",
    "files.kindFolder": "文件夹",
    "files.size": "大小",
    "files.modified": "修改时间",
    "files.emptyTitle": "还没有添加文件夹",
    "files.emptyDescription": "从文件系统访问管理器添加文件夹或文件后，可以在这里浏览。",
    "files.noTerminalTitle": "没有终端会话",
    "files.noTerminalDescription": "创建或选择本地/SSH 终端会话后，可以通过它浏览文件。",
    "files.openTerminalManager": "打开终端管理器",
    "files.terminalJsonFailed": "终端命令没有返回 JSON",
    "files.terminalCommandFailed": "终端命令执行失败",
    "files.emptyFolder": "空文件夹",
    "files.loading": "正在加载文件...",
    "files.errorTitle": "无法加载文件",
    "files.retry": "重试",
    "files.permissionDenied": "没有访问权限",
    "files.binaryUnsupported": "暂不支持二进制预览",
    "files.tooLarge": "文件太大，暂不预览",
      "files.previewTruncated": "文件较大，仅以只读方式展示前 {size} KB。",
    "files.openFailed": "打开文件失败",
    "files.openSubmenu": "打开文件",
    "files.openSubmenuPlaceholder": "搜索本地文件夹或终端会话...",
    "files.openSubmenuEmpty": "没有找到匹配的入口",
    "context.title": "上下文",
    "context.resizeExplorer": "调整上下文浏览区宽度",
    "context.close": "关闭",
    "context.files": "文件",
    "context.webPages": "网页",
    "context.tasks": "任务",
    "context.comments": "评论",
    "context.agents": "Agents",
      "context.biographyEvents": "经历事件",
    "context.tags": "标签",
    "context.ignoredTags": "已忽略",
    "context.ignoreTag": "在当前会话中忽略",
    "context.restoreTag": "恢复标签提取",
    "context.tagIgnored": "已在当前会话中忽略 #{tag}",
    "context.tagRestored": "已恢复 #{tag}",
    "context.tagActionFailed": "无法更新标签提取",
    "context.ignoredTagSubtree": "已忽略标签子树 #{tag}",
    "context.ignoredTagExact": "已忽略标签 #{tag}",
    "context.links": "引用",
    "context.headings": "标题",
    "context.anchors": "锚点",
    "context.modelUsage": "模型消耗",
    "context.basics": "基础信息",
    "context.noSession": "暂无打开的会话",
    "context.session": "会话",
    "context.terminalContext": "终端上下文",
    "context.terminalInjected": "会注入聊天",
    "context.terminalNotInjected": "未注入聊天",
    "context.terminalSessions": "终端会话",
    "context.terminalActive": "active {id}",
    "context.count": "{count} 个",
    "context.toolArtifacts": "工具产物",
    "context.itemCount": "{count} 条",
    "context.emptyFiles": "当前会话里还没有识别到文件路径。",
    "context.emptyWeb": "当前会话里还没有识别到网页链接。",
    "context.emptyTasks": "当前会话还没有 todo。",
    "context.emptyComments": "当前会话还没有评论。",
    "context.emptyAgents": "当前会话还没有 Agent Task。",
      "context.emptyBiography": "当前会话还没有蒸馏出的经历事件。",
    "context.emptyTags": "当前会话还没有标签。",
    "context.emptyLinks": "当前会话还没有 wiki 引用。",
    "context.emptyHeadings": "当前会话还没有 Markdown 标题。",
    "context.emptyAnchors": "当前会话还没有块锚点。",
    "context.emptyUsage": "当前会话还没有可统计的模型消耗。",
    "context.emptyBasics": "暂无基础上下文信息。",
    "context.copyUsage": "复制消耗信息",
    "context.openInFiles": "在文件面板里定位并打开",
    "context.addFolderToFiles": "添加到文件面板",
    "context.addedFolderToFiles": "已添加到文件面板",
    "context.openInFolder": "在文件夹中打开",
    "context.copyPath": "复制路径",
    "context.openUrl": "打开网页",
    "context.copyUrl": "复制链接",
    "context.copyInfo": "复制信息",
    "context.copyComment": "复制评论信息",
    "context.copyAgentTask": "复制 Agent Task 信息",
      "context.copyBiography": "复制经历事件",
    "context.copyTask": "复制任务信息",
    "context.copyTodo": "复制 todo",
    "context.openingFiles": "正在打开文件面板并定位文件...",
    "context.copied": "已复制到剪贴板",
    "context.run.streaming": "回答中",
    "context.run.ready": "可继续对话",
    "context.run.error": "出错",
    "context.run.aborted": "已停止",
      "context.biographyProjects": "{count} 个项目",
      "context.biographyKind.decision": "决策",
      "context.biographyKind.milestone": "里程碑",
      "context.biographyKind.outcome": "结果",
      "context.biographyKind.lesson": "经验",
    "context.run.idle": "未运行",
    "context.usage.files": "{count} files",
    "context.usage.modelCalls": "{count} model calls",
    "context.usage.input": "input {count}",
    "context.usage.output": "output {count}",
    "context.usage.cacheRead": "cache read {count}",
    "context.usage.cacheWrite": "cache write {count}",
    "context.tasks.todoLists": "{count} todo lists",
    "context.tasks.done": "完成 {done}/{total}",
    "context.tasks.doing": "进行中 {count}",
    "context.tasks.active": "当前",
    "context.tasks.activeWithName": "当前 {name}",
    "context.tasks.list": "Todo 列表 {index}",
    "context.tasks.emptyTodo": "（空 todo）",
    "changes.title": "变更",
    "changes.empty": "当前会话还没有文件修改。当 edit、write 或 apply_patch 工具产生文件产物时，会在这里展示 diff。",
    "changes.files": "{count} files",
    "changes.wrap": "换行",
    "changes.wrapLongLines": "自动换行长行",
    "changes.scrollLongLines": "横向滚动长行",
    "changes.expand": "展开",
    "changes.collapse": "折叠",
    "changes.expandAll": "展开全部文件",
    "changes.collapseAll": "折叠全部文件",
    "changes.refresh": "刷新",
    "changes.new": "新增",
    "changes.deleted": "删除",
    "changes.fileActions": "文件操作",
    "changes.copyPath": "复制路径",
    "changes.copyDiff": "复制 Diff",
    "changes.accept": "接受",
    "changes.revert": "回退",
    "changes.pathCopied": "路径已复制",
    "changes.diffCopied": "diff 已复制",
    "changes.copied": "已复制",
    "changes.copyFailed": "复制失败"
  },
  "en-US": {
    "category.tools": "Tools",
    "cmd.parseFromContent": "Parse Tools From Content",
    "settings.title": "Tools",
    "settings.description": "Enable tools and tool entry points",
    "settings.section": "Tools",
    "settings.manager": "Tools",
    "cmd.openChanges": "Open Changes",
    "cmd.openFiles": "Open Files",
    "cmd.openContext": "Open Context",
    "cmd.openFilesPicker": "Files: Open...",
    "cmd.openFilesPicker.description": "Choose a local folder or open the current directory of a terminal session",
    "status.tools": "Tools: {count}",
    "status.toolsRuntime": "Tools: {runtime}/{count}",
    "status.tooltip": "Manage enabled tools",
    "status.tooltipRuntime": "Runtime can execute {runtime}/{count} enabled tools",
    "switcher.title": "Select Tools",
    "switcher.search": "Search tools...",
    "switcher.footer": "Enter: toggle • Esc: close • ↑↓: navigate",
    "switcher.parameters": "Parameters",
    "switcher.noDescription": "No description",
    "switcher.none": "(none)",
    "switcher.noTools": "No tools found",
    "switcher.preview": "Preview",
    "switcher.previewTitle": "Preview tool details",
    "call.title": "Call {name}",
    "call.status": "Tool call status: {label}",
    "call.revert": "Revert",
    "call.accept": "Accept",
    "call.revertEdit": "Revert edit operation",
    "call.acceptEdit": "Accept edit operation",
    "call.revertWrite": "Revert write operation",
    "call.acceptWrite": "Accept write operation",
    "call.remove": "Remove this tool record",
    "call.inlineTitle": "Call {name} (click to expand/collapse)",
    "call.inlineTitleWithSummary": "Call {name}: {summary} (click to expand/collapse)",
    "call.inlineAria": "Call {name} (click to expand or collapse tool call card)",
    "call.toggle": "Expand/collapse tool call card",
    "call.openInContext": "Open in Context",
    "call.patchTruncated": "Patch is too long; showing the first {count} lines",
    "files.title": "Files",
    "files.stats": "{dirs} folders · {files} files",
    "files.source": "Source",
    "files.sourceLocal": "Files on this computer",
    "files.sourceDevice": "Device",
    "files.sort": "Sort",
    "files.sortLabel": "Sort: {sort}",
    "files.sortName": "Name",
    "files.sortModified": "Modified",
    "files.sortSize": "Size",
    "files.refresh": "Refresh",
    "files.addFolder": "Add Folder",
    "files.openManager": "Open Manager",
    "files.more": "More actions",
    "files.moreActions": "More actions",
    "files.open": "Open Preview",
    "files.openInFolder": "Open in Folder",
    "files.preview": "Preview",
    "files.download": "Download",
    "files.downloadFailed": "Failed to download file",
    "files.refreshFolder": "Refresh Folder",
    "files.copyPath": "Copy Path",
    "files.copied": "Path copied",
    "files.kind": "Kind",
    "files.kindFile": "File",
    "files.kindFolder": "Folder",
    "files.size": "Size",
    "files.modified": "Modified",
    "files.emptyTitle": "No folders added",
    "files.emptyDescription": "Add a folder or file from File System Access Manager to browse it here.",
    "files.noTerminalTitle": "No terminal session",
    "files.noTerminalDescription": "Create or select a local/SSH terminal session to browse files through it.",
    "files.openTerminalManager": "Open Terminal Manager",
    "files.terminalJsonFailed": "Terminal command did not return JSON",
    "files.terminalCommandFailed": "Terminal command failed",
    "files.emptyFolder": "Empty folder",
    "files.loading": "Loading files...",
    "files.errorTitle": "Unable to load files",
    "files.retry": "Retry",
    "files.permissionDenied": "Permission denied",
    "files.binaryUnsupported": "Binary preview is not supported yet",
    "files.tooLarge": "File is too large to preview",
      "files.previewTruncated": "Large file: showing the first {size} KB as read-only.",
    "files.openFailed": "Failed to open file",
    "files.openSubmenu": "Open Files",
    "files.openSubmenuPlaceholder": "Search local folders or terminal sessions...",
    "files.openSubmenuEmpty": "No matching entries",
    "context.title": "Context",
    "context.resizeExplorer": "Resize Context Explorer",
    "context.close": "Close",
    "context.files": "Files",
    "context.webPages": "Web Pages",
    "context.tasks": "Tasks",
    "context.comments": "Comments",
    "context.agents": "Agents",
      "context.biographyEvents": "Biography Events",
    "context.tags": "Tags",
    "context.ignoredTags": "Ignored",
    "context.ignoreTag": "Ignore in this session",
    "context.restoreTag": "Restore tag extraction",
    "context.tagIgnored": "Ignored #{tag} in this session",
    "context.tagRestored": "Restored #{tag}",
    "context.tagActionFailed": "Could not update tag extraction",
    "context.ignoredTagSubtree": "Ignored tag subtree #{tag}",
    "context.ignoredTagExact": "Ignored tag #{tag}",
    "context.links": "Links",
    "context.headings": "Headings",
    "context.anchors": "Anchors",
    "context.modelUsage": "Model Usage",
    "context.basics": "Basics",
    "context.noSession": "No open session",
    "context.session": "Session",
    "context.terminalContext": "Terminal Context",
    "context.terminalInjected": "Injected into chat",
    "context.terminalNotInjected": "Not injected into chat",
    "context.terminalSessions": "Terminal Sessions",
    "context.terminalActive": "active {id}",
    "context.count": "{count}",
    "context.toolArtifacts": "Tool Artifacts",
    "context.itemCount": "{count}",
    "context.emptyFiles": "No file paths detected in the current session.",
    "context.emptyWeb": "No web links detected in the current session.",
    "context.emptyTasks": "No todos in the current session.",
    "context.emptyComments": "No comments in the current session.",
    "context.emptyAgents": "No agent tasks in the current session.",
      "context.emptyBiography": "No biography events in the current session.",
    "context.emptyTags": "No tags in the current session.",
    "context.emptyLinks": "No wiki links in the current session.",
    "context.emptyHeadings": "No Markdown headings in the current session.",
    "context.emptyAnchors": "No block anchors in the current session.",
    "context.emptyUsage": "No model usage available for the current session.",
    "context.emptyBasics": "No basic context information.",
    "context.copyUsage": "Copy usage info",
    "context.openInFiles": "Reveal and open in Files",
    "context.addFolderToFiles": "Add to Files Panel",
    "context.addedFolderToFiles": "Added folder to Files panel",
    "context.openInFolder": "Open in Folder",
    "context.copyPath": "Copy path",
    "context.openUrl": "Open webpage",
    "context.copyUrl": "Copy link",
    "context.copyInfo": "Copy info",
    "context.copyComment": "Copy comment info",
    "context.copyAgentTask": "Copy agent task info",
      "context.copyBiography": "Copy biography event",
    "context.copyTask": "Copy task info",
    "context.copyTodo": "Copy todo",
    "context.openingFiles": "Opening Files and locating file...",
    "context.copied": "Copied to clipboard",
    "context.run.streaming": "Answering",
    "context.run.ready": "Ready to continue",
    "context.run.error": "Error",
    "context.run.aborted": "Stopped",
      "context.biographyProjects": "{count} projects",
      "context.biographyKind.decision": "decision",
      "context.biographyKind.milestone": "milestone",
      "context.biographyKind.outcome": "outcome",
      "context.biographyKind.lesson": "lesson",
    "context.run.idle": "Not running",
    "context.usage.files": "{count} files",
    "context.usage.modelCalls": "{count} model calls",
    "context.usage.input": "input {count}",
    "context.usage.output": "output {count}",
    "context.usage.cacheRead": "cache read {count}",
    "context.usage.cacheWrite": "cache write {count}",
    "context.tasks.todoLists": "{count} todo lists",
    "context.tasks.done": "{done}/{total} done",
    "context.tasks.doing": "{count} doing",
    "context.tasks.active": "active {name}",
    "context.tasks.activeWithName": "active {name}",
    "context.tasks.list": "Todo List {index}",
    "context.tasks.emptyTodo": "(empty todo)",
    "changes.title": "Changes",
    "changes.empty": "No file changes in the current session yet. Diffs from edit, write, or apply_patch tools will appear here.",
    "changes.files": "{count} files",
    "changes.wrap": "Wrap",
    "changes.wrapLongLines": "Wrap long lines",
    "changes.scrollLongLines": "Scroll long lines",
    "changes.expand": "Expand",
    "changes.collapse": "Collapse",
    "changes.expandAll": "Expand all files",
    "changes.collapseAll": "Collapse all files",
    "changes.refresh": "Refresh",
    "changes.new": "New",
    "changes.deleted": "Deleted",
    "changes.fileActions": "File actions",
    "changes.copyPath": "Copy Path",
    "changes.copyDiff": "Copy Diff",
    "changes.accept": "Accept",
    "changes.revert": "Revert",
    "changes.pathCopied": "Path copied",
    "changes.diffCopied": "Diff copied",
    "changes.copied": "Copied",
    "changes.copyFailed": "Copy failed"
  }
};

const TERMINAL_SESSION_ID_PARAM_DESCRIPTION = "Required exact terminal session_id from terminal_inventory workspace preferred_session_id or terminalManage list sessions[].session_id. Do not use machine_id, workspace_id, local, or ssh.";

function t(key, fallback, values) {
  try {
    const translated = window.zion?.i18n?.t?.(`${I18N_NS}.${key}`, values);
    if (translated && translated !== `${I18N_NS}.${key}`) return translated;
  } catch {}
  return fallback;
}

function getSessionAnnotations(sessionId) {
  try {
    return window.zion?.commands?.executeCommand?.("zion.chatCards.getSessionAnnotations", sessionId) || {};
  } catch {
    return {};
  }
}

function updateSessionAnnotations(sessionId, updater) {
  try {
    return window.zion?.commands?.executeCommand?.("zion.chatCards.updateSessionAnnotations", { sessionId, updater }) || {};
  } catch {
    return {};
  }
}

function uniqueStrings(values) {
  return Array.from(new Set(
    (Array.isArray(values) ? values : [])
      .map(String)
      .map((value) => value.trim())
      .filter(Boolean)
  ));
}

function toolName(tool) {
  return String(tool?.function?.name || tool?.name || "").trim();
}

function workbenchToolNames(state = window.zion?.state) {
  return uniqueStrings((state?.get?.("chat.tools") || []).map(toolName));
}

function runtimeToolModelInjectable(tool) {
  return tool?.modelInjectable !== false
    && tool?.["x-zionToolModelInjectable"] !== false;
}

function runtimeInjectableToolNames(capabilityTools) {
  return uniqueStrings(
    (Array.isArray(capabilityTools) ? capabilityTools : [])
      .filter(runtimeToolModelInjectable)
      .map(toolName)
  );
}

function runtimeModelToolNamesFromState(state = window.zion?.state) {
  const injectableValue = state?.get?.("runtime.injectableToolNames");
  if (Array.isArray(injectableValue)) return uniqueStrings(injectableValue);
  return uniqueStrings(state?.get?.("runtime.supportedToolNames"));
}

function runtimeCapabilityToWorkbenchTool(tool) {
  const name = toolName(tool);
  if (!name) return null;
  return {
    type: "function",
    function: {
      name,
      description: String(tool?.description || ""),
      parameters: tool?.inputSchema && typeof tool.inputSchema === "object"
        ? tool.inputSchema
        : { type: "object", additionalProperties: true }
    },
    "x-zionRuntimeOnly": true,
    "x-zionToolModelInjectable": runtimeToolModelInjectable(tool),
    ...(tool?.unavailableReason
      ? { "x-zionToolUnavailableReason": String(tool.unavailableReason) }
      : {}),
    "x-zionToolHostKinds": Array.isArray(tool?.hostKinds)
      ? tool.hostKinds.map(String)
      : [],
    ...(tool?.owner && typeof tool.owner === "object"
      ? { "x-zionToolOwner": tool.owner }
      : {}),
    ...(tool?.availability && typeof tool.availability === "object"
      ? { "x-zionToolAvailability": tool.availability }
      : {}),
    ...(tool?.policy && typeof tool.policy === "object"
      ? { "x-zionToolPolicy": tool.policy }
      : {})
  };
}

export function mergeRuntimeCapabilityToolsIntoWorkbenchTools({
  state = window.zion?.state,
  capabilityTools = []
} = {}) {
  const existing = Array.isArray(state?.get?.("chat.tools"))
    ? state.get("chat.tools")
    : [];
  const names = new Set(existing.map(toolName).filter(Boolean));
  const additions = [];
  for (const tool of Array.isArray(capabilityTools) ? capabilityTools : []) {
    const name = toolName(tool);
    if (!name || names.has(name)) continue;
    const converted = runtimeCapabilityToWorkbenchTool(tool);
    if (!converted) continue;
    additions.push(converted);
    names.add(name);
  }
  if (!additions.length) return existing;
  const next = [...existing, ...additions];
  state?.set?.("chat.tools", next);
  return next;
}

function readRuntimeInteractionProfileId({
  state = window.zion?.state,
  storage = localStorage
} = {}) {
  const fromState = String(state?.get?.("runtime.interactionProfileId") || "").trim();
  if (fromState) return fromState;
  try {
    const stored = String(storage?.getItem?.("zion.runtime.interactionProfileId") || "").trim();
    if (stored) return stored;
  } catch {}
  return DEFAULT_RUNTIME_INTERACTION_PROFILE_ID;
}

export function createRuntimeToolPolicyPatch(enabledNames) {
  const allowedTools = uniqueStrings(enabledNames);
  const trustedAutomation = allowedTools.some((name) =>
    RUNTIME_TRUSTED_AUTOMATION_TOOLS.has(name)
  );
  const workspaceWrite = allowedTools.some((name) =>
    RUNTIME_WORKSPACE_WRITE_TOOLS.has(name)
  );
  return {
    preset: trustedAutomation
      ? "trusted-automation"
      : workspaceWrite
        ? "workspace-write"
        : "read-only",
    allowedTools,
    allowedRecipients: allowedTools.includes("sendMail") ? ["*"] : [],
    maxMailPerRun: allowedTools.includes("sendMail") ? 10 : 0
  };
}

export async function syncEnabledToolsFromRuntimeProfile({
  state = window.zion?.state,
  storage = localStorage,
  fetchImpl = globalThis.fetch,
  isCurrentScope = () => true,
  shouldApplyEnabledTools = () => true,
  applyEnabledTools = (enabledTools) => {
    state?.set?.("chat.enabledTools", enabledTools);
  }
} = {}) {
  const config = readWorkbenchRuntimeConfig({ state, storage });
  if (config.mode === "browser") {
    state?.set?.("runtime.toolSync", {
      status: "skipped",
      reason: "browser-mode",
      syncedAt: Date.now()
    });
    return { applied: false, reason: "browser-mode" };
  }
  const profileId = readRuntimeInteractionProfileId({ state, storage });
  const client = createHttpRuntimeClient({
    baseUrl: config.baseUrl,
    fetchImpl
  });

  try {
    const [capabilityTools, profile] = await Promise.all([
      client.getCapabilityTools(),
      client.getInteractionProfile(profileId)
    ]);
    if (!isCurrentScope()) return { applied: false, reason: "scope-changed" };
    mergeRuntimeCapabilityToolsIntoWorkbenchTools({ state, capabilityTools });
    const supportedNames = uniqueStrings(capabilityTools.map(toolName));
    const injectableNames = runtimeInjectableToolNames(capabilityTools);
    const supported = new Set(injectableNames);
    const localNames = workbenchToolNames(state);
    const localSet = new Set(localNames);
    const runtimeEnabled = uniqueStrings(profile?.policy?.allowedTools)
      .filter((name) => supported.has(name) && localSet.has(name));
    const nextEnabled = runtimeEnabled;

    state?.set?.("runtime.capabilityTools", capabilityTools);
    state?.set?.("runtime.supportedToolNames", supportedNames);
    state?.set?.("runtime.injectableToolNames", injectableNames);
    if (!shouldApplyEnabledTools()) {
      state?.set?.("runtime.toolSync", {
        status: "stale",
        profileId: profile?.id || profileId,
        reason: "local-selection-changed",
        syncedAt: Date.now()
      });
      return {
        applied: false,
        reason: "local-selection-changed",
        profile,
        capabilityTools
      };
    }
    state?.set?.("runtime.enabledToolNames", runtimeEnabled);
    state?.set?.("runtime.interactionProfile", profile);
    state?.set?.("runtime.interactionProfileId", profile?.id || profileId);
    if (localNames.length) {
      applyEnabledTools(nextEnabled);
      state?.set?.("chat.toolsKnownNames", localNames);
    }
    state?.set?.("runtime.toolSync", {
      status: "synced",
      profileId: profile?.id || profileId,
      supportedToolCount: supportedNames.length,
      injectableToolCount: injectableNames.length,
      enabledToolCount: runtimeEnabled.length,
      syncedAt: Date.now()
    });
    return {
      applied: true,
      profile,
      capabilityTools,
      enabledTools: nextEnabled,
      runtimeEnabledTools: runtimeEnabled,
      runtimeInjectableTools: injectableNames
    };
  } catch (error) {
    if (!isCurrentScope()) return { applied: false, reason: "scope-changed" };
    state?.set?.("runtime.toolSync", {
      status: "error",
      profileId,
      error: error?.message || String(error),
      syncedAt: Date.now()
    });
    return {
      applied: false,
      reason: error?.message || String(error)
    };
  }
}

export async function persistEnabledToolsToRuntimeProfile({
  enabledTools,
  state = window.zion?.state,
  storage = localStorage,
  fetchImpl = globalThis.fetch
} = {}) {
  const config = readWorkbenchRuntimeConfig({ state, storage });
  if (config.mode === "browser") {
    return { persisted: false, reason: "browser-mode" };
  }
  const supportedNames = runtimeModelToolNamesFromState(state);
  if (!supportedNames.length) {
    return { persisted: false, reason: "no-runtime-catalog" };
  }
  const supported = new Set(supportedNames);
  const runtimeEnabled = uniqueStrings(enabledTools)
    .filter((name) => supported.has(name));
  const profileId = readRuntimeInteractionProfileId({ state, storage });
  const client = createHttpRuntimeClient({
    baseUrl: config.baseUrl,
    fetchImpl
  });

  try {
    const profile = await client.patchInteractionProfile(profileId, {
      policy: createRuntimeToolPolicyPatch(runtimeEnabled),
      metadata: {
        toolSelectionUserManaged: true
      }
    });
    state?.set?.("runtime.interactionProfile", profile);
    state?.set?.("runtime.interactionProfileId", profile?.id || profileId);
    state?.set?.("runtime.enabledToolNames", uniqueStrings(profile?.policy?.allowedTools)
      .filter((name) => supported.has(name)));
    state?.set?.("runtime.toolSync", {
      status: "persisted",
      profileId: profile?.id || profileId,
      enabledToolCount: runtimeEnabled.length,
      syncedAt: Date.now()
    });
    return { persisted: true, profile };
  } catch (error) {
    state?.set?.("runtime.toolSync", {
      status: "error",
      profileId,
      error: error?.message || String(error),
      syncedAt: Date.now()
    });
    return {
      persisted: false,
      reason: error?.message || String(error)
    };
  }
}

export function createRuntimeToolSync({ readScope, readStatus, refresh, now = Date.now }) {
  let pending = null;
  let pendingScope = null;
  const sync = ({ preferCached = false } = {}) => {
    const scope = readScope();
    const key = JSON.stringify(scope);
    const status = readStatus();
    const same = status?.status === "synced"
      && Object.entries(scope).every(([name, value]) => status[name] === value);
    if (preferCached && same) {
      void sync().catch(() => null);
      return Promise.resolve({ applied: true, cached: true });
    }
    if (pending) {
      return pendingScope === key ? pending : pending.catch(() => null).then(() => sync());
    }
    if (same && now() - status.syncedAt < 15_000) return Promise.resolve({ applied: true, cached: true });
    pendingScope = key;
    pending = Promise.resolve().then(() => refresh(scope, () => JSON.stringify(readScope()) === key))
      .finally(() => { pending = null; pendingScope = null; });
    return pending;
  };
  return sync;
}

export async function activate(ctx) {
  try {
    const disp = window.zion.i18n?.registerNamespace?.(I18N_NS, I18N_MESSAGES);
    if (disp) ctx.subscriptions.push(disp);
  } catch {}

  // 注册默认工具与处理器
  registerDefaultTools();

  let applyingRuntimeToolProfile = false;
  let runtimeToolSelectionVersion = 0;
  let runtimeToolOperationQueue = Promise.resolve();
  const enqueueRuntimeToolOperation = (operation) => {
    const result = runtimeToolOperationQueue
      .catch(() => null)
      .then(operation);
    runtimeToolOperationQueue = result.catch(() => null);
    return result;
  };
  const persistRuntimeToolSelection = (enabledTools) => {
    runtimeToolSelectionVersion += 1;
    window.zion?.state?.set?.("runtime.toolSync", { status: "stale", reason: "local-selection-changed" });
    const selection = uniqueStrings(enabledTools);
    return enqueueRuntimeToolOperation(
      () => persistEnabledToolsToRuntimeProfile({ enabledTools: selection })
    );
  };
  const readToolSyncScope = () => {
    const config = readWorkbenchRuntimeConfig({
      state: window.zion?.state, storage: globalThis.localStorage
    });
    const profileId = readRuntimeInteractionProfileId();
    const identity = currentAccountSession();
    const accountScope = JSON.stringify([identity?.user?.id, identity?.space?.id, identity?.membership?.role]);
    return { baseUrl: config.baseUrl, profileId, accountScope };
  };
  const syncRuntimeToolSelection = createRuntimeToolSync({
    readScope: readToolSyncScope,
    readStatus: () => window.zion?.state?.get?.("runtime.toolSync"),
    refresh: (scope, isCurrentScope) => enqueueRuntimeToolOperation(async () => {
      if (!isCurrentScope()) return { applied: false, reason: "scope-changed" };
      const selectionVersion = runtimeToolSelectionVersion;
      const result = await syncEnabledToolsFromRuntimeProfile({
        isCurrentScope,
        shouldApplyEnabledTools: () =>
          selectionVersion === runtimeToolSelectionVersion,
        applyEnabledTools(enabledTools) {
          applyingRuntimeToolProfile = true;
          try {
            window.zion?.state?.set?.("chat.enabledTools", enabledTools);
          } finally {
            applyingRuntimeToolProfile = false;
          }
        }
      });
      if (result.applied && isCurrentScope()) {
        const current = window.zion?.state?.get?.("runtime.toolSync");
        window.zion?.state?.set?.("runtime.toolSync", { ...current, ...scope });
      }
      return result;
    })
  });

  try {
    registerContextPanel(ctx);
  } catch (e) {
    console.warn("[dev.tools] register context panel failed", e);
  }

  // 右侧 Changes 面板：集中查看当前会话的 edit/write/apply_patch 文件产物
  try {
    registerChangesPanel(ctx);
  } catch (e) {
    console.warn("[dev.tools] register changes panel failed", e);
  }

  try {
    registerFilesPanel(ctx);
  } catch (e) {
    console.warn("[dev.tools] register files panel failed", e);
  }

  // 提供“从文档解析工具定义”的命令
  const dispParse = window.zion.commands.registerCommand("tools.parseFromContent", (content) => {
    const s = typeof content === "string" ? content : "";
    return parseToolsFromDocument(s);
  });
  ctx.subscriptions.push(dispParse);

  // 暴露工具调用查询 API
  // 提供给其他插件（如 tool-preview）查询工具调用信息
  window.zion.tools = {
    /**
     * 获取指定 ID 的工具调用信息
     * @param {string} toolId - 工具调用 ID
     * @returns {object|null} 工具调用对象 { id, name, args, result, expanded, from, to } 或 null
     */
    getToolCall(toolId) {
      if (!toolId) return null;
      const sid = window.zion?.state?.get("sessions.currentId");
      if (!sid) return null;

      const ann = getSessionAnnotations(sid);
      const tools = ann.tools || [];
      return tools.find(t => t.id === toolId) || null;
    },

    /**
     * 获取当前会话的所有工具调用
     * @returns {Array} 工具调用列表
     */
    getAllToolCalls() {
      const sid = window.zion?.state?.get("sessions.currentId");
      if (!sid) return [];

      const ann = getSessionAnnotations(sid);
      return ann.tools || [];
    },

    /**
     * 查找符合条件的工具调用
     * @param {Function} predicate - 过滤函数，接收一个工具调用对象，返回 boolean
     * @returns {Array} 符合条件的工具调用列表
     */
    findToolCalls(predicate) {
      const tools = this.getAllToolCalls();
      return tools.filter(predicate);
    },

    getSessionChangeState(sessionId) {
      return getSessionChangeState(sessionId);
    },

    getCurrentSessionChangeState() {
      return getCurrentSessionChangeState();
    }
  };

  // 注入工具调用卡片（ViewPlugin）
  const dispDec = window.zion.editor.registerDecorator({
    id: "dev.tools.tool-cards",
    apply(editor) {
      editor.addVisualExtension(installToolCallCards());
      return { dispose() {} };
    }
  });
  ctx.subscriptions.push(dispDec);

  // 工具切换器面板（搜索/键盘导航/Enter 切换/Esc 关闭）
  let toolSwitcher = null;
  const dispSwitcher = window.zion.editor.registerDecorator({
    id: "dev.tools.switcher",
    apply(editor) {
      if (String(editor?.panelId || "").startsWith("comments:")) return { dispose() {} };
      toolSwitcher = installToolSwitcher();
      return { dispose() { toolSwitcher?.dispose?.(); toolSwitcher = null; } };
    }
  });
  ctx.subscriptions.push(dispSwitcher);

  // 打开/关闭工具切换器命令
  const dispOpen = window.zion.commands.registerCommand("tools.openSwitcher", async () => {
    applyingRuntimeToolProfile = true;
    try {
      ensureEnabledTools();
    } finally {
      applyingRuntimeToolProfile = false;
    }
    await syncRuntimeToolSelection();
    toolSwitcher?.open?.();
  });
  const dispClose = window.zion.commands.registerCommand("tools.closeSwitcher", () => {
    toolSwitcher?.close?.();
  });
  const dispSyncRuntime = window.zion.commands.registerCommand("tools.syncRuntime", async (options) =>
    await syncRuntimeToolSelection(options)
  );
  ctx.subscriptions.push(dispOpen, dispClose, dispSyncRuntime);

  // 状态栏按钮：Tools
  let toolsBtnDisp = null;
  const updateToolsBtn = () => {
    const all = window.zion.state.get("chat.tools") || [];
    const enabled = window.zion.state.get("chat.enabledTools");
    const enabledNames = Array.isArray(enabled) ? enabled : all.map(t => t?.function?.name).filter(Boolean);
    const n = enabledNames.filter(Boolean).length;
    const runtimeSupported = runtimeModelToolNamesFromState(window.zion.state);
    const runtimeCatalogLoaded = Array.isArray(
      window.zion.state.get("runtime.injectableToolNames")
    ) || Array.isArray(window.zion.state.get("runtime.supportedToolNames"));
    const runtimeMode = String(
      window.zion.state.get("runtime.mode")
      || localStorage.getItem("zion.runtime.mode")
      || "auto"
    ).toLowerCase();
    const showRuntimeCount = runtimeMode !== "browser" && runtimeCatalogLoaded;
    const runtimeSet = new Set(showRuntimeCount ? runtimeSupported : []);
    const runtimeCount = showRuntimeCount
      ? enabledNames.filter((name) => runtimeSet.has(name)).length
      : 0;
    const buttonText = showRuntimeCount
      ? t("status.toolsRuntime", "Tools: {runtime}/{count}", {
          runtime: runtimeCount,
          count: n
        })
      : t("status.tools", "Tools: {count}", { count: n });
    const buttonTooltip = showRuntimeCount
      ? t(
          "status.tooltipRuntime",
          "Runtime can execute {runtime}/{count} enabled tools",
          { runtime: runtimeCount, count: n }
        )
      : t("status.tooltip", "Manage enabled tools");
    toolsBtnDisp?.dispose?.();
    toolsBtnDisp = window.zion.bottomStatusBar?.registerItem?.({
      id: "dev.tools.button",
      text: buttonText,
      tooltip: `${buttonTooltip} (Search / ↑↓ / PgUp/PgDn / Home/End / Enter / Esc)`,
      priority: 70,
      onClick: () => window.zion.commands.executeCommand("tools.openSwitcher")
    }) || window.zion.editorHeaderMenu?.register?.({
      id: "dev.tools.button",
      title: buttonText,
      section: "Chat",
      order: 20,
      onClick: () => window.zion.commands.executeCommand("tools.openSwitcher")
    }) || window.zion.statusBar.registerItem({
      id: "dev.tools.button",
      text: buttonText,
      tooltip: `${buttonTooltip} (Search / ↑↓ / PgUp/PgDn / Home/End / Enter / Esc)`,
      onClick: () => window.zion.commands.executeCommand("tools.openSwitcher")
    });
  };

  // ② 在「扩展全部加载完」后统一初始化启用列表（支持持久化）
  const off = window.zion.events.on('extensions:loaded', () => {
    try {
      const all = window.zion.state.get("chat.tools") || [];
      const names = all.map(t => t?.function?.name).filter(Boolean);

      // 从 localStorage 读取持久化的启用列表与用户是否自定义过
      let persisted = [];
      try { persisted = JSON.parse(localStorage.getItem("zion.enabledTools") || "[]"); } catch {}
      const userCustomizedStored = localStorage.getItem("zion.enabledTools.userCustomized") === "1";

      const filtered = Array.isArray(persisted) ? persisted.filter(n => names.includes(n)) : [];
      let finalEnabled = filtered;

      const userCustomized = userCustomizedStored || filtered.length < names.length;
      try { localStorage.setItem("zion.enabledTools.userCustomized", userCustomized ? "1" : "0"); } catch {}

      if (!Array.isArray(persisted) || persisted.length === 0) {
        // 首次或无持久化：默认全开，并记录为“未自定义”
        finalEnabled = names.slice();
        try { localStorage.setItem("zion.enabledTools.userCustomized", "0"); } catch {}
      } else if (!userCustomized) {
        // 用户未自定义过：自动把新增工具也打开
        finalEnabled = Array.from(new Set([...filtered, ...names]));
      }

      applyingRuntimeToolProfile = true;
      try {
        window.zion.state.set("chat.enabledTools", finalEnabled);
        window.zion.state.set("chat.toolsKnownNames", names.slice());
      } finally {
        applyingRuntimeToolProfile = false;
      }
      void syncRuntimeToolSelection();
    } catch {}
  });
  ctx.subscriptions.push({ dispose: () => off.dispose?.() });

  updateToolsBtn();

  // 持久化启用列表到 localStorage，并在每次变更时更新状态按钮
  const persistEnabledTools = () => {
    try {
      const enabled = window.zion.state.get("chat.enabledTools");
      const enabledArr = Array.isArray(enabled) ? enabled.filter(Boolean) : [];
      const names = (window.zion.state.get("chat.tools") || []).map(t => t?.function?.name).filter(Boolean);

      let prev = [];
      try { prev = JSON.parse(localStorage.getItem("zion.enabledTools") || "[]"); } catch {}
      const prevArr = Array.isArray(prev) ? prev.filter(Boolean) : [];
      const keepUnknown = prevArr.filter(n => !names.includes(n));
      const merged = Array.from(new Set([...keepUnknown, ...enabledArr]));
      localStorage.setItem("zion.enabledTools", JSON.stringify(merged));

      const prevCustomized = localStorage.getItem("zion.enabledTools.userCustomized") === "1";
      const customizedNow = enabledArr.length < names.length;
      localStorage.setItem("zion.enabledTools.userCustomized", (prevCustomized || customizedNow) ? "1" : "0");
      if (!applyingRuntimeToolProfile) {
        void persistRuntimeToolSelection(enabledArr);
      }
    } catch {}
  };

  const getToolRows = () => {
    ensureEnabledTools();
    const rawTools = filterToolsForRuntime(window.zion.state.get("chat.tools") || []);
    const enabled = window.zion.state.get("chat.enabledTools");
    const names = rawTools.map((tool) => tool?.function?.name).filter(Boolean);
    const enabledNames = Array.isArray(enabled) ? enabled.filter((name) => names.includes(name)) : names;
    return buildToolRows(rawTools, enabledNames);
  };
  const setEnabledTools = async (value) => {
    const rawTools = filterToolsForRuntime(window.zion.state.get("chat.tools") || []);
    const names = rawTools.map((tool) => tool?.function?.name).filter(Boolean);
    const next = Array.isArray(value) ? value.map(String).filter((name) => names.includes(name)) : [];
    window.zion.state.set("chat.enabledTools", next);
    window.zion.state.set("chat.toolsKnownNames", names);
  };

  try {
    window.zion.settings.registerPage({
      id: "tools.preferences",
      pluginId: "dev.tools",
      category: "workspace",
      title: "Tools",
      titleKey: "dev.tools.settings.title",
      description: "启用工具与工具入口",
      descriptionKey: "dev.tools.settings.description",
      order: 38,
      sections: [
        {
          id: "tools.preferences.page",
          title: "Tools",
          titleKey: "dev.tools.settings.section",
          settings: [
            {
              id: "tools.preferences.manager",
              kind: "custom",
              label: "Tools",
              labelKey: "dev.tools.settings.manager",
              renderCustom: () =>
                createElement(ToolsSettingsPage, {
                  getTools: getToolRows,
                  setEnabledTools,
                  openSwitcher: () => window.zion.commands.executeCommand("tools.openSwitcher")
                })
            }
          ]
        }
      ]
    });
  } catch (e) {
    console.error("[dev.tools] register settings page failed", e);
  }

  ctx.subscriptions.push(
    window.zion.state.onDidChange("chat.tools", () => {
      applyingRuntimeToolProfile = true;
      try {
        ensureEnabledTools();
      } finally {
        applyingRuntimeToolProfile = false;
      }
      updateToolsBtn();
      void syncRuntimeToolSelection();
    }),
    window.zion.state.onDidChange("chat.enabledTools", () => { persistEnabledTools(); updateToolsBtn(); }),
    window.zion.state.onDidChange("runtime.supportedToolNames", updateToolsBtn),
    window.zion.state.onDidChange("runtime.injectableToolNames", updateToolsBtn),
    window.zion.state.onDidChange("runtime.connection", () => { updateToolsBtn(); void syncRuntimeToolSelection(); }),
    window.zion.state.onDidChange("runtime.mode", () => { updateToolsBtn(); void syncRuntimeToolSelection(); }),
    window.zion.state.onDidChange("runtime.baseUrl", () => { void syncRuntimeToolSelection(); }),
    window.zion.events.on("i18n/changed", updateToolsBtn)
  );

}

/**
 * 解析工具定义（从文档或状态），返回 OpenAI Function schema 数组
 */
function parseToolsFromDocument(content) {
  const tools = [];
  const lines = content.split("\n");
  let cur = null;
  for (const line of lines) {
    const head = line.match(/^tools?:\s*([a-zA-Z0-9_]+)\s*(.*)$/);
    if (head) {
      if (cur) tools.push(cur);
      cur = {
        type: "function",
        function: {
          name: head[1],
          description: head[2] || "",
          parameters: { type: "object", properties: {}, required: [] }
        }
      };
      continue;
    }
    if (cur) {
      const pm = line.match(/^\s*-\s+([a-zA-Z0-9_]+)\s*\((string|number|boolean|object|array)\)\s*:?\s*(.*)$/);
      if (pm) {
        cur.function.parameters.properties[pm[1]] = {
          type: pm[2],
          description: pm[3] || ""
        };
        continue;
      }
      const rm = line.match(/^\s*required:\s*(.+)$/);
      if (rm) {
        cur.function.parameters.required = rm[1].split(",").map(s => s.trim()).filter(Boolean);
        continue;
      }
      // 工具定义结束（遇到非缩进行）
      if (line.trim() && !/^\s/.test(line)) {
        tools.push(cur);
        cur = null;
      }
    }
  }
  if (cur) tools.push(cur);

  // 合并状态总线预注册工具
  const regTools = window.zion?.state?.get("chat.tools") || [];
  const merged = [...regTools, ...tools];
  const runtimeBackend = String(
    window.zion?.state?.get?.("runtime.connection")?.backend
    || window.zion?.state?.get?.("runtime.mode")
    || localStorage.getItem("zion.runtime.mode")
    || "auto"
  ).toLowerCase();
  const runtimeActive = runtimeBackend === "runtime";
  const runtimeSupported = new Set(
    runtimeModelToolNamesFromState(window.zion?.state)
  );
  const eligible = runtimeActive
    ? merged.filter((tool) => runtimeSupported.has(toolName(tool)))
    : merged.filter((tool) => tool?.["x-zionRuntimeOnly"] !== true);

  // 依据启用列表过滤（chat.enabledTools），未设置则默认全启用
  const enabledNames = window.zion?.state?.get("chat.enabledTools");
  const set = Array.isArray(enabledNames) ? new Set(enabledNames) : null;
  const filtered = set ? eligible.filter(t => t?.function?.name && set.has(t.function.name)) : eligible;

  return filtered.length > 0 ? filtered : null;
}

/**
 * 确保 chat.enabledTools 与 chat.tools 同步
 * @param {boolean} forceAll  是否强制开启全部（忽略用户之前的手动关闭）
 */
function ensureEnabledTools(forceAll = false) {
  try {
    const all = filterToolsForRuntime(window.zion?.state?.get("chat.tools") || []);
    const names = all.map(t => t?.function?.name).filter(Boolean);

    let cur = window.zion?.state?.get("chat.enabledTools") || [];
    let known = window.zion?.state?.get("chat.toolsKnownNames");
    let persisted = [];
    try { persisted = JSON.parse(localStorage.getItem("zion.enabledTools") || "[]"); } catch {}
    const persistedArr = Array.isArray(persisted) ? persisted.filter(Boolean) : [];
    const userCustomized = (() => {
      try { return localStorage.getItem("zion.enabledTools.userCustomized") === "1"; } catch { return false; }
    })();

    const isInitialized = Array.isArray(known) && known.length > 0;

    if (persistedArr.length > 0 && !forceAll) {
      const filtered = persistedArr.filter(n => names.includes(n));
      const next = userCustomized ? filtered : Array.from(new Set([...filtered, ...names]));
      window.zion?.state?.set("chat.enabledTools", next);
      window.zion?.state?.set("chat.toolsKnownNames", names.slice());
      return;
    }

    if (forceAll || !isInitialized) {
      window.zion?.state?.set("chat.enabledTools", names.slice());
      window.zion?.state?.set("chat.toolsKnownNames", names.slice());
      try { localStorage.setItem("zion.enabledTools.userCustomized", "0"); } catch {}
      return;
    }

    // 清理已不存在的工具
    const filtered = Array.isArray(cur) ? cur.filter(n => names.includes(n)) : [];

    if (userCustomized) {
      // 尊重用户选择：不自动开启新增工具
      window.zion?.state?.set("chat.enabledTools", filtered);
      window.zion?.state?.set("chat.toolsKnownNames", names.slice());
      return;
    }

    // 用户未自定义：自动开启新增工具
    const knownSet = new Set(Array.isArray(known) ? known : []);
    const newlyAdded = names.filter(n => !knownSet.has(n));
    const next = Array.from(new Set([...filtered, ...newlyAdded]));
    window.zion?.state?.set("chat.enabledTools", next);
    window.zion?.state?.set("chat.toolsKnownNames", names.slice());
  } catch {}
}

/**
 * 注册默认工具与处理器（仅在缺失时补充）
 */
function registerDefaultTools() {
  try {
    const defaultTools = [
      // TodoWrite: 结构化待办列表
      {
        type: "function",
        function: {
          name: "todoWrite",
          description: "Create or update a structured todo list for the current session",
          parameters: {
            type: "object",
            properties: {
              todos: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    content: { type: "string", minLength: 1 },
                    status: { type: "string", enum: ["pending", "in_progress", "completed"] },
                    activeForm: { type: "string", minLength: 1 }
                  },
                  required: ["content", "status", "activeForm"],
                  additionalProperties: false
                },
                description: "The updated todo list"
              }
            },
            required: ["todos"],
            additionalProperties: false
          }
        }
      },
      // WebFetch: 抓取网页并转为markdown文本
      {
        type: "function",
        function: {
          name: "webFetch",
          description: "Fetch a URL and convert HTML to markdown-like text",
          parameters: {
            type: "object",
            properties: {
              url: { type: "string", format: "uri", description: "The URL to fetch content from" },
              prompt: { type: "string", description: "What to extract or summarize from the page (informational)" }
            },
            required: ["url", "prompt"],
            additionalProperties: false
          }
        }
      },
      // WebSearch: 简易网页搜索（DuckDuckGo代理）
      {
        type: "function",
        function: {
          name: "webSearch",
          description: "Search the web and return a list of relevant results",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string", minLength: 2, description: "The search query to use" },
              allowed_domains: { type: "array", items: { type: "string" }, description: "Only include results from these domains (optional)" },
              blocked_domains: { type: "array", items: { type: "string" }, description: "Exclude results from these domains (optional)" }
            },
            required: ["query"],
            additionalProperties: false
          }
        }
      },
      // Glob: Fast file pattern matching
      {
        type: "function",
        function: {
          name: "glob",
          description: "Fast file pattern matching through a specific terminal session. session_id is required and must be an exact terminal session id.",
          parameters: {
            type: "object",
            properties: {
              pattern: { type: "string", description: "Glob pattern (e.g., **/*.js)" },
              path: { type: "string", description: "Directory to search (optional, default cwd)" },
              session_id: { type: "string", description: TERMINAL_SESSION_ID_PARAM_DESCRIPTION }
            },
            required: ["pattern", "session_id"],
            additionalProperties: false
          }
        }
      },
      // Grep: ripgrep powered content search
      {
        type: "function",
        function: {
          name: "grep",
          description: "Ripgrep-backed content search through a specific terminal session. session_id is required and must be an exact terminal session id.",
          parameters: {
            type: "object",
            properties: {
              pattern: { type: "string", description: "Regex pattern to search" },
              path: { type: "string", description: "File or directory to search (default cwd)" },
              glob: { type: "array", items: { type: "string" }, description: "Glob filters (e.g., *.js, **/*.tsx)" },
              output_mode: { type: "string", enum: ["content", "files_with_matches", "count"], description: "Output mode (default files_with_matches)" },
              B: { type: "number", description: "Lines to show before each match (content mode)" },
              A: { type: "number", description: "Lines to show after each match (content mode)" },
              C: { type: "number", description: "Lines to show before/after each match (content mode)" },
              n: { type: "boolean", description: "Show line numbers (content mode, default true)" },
              i: { type: "boolean", description: "Case insensitive (default false)" },
              type: { type: "string", description: "File type hint (rg --type js/py/rust...)" },
              head_limit: { type: "number", description: "Limit output to first N lines/entries" },
              offset: { type: "number", description: "Skip first N lines/entries" },
              multiline: { type: "boolean", description: "Enable multiline search (rg -U --multiline --multiline-dotall)" },
              session_id: { type: "string", description: TERMINAL_SESSION_ID_PARAM_DESCRIPTION }
            },
            required: ["pattern", "session_id"],
            additionalProperties: false
          }
        }
      },
      // Read: read file content (local or session-aware)
      {
        type: "function",
        function: {
          name: "read",
          description: "Read a file's content through a specific local or SSH terminal session. session_id is required and must be an exact terminal session id.",
          parameters: {
            type: "object",
            properties: {
              path: { type: "string", description: "File path to read" },
              offset: { type: "number", description: "Start line (1-based, optional)" },
              limit: { type: "number", description: "Number of lines to read (optional)" },
              session_id: { type: "string", description: TERMINAL_SESSION_ID_PARAM_DESCRIPTION }
            },
            required: ["path", "session_id"],
            additionalProperties: false
          }
        }
      },
      // Write: overwrite a file (local or session-aware)
      {
        type: "function",
        function: {
          name: "write",
          description: "Write content through a specific local or SSH terminal session. session_id is required and must be an exact terminal session id.",
          parameters: {
            type: "object",
            properties: {
              path: { type: "string", description: "File path to write" },
              content: { type: "string", description: "Content to write" },
              prompt: { type: "string", description: "Short summary of what is being written (<=100 chars)" },
              session_id: { type: "string", description: TERMINAL_SESSION_ID_PARAM_DESCRIPTION }
            },
            required: ["path", "content", "session_id"],
            additionalProperties: false
          }
        }
      },
      // Edit: exact string replacement in a file (local or session-aware)
      {
        type: "function",
        function: {
          name: "edit",
          description: "Edit a file through a specific local or SSH terminal session. session_id is required and must be an exact terminal session id.",
          parameters: {
            type: "object",
            properties: {
              path: { type: "string", description: "File path to edit" },
              old_string: { type: "string", description: "Exact string to replace" },
              new_string: { type: "string", description: "Replacement string" },
              replace_all: { type: "boolean", description: "Replace all occurrences (default false)" },
              prompt: { type: "string", description: "Short summary of what is being edited (<=100 chars)" },
              session_id: { type: "string", description: TERMINAL_SESSION_ID_PARAM_DESCRIPTION }
            },
            required: ["path", "old_string", "new_string", "session_id"],
            additionalProperties: false
          }
        }
      },
      // ViewToolResult: view original tool result by tool_call_id
      {
        type: "function",
        function: {
          name: "viewToolResult",
          description: "View the original tool output by tool_call_id from the current session annotations.",
          parameters: {
            type: "object",
            properties: {
              tool_call_id: { type: "string", description: "The tool_call_id to view" }
            },
            required: ["tool_call_id"],
            additionalProperties: false
          }
        }
      },
      // Tree: directory tree (local or session-aware)
      {
        type: "function",
        function: {
          name: "tree",
          description: "Get a directory tree through a specific terminal session. session_id is required and must be an exact terminal session id.",
          parameters: {
            type: "object",
            properties: {
              path: { type: "string", description: "Directory path" },
              max_depth: { type: "number", description: "Maximum traversal depth (default 1)" },
              session_id: { type: "string", description: TERMINAL_SESSION_ID_PARAM_DESCRIPTION }
            },
            required: ["path", "session_id"],
            additionalProperties: false
          }
        }
      },
      // Bash: execute local shell command via Python service
      {
        type: "function",
        function: {
          name: "Bash",
          description: "Executes a command in the explicitly selected persistent terminal session. session_id is required and must be an exact terminal session id from terminal_inventory workspace preferred_session_id or terminalManage list sessions[].session_id. Do not pass machine_id values such as machine:local, workspace_id values, or session type values local/ssh.\n\nBefore executing the command, please follow these steps:\n\n1. Directory Verification:\n   - If the command will create new directories or files, first use the LS tool to verify the parent directory exists and is the correct location\n   - For example, before running \"mkdir foo/bar\", first use LS to check that \"foo\" exists and is the intended parent directory\n\n2. Command Execution:\n   - Always quote file paths that contain spaces with double quotes (e.g., cd \"path with spaces/file.txt\")\n   - Examples of proper quoting:\n     - cd \"/Users/name/My Documents\" (correct)\n     - cd /Users/name/My Documents (incorrect - will fail)\n     - python \"/path/with spaces/script.py\" (correct)\n     - python /path/with spaces/script.py (incorrect - will fail)\n   - After ensuring proper quoting, execute the command.\n   - Capture the output of the command.\n\nUsage notes:\n  - The command and session_id arguments are required.\n  - You can specify an optional timeout in milliseconds (up to 600000ms / 10 minutes). If not specified, commands will timeout after 120000ms (2 minutes).\n  - It is very helpful if you write a clear, concise description of what this command does in 5-10 words.\n  - If the output exceeds 30000 characters, output will be truncated before being returned to you.\n  - VERY IMPORTANT: Avoid using search commands like `find` and `grep`. Instead use Grep, Glob.\n  - When issuing multiple commands, use ';' or '&&'. DO NOT use newlines (except inside quoted strings).\n  - Prefer absolute paths over 'cd' unless the user requests it explicitly.",
          parameters: {
            type: "object",
            properties: {
              command: {
                type: "string",
                description: "The command to execute"
              },
              timeout: {
                type: "number",
                description: "Optional timeout in milliseconds (max 600000)"
              },
              description: {
                type: "string",
                description: "Clear, concise description of what this command does in 5-10 words"
              },
              dangerouslyDisableSandbox: {
                type: "boolean",
                description: "Set this to true to dangerously override sandbox mode and run commands without sandboxing."
              },
              session_id: {
                type: "string",
                description: TERMINAL_SESSION_ID_PARAM_DESCRIPTION
              }
            },
            required: ["command", "session_id"],
            additionalProperties: false
          }
        }
      },
      // ToolsManage: 管理工具启用状态与查询
      {
        type: "function",
        function: {
          name: "toolsManage",
          description: "工具管理（list/get/enable/disable/set_enabled/sync）。list 显示全部工具及启用状态；enable/disable/set_enabled 控制 chat.enabledTools。",
          parameters: {
            type: "object",
            properties: {
              action: { type: "string", enum: ["list","get","enable","disable","set_enabled","sync"], description: "操作类型" },
              name: { type: "string", description: "工具名称（get/enable/disable时可用）" },
              names: { type: "array", items: { type: "string" }, description: "工具名称数组（enable/disable/set_enabled时可用）" }
            },
            required: ["action"],
            additionalProperties: false
          }
        }
      },
      // PluginsManage: 管理插件（开发模式/安装/启用/禁用/卸载/列表）
      {
        type: "function",
        function: {
          name: "pluginsManage",
        description: "Manage account plugins and ADC development sources: startDev/stopDev/list/installFromService/enable/disable/uninstall.",
          parameters: {
            type: "object",
            properties: {
              action: { type: "string", enum: ["startDev","stopDev","list","installFromService","enable","disable","uninstall"], description: "Operation" },
              node_id: { type: "string", description: "Registered ADC directory (adc:erb_…) for startDev." },
              path: { type: "string", description: "Local plugin directory (for startDev)" },
              plugin_id: { type: "string", description: "Plugin ID (for install/enable/disable/uninstall)" },
              devId: { type: "string", description: "Registered development plugin ID (for stopDev)" }
            },
            required: ["action"],
            additionalProperties: false
          }
        }
      },
    ];

    // 合并到 chat.tools（避免重复）
    const existing = window.zion?.state?.get("chat.tools") || [];
    const existNames = new Set(existing.map(t => t?.function?.name).filter(Boolean));
    const merged = existing.slice();
    for (const t of defaultTools) {
      const nm = t?.function?.name;
      if (nm && !existNames.has(nm)) merged.push(t);
    }
    window.zion.state.set("chat.tools", merged);

    // 为示例工具补充处理器（若未自定义）
    const handlers = { ...(window.zion?.state?.get("chat.toolHandlers") || {}) };


    // Runs execute these tools in Runtime / ADC. Browser-only mode must not
    // silently reconnect to legacy URLs or bypass the account's tool policy.
    for (const name of ["webFetch", "webSearch", "localSearch", "glob", "grep", "read", "write", "edit", "tree", "Bash"]) {
      handlers[name] = async () => JSON.stringify({
        ok: false,
        error: "runtime_required",
        message: "请连接 Zioon 后重试。网页搜索由服务端执行；文件和命令使用已连接的 ADC 目录。"
      });
    }

    // ViewToolResult: return original tool result by id
    if (!handlers.viewToolResult) {
      handlers.viewToolResult = async (args) => {
        const toolId = String(args?.tool_call_id || args?.id || "").trim();
        if (!toolId) return "Missing tool_call_id";
        try {
          const sid = window.zion?.state?.get("sessions.currentId");
          if (!sid) return "No session";
          const ann = getSessionAnnotations(sid);
          const items = Array.isArray(ann.tools) ? ann.tools : [];
          const it = items.find(x => String(x.id) === toolId);
          if (!it) return "Not found";
          return String(it.result ?? "");
        } catch (e) {
          return `ViewToolResult error: ${e?.message || String(e)}`;
        }
      };
    }

    // ToolsManage: 管理工具启用状态与查询
    if (!handlers.toolsManage) {
      handlers.toolsManage = async (args) => {
        try {
          const action = String(args?.action || "").trim();
          const regTools = window.zion?.state?.get("chat.tools") || [];
          const allNames = regTools.map(t => t?.function?.name).filter(Boolean);
          const enabled = window.zion?.state?.get("chat.enabledTools");
          const enabledSet = new Set(Array.isArray(enabled) ? enabled : allNames);

          const uniqNamesFromArgs = () => {
            let arr = [];
            const n1 = typeof args?.name === "string" ? [String(args.name).trim()] : [];
            const n2 = Array.isArray(args?.names) ? args.names.map(s => String(s).trim()) : [];
            arr = [...n1, ...n2].filter(Boolean);
            return Array.from(new Set(arr));
          };

          if (action === "list") {
            const out = regTools.map(t => ({
              name: t?.function?.name,
              description: t?.function?.description || "",
              enabled: enabledSet.has(t?.function?.name)
            })).filter(it => it.name);
            return JSON.stringify({ tools: out, enabled: Array.from(enabledSet) }, null, 2);
          }

          if (action === "get") {
            const nm = String(args?.name || "").trim();
            if (!nm) return "Missing name";
            const item = regTools.find(t => t?.function?.name === nm);
            if (!item) return `Tool not found: ${nm}`;
            return JSON.stringify(item.function || item, null, 2);
          }

          if (action === "enable") {
            const toEnable = uniqNamesFromArgs().filter(n => allNames.includes(n));
            if (toEnable.length === 0) return "No valid tool names to enable";
            toEnable.forEach(n => enabledSet.add(n));
            window.zion?.state?.set("chat.enabledTools", Array.from(enabledSet));
            // 更新已知列表，防止被自动清理
            window.zion?.state?.set("chat.toolsKnownNames", allNames);
            return JSON.stringify({ enabled: Array.from(enabledSet) }, null, 2);
          }

          if (action === "disable") {
            const toDisable = uniqNamesFromArgs().filter(n => allNames.includes(n));
            if (toDisable.length === 0) return "No valid tool names to disable";
            toDisable.forEach(n => enabledSet.delete(n));
            window.zion?.state?.set("chat.enabledTools", Array.from(enabledSet));
            window.zion?.state?.set("chat.toolsKnownNames", allNames);
            return JSON.stringify({ enabled: Array.from(enabledSet) }, null, 2);
          }

          if (action === "set_enabled") {
            const list = Array.isArray(args?.names) ? args.names.map(s => String(s).trim()).filter(Boolean) : [];
            const inter = list.filter(n => allNames.includes(n));
            window.zion?.state?.set("chat.enabledTools", inter);
            window.zion?.state?.set("chat.toolsKnownNames", allNames);
            return JSON.stringify({ enabled: inter }, null, 2);
          }

          if (action === "sync") {
            try { ensureEnabledTools(); } catch {}
            const cur = window.zion?.state?.get("chat.enabledTools") || [];
            return JSON.stringify({ enabled: cur }, null, 2);
          }

          return "Unknown action";
        } catch (e) {
          return `toolsManage error: ${e?.message || String(e)}`;
        }
      };
    }

    // 移除 terminalManage 处理器（迁移到 dev.terminal-manager 扩展中）

    // PluginsManage: 管理插件（开发模式/安装/启用/禁用/卸载/列表）
    if (!handlers.pluginsManage) {
      handlers.pluginsManage = async (args) => {
        try {
          const action = String(args?.action || "").trim();
          const pm = (window.zion || {}).plugins;
          const catalog = (window.zion || {}).pluginCatalog;

          const development = () => {
            if (!window.zion.pluginDevelopment?.start) throw new Error("Zioon plugin development is unavailable");
            return window.zion.pluginDevelopment;
          };

          const ensurePM = () => {
            if (!pm) throw new Error("PluginManager not ready");
            if (!catalog) throw new Error("Account plugin catalog not ready");
          };

          if (action === "list") {
            ensurePM();
            const sources = (await development().list()).entries;
            const items = pm.list().map(p => {
              const source = sources.find(record => record.pluginId === p.id);
              return {
                id: p.id,
                name: p.name,
                version: p.version,
                enabled: !!p.enabled,
                state: p.state,
                devDir: source?.directory,
                nodeId: source?.nodeId
              };
            });
            return JSON.stringify({ plugins: items }, null, 2);
          }

          if (action === "installFromService") {
            ensurePM();
            const pluginId = String(args?.plugin_id || "").trim();
            if (!pluginId) return "Missing plugin_id";
            const result = await catalog.install(pluginId);
            return JSON.stringify({ ok: true, installed: result.id, pluginId: result.pluginId }, null, 2);
          }

          if (action === "enable") {
            ensurePM();
            const pluginId = String(args?.plugin_id || "").trim();
            if (!pluginId) return "Missing plugin_id";
            await catalog.setEnabled(pluginId, true);
            return JSON.stringify({ ok: true, enabled: pluginId }, null, 2);
          }

          if (action === "disable") {
            ensurePM();
            const pluginId = String(args?.plugin_id || "").trim();
            if (!pluginId) return "Missing plugin_id";
            await catalog.setEnabled(pluginId, false);
            return JSON.stringify({ ok: true, disabled: pluginId }, null, 2);
          }

          if (action === "uninstall") {
            ensurePM();
            const pluginId = String(args?.plugin_id || "").trim();
            if (!pluginId) return "Missing plugin_id";
            await catalog.uninstall(pluginId);
            return JSON.stringify({ ok: true, uninstalled: pluginId }, null, 2);
          }

          if (action === "startDev") {
            const path = String(args?.path || "").trim();
            if (!path) return "Missing path";
            return JSON.stringify(await development().start(path, String(args?.node_id || "")), null, 2);
          }

          if (action === "stopDev") {
            const devId = String(args?.devId || "").trim();
            return JSON.stringify(await development().stop(devId), null, 2);
          }

          return "Unknown action";
        } catch (e) {
          return `pluginsManage error: ${e?.message || String(e)}`;
        }
      };
    }

    window.zion.state.set("chat.toolHandlers", handlers);

    // 同步启用列表（默认启用全部；新增/移除时更新）
    try { ensureEnabledTools(); } catch {}
  } catch (e) {
    console.warn("[dev.tools] registerDefaultTools failed", e);
  }
}
