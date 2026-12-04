import { describe, it, expect, vi } from "vitest";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { resolve } from "node:path";
import { createPreviewReader, filePreviewFormat, readPreviewFile, previewStream } from "../src/runtime/file-preview-source.mjs";
import { inspectZip, zipEntryBytes, inspectTar } from "../plugins/file-preview/file-archive-preview.mjs";
import { fileRecords } from "../plugins/file-preview/file-data-preview.mjs";
import { createAdcFileProvider } from "../src/runtime/adc-file-provider.mjs";
import JSZip from "jszip";
import { gzipSync } from "node:zlib";

function readerFor(data, maxChunk = 65536) {
  return createPreviewReader({ size: data.length, version: "v1" }, async (offset, length) => data.slice(offset, offset + length), { maxChunk });
}
const bytes = text => new TextEncoder().encode(text);
describe("preview classification and bounded reads", () => {
  it.each([
    ["PNG", "image"], ["jpg", "image"], ["jpeg", "image"], ["gif", "image"], ["webp", "image"], ["svg", "image"], ["avif", "image"],
    ["mp4", "video"], ["webm", "video"], ["mov", "video"], ["mp3", "audio"], ["wav", "audio"], ["m4a", "audio"],
    ["aac", "audio"], ["ogg", "audio"], ["flac", "audio"], ["pdf", "pdf"], ["xlsx", "office"], ["docx", "office"],
    ["pptx", "office"], ["zip", "archive"], ["tar", "archive"], ["tar.gz", "archive"], ["tgz", "archive"],
    ["md", "text"], ["html", "text"], ["csv", "text"], ["tsv", "text"], ["json", "text"], ["jsonl", "text"], ["yaml", "text"], ["py", "text"]
  ])("recognizes .%s", (extension, kind) => expect(filePreviewFormat(`a.${extension}`).kind).toBe(kind));
  it("opens 380 MB media without reading bytes and seeks directly to the requested range", async () => {
    const read = vi.fn(async (offset, length) => new Uint8Array(length).fill(offset % 251));
    const reader = createPreviewReader({ size: 380 * 1048576, version: "media-v1" }, read);
    const file = await readPreviewFile("recording.mp4", reader);
    expect(file.kind).toBe("video"); expect(read).not.toHaveBeenCalled();
    const data = await reader.read(300 * 1048576, 65536);
    expect(data.length).toBe(65536); expect(read).toHaveBeenCalledOnce();
    expect(read.mock.calls[0].slice(0, 2)).toEqual([300 * 1048576, 65536]);
  });
  it("keeps large structured files as bounded text prefixes and retains a ranged reader", async () => {
    const read = vi.fn(async (_offset, length) => new Uint8Array(length).fill(32));
    const file = await readPreviewFile("dataset.csv", createPreviewReader({ size: 380 * 1048576, version: "v1" }, read));
    expect(file).toMatchObject({ kind: "text", truncated: true, loadedBytes: 1048576 });
    expect(read.mock.calls.reduce((sum, call) => sum + call[1], 0)).toBe(1048576);
  });
  it("rejects incomplete bytes, changed versions, switched authority and closed readers", async () => {
    await expect(createPreviewReader({ size: 4, version: "v1" }, async () => new Uint8Array(3)).read(0, 4)).rejects.toThrow("不完整");
    await expect(createPreviewReader({ size: 4, version: "v1" }, async () => ({ data: new Uint8Array(4), version: "v2" })).read(0, 4)).rejects.toThrow("变化");
    let switched = false;
    const reader = createPreviewReader({ size: 4, version: "v1" }, async () => { switched = true; return new Uint8Array(4); }, { assert() { if (switched) throw new Error("account changed"); } });
    await expect(reader.read(0, 4)).rejects.toThrow("account changed");
    const closed = readerFor(bytes("abc")); closed.dispose(); await expect(closed.read(0, 1)).rejects.toThrow("已关闭");
  });
  it("cancels before another chunk and streams downloads without a file-size cap", async () => {
    const cancellation = new AbortController(), read = vi.fn(async (_offset, length) => { cancellation.abort(); return new Uint8Array(length); });
    await expect(createPreviewReader({ size: 100, version: "v1" }, read, { maxChunk: 10 }).read(0, 100, { signal: cancellation.signal })).rejects.toThrow();
    expect(read).toHaveBeenCalledOnce();
    const original = bytes("download完整文件");
    expect([...new Uint8Array(await new Response(previewStream(readerFor(original, 4))).arrayBuffer())]).toEqual([...original]);
  });
  it("uses the native ADC range API and retains its original session", async () => {
    const readChunk = vi.fn(async (_path, offset, length) => ({ data: new Uint8Array(length), bytes: length, version: "v1" }));
    const client = { onClose() {}, stat: async () => ({ size: 380 * 1048576, version: "v1" }), readChunk, feature: { maxFileChunkBytes: 1048576 } };
    const browser = { assert() {}, ticket: vi.fn(async () => ({ connection: client })) };
    const provider = createAdcFileProvider({ id: "original", rootPath: "/project", mode: "read-only" }, "adc:original", { browser });
    const file = await provider.openPreview({ path: "/project/clip.mp4", name: "clip.mp4" });
    expect(readChunk).not.toHaveBeenCalled(); await file.reader.read(300 * 1048576, 65536);
    expect(readChunk.mock.calls[0].slice(0, 3)).toEqual(["clip.mp4", 300 * 1048576, 65536]);
    expect(browser.ticket).toHaveBeenCalledWith("original");
    provider.dispose(); await expect(file.reader.read(0, 1)).rejects.toThrow("关闭");
  });
});

