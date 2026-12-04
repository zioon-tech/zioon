import { fileReferencePath, fileReferenceSource, sandboxFileReference } from "../../../../packages/runtime-client/src/file-reference.mjs";
import { createHash } from "node:crypto";

const stable = value => Array.isArray(value) ? value.map(stable)
  : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;

// Recovery is bound to the original authorized Run and its exact invocation.
// A pathname or today's default workspace cannot prove a historical origin.
export async function restoreRunFileReferences(run, events, receipts) {
  if (!receipts?.getToolReceipt || !run?.principal?.userId) return events;
  const requests = new Map(), counts = new Map();
  for (const event of events) {
    if (event.type !== "tool.requested") continue;
    const data = event.data || {}, turn = Number(data.turn);
    const index = counts.get(turn) || 0;
    counts.set(turn, index + 1);
    requests.set(JSON.stringify([turn, data.callId]), { data, invocationId: `${run.id}:turn:${turn}:tool:${index}` });
  }
  const output = [];
  for (const event of events) {
    if (event.type !== "tool.completed" || event.data?.fileReference || event.data?.executionContext) {
      output.push(event); continue;
    }
    const request = requests.get(JSON.stringify([Number(event.data?.turn), event.data?.callId]));
    if (!request || !Number.isSafeInteger(Number(request.data.turn))) { output.push(event); continue; }
    const receipt = await receipts.getToolReceipt(request.invocationId);
    const hash = createHash("sha256").update(JSON.stringify(stable({
      runId: run.id, toolName: request.data.name, arguments: request.data.arguments || {},
      ...(run.target ? { target: run.target } : {})
    }))).digest("hex");
    const result = receipt?.result, target = result?.executionTarget;
    if (receipt?.runId !== run.id || receipt.requestHash !== hash || receipt.toolName !== request.data.name || !target?.workspaceId
      || !target.sandboxId || !Number.isSafeInteger(target.epoch)) { output.push(event); continue; }
    const location = { ...target, accountId: run.principal.userId };
    const root = sandboxFileReference(location, "/workspace");
    let reference = null;
    if (result.ok && ["read", "write", "edit", "sandboxRead", "sandboxWrite"].includes(request.data.name)) {
      try { reference = sandboxFileReference(location, JSON.parse(result.content).path); } catch {}
    }
    output.push({ ...event, data: { ...event.data,
      executionContext: { provider: "sandbox", sourceId: fileReferenceSource(root),
        sandboxWorkspace: { ...location, rootPath: "/workspace" } },
      ...(fileReferencePath(reference) ? { fileReference: reference } : {})
    } });
  }
  return output;
}
