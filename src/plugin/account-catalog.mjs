import { createExtensionsClient } from "../../packages/runtime-client/src/extensions.mjs";

export async function readPluginArchive(file) {
  if (file.size > 4 * 1024 * 1024) throw new Error("插件 ZIP 超过 4 MiB，请先构建或拆分。");
  const { default: JSZip } = await import("jszip");
  const archive = await JSZip.loadAsync(await file.arrayBuffer());
  const entries = Object.values(archive.files).filter(entry => !entry.dir);
  if (entries.length > 65) throw new Error("插件包最多包含 64 个文件和清单。");
  let size = 0;
  const files = {};
  for (const entry of entries) {
    const name = entry.name;
    if (entry.unsafeOriginalName && entry.unsafeOriginalName !== name
      || !/^[a-zA-Z0-9_.\/-]+$/.test(name) || name.startsWith("/")
      || name.split("/").some(part => ["", ".", "..", "node_modules", ".git"].includes(part))
      || !/\.(mjs|js|cjs|json|md|txt|css|html)$/.test(name)) {
      throw new Error(`请打包为 JavaScript 与文本资源；不支持此文件：${name}`);
    }
    // Stream inflation with a hard limit; a small ZIP cannot allocate an
    // unbounded expanded buffer before the size check.
    const bytes = await new Promise((resolve, reject) => {
      const chunks = [];
      const stream = entry.internalStream("uint8array");
      stream.on("data", chunk => {
        size += chunk.length;
        if (size > 4 * 1024 * 1024) { stream.pause(); reject(new Error("解压后的插件超过 4 MiB。")); }
        else chunks.push(chunk);
      }).on("error", reject).on("end", () => {
        const out = new Uint8Array(chunks.reduce((n, chunk) => n + chunk.length, 0));
        let offset = 0;
        for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
        resolve(out);
      }).resume();
    });
    files[name] = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }
  const manifestPath = files["manifest.json"] ? "manifest.json" : "package.json";
  if (!files[manifestPath]) throw new Error("插件包缺少 manifest.json 或 package.json。");
  const manifest = JSON.parse(files[manifestPath]);
  if (manifestPath === "package.json" && !manifest.zion) throw new Error("package.json 缺少 zion 插件清单。");
  delete files[manifestPath];
  return { schemaVersion: 1, manifest, files };
}

/** Account mutations finish before the browser adopts new code. */
export function createAccountPluginCatalog({ baseUrl, manager, refresh, fetchImpl }) {
  const client = createExtensionsClient({ baseUrl, credentials: "include", ...(fetchImpl ? { fetchImpl } : {}) });
  const adoptions = new Map();
  const list = async query => {
    const snapshot = await client.snapshot();
    const needle = String(query || "").trim().toLowerCase();
    return { ...snapshot, entries: snapshot.entries.filter(entry => entry.kind === "plugin"
      && !entry.development && [entry.name, entry.id, entry.summary, entry.artifact?.plugin?.id]
        .join(" ").toLowerCase().includes(needle)) };
  };
  const resolve = (snapshot, id) => {
    const matches = snapshot.entries.filter(entry => entry.id === id || entry.artifact?.plugin?.id === id);
    if (matches.length !== 1) throw new Error(matches.length ? "存在多个同名插件，请使用扩展市场中的完整标识。" : "账号插件目录中未找到此插件。");
    return matches[0];
  };
  async function install(id, options = {}) {
    const snapshot = await client.snapshot(), entry = resolve(snapshot, id);
    const pluginId = entry.artifact?.plugin?.id;
    const current = pluginId && manager.get(pluginId);
    if (current && !["external", "account"].includes(manager.getPluginOrigin(current)))
      throw new Error("请先停止同名开发插件；内置插件不能被账号插件替换。");
    const result = await client.install(entry.id, { version: entry.version, digest: entry.digest, expectedRevision: snapshot.revision,
      ...(options.applicationDefault ? { applicationDefault: true, enabled: options.enabled !== false } : {}) });
    // Explicit import/install may adopt a previous browser-local copy, but only
    // for this account/listing. A failed fetch leaves that copy untouched.
    if (!result.skipped && current && manager.getPluginOrigin(current) === "external")
      adoptions.set(pluginId, { accountId: snapshot.accountId, listingId: entry.id });
    await refresh();
    return { ...result, id: entry.id, pluginId, name: entry.name };
  }
  return Object.freeze({
    list, install,
    canAdopt(plugin, entry, accountId) {
      const pending = adoptions.get(plugin.id);
      return manager.getPluginOrigin(plugin) === "external"
        && pending?.accountId === accountId && pending.listingId === entry.id;
    },
    async importFile(file) {
      const build = await readPluginArchive(file);
      const snapshot = await client.snapshot();
      const uploaded = await client.request("private-plugin-builds", {
        method: "POST", body: { build, expectedRevision: snapshot.revision }, timeoutMs: 60000
      });
      return install(uploaded.release.id);
    },
    async setEnabled(pluginId, enabled) {
      const local = manager.get(pluginId);
      if (local && local.origin !== "account") return enabled ? manager.enable(pluginId) : manager.disable(pluginId);
      const snapshot = await client.snapshot();
      if (local && local.accountInstallation?.accountId !== snapshot.accountId) throw new Error("账号已变化，请刷新插件列表。");
      const id = local?.accountInstallation?.listingId || resolve(snapshot, pluginId).id;
      await client.setEnabled(id, enabled, snapshot.revision);
      await refresh();
    },
    async uninstall(pluginId) {
      const local = manager.get(pluginId);
      if (local && local.origin !== "account") return manager.uninstall(pluginId);
      const snapshot = await client.snapshot();
      if (local && local.accountInstallation?.accountId !== snapshot.accountId) throw new Error("账号已变化，请刷新插件列表。");
      const id = local?.accountInstallation?.listingId || resolve(snapshot, pluginId).id;
      await client.uninstall(id, snapshot.revision);
      await refresh();
    }
  });
}