describe("data records and archive directories", () => {
  it("preserves CSV quotes, newlines, escaped quotes, BOM and multibyte UTF-8 at chunk boundaries", async () => {
    const rows = [];
    for await (const row of fileRecords(readerFor(bytes('\uFEFFname,value\r\n"中文","line1\nline2"\r\n"a""b","x,y"\n'), 2))) rows.push(row);
    expect(rows).toEqual([["name", "value"], ["中文", "line1\nline2"], ['a"b', "x,y"]]);
  });
  it("reads TSV records and reports malformed CSV records", async () => {
    const collect = async generator => { const rows = []; for await (const row of generator) rows.push(row); return rows; };
    expect(await collect(fileRecords(readerFor(bytes("a\tb\n1\t2")), { delimiter: "\t" }))).toEqual([["a", "b"], ["1", "2"]]);
    await expect(collect(fileRecords(readerFor(bytes('"bad')), {}))).rejects.toThrow("引号");
  });
  it("inspects ZIP directories from the tail and reads only an explicitly selected entry", async () => {
    const zip = new JSZip(); zip.file("dir/hello.txt", "hello中文"); zip.file("video.mp4", new Uint8Array(2 * 1048576));
    const data = await zip.generateAsync({ type: "uint8array", compression: "STORE" });
    const read = vi.fn(async (offset, length) => data.slice(offset, offset + length));
    const reader = createPreviewReader({ size: data.length, version: "v1" }, read);
    const entries = await inspectZip(reader);
    expect(entries.map(entry => entry.name)).toContain("dir/hello.txt");
    expect(read.mock.calls.reduce((sum, call) => sum + call[1], 0)).toBeLessThan(70000);
    expect(new TextDecoder().decode(await zipEntryBytes(reader, entries.find(entry => entry.name === "dir/hello.txt")))).toBe("hello中文");
    await expect(inspectZip(readerFor(bytes("not zip")))).rejects.toThrow("损坏");
  });
  it("validates compressed entries and rejects encrypted and oversized content", async () => {
    const zip = new JSZip(); zip.file("text.txt", "content".repeat(100));
    const reader = readerFor(await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" }));
    const [entry] = await inspectZip(reader);
    expect((await zipEntryBytes(reader, entry)).length).toBe(700);
    await expect(zipEntryBytes(reader, { ...entry, flags: 1 })).rejects.toThrow("加密");
    await expect(zipEntryBytes(reader, { ...entry, size: 40 * 1048576 })).rejects.toThrow("上限");
  });
  it("skips TAR payloads and inspects TAR.GZ without extracting files", async () => {
    const payload = new Uint8Array(1048576);
    const header = new Uint8Array(512), encode = (at, text) => header.set(bytes(text), at);
    encode(0, "recording.mp4"); encode(124, payload.length.toString(8).padStart(11, "0") + "\0");
    header[156] = 48; header.fill(32, 148, 156);
    encode(148, header.reduce((sum, value) => sum + value, 0).toString(8).padStart(6, "0") + "\0 ");
    const tar = new Uint8Array(512 + payload.length + 1024); tar.set(header); tar.set(payload, 512);
    const reads = vi.fn(async (at, length) => tar.slice(at, at + length));
    const entries = await inspectTar(createPreviewReader({ size: tar.length, version: "v1" }, reads));
    expect(entries[0]).toMatchObject({ name: "recording.mp4", size: payload.length });
    expect(reads.mock.calls.reduce((sum, call) => sum + call[1], 0)).toBe(1024);
    expect(await inspectTar(readerFor(new Uint8Array(gzipSync(tar))), { gzip: true })).toEqual(entries);
  });
});

async function workerFixture() {
  const handlers = new Map(), requests = [], token = "00000000-0000-4000-8000-000000000001";
  const source = { id: "player", postMessage() {} };
  const port = { close() {}, postMessage(data) {
    if (data.type !== "read") return;
    requests.push(data);
    queueMicrotask(() => port.onmessage({ data: { id: data.id, bytes: new Uint8Array(data.length).fill(data.offset % 251).buffer } }));
  } };
  const context = { self: { location: { origin: "https://preview.test" }, clients: { claim: async () => {} }, skipWaiting: async () => {},
    addEventListener: (name, callback) => handlers.set(name, callback) }, crypto: globalThis.crypto, Response, Request, ReadableStream,
    AbortController, ArrayBuffer, Uint8Array, URL, setTimeout, clearTimeout };
  vm.runInNewContext(await readFile(resolve("public/file-preview/worker.js"), "utf8"), context);
  handlers.get("message")({ source, ports: [port], data: { type: "FILE_PREVIEW_REGISTER", token, meta: { size: 380 * 1048576, mime: "video/mp4", name: "clip.mp4" } } });
  function fetch(headers = {}, method = "GET", clientId = "player") {
    let result;
    handlers.get("fetch")({ clientId, request: new Request(`https://preview.test/file-preview/content/${token}/clip.mp4`, { method, headers }),
      respondWith(value) { result = value; } });
    return result;
  }
  return { fetch, requests, port };
}
describe("native player HTTP byte-range transport", () => {
  it("returns HEAD metadata without reading any file bytes", async () => {
    const f = await workerFixture(), response = await f.fetch({}, "HEAD");
    expect(response.status).toBe(200); expect(response.headers.get("content-length")).toBe(String(380 * 1048576));
    expect(response.headers.get("accept-ranges")).toBe("bytes"); expect(f.requests).toHaveLength(0);
  });
  it("serves a distant seek with correct range metadata and byte integrity", async () => {
    const f = await workerFixture(), response = await f.fetch({ Range: "bytes=314572800-314638335" });
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe(`bytes 314572800-314638335/${380 * 1048576}`);
    const data = new Uint8Array(await response.arrayBuffer());
    expect(data).toEqual(new Uint8Array(65536).fill(314572800 % 251));
    expect(f.requests).toHaveLength(1); expect(f.requests[0].offset).toBe(314572800);
  });
  it.each(["bytes=999999999-", "bytes=9-3", "bytes=0-1,4-5", "bytes=-0"])("rejects invalid range %s without reads", async range => {
    const f = await workerFixture(), response = await f.fetch({ Range: range });
    expect(response.status).toBe(416); expect(f.requests).toHaveLength(0);
  });
  it("supports suffix ranges, prevents another client from accessing bytes and revokes closed previews", async () => {
    const f = await workerFixture(), response = await f.fetch({ Range: "bytes=-10" });
    expect((await response.arrayBuffer()).byteLength).toBe(10);
    expect(f.requests[0].offset).toBe(380 * 1048576 - 10);
    expect((await f.fetch({}, "HEAD", "another-account")).status).toBe(410);
    f.port.onmessage({ data: { type: "dispose" } });
    expect((await f.fetch({}, "HEAD")).status).toBe(410);
  });
  it("does not prefetch the whole media and stops reading after cancellation", async () => {
    const f = await workerFixture(), response = await f.fetch(), reader = response.body.getReader();
    expect(f.requests).toHaveLength(0); expect((await reader.read()).value.length).toBe(1048576);
    await reader.cancel(); expect(f.requests).toHaveLength(1);
  });
});
