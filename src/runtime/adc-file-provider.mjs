import { workbenchAdcWorkspace } from "./workbench-adc-workspace.mjs";
import { createPreviewReader, filePreviewFormat, readPreviewFile, previewStream } from "./file-preview-source.mjs";
export function adcRelativePath(rootPath, path) {
  const root = String(rootPath).replace(/\/$/, "") || "/";
  const raw = String(path || "");
  const relative = raw === root ? "" : raw.startsWith("/") ? (
    root === "/" ? raw.slice(1) : raw.startsWith(`${root}/`) ? raw.slice(root.length + 1) : null
  ) : raw;
  if (relative === null || relative.includes("\\") || relative.includes("\0")
    || relative.split("/").some(part => part === ".." || part === "." || (part === "" && relative !== ""))) {
    throw new Error("路径必须位于所选 ADC 工作区内。");
  }
  return relative;
}
const key = (id, path) => `adc-file:${encodeURIComponent(id)}:${encodeURIComponent(path)}`;
const textOnly = client => typeof client.readText === "function" && typeof client.readChunk !== "function";
const mimeFor = name => {
  const ext = String(name).split(".").pop().toLowerCase();
  return ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
    webp: "image/webp", pdf: "application/pdf" })[ext] || "";
};

export function createAdcFileProvider(metadata, sourceId, { browser = workbenchAdcWorkspace() } = {}) {
  let opened, disposed = false;
  const release = browser.retain?.(metadata.id, "files");
  async function connection() {
    if (disposed) throw new Error("文件连接已关闭，请重新打开目录。");
    browser.assert();
    if (!opened) opened = browser.ticket(metadata.id).then(workspace => {
      workspace.connection.onClose(() => { opened = null; });
      return workspace;
    }).catch(error => { opened = null; throw error; });
    const workspace = await opened;
    if (disposed) throw new Error("文件连接已关闭，请重新打开目录。");
    browser.assert();
    return workspace.connection;
  }
  function node(path, entry = {}) {
    return { ...entry, key: key(metadata.id, path), sourceId: `adc:${metadata.id}`, provider: "adc", workspaceSessionId: metadata.id,
      resourceBindingId: metadata.resourceBindingId, generation: metadata.generation,
      target: metadata.target,
      path: `${metadata.rootPath.replace(/\/$/, "")}/${path}`.replace(/\/$/, "") || "/",
      relativePath: path, name: entry.name || metadata.label || metadata.rootPath,
      kind: entry.kind === "directory" || entry.directory || path === "" ? "directory" : "file", rootKey: key(metadata.id, "") };
  }
  async function bytes(path, maxBytes, prefix = false) {
    const client = await connection(), stat = await client.stat(path);
    if (stat.size > maxBytes && !prefix) throw new Error("文件超过当前预览大小限制。");
    const wanted = Math.min(stat.size, maxBytes), chunks = []; let offset = 0, version = stat.version;
    while (offset < wanted) {
      const part = await client.readChunk(path, offset, Math.min(client.feature.maxFileChunkBytes, wanted - offset));
      if (part.version !== version) throw new Error("文件在读取期间发生变化，请重新打开。");
      if (!part.bytes) throw new Error("文件读取未取得进展，请重试。");
      chunks.push(part.data); offset += part.bytes;
    }
    const data = new Uint8Array(offset); let at = 0;
    for (const chunk of chunks) { data.set(chunk, at); at += chunk.length; }
    browser.assert();
    if (disposed) throw new Error("文件连接已关闭。");
    return { data, size: stat.size, version, writable: metadata.mode === "read-write" && stat.writable,
      truncated: offset < stat.size };
  }
  const provider = {
    async openPreview(file) {
      const client = await connection(), format = filePreviewFormat(file.name);
      if (textOnly(client)) {
        if (format.kind !== "text") return { kind: "binary", message: "此设备当前只有文本文件工具，尚未提供二进制文件流。请恢复 ADC Workspace 连接后打开。", size: file.size };
        return provider.readFile(file);
      }
      const path = adcRelativePath(metadata.rootPath, file.path), stat = await client.stat(path);
      const reader = createPreviewReader(stat, async (offset, length) => {
        const active = await connection();
        return active.readChunk(path, offset, length);
      }, { maxChunk: Math.min(client.feature.maxFileChunkBytes, 1048576),
        assert() { browser.assert(); if (disposed) throw new Error("文件连接已关闭。"); } });
      try {
        return await readPreviewFile(file.name, reader, { editing: metadata.mode === "read-write", writable: stat.writable });
      } catch (error) { reader.dispose(); throw error; }
    },
    async listRoots({ paths = [] } = {}) {
      const relativePaths = [...new Set(paths.map(path => adcRelativePath(metadata.rootPath, path)))];
      return (relativePaths.length ? relativePaths : [""]).map(path => node(path, {
        directory: true, name: path ? path.split("/").pop() : metadata.label || metadata.rootPath
      }));
    },
    async statFile(file) {
      const client = await connection();
      const path = adcRelativePath(metadata.rootPath, file.path);
      const result = textOnly(client) ? await client.readText(path, 1048576) : await client.stat(path);
      browser.assert();
      if (disposed) throw new Error("文件连接已关闭，请重新打开目录。");
      return result;
    },
    async listChildren(parent, { offset = 0, limit = 120 } = {}) {
      const client = await connection(), path = adcRelativePath(metadata.rootPath, parent.path);
      // The UI uses numeric offsets; SDK pagination uses its bounded cursor.
      let cursor, seen = 0;
      while (true) {
        const page = await client.list(path, { cursor, limit: Math.min(500, limit) });
        browser.assert();
        if (seen >= offset) return { children: page.entries.map(entry => node(path ? `${path}/${entry.name}` : entry.name, entry)),
          hasMore: Boolean(page.nextCursor), nextOffset: seen + page.entries.length };
        seen += page.entries.length;
        if (!page.nextCursor) return { children: [], hasMore: false, nextOffset: seen };
        cursor = page.nextCursor;
      }
    },
    async readFile(file) {
      const path = adcRelativePath(metadata.rootPath, file.path), mime = mimeFor(file.name);
      const client = await connection();
      if (textOnly(client)) {
        if (mime) throw new Error("当前 ADC 服务仅提供文本读取，此文件需要设备文件流支持。");
        const result = await client.readText(path, 1048576);
        browser.assert();
        if (disposed) throw new Error("文件连接已关闭。");
        if (result.content.slice(0, 8192).includes("\0")) return { kind: "binary", size: result.size, version: result.version };
        return { ...result, kind: "text", writable: metadata.mode === "read-write" && result.writable === true && !result.truncated,
          loadFullContent: result.truncated && /\.html?$/i.test(file.name)
            ? async () => {
              const full = await client.readText(path, 10485760);
              if (full.truncated) throw new Error("文件超过当前服务的读取上限。");
              return full.content;
            } : undefined };
      }
      const result = await bytes(path, mime ? 20 * 1024 * 1024 : 1024 * 1024, !mime);
      if (mime) return { kind: mime === "application/pdf" ? "pdf" : "image",
        blob: new Blob([result.data], { type: mime }), size: result.size, version: result.version };
      if (result.data.subarray(0, 8192).includes(0)) return { kind: "binary", size: result.size, version: result.version };
      let content;
      try { content = new TextDecoder("utf-8", { fatal: !result.truncated }).decode(result.data); }
      catch { return { kind: "binary", size: result.size, version: result.version }; }
      return { kind: "text", content, size: result.size,
        version: result.version, writable: result.writable && !result.truncated,
        truncated: result.truncated, loadedBytes: result.data.length,
        loadFullContent: result.truncated && /\.html?$/i.test(file.name) && result.size <= 10 * 1024 * 1024
          ? async () => new TextDecoder().decode((await bytes(path, 10 * 1024 * 1024)).data) : undefined };
    },
    async downloadFile(file) {
      const client = await connection();
      if (textOnly(client)) {
        if (mimeFor(file.name)) throw new Error("当前 ADC 服务仅提供文本读取，此文件需要设备文件流支持。");
        const result = await client.readText(adcRelativePath(metadata.rootPath, file.path), 10485760);
        if (result.truncated) throw new Error("文件超过当前服务的读取上限。");
        const blob = new Blob([result.content], { type: "text/plain;charset=utf-8" });
        Object.defineProperty(blob, "name", { value: file.name }); return blob;
      }
      const preview = await provider.openPreview(file);
      const blob = await new Response(previewStream(preview.reader)).blob();
      preview.reader.dispose();
      Object.defineProperty(blob, "name", { value: file.name }); return blob;
    },
    async writeFile(file, data, { version, createOnly = false, signal, onProgress } = {}) {
      if (metadata.mode !== "read-write") throw new Error("此文件当前为只读，请点击编辑后保存。");
      if (!createOnly && !version) throw new Error("保存文件必须提供原版本。");
      const client = await connection(), path = adcRelativePath(metadata.rootPath, file.path);
      if (textOnly(client)) {
        signal?.throwIfAborted();
        const content = typeof data === "string" ? data : data instanceof Blob
          ? new TextDecoder("utf-8", { fatal: true }).decode(await data.arrayBuffer())
          : new TextDecoder("utf-8", { fatal: true }).decode(data);
        signal?.throwIfAborted();
        const result = await client.writeText(path, content, { ifMatch: version, createOnly });
        browser.assert();
        if (disposed) throw new Error("文件连接已关闭，保存结果请在设备上确认。");
        return result;
      }
      if (typeof data === "string") data = new TextEncoder().encode(data);
      const result = data instanceof Blob
        ? await client.writeBlob(path, data, { ifMatch: version, createOnly, signal, onProgress })
        : await client.writeBytes(path, data, { ifMatch: version, createOnly });
      browser.assert();
      if (disposed) throw new Error("文件连接已关闭，保存结果请在设备上确认。");
      return result;
    },
    dispose() { disposed = true; release?.(); opened = null; }
  };
  return provider;
}

