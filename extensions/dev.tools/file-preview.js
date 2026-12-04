import { enableAdcFileEditing } from "../../src/runtime/adc-file-provider.mjs";
import { resolveAdcFileBinding } from "../../src/runtime/adc-file-source-identity.mjs";
import { fileReferenceIdentity, fileReferencePath, sandboxFileReference } from "../../packages/runtime-client/src/file-reference.mjs";
import { attachFilePreviewResources } from "./file-preview-resources.mjs";
import { previewServices, downloadPreviewFile } from "./file-preview-transport.mjs";

// File authority and drafts live with the shared inspector, independently of
// either auxiliary view. Neither view owns an editor or preview layout.
export const filePreviews = new Map();
const OWNER_ID = "dev.tools.file-preview";
const changed = () => window.zion?.events?.emit?.("dev.tools.filePreview/changed");
const conflictMessage = "文件已变化，草稿已保留。请比较设备版本后保存。";

function identity(node) {
  const aliases = window.zion?.state?.get?.("adc.fileBindingAliases") || [];
  const binding = resolveAdcFileBinding(node.resourceBindingId, aliases);
  if (node.provider === "sandbox") {
    const parts = String(node.sourceId || "").split(":");
    let reference = node.fileReference;
    if (!reference && parts.length === 3) {
      try { reference = sandboxFileReference({ accountId: decodeURIComponent(parts[1]), workspaceId: decodeURIComponent(parts[2]) }, node.path); }
      catch {}
    }
    return fileReferenceIdentity(reference) || `${node.sourceId}:${node.path}`;
  }
  const source = node.provider === "adc"
    ? `adc:${binding}`
    : node.provider === "terminal" ? `terminal:${node.sessionId}`
      : `local:${node.rootKey || node.directoryId || ""}`;
  return `${source}:${node.path || node.displayPath || node.name}`;
}

function inspector() { return window.zion?.inspector; }
function alive(record, token) {
  return filePreviews.get(record.id) === record && record.token === token && !record.connectionClosed;
}

