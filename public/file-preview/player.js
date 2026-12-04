const main = document.querySelector("main");
const status = document.getElementById("status");
let initialized = false;
window.addEventListener("message", async event => {
  if (event.source !== parent || event.origin !== location.origin) return;
  if (event.data?.type === "FILE_PREVIEW_ERROR") {
    status.hidden = false; status.textContent = `文件读取失败：${event.data.error}`; return;
  }
  if (event.data?.type !== "FILE_PREVIEW_INIT" || initialized) return;
  initialized = true;
  const { token, meta } = event.data;
  try {
    await navigator.serviceWorker.register("./worker.js", { scope: "./", updateViaCache: "none" });
    const controlled = () => navigator.serviceWorker.controller?.scriptURL === new URL("./worker.js", location.href).href;
    if (!controlled()) await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { navigator.serviceWorker.removeEventListener("controllerchange", changed); reject(new Error("播放器初始化超时，请刷新后重试。")); }, 20000);
      const changed = () => {
        if (!controlled()) return;
        clearTimeout(timeout); navigator.serviceWorker.removeEventListener("controllerchange", changed); resolve();
      };
      navigator.serviceWorker.addEventListener("controllerchange", changed);
      changed();
    });
    const registered = new Promise(resolve => {
      const listener = ({ data }) => {
        if (data?.type === "FILE_PREVIEW_REGISTERED" && data.token === token) {
          navigator.serviceWorker.removeEventListener("message", listener); resolve();
        }
      };
      navigator.serviceWorker.addEventListener("message", listener);
    });
    navigator.serviceWorker.controller.postMessage({ type: "FILE_PREVIEW_REGISTER", token, meta }, [event.ports[0]]);
    await registered;
    const url = `./content/${token}/${encodeURIComponent(meta.name)}`;
    if (meta.kind === "download") {
      const link = document.createElement("a"); link.href = `${url}?download=1`; link.download = meta.name; link.click();
      return;
    }
    if (meta.kind === "source") {
      parent.postMessage({ type: "FILE_PREVIEW_SOURCE", token }, location.origin);
    }
  } catch (error) { status.textContent = `无法打开预览：${error.message}`; }
});
parent.postMessage({ type: "FILE_PREVIEW_READY" }, location.origin);
