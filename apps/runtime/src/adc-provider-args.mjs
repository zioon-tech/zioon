import { createHash } from "node:crypto";
import { resourceError } from "./execution-resource-store.mjs";

// Match the official ADC MCP tool identifier, without treating call arguments
// as a tool's inputSchema (which has a separate 128 KiB definition limit).
export const isAdcProviderTool = tool => typeof tool === "string" && tool.length <= 255
  && /^mcp\.[a-z0-9][a-z0-9_-]{1,63}\.[a-z0-9][a-z0-9_-]{0,63}\.[a-f0-9]{8}$/.test(tool);

// ADC receipts use localeCompare key ordering, including numeric/Unicode keys.
// Do not reuse adcHash: it orders keys differently for durable local identities.
const canonicalJson = value => Array.isArray(value)
  ? `[${value.map(canonicalJson).join(",")}]`
  : value && typeof value === "object"
    ? `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`
    : JSON.stringify(value);

const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));

export function normalizeAdcProviderArgs(tool, input) {
  if (!isAdcProviderTool(tool)) throw resourceError("adc_provider_tool_invalid", 422);
  if (!isRecord(input)) throw resourceError("adc_provider_arguments_invalid", 422);
  let args;
  try {
    // Hash exactly the JSON sent by the transport: omit undefined object fields
    // and apply JSON serialization before canonicalizing the receipt payload.
    // Match the official record parser's exclusion of the prototype setter.
    const record = Object.fromEntries(Object.entries(input).filter(([key]) => key !== "__proto__"));
    args = JSON.parse(JSON.stringify(record));
    if (!isRecord(args)) throw new Error("Arguments must remain a JSON object.");
    return { args, argsHash: `sha256:${createHash("sha256").update(canonicalJson(args)).digest("hex")}` };
  } catch {
    throw resourceError("adc_provider_arguments_invalid", 422);
  }
}