function publish(record, activate = false) {
  const { id, node, file, deps } = record;
  const actions = [];
  if (!["loading", "error"].includes(file.kind) && !record.connectionClosed) {
    actions.push({ id: "download", title: "下载", icon: "download", run: async () => {
      const token = record.token;
      try {
        if (file.reader) {
          await downloadPreviewFile(file, node.name);
          return;
        }
        const provider = deps.providerFor(node.sourceId);
        if (provider.openByteReader) {
          const reader = await provider.openByteReader(node);
          try { await downloadPreviewFile({ reader }, node.name); } finally { reader.dispose(); }
          return;
        }
        const blob = await provider.downloadFile(node);
        if (!alive(record, token)) return;
        const url = URL.createObjectURL(blob), link = document.createElement("a");
        link.href = url; link.download = node.name; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch (error) { if (alive(record, token)) { record.saveError = error.message; publish(record); } }
    } });
  }
  if (["adc", "sandbox"].includes(node.provider) && file.kind === "text" && !record.comparison && !record.connectionClosed) {
    if (!file.writable && (file.canEdit || !file.truncated) && file.canEdit !== false) actions.push({
      id: "edit", title: record.enablingEdit ? "正在打开编辑…" : "编辑", icon: "edit",
      primary: true, disabled: !!record.enablingEdit, run: () => enableEditing(record)
    });
    if (file.writable) actions.push({
      id: "save", title: record.saving ? "保存中…" : "保存", icon: "save",
      primary: true, disabled: !!record.saving || !!record.conflict, run: () => save(record)
    });
    if (record.conflict) {
      actions.push({ id: "compare", title: "比较设备版本", icon: "diff",
        primary: true, run: () => compare(record) });
      if (record.comparisonVersion) actions.push({
        id: "use-version", title: "使用已比较的版本", icon: "check", primary: true,
        run: () => {
          record.file = { ...record.file, version: record.comparisonVersion };
          record.conflict = false; record.saveError = ""; record.comparisonVersion = "";
          publish(record);
        }
      });
    }
  }
  const descriptor = {
    id, ownerId: OWNER_ID, resourceKey: id,
    title: record.title, path: node.path, displayPath: node.displayPath || node.path,
    language: deps.languageFromFilename(node.name), file,
    editable: ["adc", "sandbox"].includes(node.provider) && file.kind === "text" && !!file.writable && !record.connectionClosed,
    autoSave: false, dirty: !!record.dirty, status: record.saveError || (record.saving ? "保存中" : record.dirty ? "已修改" : ""),
    actions,
    previewServices,
    onChange(content) {
      if (filePreviews.get(id) !== record || record.connectionClosed) return;
      record.file = { ...record.file, content };
      record.dirty = content !== record.savedContent;
      // Keep the live editor and selection intact while typing.
      const item = inspector()?.getItems?.().find(item => item.id === id);
      if (item) { item.file = record.file; item.dirty = record.dirty; item.status = record.dirty ? "已修改" : ""; }
    },
    onSave: () => save(record),
    onBeforeClose: () => !record.saving && (!record.dirty || window.confirm("此文件有未保存的修改，关闭并丢弃草稿？")),
    onClose() {
      if (filePreviews.get(id) !== record) return;
      record.token++;
      record.file.disposePreviewResources?.();
      filePreviews.delete(id);
      changed();
    }
  };
  if (activate || !inspector()?.update?.(id, descriptor)) inspector()?.open?.(descriptor);
}

export async function openFilePreview(node, deps, { readFile, resolveNode } = {}) {
  if (!inspector()?.open) throw new Error("文件预览尚未就绪，请刷新后重试。");
  const baseId = `file:${encodeURIComponent(identity(node))}`;
  let record = [...filePreviews.values()].find(record =>
    !record.comparison && !record.connectionClosed && identity(record.node) === identity(node));
  if (!record && node.provider === "adc") {
    const aliases = window.zion?.state?.get?.("adc.fileBindingAliases") || [];
    record = [...filePreviews.values()].find(record => !record.comparison && record.connectionClosed
      && record.node.provider === "adc" && record.node.resourceBindingId !== node.resourceBindingId
      && aliases.some(alias => alias.from === record.node.resourceBindingId)
      && identity(record.node) === identity(node));
    if (record) {
      record.token++; record.node = node; record.deps = deps; record.connectionClosed = false;
      record.file = { ...record.file, writable: false }; record.saveError = "";
    }
  }
  let id = record?.id || baseId;
  const disconnected = filePreviews.get(baseId);
  if (!record && disconnected?.connectionClosed && disconnected.dirty) {
    id = `${baseId}:reopened:${encodeURIComponent(node.workspaceSessionId || "")}:${Date.now()}`;
  } else if (!record && disconnected) {
    inspector().close(baseId);
  }
  if (record) {
    publish(record, true);
    if (record.dirty || record.saving || record.enablingEdit || record.file.kind === "loading") return id;
    if (record.file.writable) node = record.node;
  } else {
    record = { id, node, title: node.name, deps, token: 0, file: { kind: "loading" } };
    filePreviews.set(id, record);
    publish(record, true);
    changed();
  }
  const token = ++record.token;
  try {
    if (resolveNode) {
      node = await resolveNode(node);
      if (!alive(record, token)) return id;
      record.node = node;
    }
    const provider = deps.providerFor(node.sourceId);
    const file = await (readFile?.(node) || (provider.openPreview ? provider.openPreview(node) : provider.readFile(node)));
    if (!alive(record, token) || record.dirty || record.saving) { file.disposePreviewResources?.(); return id; }
    record.file.disposePreviewResources?.();
    if (file.fileReference && fileReferencePath(file.fileReference))
      node = { ...node, fileReference: file.fileReference, path: fileReferencePath(file.fileReference) };
    record.node = node; record.file = attachFilePreviewResources(file, node, deps.providerFor(node.sourceId));
    record.savedContent = file.content;
    record.saveError = "";
    publish(record);
  } catch (error) {
    if (alive(record, token)) {
      if (record.file.kind === "loading") record.file = { kind: "error", message: error.message };
      else record.saveError = error.message;
      publish(record);
    }
  }
  return id;
}

async function enableEditing(record) {
  if (record.enablingEdit || record.connectionClosed) return;
  const token = record.token;
  record.enablingEdit = true; record.saveError = ""; publish(record);
  const assert = () => {
    record.deps.assert();
    if (!alive(record, token)) throw new Error("文件页已变化，请重新打开文件。");
  };
  try {
    const provider = record.deps.providerFor(record.node.sourceId);
    const patch = provider.enableEditing ? await provider.enableEditing(record) : await enableAdcFileEditing(record, {
      openWorkspace: record.deps.openWorkspace, providerFor: record.deps.providerFor, assert
    });
    if (!alive(record, token)) return;
    record.file.disposePreviewResources?.();
    Object.assign(record, patch);
    record.file = attachFilePreviewResources(record.file, record.node, provider);
    if (!record.dirty) record.savedContent = record.file.content;
  } catch (error) {
    if (alive(record, token)) record.saveError = error.message;
  } finally {
    if (alive(record, token)) { record.enablingEdit = false; publish(record); }
    changed();
  }
}

async function save(record) {
  if (!record.dirty || record.saving || record.conflict || !record.file.writable || record.connectionClosed) return;
  const token = record.token, content = record.file.content, node = record.node;
  record.saving = true; record.saveError = ""; publish(record);
  try {
    const version = record.file.version;
    if (record.saveRequest?.content !== content || record.saveRequest?.version !== version)
      record.saveRequest = { content, version, operationId: crypto.randomUUID() };
    const result = await record.deps.providerFor(node.sourceId).writeFile(node, content, {
      version, operationId: record.saveRequest.operationId
    });
    if (!alive(record, token) || record.node !== node) return;
    record.savedContent = content;
    record.file = { ...record.file, version: result.version, size: result.bytesWritten };
    record.dirty = record.file.content !== content;
    record.conflict = false; record.comparisonVersion = "";
    record.saveRequest = null;
  } catch (error) {
    if (!alive(record, token)) return;
    record.conflict = error.code === "conflict";
    record.saveError = record.conflict ? conflictMessage : `保存未确认，草稿已保留。${error.message}`;
  } finally {
    if (alive(record, token)) { record.saving = false; publish(record); }
  }
}

async function compare(record) {
  const token = record.token;
  try {
    const file = await record.deps.providerFor(record.node.sourceId).readFile(record.node, { editing: true });
    if (!alive(record, token)) return;
    record.comparisonVersion = file.kind === "text" && file.writable && !file.truncated ? file.version : "";
    const id = `${record.id}:comparison`;
    const snapshot = { id, node: record.node, title: `${record.title} · 设备版本`, deps: record.deps,
      token: 0, comparison: true, file: { ...file, writable: false } };
    filePreviews.set(id, snapshot);
    publish(record);
    publish(snapshot, true);
    changed();
  } catch (error) {
    if (alive(record, token)) { record.saveError = error.message; publish(record); }
  }
}

export function invalidateFilePreviews(available) {
  for (const record of filePreviews.values()) {
    if (record.node.provider !== "adc" || !record.node.workspaceSessionId
      || record.connectionClosed || available.has(record.node.workspaceSessionId)) continue;
    record.token++;
    record.connectionClosed = true; record.enablingEdit = false; record.saving = false;
    record.file.disposePreviewResources?.();
    record.comparisonVersion = ""; record.file = { ...record.file, writable: false };
    record.saveError = "文件连接已失效，未保存内容已保留。请重新打开目录。";
    publish(record);
  }
}
