import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const repository = resolve(import.meta.dirname, "..");
const directory = resolve(process.env.ZIOON_BYTEINTL_PREVIEW_DIR || join(tmpdir(), "zioon-byteintl-workbench-20261128"));
const evidence = resolve(process.env.ZIOON_BYTEINTL_EVIDENCE_DIR || join(repository, "../../BYTEINTL-ADC-20261128/evidence"));
const ready = JSON.parse(await readFile(join(directory, "ready.json"), "utf8"));
const session = JSON.parse(await readFile(join(directory, "fixture-api-session.json"), "utf8"));
const baseline = JSON.parse(await readFile(join(repository, "../../BYTEINTL-ADC-20261128/evidence/workbench-latency-gpt56sol-v025.json"), "utf8"));
const origin = new URL(ready.workbench).origin;
await mkdir(evidence, { recursive: true });
const file = join(directory, "latency-regression-checkpoint.json");
let checkpoint = {};
try { checkpoint = JSON.parse(await readFile(file, "utf8")); }
catch (error) { if (error.code !== "ENOENT") throw error; }
const save = () => writeFile(file, JSON.stringify(checkpoint, null, 2) + "\n", { mode: 0o600 });
async function api(path, method = "GET", body) {
  const response = await fetch(`${origin}${path}`, { method,
    headers: { authorization: `Bearer ${session.token}`, origin,
      ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: "error", signal: AbortSignal.timeout(30000) });
  const value = await response.json();
  if (!response.ok) throw new Error(`${path}: ${value.code || response.status}`);
  return value;
}
const { profiles } = await api("/v1/models");
const profile = model => {
  const selected = profiles.find(item => item.extension?.listingId === ready.listingId && item.model === model);
  if (!selected?.credentialConfigured) throw new Error(`${model} is not configured`);
  return selected.id;
};
const gpt = "gpt-5.6-sol";
const injectedTools = baseline.events.find(event => event.type === "model.request").data.toolNames;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function traces(runId) {
  if (!process.env.ZIOON_ADC_TIMING_LOG) return [];
  try {
    return (await readFile(process.env.ZIOON_ADC_TIMING_LOG, "utf8")).split("\n").filter(Boolean)
      .map(line => JSON.parse(line)).filter(item => item.runId === runId);
  } catch (error) { if (error.code === "ENOENT") return []; throw error; }
}
async function record(name, model, messages, cancel = false) {
  const body = { ...structuredClone(baseline.request), messages, model: { profileId: profile(model) },
    metadata: { ...baseline.request.metadata, verification: `byteintl-latency-repaired:${name}` } };
  if (!checkpoint[name]?.runId) {
    if (checkpoint[name]?.submitting) throw new Error(`Inspect ${name}'s admission before resubmitting`);
    checkpoint[name] = { submitting: true, request: body }; await save();
    const admission = await api("/v1/runs", "POST", body);
    if (!admission.runId) throw new Error("Missing admission Run ID");
    checkpoint[name].runId = admission.runId; await save();
  }
  const id = checkpoint[name].runId, deadline = Date.now() + 180000;
  let run;
  while (true) {
    ({ run } = await api(`/v1/runs/${id}`));
    if (["completed", "failed", "aborted", "waiting"].includes(run.status)) break;
    if (cancel && !checkpoint[name].abortSubmitted
      && (await traces(id)).some(item => item.phase === "provider.execute" && item.operation === "extension_invoke" && item.ok)) {
      checkpoint[name].abortSubmitted = true; checkpoint[name].abortAt = Date.now(); await save();
      await api(`/v1/runs/${id}/abort`, "POST", { reason: "byteintl-latency-regression-user-cancel" });
    }
    if (Date.now() > deadline) throw new Error(`Inspect existing ${id}; it remains active`);
    await pause(250);
  }
  const { events } = await api(`/v1/runs/${id}/events`);
  const transcript = await api(`/v1/runs/${id}/transcript`);
  const trace = await traces(id);
  const requested = events.find(event => event.type === "model.request");
  const result = { scope: "authenticated_workbench_api_adc_207_provider_byteintl",
    request: checkpoint[name].request, run, events, transcript, trace,
    elapsedMs: run.completedAt - run.createdAt, preModelMs: requested?.timestamp - run.createdAt,
    ...(checkpoint[name].abortAt ? { abortMs: run.completedAt - checkpoint[name].abortAt } : {}) };
  await writeFile(join(evidence, `${name}.json`), JSON.stringify(result, null, 2) + "\n", { mode: 0o600 });
  if (cancel) {
    if (!checkpoint[name].abortSubmitted || run.status !== "aborted")
      throw new Error("Cancellation did not abort a dispatched model invocation");
  } else {
    if (run.status !== "completed" || !(run.usage?.inputTokens > 0)) throw new Error(run.error || `${name}: ${run.status}`);
    if (JSON.stringify(requested?.data?.toolNames) !== JSON.stringify(injectedTools))
      throw new Error("The original eligible model tool set changed");
  }
  checkpoint[name].status = run.status; await save();
  console.log(JSON.stringify({ name, runId: id, status: run.status, elapsedMs: result.elapsedMs,
    preModelMs: result.preModelMs, abortMs: result.abortMs, output: run.output }));
  return result;
}
const short = [{ role: "user", content: "Reply exactly BYTEINTL_LATENCY_OK." }], samples = [];
for (const model of [gpt, "gemini-3.1-flash-lite"]) {
  for (let sample = 0; sample < 3; sample++) {
    const result = await record(`latency-${model}-${sample}`, model, short);
    if (result.run.output?.trim().replace(/\.$/, "") !== "BYTEINTL_LATENCY_OK"
      || result.events.some(event => event.type === "tool.requested")) throw new Error("Unexpected short completion");
    samples.push({ model, runId: result.run.id, elapsedMs: result.elapsedMs, preModelMs: result.preModelMs });
  }
}
const tool = await record("tools-gpt56", gpt, [{ role: "user", content:
  "请实际调用一次 modelsManage，参数 action 为 list，然后根据工具结果告诉我当前默认模型的名称。不要修改配置，也不要仅凭记忆回答。" }]);
const toolEvents = tool.events.filter(event => event.type.startsWith("tool."));
if (!toolEvents.some(event => event.type === "tool.completed" && JSON.stringify(event.data).includes("modelsManage"))
  || toolEvents.some(event => event.type === "tool.failed" || event.data?.ok === false))
  throw new Error("Actual model tool execution failed");
const multi = [];
let messages = [{ role: "user", content: "请记住：海鸥有17个任务，白鲸有8个任务，合计预算920元。用一句话确认，暂时不要计算。" }];
for (const [index, next] of [
  [0, "按刚才约定，只输出“任务总数=N；平均预算=M元”，保留一位小数。"],
  [1, "现在海鸥增加3个任务，白鲸和预算不变。按上一条格式重新计算。"],
  [2, null]
]) {
  const result = await record(`multiturn-${index + 1}`, gpt, messages);
  if (index === 1 && (!/任务总数\s*=\s*25/.test(result.run.output) || !/平均预算\s*=\s*36\.8/.test(result.run.output)))
    throw new Error("Multi-turn calculation lost earlier context");
  if (index === 2 && (!/任务总数\s*=\s*28/.test(result.run.output) || !/平均预算\s*=\s*32\.9/.test(result.run.output)))
    throw new Error("Multi-turn correction lost earlier context");
  multi.push({ runId: result.run.id, output: result.run.output, elapsedMs: result.elapsedMs });
  if (next) {
    if (!Array.isArray(result.transcript.messages)) throw new Error("Missing persisted assistant transcript");
    messages = [...messages, ...result.transcript.messages, { role: "user", content: next }];
  }
}
const cancellation = await record("cancel-gpt56", gpt, [{ role: "user",
  content: "请写一篇不少于6000字的中文长文，完整解释PostgreSQL事务隔离及具体案例，直接连续输出正文，不调用工具。" }], true);
await api("/v1/models/selection", "PUT", { profileId: profile(gpt) });
const summary = { scope: "authenticated_rebuilt_workbench_fixture", pluginVersion: ready.version,
  originalDatabaseRestored: false, samples, tools: { runId: tool.run.id, elapsedMs: tool.elapsedMs },
  multiTurn: multi, cancellation: { runId: cancellation.run.id, status: cancellation.run.status, abortMs: cancellation.abortMs },
  defaultModel: gpt, passed: true, browserAutomated: false, productionPublished: false };
await writeFile(join(evidence, "latency-regression-summary.json"), JSON.stringify(summary, null, 2) + "\n", { mode: 0o600 });
console.log(JSON.stringify(summary));
