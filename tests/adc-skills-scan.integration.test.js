import { afterEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { createAdcSkillFilesystem } from "../extensions/dev.skills/adc-skill-filesystem.js";
import { scanSkillSources, loadSkillBody, cacheSkillBundleAtRuntime } from "../extensions/dev.skills/main.js";

const nodeId = `adc:erb_${"a".repeat(32)}`;
const otherNodeId = `adc:erb_${"b".repeat(32)}`;
const text = "---\nname: reviewer\ndescription: 审查代码\n---\n\nRead references/check.md.\n";
function fixture() {
  const files = new Map([["skills/reviewer/SKILL.md", text], ["skills/reviewer/references/check.md", "检查并发与恢复"]]);
  let denied = false, changed = false, badCursor = false;
  const release = vi.fn(), reads = [];
  const client = {
    feature: { maxFileChunkBytes: 7 },
    async stat(path) {
      if (denied) throw Object.assign(new Error("access revoked"), { code: "denied" });
      if (!files.has(path)) throw Object.assign(new Error("missing"), { code: "not_found" });
      return { kind: "file", size: new TextEncoder().encode(files.get(path)).length, version: changed ? "v2" : "v1" };
    },
    async readChunk(path, offset, limit) {
      reads.push(path);
      const bytes = new TextEncoder().encode(files.get(path)).slice(offset, offset + limit);
      return { data: bytes, bytes: bytes.length, version: changed ? "v2" : "v1" };
    },
    async list(path, { cursor }) {
      if (denied) throw Object.assign(new Error("access revoked"), { code: "denied" });
      if (badCursor) return { entries: [], nextCursor: "same" };
      if (path === "skills") return { entries: [{ name: "reviewer", kind: "directory" }], nextCursor: null };
      if (path === "skills/reviewer") return cursor
        ? { entries: [{ name: "references", kind: "directory" }], nextCursor: null }
        : { entries: [{ name: "SKILL.md", kind: "file" }], nextCursor: "page-two" };
      if (path === "skills/reviewer/references") return { entries: [{ name: "check.md", kind: "file" }], nextCursor: null };
      return { entries: [], nextCursor: null };
    }
  };
  const browser = { assert: vi.fn(), retain: () => release };
  const open = vi.fn(async id => ({ connection: client, metadata: {
    id: "wss_test", resourceBindingId: id, rootPath: "/project", label: "Build Mac"
  } }));
  const fs = createAdcSkillFilesystem({ browser, open });
  const values = new Map(Object.entries({
    "runtime.mode": "runtime", "runtime.baseUrl": "https://runtime.test",
    "skills.paths": ["/project/skills"],
    "skills.pathSources": [{ path: "/project/skills", nodeId, nodeLabel: "Build Mac" }]
  }));
  const state = { get: key => values.get(key), set: (key, value) => values.set(key, value) };
  window.zion = { state };
  vi.stubGlobal("crypto", webcrypto);
  const uploaded = [];
  vi.stubGlobal("fetch", vi.fn(async (url, options) => {
    expect(url).toBe("https://runtime.test/v1/skills/bundle");
    expect(options.credentials).toBe("include");
    const body = JSON.parse(options.body); uploaded.push(body);
    return Response.json({ skill: { ...body.skill, files: Object.keys(body.files),
      bundleRef: { digest: body.skill.contentHash }, runtimeCached: true } });
  }));
  return { fs, state, values, files, reads, uploaded, release, open, client, browser,
    revoke() { denied = true; }, change() { changed = true; }, repeatCursor() { badCursor = true; } };
}
afterEach(() => { delete window.zion; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("ADC skill scan with account bundle publication", () => {
  it("loads a cached body from the account without opening a device", async () => {
    const f = fixture();
    vi.stubGlobal("fetch", vi.fn(async url => {
      expect(String(url)).toContain("/v1/skills/file?name=reviewer");
      return Response.json({ attachment: { content: text, contentHash: "cached-hash" } });
    }));
    try {
      expect(await loadSkillBody({ id: "reviewer", bundleRef: { digest: "cached" }, contentHash: "cached-hash" })).toBe(text);
      expect(f.open).not.toHaveBeenCalled();
    } finally { f.fs.dispose(); }
  });
  it("checks identity after asynchronous hashing before publishing a bundle", async () => {
    const f = fixture();
    try {
      await expect(cacheSkillBundleAtRuntime({ id: "reviewer", sourceNodeId: nodeId },
        { "SKILL.md": text }, { assert() { throw new Error("account changed"); } })).rejects.toThrow("account changed");
      expect(f.uploaded).toEqual([]);
    } finally { f.fs.dispose(); }
  });
  it("reads paginated attachments and split UTF-8 from one directory connection", async () => {
    const f = fixture();
    try {
      const catalog = await scanSkillSources(f.state, f.fs);
      expect(catalog).toHaveLength(1);
      expect(catalog[0]).toMatchObject({ id: "reviewer", description: "审查代码", sourceNodeId: nodeId, body: text, runtimeCached: true });
      expect(f.uploaded[0].files).toEqual({ "SKILL.md": text, "references/check.md": "检查并发与恢复" });
      expect(f.open).toHaveBeenCalledOnce();
      expect(f.values.get("skills.scanWarnings")).toEqual([]);
    } finally { f.fs.dispose(); }
    expect(f.release).toHaveBeenCalledOnce();
  });
  it("retains the complete cached bundle and selection on revoked access", async () => {
    const f = fixture();
    try {
      await scanSkillSources(f.state, f.fs);
      f.values.set("skills.enabled", ["reviewer"]);
      const before = f.values.get("skills.catalog");
      f.revoke();
      expect(await scanSkillSources(f.state, f.fs)).toEqual(before);
      expect(f.values.get("skills.enabled")).toEqual(["reviewer"]);
      expect(f.values.get("skills.scanWarnings")).toMatchObject([{ code: "denied" }]);
      expect(f.uploaded).toHaveLength(1);
    } finally { f.fs.dispose(); }
  });
  it("never retargets a legacy source to an ADC directory with the same path", async () => {
    const f = fixture();
    f.values.set("skills.pathSources", [{ path: "/project/skills", nodeId: "old-node" }]);
    try {
      await scanSkillSources(f.state, f.fs);
      expect(f.open).not.toHaveBeenCalled();
      expect(f.uploaded).toEqual([]);
      expect(f.values.get("skills.scanWarnings")).toMatchObject([{ code: "skill-source-migration-required" }]);
    } finally { f.fs.dispose(); }
  });
  it("keeps another device's same-path source when this device scans successfully", async () => {
    const f = fixture();
    const old = { id: "other", sourcePath: "/project/skills/other", sourceNodeId: otherNodeId, body: "other device" };
    f.values.set("skills.sources", [{ nodeId: otherNodeId, paths: ["/project/skills"], catalog: [old] }]);
    try {
      expect((await scanSkillSources(f.state, f.fs)).map(s => s.id)).toEqual(["other", "reviewer"]);
    } finally { f.fs.dispose(); }
  });
  it("rejects an account change during reading before publishing or updating state", async () => {
    const f = fixture();
    const read = f.client.readChunk;
    f.client.readChunk = async (...args) => {
      const part = await read(...args);
      f.browser.assert.mockImplementation(() => { throw new Error("account changed"); });
      return part;
    };
    try {
      await expect(scanSkillSources(f.state, f.fs)).rejects.toThrow("account changed");
      expect(f.uploaded).toEqual([]);
      expect(f.values.get("skills.catalog")).toBeUndefined();
    } finally { f.fs.dispose(); }
  });
  it("rejects traversal, repeated cursors and concurrent file changes", async () => {
    const f = fixture();
    try {
      await expect(f.fs.read("/other/file", nodeId)).rejects.toThrow("所选设备目录");
      await expect(f.fs.read("/project/../file", nodeId)).rejects.toThrow("所选设备目录");
      f.repeatCursor();
      await expect(f.fs.list("/project/skills", nodeId)).rejects.toThrow("分页异常");
      const read = f.client.readChunk;
      f.client.readChunk = async (...args) => { const result = await read(...args); f.change(); return result; };
      await expect(f.fs.read("/project/skills/reviewer/SKILL.md", nodeId)).rejects.toThrow("读取时发生变化");
    } finally { f.fs.dispose(); }
  });
  it("scans a selected directory containing SKILL.md itself", async () => {
    const f = fixture();
    f.values.set("skills.paths", ["/project/skills/reviewer"]);
    f.values.set("skills.pathSources", [{ path: "/project/skills/reviewer", nodeId }]);
    try { expect((await scanSkillSources(f.state, f.fs)).map(s => s.id)).toEqual(["reviewer"]); }
    finally { f.fs.dispose(); }
  });
});
