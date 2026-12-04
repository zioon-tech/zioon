import { batchModelStream } from "./stream.js";

export const runtimePluginApiVersion = 2;
// Reuse the existing execution-device shim. Its upstream credentials stay on
// that device; no key or SSH tunnel is supplied by the Workbench.
const ENDPOINT = "http://127.0.0.1:8782/v1/chat/completions";
const upstreamModels = [
  ["claude-gpt-6-2-sol", "Ferry GPT-6.2 Sol", 475000],
  ["claude-gpt-6-2-sol-max[1m]", "Ferry GPT-6.2 Sol Max 1M", 1000000],
  ["claude-gpt-6-1-sol", "Ferry GPT-6.1 Sol", 475000],
  ["claude-gpt-6-1-sol-max[1m]", "Ferry GPT-6.1 Sol Max 1M", 1000000],
  ["claude-gpt-6-astra-max[1m]", "Ferry GPT-6 Astra Max 1M", 1000000],
  ["claude-gpt-5-6-sol", "Ferry GPT-5.6 Sol", 272000],
  ["claude-gpt-5-6-sol-max[1m]", "Ferry GPT-5.6 Sol Max 1M", 1000000],
  ["claude-gpt-5-5", "Ferry GPT-5.5", 272000]
];
const localId = id => id.replace("[1m]", "-1m");
const upstreamIds = new Map(upstreamModels.map(([id]) => [localId(id), id]));
export const FERRY_MODELS = Object.freeze(upstreamModels.map(([id, name, contextWindow]) => ({
  id: localId(id), name, contextWindow, supportsStreaming: true, supportsTools: true, supportsImages: true
})));

export function activateRuntimePlugin(context) {
  const registration = context.models.registerProvider({
    id: "ferry", models: FERRY_MODELS,
    async request(input, ctx) {
      const model = upstreamIds.get(input.model);
      if (!model) throw new Error("ferry_model_unavailable");
      const response = await fetch(ENDPOINT, {
        method: "POST", redirect: "error", signal: ctx.abortSignal,
        headers: { "content-type": "application/json", accept: input.stream ? "text/event-stream" : "application/json" },
        body: JSON.stringify({ ...input, model, max_tokens: input.max_tokens ?? 8192 })
      });
      if (input.stream && response.ok
        && response.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream")) {
        return { status: response.status, headers: response.headers,
          body: batchModelStream(response.body, ctx.abortSignal) };
      }
      return response;
    }
  });
  return { dispose: () => registration.dispose() };
}
