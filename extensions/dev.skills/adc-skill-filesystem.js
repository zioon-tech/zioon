import { workbenchAdcWorkspace, openAdcWorkspace } from "../../src/runtime/workbench-adc-workspace.mjs";

const bindingId = nodeId => /^adc:erb_[a-f0-9]{32}$/.test(nodeId || "") ? nodeId.slice(4) : "";
const normalize = path => String(path || "").replace(/\\/g, "/").replace(/\/+$/, "") || "/";
function relative(root, path) {
  root = normalize(root);
  path = normalize(path);
  if (path.includes("\0") || path.split("/").some(p => p === "." || p === "..")
    || (path !== root && !path.startsWith(root === "/" ? "/" : `${root}/`))) {
    throw new Error("技能目录必须位于所选设备目录内。");
  }
  return path === root ? "" : path.slice(root === "/" ? 1 : root.length + 1);
}

/** Reads generic ADC files. Skill parsing and account caching belong to Zioon. */
export function createAdcSkillFilesystem({
  browser = workbenchAdcWorkspace(), open = openAdcWorkspace
} = {}) {
  const connections = new Map(), releases = [];
  let disposed = false;
  const assert = () => {
    browser.assert();
    if (disposed) throw new Error("技能扫描已结束，请重新扫描。");
  };
  async function connection(nodeId, path) {
    assert();
    const id = bindingId(nodeId);
    if (!id) throw Object.assign(new Error("此技能目录来自旧连接，请重新选择 ADC 目录；已缓存的技能仍可使用。"),
      { code: "skill-source-migration-required" });
    if (!connections.has(id)) connections.set(id, (async () => {
      const workspace = await open(id, { mode: "read-only" });
      assert();
      if (workspace.metadata.resourceBindingId !== id) throw new Error("技能目录来源已变化，请重新选择。");
      releases.push(browser.retain(workspace.metadata.id, "skills"));
      return workspace;
    })());
    const workspace = await connections.get(id);
    assert();
    return { client: workspace.connection, path: relative(workspace.metadata.rootPath, path), metadata: workspace.metadata };
  }
  return {
    assert,
    async resources() {
      const value = await browser.api("/v1/execution-resources");
      assert();
      return (value.resources || []).filter(r => r.provider === "adc" && r.state === "active");
    },
    async list(path, nodeId) {
      const { client, path: subpath, metadata } = await connection(nodeId, path);
      const entries = [], cursors = new Set();
      let cursor;
      do {
        const page = await client.list(subpath, { cursor, limit: 500 });
        assert();
        for (const entry of page.entries) {
          if (!entry.name || /[\\/\0]/.test(entry.name) || [".", ".."].includes(entry.name)) {
            throw new Error("设备返回了无效的技能文件名。");
          }
          entries.push({ path: `${normalize(path).replace(/\/$/, "")}/${entry.name}`,
            type: entry.kind === "directory" || entry.directory ? "dir" : "file" });
        }
        cursor = page.nextCursor;
        if (entries.length > 10_000 || (cursor && cursors.has(cursor)) || cursors.size >= 128) {
          throw new Error("技能目录过大或分页异常，请选择更具体的目录。");
        }
        if (cursor) cursors.add(cursor);
      } while (cursor);
      entries.nodeId = nodeId;
      entries.nodeLabel = metadata.label || nodeId;
      return entries;
    },
    async exists(path, nodeId) {
      const value = await connection(nodeId, path);
      try { await value.client.stat(value.path); assert(); return true; }
      catch (error) {
        // Revoked access, offline devices and invalid paths are not deletions.
        if (["not_found", "file_not_found", "ENOENT"].includes(error.code)) return false;
        throw error;
      }
    },
    async read(path, nodeId, maxBytes = 4 * 1024 * 1024) {
      const value = await connection(nodeId, path);
      const stat = await value.client.stat(value.path);
      if (stat.kind !== "file" || !Number.isSafeInteger(stat.size) || stat.size < 0 || stat.size > maxBytes) {
        throw new Error("技能文件超过大小限制。");
      }
      const bytes = new Uint8Array(stat.size);
      let offset = 0;
      while (offset < bytes.length) {
        const part = await value.client.readChunk(value.path, offset,
          Math.min(value.client.feature.maxFileChunkBytes, bytes.length - offset));
        assert();
        if (part.version !== stat.version || !part.bytes || part.bytes !== part.data.length
          || offset + part.bytes > bytes.length) throw new Error("技能文件在读取时发生变化，请重新扫描。");
        bytes.set(part.data, offset);
        offset += part.bytes;
      }
      const after = await value.client.stat(value.path);
      assert();
      if (after.version !== stat.version) throw new Error("技能文件在读取时发生变化，请重新扫描。");
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    },
    dispose() { disposed = true; for (const release of releases) release(); connections.clear(); }
  };
}

export function createSkillSourceSelect(input) {
  const select = document.createElement("select");
  select.className = input.className;
  select.style.cssText = input.style.cssText;
  select.setAttribute("aria-label", "技能所在的设备目录");
  const initial = document.createElement("option");
  initial.value = "";
  initial.textContent = "选择设备目录";
  select.append(initial);
  select.disabled = true;
  let resources = [];
  const fs = createAdcSkillFilesystem();
  void fs.resources().then(value => {
    resources = value;
    for (const resource of value) {
      const option = document.createElement("option");
      option.value = `adc:${resource.id}`;
      option.textContent = `${resource.label || resource.providerNodeId} · ${resource.rootPath}`;
      select.append(option);
    }
    initial.textContent = value.length ? "选择设备目录" : "请先在设备面板添加目录";
    select.disabled = !value.length;
  }).catch(error => { initial.textContent = error.message; }).finally(() => fs.dispose());
  select.addEventListener("change", () => {
    const resource = resources.find(r => `adc:${r.id}` === select.value);
    if (resource) input.value = resource.rootPath;
  });
  return { element: select, source() {
    const resource = resources.find(r => `adc:${r.id}` === select.value);
    if (!resource) throw new Error("请先选择技能所在的设备目录。");
    relative(resource.rootPath, input.value);
    return { path: normalize(input.value), nodeId: select.value, nodeLabel: resource.label || resource.providerNodeId };
  } };
}
