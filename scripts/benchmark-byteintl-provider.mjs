import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";

// Real public CLI + existing scoped Agent grant. This measures the Provider
// component; it does not replace the authenticated Workbench/OAuth benchmark.
const repository = resolve(import.meta.dirname, "..");
const directory = resolve(repository, "../../BYTEINTL-ADC-20261128/evidence");
const ready = JSON.parse(await readFile(join(tmpdir(), "zioon-byteintl-workbench-20261128/ready.json"), "utf8"));
const artifact = JSON.parse(await readFile(join(repository, ".migration-build/byteintl-account-v025-20261128.json"), "utf8"));
const original = JSON.parse(await readFile(join(directory, "original-workbench-model-request.json"), "utf8")).event.data.payload;
const cli = promisify(execFile);
async function command(args) {
  try {
    const { stdout } = await cli("adc", [...args, "--json"], { timeout: 45000, maxBuffer: 2 * 1024 * 1024 });
    return JSON.parse(stdout);
  } catch (error) {
    try {
      const result = JSON.parse(error.stdout);
      if (result.invocationId && result.status) return result;
    } catch {}
    throw new Error("Public ADC CLI failed; inspect this benchmark's saved checkpoint.");
  }
}
const catalog = await command(["tool", "list"]);
const devices = await command(["node", "list"]);
const node = devices.nodes?.find(node => node.nodeId === ready.providerNodeId && node.online);
if (!node?.capability?.roots?.some(root => root.rootId === "root_device" && root.path === "/"))
  throw new Error("The authorized Provider root is unavailable.");
const tools = Object.fromEntries((node.capability.tools || []).filter(tool =>
  tool.provider?.providerId === "zioon-preview" && catalog.tools.some(allowed => allowed.name === tool.name))
  .map(tool => [tool.provider.sourceToolName, tool.name]));
const key = randomUUID(), rows = [];
await mkdir(directory, { recursive: true });
const file = join(directory, `provider-latency-${key}.json`);
const save = () => writeFile(file, JSON.stringify({
  scope: "real_adc_provider_component_via_public_cli", workbenchValidated: false,
  pluginVersion: artifact.manifest.version, key, rows
}, null, 2) + "\n", { mode: 0o600 });
for (const model of ["gpt-5.6-sol", "gemini-3.1-flash-lite"]) {
  for (let sample = 0; sample < 3; sample++) {
    const row = { model, sample, stages: [], receipts: [], complete: false };
    rows.push(row); await save();
    let description, binding;
    const call = async (operation, request) => {
      const started = Date.now();
      const idempotencyKey = `byteintl-benchmark:${key}:${model}:${sample}:${row.stages.length}`;
      // Persist intent before submission. A failed benchmark must not be rerun
      // against the same identities without inspecting public invocation status.
      row.pending = { operation, idempotencyKey, started }; await save();
      let result = await command(["invoke", tools[operation], "--node", ready.providerNodeId,
        "--args", JSON.stringify({ rootId: "root_device", path: "data00/home/tangzihang.133", request }),
        "--wait", "4000", "--idempotency-key", idempotencyKey,
        "--intent", "Measure ByteIntl Provider component latency"]);
      row.pending.invocationId = result.invocationId; await save();
      while (["queued", "running"].includes(result.status)) {
        if (Date.now() - started > 40000) throw new Error("Inspect the existing Provider invocation before retrying.");
        result = await command(["invocation", "status", result.invocationId, "--wait", "4000"]);
      }
      row.stages.push({ operation, durationMs: Date.now() - started, status: result.status });
      if (result.receipt) row.receipts.push(result.receipt);
      delete row.pending; await save();
      if (result.status !== "succeeded" || result.output?.isError || !result.receipt)
        throw new Error(`Provider ${operation}: ${result.status} ${result.output?.content?.[0]?.text || ""}`);
      return result.output.structuredContent || JSON.parse(result.output.content.find(part => part.type === "text").text);
    };
    const start = Date.now();
    try {
      const epoch = await call("resource_epoch", {});
      binding = { accountId: ready.userId, listingId: ready.listingId, digest: artifact.digest,
        epoch: `benchmark:${key}:${model}:${sample}`, resourceEpoch: epoch.generation,
        config: { nodeId: "adc:component-benchmark", workspaceRoot: "/data00/home/tangzihang.133",
          credentialsFile: ready.credentialsFile } };
      description = await call("extension_ensure", { protocolVersion: 1, binding, artifactJson: JSON.stringify(artifact) });
      const handler = description.handlers.find(handler => handler.kind === "model" && handler.id === "byteintl");
      const envelope = { protocolVersion: 1, binding, hostEpoch: description.hostEpoch,
        invocationId: `model-benchmark:${key}:${model}:${sample}` };
      const input = structuredClone(original); input.model = model;
      input.messages.at(-1).content = "Reply exactly BYTEINTL_LATENCY_OK.";
      const modelStart = Date.now();
      await call("extension_invoke", { ...envelope, handle: handler.handle, input, context: { invocationId: envelope.invocationId } });
      let ack = -1, status, body = "";
      while (true) {
        const page = await call("extension_poll", { ...envelope, ack });
        for (const event of page.events || []) {
          if (event.sequence !== ack + 1) throw new Error("Provider stream sequence mismatch");
          ack = event.sequence;
          if (event.type === "headers") { status = event.payload.status; row.headersMs = Date.now() - modelStart; }
          if (event.type === "chunk") body += Buffer.from(event.payload, "base64").toString("utf8");
        }
        if (page.done) {
          if (page.error || !page.result?.complete) throw new Error(page.error || "Incomplete Provider model response");
          break;
        }
        if (Date.now() - modelStart > 120000) throw new Error("Inspect the current model invocation before retrying.");
      }
      const response = JSON.parse(body);
      Object.assign(row, { status, output: response.choices?.[0]?.message?.content,
        toolCalls: response.choices?.[0]?.message?.tool_calls || [], usage: response.usage,
        modelAndPollingMs: Date.now() - modelStart, componentMs: Date.now() - start, complete: true });
      if (status !== 200 || row.output?.trim().replace(/\.$/, "") !== "BYTEINTL_LATENCY_OK" || row.toolCalls.length)
        throw new Error("Unexpected model completion");
      await save();
      console.log(JSON.stringify({ model, sample, componentMs: row.componentMs,
        modelAndPollingMs: row.modelAndPollingMs, output: row.output, file }));
    } catch (error) { row.error = error.message; await save(); throw error; }
    finally {
      if (description) await call("extension_dispose", { protocolVersion: 1, binding, hostEpoch: description.hostEpoch })
        .catch(error => { row.cleanupError = error.message; });
      await save();
    }
  }
}
