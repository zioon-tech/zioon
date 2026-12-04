import { currentWorkbenchSpace } from "./workbench-space.ts";
import { readWorkbenchRuntimeConfig } from "./workbench-runtime-config.ts";
import { fileReferencePath, fileReferenceSource, sandboxFileReference } from "../../packages/runtime-client/src/file-reference.mjs";
import { createPreviewReader, filePreviewFormat, readPreviewFile, previewStream } from "./file-preview-source.mjs";

export async function sandboxFileApi(operation, input = {}, { method = "GET", signal } = {}) {
  const config = readWorkbenchRuntimeConfig(), scope = JSON.stringify(currentWorkbenchSpace());
  if (config.mode === "browser") throw new Error("请先连接 Zioon Runtime。");
  const url = new URL(`${config.baseUrl.replace(/\/$/, "")}/v1/device-services/local-tools/files/${operation}`);
  if (method === "GET") for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) url.searchParams.set(key, typeof value === "object" ? JSON.stringify(value) : String(value));
  }
  const response = await fetch(url, { method, credentials: "include", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120000)]) : AbortSignal.timeout(120000),
    ...(method === "POST" ? { headers: { "content-type": "application/json" }, body: JSON.stringify(input) } : {}) });
  const result = await response.json();
  if (scope !== JSON.stringify(currentWorkbenchSpace())) throw new Error("账户或工作区已切换，请重新打开文件。");
  if (!response.ok || result.ok === false) throw Object.assign(new Error(result.error?.message || result.message
    || (typeof result.error === "string" ? result.error : "") || "云工作区文件操作失败。"),
  { code: result.code || result.error?.code || result.failureCode || (response.status === 409 ? "conflict" : ""), statusCode: response.status });
  return result;
}

