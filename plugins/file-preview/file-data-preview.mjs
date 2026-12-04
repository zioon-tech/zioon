/** CSV quotes and record boundaries survive chunk and UTF-8 boundaries. */
export async function* fileRecords(reader, { delimiter = ",", signal } = {}) {
  const decoder = new TextDecoder(), chunkSize = 65536;
  let value = "", row = [], quoted = false, quotePending = false, skipLF = false;
  for (let offset = 0; offset < reader.size;) {
    signal?.throwIfAborted();
    const data = await reader.read(offset, Math.min(chunkSize, reader.size - offset), { signal });
    offset += data.length;
    const text = decoder.decode(data, { stream: offset < reader.size }).replace(offset === data.length ? /^\uFEFF/ : /$^/, "");
    for (const character of text) {
      if (skipLF) { skipLF = false; if (character === "\n") continue; }
      if (quotePending) {
        quotePending = false;
        if (character === '"') { value += '"'; continue; }
        quoted = false;
      }
      if (quoted) {
        if (character === '"') quotePending = true; else value += character;
        continue;
      }
      if (character === '"' && !value) quoted = true;
      else if (character === delimiter) { row.push(value); value = ""; }
      else if (character === "\n" || character === "\r") {
        row.push(value); yield row; row = []; value = ""; skipLF = character === "\r";
      } else value += character;
      if (value.length > 1048576 || row.length > 10000) throw new Error("单条记录过大，请下载后查看。");
    }
  }
  if (quoted && !quotePending) throw new Error("CSV 引号未闭合，无法解析此文件。");
  if (value || row.length) yield [...row, value];
}
