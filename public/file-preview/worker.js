/* Byte transport for the trusted player only; file contents are never cached. */
const sources = new Map();
const chunkSize = 1048576;
function rangeFor(header, size) {
  if (!header) return { start: 0, end: size - 1, partial: false };
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2]) || size === 0) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] ? (match[2] ? Math.min(Number(match[2]), size - 1) : size - 1) : size - 1;
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && start <= end && start < size
    ? { start, end, partial: true } : null;
}
self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("message", event => {
  if (event.data?.type !== "FILE_PREVIEW_REGISTER" || !event.ports[0]) return;
  const { token, meta } = event.data;
  if (!/^[a-f0-9-]{36}$/.test(token) || !Number.isSafeInteger(meta?.size) || meta.size < 0) return;
  const port = event.ports[0], pending = new Map();
  const source = { clientId: event.source.id, meta, port, pending };
  sources.set(token, source);
  port.onmessage = ({ data }) => {
    if (data.type === "dispose") {
      sources.delete(token);
      for (const work of pending.values()) work.reject(new Error("文件预览已关闭。"));
      pending.clear(); port.close(); return;
    }
    const work = pending.get(data.id);
    if (!work) return;
    pending.delete(data.id);
    if (data.error) work.reject(new Error(data.error)); else work.resolve(data.bytes);
  };
  event.source.postMessage({ type: "FILE_PREVIEW_REGISTERED", token });
});
function read(source, offset, length, signal) {
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const done = (fn, value) => {
      clearTimeout(timeout); signal?.removeEventListener("abort", abort); fn(value);
    };
    const abort = () => {
      source.pending.delete(id); source.port.postMessage({ type: "cancel", id });
      done(reject, new Error("文件读取已取消。"));
    };
    const timeout = setTimeout(abort, 120000);
    source.pending.set(id, { resolve: value => done(resolve, value), reject: error => done(reject, error) });
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    source.port.postMessage({ type: "read", id, offset, length });
  });
}
self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith("/file-preview/content/")) return;
  event.respondWith((async () => {
    const token = url.pathname.split("/")[3], source = sources.get(token);
    if (!source || source.clientId !== event.clientId) return new Response("文件预览已关闭或来源已失效。", { status: 410 });
    const request = event.request, meta = source.meta;
    if (!["GET", "HEAD"].includes(request.method)) return new Response("", { status: 405 });
    const range = rangeFor(request.headers.get("range"), meta.size);
    if (!range) return new Response("", { status: 416, headers: { "content-range": `bytes */${meta.size}`, "cache-control": "no-store" } });
    const length = Math.max(0, range.end - range.start + 1);
    const headers = { "content-type": meta.mime || "application/octet-stream", "accept-ranges": "bytes",
      "content-length": String(length), "cache-control": "no-store", "x-content-type-options": "nosniff" };
    if (range.partial) headers["content-range"] = `bytes ${range.start}-${range.end}/${meta.size}`;
    if (url.searchParams.has("download")) headers["content-disposition"] = `attachment; filename*=UTF-8''${encodeURIComponent(meta.name)}`;
    if (request.method === "HEAD") return new Response(null, { status: range.partial ? 206 : 200, headers });
    const cancellation = new AbortController();
    request.signal.addEventListener("abort", () => cancellation.abort(), { once: true });
    let offset = range.start;
    const stream = new ReadableStream({
      async pull(controller) {
        if (cancellation.signal.aborted) return;
        if (offset > range.end) { controller.close(); source.port.postMessage({ type: "complete", download: url.searchParams.has("download") }); return; }
        try {
          const bytes = await read(source, offset, Math.min(chunkSize, range.end - offset + 1), cancellation.signal);
          if (cancellation.signal.aborted) return;
          if (!(bytes instanceof ArrayBuffer) || bytes.byteLength === 0) throw new Error("文件读取不完整。");
          offset += bytes.byteLength; controller.enqueue(new Uint8Array(bytes));
        } catch (error) {
          if (!cancellation.signal.aborted) controller.error(error);
          source.port.postMessage({ type: "error", error: error.message });
        }
      },
      cancel() { cancellation.abort(); }
    }, { highWaterMark: 0 });
    return new Response(stream, { status: range.partial ? 206 : 200, headers });
  })());
});
