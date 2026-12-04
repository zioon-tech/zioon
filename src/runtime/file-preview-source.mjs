const formats = {
  image: { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
    svg: "image/svg+xml", avif: "image/avif", bmp: "image/bmp" },
  video: { mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime" },
  audio: { mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg",
    flac: "audio/flac", opus: "audio/ogg" },
  pdf: { pdf: "application/pdf" },
  office: { xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
  archive: { zip: "application/zip", tar: "application/x-tar", gz: "application/gzip", tgz: "application/gzip" }
};
export function filePreviewFormat(name = "") {
  const extension = name.toLowerCase().split(".").pop();
  for (const [kind, extensions] of Object.entries(formats)) {
    if (extensions[extension]) return { kind, extension, mime: extensions[extension] };
  }
  return { kind: "text", extension, mime: "text/plain;charset=utf-8" };
}

export function validateFileRange(size, offset, length) {
  if (![size, offset, length].every(Number.isSafeInteger) || size < 0 || offset < 0 || length < 0
    || offset > size) throw new Error("文件读取范围无效。");
  return Math.min(length, size - offset);
}

/** Each source retains its own authority; consumers only see bounded bytes. */
export function createPreviewReader(stat, read, { assert = () => {}, maxChunk = 1048576, dispose = () => {} } = {}) {
  let closed = false;
  const check = signal => {
    signal?.throwIfAborted(); assert();
    if (closed) throw new Error("文件预览已关闭，请重新打开。");
  };
  return {
    ...stat, maxChunk,
    async read(offset, length, { signal } = {}) {
      check(signal);
      const wanted = validateFileRange(stat.size, offset, length), chunks = [];
      let loaded = 0;
      while (loaded < wanted) {
        check(signal);
        const count = Math.min(maxChunk, wanted - loaded);
        const result = await read(offset + loaded, count, { signal, version: stat.version });
        check(signal);
        const value = ArrayBuffer.isView(result) ? result : result.data;
        if (!ArrayBuffer.isView(value) || value.BYTES_PER_ELEMENT !== 1 || value.byteLength !== count
          || (result.version !== undefined && result.version !== stat.version)) {
          throw new Error("文件已变化或读取不完整，请重新打开。");
        }
        const data = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        chunks.push(data); loaded += data.length;
      }
      if (chunks.length === 1) return chunks[0];
      const bytes = new Uint8Array(loaded);
      let at = 0;
      for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
      return bytes;
    },
    dispose() { if (closed) return; closed = true; dispose(); }
  };
}

// Streaming is also used for downloads, with backpressure from the destination.
export function previewStream(reader, { signal } = {}) {
  let offset = 0, stopped = false;
  return new ReadableStream({
    async pull(controller) {
      if (stopped) return;
      try {
        if (offset === reader.size) { controller.close(); return; }
        const data = await reader.read(offset, Math.min(reader.maxChunk, reader.size - offset), { signal });
        if (stopped) return;
        offset += data.length; controller.enqueue(data);
      } catch (error) { if (!stopped) controller.error(error); }
    },
    cancel() { stopped = true; }
  });
}

export async function readPreviewFile(name, reader, { editing = false, writable = false, textLimit = 1048576 } = {}) {
  const format = filePreviewFormat(name), common = { size: reader.size, version: reader.version,
    reader, format, fileReference: reader.fileReference, disposePreviewResources: () => reader.dispose() };
  if (["video", "audio", "office", "archive"].includes(format.kind)) return { ...common, kind: format.kind };
  if (["pdf", "image"].includes(format.kind)) {
    // Native PDF viewers navigate in their own client, so use a bounded Blob
    // instead of the media worker URL tied to its originating iframe.
    if (!reader.blob && reader.size > 32 * 1048576) {
      if (format.kind === "image") return { ...common, kind: "image" };
      return { ...common, kind: "binary", message: "PDF 超过 32 MB，请下载后使用本地阅读器打开。" };
    }
    return { ...common, kind: format.kind, blob: reader.blob ||
      new Blob([await reader.read(0, reader.size)], {type:format.mime}) };
  }
  const data = await reader.read(0, Math.min(reader.size, textLimit));
  const truncated = data.length < reader.size;
  let content;
  try {
    if (data.subarray(0, 8192).includes(0)) throw new Error("binary");
    content = new TextDecoder("utf-8", { fatal: !truncated }).decode(data);
  } catch { return { ...common, kind: "binary", message: "此文件的编码或格式暂不支持预览，可以下载后打开。" }; }
  return { ...common, kind: "text", content, loadedBytes: data.length, truncated,
    writable: editing && writable && !truncated, canEdit: writable && reader.size <= textLimit,
    loadFullContent: truncated && /\.html?$/i.test(name) && reader.size <= 10485760
      ? async () => new TextDecoder().decode(await reader.read(0, reader.size)) : undefined };
}