export function createSandboxFileProvider(metadata, { api = sandboxFileApi, assert = () => {} } = {}) {
  let disposed = false;
  const check = () => { assert(); if (disposed) throw new Error("文件来源已失效，请重新打开。"); };
  function node(path, entry = {}) {
    const reference = entry.fileReference || sandboxFileReference(metadata, path);
    return { ...entry, provider: "sandbox", sourceId: fileReferenceSource(reference),
      fileReference: reference, accountId: metadata.accountId, workspaceId: metadata.workspaceId,
      path: fileReferencePath(reference) || path, displayPath: path,
      name: entry.name || path.split("/").pop() || "云工作区", kind: entry.type === "directory" ? "directory" : entry.kind || "file",
      key: `sandbox:${metadata.accountId}:${metadata.workspaceId}:${path}`, rootKey: `sandbox:${metadata.accountId}:${metadata.workspaceId}` };
  }
  async function request(operation, file, extra = {}, method = "GET", signal) {
    check();
    const reference = file.fileReference;
    if (reference && (reference.provider !== "sandbox" || reference.accountId !== metadata.accountId
      || reference.workspaceId !== metadata.workspaceId || !fileReferencePath(reference)))
      throw new Error("文件原工作区与当前来源不一致。");
    const value = await api(operation, { path: fileReferencePath(reference) || file.path,
      account_id: metadata.accountId, workspace_id: metadata.workspaceId,
      ...(reference ? { file_reference: reference } : {}), ...extra }, { method, signal });
    check();
    return value;
  }
  async function bytes(file, maxBytes, prefix = false) {
    const chunks = []; let offset = 0, version, size;
    do {
      const value = await request("bytes", file, { byte_offset: offset,
        byte_limit: Math.min(4 * 1024 * 1024, maxBytes - offset), version });
      if (version && value.content_hash !== version) throw new Error("文件在读取期间发生变化，请重新打开。");
      version = value.content_hash; size = value.size;
      if (size > maxBytes && !prefix) throw new Error("文件超过当前预览或下载大小限制。");
      const data = Uint8Array.from(atob(value.data || ""), character => character.charCodeAt(0));
      if (data.length !== value.bytes || (!data.length && offset < Math.min(size, maxBytes)))
        throw new Error("文件读取未取得进展，请重试。");
      chunks.push(data); offset += data.length;
      if (offset >= Math.min(size, maxBytes)) {
        const combined = new Uint8Array(offset); let at = 0;
        for (const chunk of chunks) { combined.set(chunk, at); at += chunk.length; }
        return { data: combined, size, version, writable: value.writable === true,
          mediaType: value.media_type, truncated: offset < size, fileReference: value.fileReference };
      }
    } while (offset < maxBytes);
  }
  const provider = {
    async openByteReader(file) {
      const stat = await request("stat", file, { stream: "1" });
      const pinned = { ...file, fileReference: stat.fileReference || file.fileReference };
      const reader = createPreviewReader({ ...stat, version: stat.stream_version }, async (offset, length, { version, signal }) => {
        signal?.throwIfAborted();
        const part = await request("bytes", pinned, { byte_offset: offset, byte_limit: length, stream: "1", version }, "GET", signal);
        return { data: Uint8Array.from(atob(part.data || ""), ch => ch.charCodeAt(0)), version: part.stream_version };
      }, { assert: check });
      return reader;
    },
    async openPreview(file) {
      const format = filePreviewFormat(file.name);
      if (format.kind === "text" && !["csv", "tsv", "json", "jsonl", "ndjson", "yaml", "yml"].includes(format.extension))
        return provider.readFile(file);
      const reader = await provider.openByteReader(file);
      try {
        return await readPreviewFile(file.name, reader, { writable: reader.writable });
      } catch (error) { reader.dispose(); throw error; }
    },
    async listRoots({ paths = [] } = {}) {
      check();
      return (paths.length ? paths : metadata.roots || ["/workspace"]).map(path => node(path, { kind: "directory" }));
    },
    async listChildren(parent, { offset = 0, limit = 120 } = {}) {
      const result = await request("entries", parent, { offset, limit });
      return { children: result.entries.map(entry => node(entry.path, entry)), hasMore: result.truncated === true,
        nextOffset: result.next_offset };
    },
    async statFile(file) {
      const value = await request("stat", file);
      return { ...value, version: value.content_hash };
    },
    async readFile(file, { editing = false } = {}) {
      const format = /\.pdf$/i.test(file.name) ? "pdf"
        : /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(file.name) ? "image" : "text";
      const result = await bytes(file, format === "text" ? editing ? 4 * 1024 * 1024 : 1024 * 1024 : 20 * 1024 * 1024, format === "text");
      if (format !== "text") return { kind: format, blob: new Blob([result.data], { type: result.mediaType }),
        size: result.size, version: result.version, fileReference: result.fileReference };
      let content;
      try {
        if (result.data.subarray(0, 8192).includes(0)) throw new Error("binary");
        content = new TextDecoder("utf-8", { fatal: !result.truncated }).decode(result.data);
      } catch { return { kind: "binary", size: result.size, version: result.version, fileReference: result.fileReference }; }
      return { kind: "text", content, size: result.size, version: result.version, truncated: result.truncated,
        fileReference: result.fileReference,
        loadedBytes: result.data.length, writable: editing && result.writable && !result.truncated,
        canEdit: result.writable && result.size <= 4 * 1024 * 1024,
        loadFullContent: result.truncated && /\.html?$/i.test(file.name) && result.size <= 10 * 1024 * 1024
          ? async () => new TextDecoder().decode((await bytes(file, 10 * 1024 * 1024)).data) : undefined };
    },
    async enableEditing(record) {
      const file = await provider.readFile(record.node, { editing: true });
      if (file.kind !== "text" || !file.writable || file.truncated) throw new Error("此文件不可编辑。");
      const conflict = record.dirty && file.version !== record.file.version;
      return { file: record.dirty ? { ...file, content: record.file.content, version: record.file.version } : file,
        conflict, comparisonVersion: "", saveError: conflict ? "文件已变化，草稿已保留。请比较文件版本后保存。" : "" };
    },
    async writeFile(file, content, { version, operationId } = {}) {
      if (!version) throw new Error("保存文件必须提供原版本。");
      const result = await request("write", file, { content, expected_hash: version, operation_id: operationId }, "POST");
      return { version: result.content_hash, bytesWritten: new TextEncoder().encode(content).length };
    },
    async downloadFile(file) {
      const reader = await provider.openByteReader(file);
      const blob = await new Response(previewStream(reader)).blob();
      reader.dispose();
      Object.defineProperty(blob, "name", { value: file.name });
      return blob;
    },
    node, dispose() { disposed = true; }
  };
  return provider;
}
