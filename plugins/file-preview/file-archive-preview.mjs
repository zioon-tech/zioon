import { previewStream } from "../../src/runtime/file-preview-source.mjs";

const u16 = (bytes, at) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(at, true);
const u32 = (bytes, at) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(at, true);
const decode = bytes => new TextDecoder().decode(bytes);
const MAX_DIRECTORY = 16 * 1024 * 1024;
export async function inspectZip(reader, { signal } = {}) {
  const tailSize = Math.min(reader.size, 65557);
  const tail = await reader.read(reader.size - tailSize, tailSize, { signal });
  let end = -1;
  for (let at = tail.length - 22; at >= 0; at--) {
    if (u32(tail, at) === 0x06054b50 && at + 22 + u16(tail, at + 20) === tail.length) { end = at; break; }
  }
  if (end < 0) throw new Error("压缩包目录损坏或文件不完整。");
  if (u16(tail, end + 4) || u16(tail, end + 6)) throw new Error("暂不支持分卷 ZIP，请下载后打开。");
  const count = u16(tail, end + 10), length = u32(tail, end + 12), offset = u32(tail, end + 16);
  if (count === 65535 || length === 0xffffffff || offset === 0xffffffff) throw new Error("此 ZIP64 压缩包暂不支持目录预览，请下载后打开。");
  if (count > 10000 || length > MAX_DIRECTORY || offset + length > reader.size - 22) throw new Error("压缩包目录超过预览上限或已损坏，请下载后打开。");
  const directory = await reader.read(offset, length, { signal });
  const entries = [];
  let at = 0;
  for (let index = 0; index < count; index++) {
    if (at + 46 > length || u32(directory, at) !== 0x02014b50) throw new Error("压缩包目录无效。");
    const nameSize = u16(directory, at + 28), extra = u16(directory, at + 30), comment = u16(directory, at + 32);
    const next = at + 46 + nameSize + extra + comment;
    if (next > length) throw new Error("压缩包目录不完整。");
    const flags = u16(directory, at + 8);
    entries.push({ name: decode(directory.subarray(at + 46, at + 46 + nameSize)), flags,
      size: u32(directory, at + 24), compressedSize: u32(directory, at + 20),
      method: u16(directory, at + 10), offset: u32(directory, at + 42), directory: directory[at + 46 + nameSize - 1] === 47 });
    at = next;
  }
  return entries;
}
export async function zipEntryBytes(reader, entry, { signal, maxBytes = 32 * 1024 * 1024 } = {}) {
  if (!entry || entry.directory) throw new Error("压缩包中找不到此文件。");
  if (entry.flags & 1) throw new Error("此压缩包已加密，请下载后打开。");
  if (entry.size > maxBytes || entry.compressedSize > maxBytes) throw new Error("压缩包内容超过预览上限。");
  const header = await reader.read(entry.offset, 30, { signal });
  if (u32(header, 0) !== 0x04034b50) throw new Error("压缩包内容已损坏。");
  const start = entry.offset + 30 + u16(header, 26) + u16(header, 28);
  const compressed = await reader.read(start, entry.compressedSize, { signal });
  let result;
  if (entry.method === 0) result = compressed;
  else if (entry.method === 8) {
    const { inflateSync } = await import("fflate");
    result = inflateSync(compressed, { out: new Uint8Array(entry.size) });
  } else throw new Error("此 ZIP 压缩方式暂不支持预览。");
  if (result.length !== entry.size) throw new Error("压缩包内容长度无效。");
  return result;
}
const tarText = bytes => decode(bytes).split("\0")[0].trim();
const tarSize = bytes => {
  if (bytes[0] & 128) {
    let value = BigInt(bytes[0] & 127);
    for (const byte of bytes.subarray(1)) value = (value << 8n) | BigInt(byte);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("TAR 文件大小超出预览范围。");
    return Number(value);
  }
  const value = parseInt(tarText(bytes) || "0", 8);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("TAR 目录无效。");
  return value;
};
function tarHeader(header) {
  if (header.every(byte => byte === 0)) return null;
  const checksum = tarSize(header.subarray(148, 156));
  const actual = header.reduce((sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte), 0);
  if (checksum !== actual) throw new Error("TAR 目录校验失败。");
  const prefix = tarText(header.subarray(345, 500)), name = tarText(header.subarray(0, 100));
  return { name: prefix ? `${prefix}/${name}` : name, size: tarSize(header.subarray(124, 136)),
    type: String.fromCharCode(header[156]), directory: header[156] === 53 };
}
export async function inspectTar(reader, { gzip = false, signal } = {}) {
  let offset = 0, scanned = 0, sequential, buffer = new Uint8Array(), consumed = 0;
  const MAX_SCAN = 512 * 1024 * 1024;
  if (gzip) sequential = previewStream(reader, { signal }).pipeThrough(new DecompressionStream("gzip")).getReader();
  async function read(at, count) {
    if (!sequential) return reader.read(at, count, { signal });
    if (at < consumed) throw new Error("TAR 读取位置无效。");
    while (consumed + buffer.length < at + count) {
      signal?.throwIfAborted();
      const { done, value } = await sequential.read();
      if (done) throw new Error("TAR.GZ 文件不完整。");
      scanned += value.length;
      if (scanned > MAX_SCAN) throw new Error("TAR.GZ 解压扫描已达到 512 MB，请下载后查看完整目录。");
      const wanted = Math.max(0, at - consumed);
      if (wanted >= buffer.length) { consumed += buffer.length; buffer = new Uint8Array(); }
      const joined = new Uint8Array(buffer.length + value.length); joined.set(buffer); joined.set(value, buffer.length); buffer = joined;
      const discard = Math.min(buffer.length, Math.max(0, at - consumed));
      buffer = buffer.subarray(discard); consumed += discard;
    }
    const bytes = buffer.slice(at - consumed, at - consumed + count);
    const discard = at - consumed + count; buffer = buffer.subarray(discard); consumed += discard;
    return bytes;
  }
  const entries = [];
  let longName = "", attributes = {};
  try {
    while (entries.length < 10000 && (gzip || offset + 512 <= reader.size)) {
      const header = tarHeader(await read(offset, 512));
      if (!header) return entries;
      const start = offset + 512;
      if (!gzip && start + header.size > reader.size) throw new Error("TAR 文件不完整。");
      if (["L", "x", "g"].includes(header.type)) {
        if (header.size > 1048576) throw new Error("TAR 文件名元数据过大。");
        const text = decode(await read(start, header.size));
        if (header.type === "L") longName = text.replace(/\0.*$/s, "");
        else {
          for (const line of text.split("\n")) {
            const match = /^\d+ ([^=]+)=(.*)$/.exec(line);
            if (match) attributes[match[1]] = match[2];
          }
        }
      } else {
        entries.push({ ...header, name: attributes.path || longName || header.name });
        longName = ""; attributes = {};
      }
      offset = start + Math.ceil(header.size / 512) * 512;
    }
    if (entries.length >= 10000) throw new Error("压缩包包含超过 10000 个条目，请下载后查看完整目录。");
    return entries;
  } finally { await sequential?.cancel().catch(() => {}); }
}