/** Escalation never writes, and keeps the draft against its original version. */
export async function enableAdcFileEditing(tab, { openWorkspace, providerFor, assert = () => {} }) {
  assert();
  const opened = await openWorkspace(tab.node.resourceBindingId, { mode: "read-write" });
  assert();
  const original = tab.node.target, current = opened.metadata.target;
  const sameTarget = original && current && ["provider", "resourceBindingId", "providerNodeId", "rootId", "connectionGeneration", "revision"]
    .every(key => original[key] === current[key]);
  if (opened.metadata.resourceBindingId !== tab.node.resourceBindingId
    || (original ? !sameTarget : opened.metadata.generation !== tab.node.generation))
    throw new Error("目录或设备已变化，请重新打开文件。");
  const node = { ...tab.node, sourceId: `adc:${opened.metadata.id}`, workspaceSessionId: opened.metadata.id,
    generation: opened.metadata.generation, target: current };
  const file = await providerFor(node.sourceId).readFile(node);
  assert();
  if (file.kind !== "text" || !file.writable || file.truncated) throw new Error("此文件不可编辑。");
  const conflict = Boolean(tab.dirty && tab.file.version !== file.version);
  return { node, file: tab.dirty ? { ...file, content: tab.file.content, version: tab.file.version } : file,
    conflict, comparisonVersion: "", connectionClosed: false,
    saveError: conflict ? "文件已变化，草稿已保留。请比较设备版本后保存。" : "" };
}
