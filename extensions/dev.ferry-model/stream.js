import { Buffer } from "node:buffer";

/** Keep reading upstream while the device transport acknowledges small batches. */
export async function* batchModelStream(body, signal) {
  const reader = body.getReader(), queue = [];
  let bytes = 0, done = false, stopped = false, error, notify, room;
  const wake = () => { notify?.(); notify = undefined; };
  const onAbort = () => { wake(); room?.(); };
  signal.addEventListener("abort", onAbort, { once: true });
  const pump = (async () => {
    try {
      while (!stopped) {
        signal.throwIfAborted();
        if (bytes >= 65536 || queue.length >= 256) {
          await new Promise(resolve => { room = resolve; });
          room = undefined;
          continue;
        }
        const next = await reader.read();
        if (next.done) break;
        const chunk = Buffer.from(next.value);
        if (chunk.length > 512 * 1024) throw new Error("model_stream_chunk_limit");
        if (chunk.length) { queue.push(chunk); bytes += chunk.length; wake(); }
      }
    } catch (cause) { error = cause; }
    finally { done = true; wake(); }
  })();
  try {
    while (true) {
      signal.throwIfAborted();
      if (!bytes) {
        if (done) { if (error) throw error; break; }
        await new Promise(resolve => { notify = resolve; });
        continue;
      }
      if (!done && bytes < 24000) await new Promise(resolve => {
        const timer = setTimeout(finish, 25);
        function finish() { clearTimeout(timer); signal.removeEventListener("abort", finish); resolve(); }
        signal.addEventListener("abort", finish, { once: true });
        if (signal.aborted) finish();
      });
      signal.throwIfAborted();
      const output = Buffer.allocUnsafe(Math.min(bytes, 24000));
      let offset = 0;
      while (offset < output.length) {
        const first = queue[0], size = Math.min(first.length, output.length - offset);
        first.copy(output, offset, 0, size); offset += size; bytes -= size;
        if (size === first.length) queue.shift();
        else queue[0] = first.subarray(size);
      }
      room?.(); room = undefined;
      yield output;
    }
  } finally {
    stopped = true; room?.(); wake();
    signal.removeEventListener("abort", onAbort);
    await reader.cancel().catch(() => {});
    await pump;
    reader.releaseLock();
  }
}
