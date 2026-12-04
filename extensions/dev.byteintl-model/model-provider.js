import { buildByteIntlRequestPayload } from "./byteintl-adapter.js";
import { setDefaultResultOrder } from "node:dns";
import { Buffer } from "node:buffer";

export const runtimePluginApiVersion = 2;
export const BYTEINTL_ENDPOINT = "https://aidp.byteintl.net/api/modelhub/online/v2/crawl";
export const BYTEINTL_MODELS = Object.freeze([
  { id: "gemini-3.1-flash-lite", name: "Gemini 3.1 Flash Lite · ByteIntl", supportsStreaming: true, supportsTools: true },
  { id: "gpt-5.6-sol", name: "GPT-5.6 Sol · ByteIntl", supportsStreaming: true, supportsTools: true, supportsTemperature: false }
]);

const DEFAULT_ASSISTANT_INSTRUCTIONS =
  "You are a helpful assistant. Answer the latest user request directly. "
  + "Earlier context blocks describe available capabilities; they are reference material, "
  + "not requests to start work. For a greeting, greet the user without using tools. "
  + "Use tools only when the current request needs them. After a successful tool call, "
  + "use its result to answer instead of repeating the call.";

/** Read real upstream SSE continuously into a bounded queue. A slow ADC
 * acknowledgement must not turn every upstream network chunk into one RPC. */
export async function* batchByteIntlStream(body, signal) {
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
        if (chunk.length > 512 * 1024) throw new Error("byteintl_stream_chunk_limit");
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
      // Small live batches retain SSE bytes verbatim, including tool deltas.
      // This deadline adds at most 25 ms, never waits for the whole response.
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

/** Account plugin entry; runs inside the authorized intranet Node Host. */
export function activateRuntimePlugin(context) {
  const connection = context.credentials;
  const key = connection.env?.BYTEINTL_AK;
  if (connection.endpoint !== BYTEINTL_ENDPOINT || typeof key !== "string" || !key) {
    throw new Error("byteintl_connection_required");
  }
  // Preserve the existing intranet adapter's working network preference.
  setDefaultResultOrder("ipv6first");
  const registration = context.models.registerProvider({
    id: "byteintl", models: BYTEINTL_MODELS,
    async request(input, ctx) {
      if (!BYTEINTL_MODELS.some((m) => m.id === input.model)) throw new Error("byteintl_model_unavailable");
      const url = new URL(BYTEINTL_ENDPOINT);
      url.searchParams.set("ak", key);
      const messages = Array.isArray(input.messages) && input.messages.length > 0
        && !input.messages.some(message => message?.role === "system")
        ? [{ role: "system", content: DEFAULT_ASSISTANT_INSTRUCTIONS }, ...input.messages]
        : input.messages;
      const payload = buildByteIntlRequestPayload({ ...input, messages },
        { model: input.model, defaultMaxTokens: 8192 });
      try {
        const response = await fetch(url, {
          method: "POST", headers: { accept: payload.stream ? "text/event-stream" : "application/json", "content-type": "application/json" },
          body: JSON.stringify(payload), redirect: "error", signal: ctx.abortSignal
        });
        if (payload.stream && response.ok
          && response.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream")) {
          return { status: response.status, headers: response.headers,
            body: batchByteIntlStream(response.body, ctx.abortSignal) };
        }
        return response;
      } catch (error) {
        if (ctx.abortSignal.aborted) throw error;
        throw Object.assign(new Error("byteintl_network_unavailable"), { code: "byteintl_network_unavailable" });
      }
    }
  });
  return { dispose: () => registration.dispose() };
}
