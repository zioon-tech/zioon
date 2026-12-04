import { filePreviewFormat, previewStream } from "../../src/runtime/file-preview-source.mjs";
const node = (tag, _, className) => { const el = document.createElement(tag); if (className) el.className = className; return el; };
/** The player owns a scoped Service Worker; no global Workbench worker changes. */
export function mountStreamPlayer(container, file, name, { kind = file.kind, onComplete, onError, render } = {}) {
  const frame = node("iframe", undefined, "file-format-player");
  frame.title = name; frame.allow = "fullscreen"; frame.setAttribute("allowfullscreen", "");
  const token = crypto.randomUUID(), channel = new MessageChannel(), jobs = new Map();
  let disposed = false, view;
  const meta = { name, kind, size: file.reader.size, mime: file.format?.mime || filePreviewFormat(name).mime };
  const listener = event => {
    if (!disposed && event.source === frame.contentWindow && event.origin === location.origin &&
        event.data?.type === "FILE_PREVIEW_SOURCE" && event.data.token === token && render && !view) {
      view = render(frame.contentDocument, new URL("./content/"+token+"/"+encodeURIComponent(name), frame.src).href);
      return;
    }
    if (event.source !== frame.contentWindow || event.origin !== location.origin || event.data?.type !== "FILE_PREVIEW_READY" || disposed) return;
    frame.contentWindow.postMessage({ type: "FILE_PREVIEW_INIT", token, meta }, location.origin, [channel.port2]);
    if (!render) window.removeEventListener("message", listener);
  };
  channel.port1.onmessage = async ({ data }) => {
    if (data.type === "cancel") { jobs.get(data.id)?.abort(); jobs.delete(data.id); return; }
    if (data.type === "error") {
      frame.contentWindow?.postMessage({ type: "FILE_PREVIEW_ERROR", error: data.error }, location.origin);
      onError?.(new Error(data.error)); return;
    }
    if (data.type === "complete") { if (data.download) onComplete?.(); return; }
    if (data.type !== "read" || disposed) return;
    const cancellation = new AbortController(); jobs.set(data.id, cancellation);
    try {
      const bytes = await file.reader.read(data.offset, data.length, { signal: cancellation.signal });
      if (disposed || cancellation.signal.aborted) return;
      const buffer = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
      channel.port1.postMessage({ id: data.id, bytes: buffer }, [buffer]);
    } catch (error) {
      if (!disposed && !cancellation.signal.aborted) channel.port1.postMessage({ id: data.id, error: error.message });
    } finally { jobs.delete(data.id); }
  };
  window.addEventListener("message", listener);
  frame.src = "/file-preview/player.html"; container.append(frame);
  return { dispose() {
    if (disposed) return; disposed = true;
    window.removeEventListener("message", listener);
    for (const job of jobs.values()) job.abort(); jobs.clear();
    channel.port1.postMessage({ type: "dispose" }); channel.port1.close();
    view?.dispose?.(); frame.src = "about:blank"; frame.remove();
  } };
}
export async function downloadPreviewFile(file, name) {
  if (file.reader.blob) {
    const url = URL.createObjectURL(file.reader.blob), link = node("a"); link.href = url; link.download = name; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000); return;
  }
  if (typeof window.showSaveFilePicker === "function") {
    let handle;
    try { handle = await window.showSaveFilePicker({ suggestedName: name }); }
    catch (error) { if (error.name === "AbortError") return; throw error; }
    const destination = await handle.createWritable();
    await previewStream(file.reader).pipeTo(destination); return;
  }
  if (!navigator.serviceWorker || !window.isSecureContext) throw new Error("当前浏览器不支持文件流下载，请使用 HTTPS 地址或支持保存文件的浏览器。");
  const host = node("div"); host.style.display = "none"; document.body.append(host);
  await new Promise((resolve, reject) => {
    const player = mountStreamPlayer(host, file, name, { kind: "download",
      onComplete() { player.dispose(); host.remove(); resolve(); },
      onError(error) { player.dispose(); host.remove(); reject(error); } });
  });
}


// Stable, file-scoped services. The renderer never chooses a device, path or account.
export const previewServices = Object.freeze({
  mountMedia(container, file, name, render) {
    return mountStreamPlayer(container, file, name, { kind: "source", render });
  },
  spreadsheet: () => import("xlsx"),
  document: () => import("docx-preview")
});
