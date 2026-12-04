import { afterEach, describe, expect, it } from "vitest";
import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { CancellationController, createAgentExecutor, MemoryRunStore } from "../../../packages/runtime/src/index";
import { sandboxFilesHarness } from "../../../tests/helpers/sandbox-files-harness.mjs";
import { fileReferenceIdentity, sandboxFileReference } from "../../../packages/runtime-client/src/file-reference.mjs";
import { restoreRunFileReferences } from "../src/sandbox/restore-file-references.mjs";
import { enrichToolResultWithArtifacts } from "../src/run-artifact-service.mjs";
const cleanups = [];
afterEach(async () => { for (const fixture of cleanups.splice(0)) await fixture.close(); });
async function fixture() { const value = await sandboxFilesHarness(); cleanups.push(value); return value; }

describe("sandbox file execution and durable receipts", () => {
  it("records actual workspace provenance in the Agent Engine completion and replays the exact save receipt", async () => {
    const f = await fixture(), store = new MemoryRunStore();
    let turn = 0;
    const executor = createAgentExecutor({
      engine: { id: "file-test", async *streamTurn() {
        if (turn++ === 0) yield { type: "tool.call", call: { id: "write-one", name: "write",
          arguments: { path: "/workspace/note.txt", content: "saved by tool\n" } } };
        else yield { type: "text.delta", text: "done" };
      } },
      runs: store, tools: { listTools: async () => f.broker.getToolDefinitions(),
        invoke: (input, signal) => f.broker.invoke(input, signal) }
    });
    const run = executor.execute({ prompt: "write file", principal: f.principal, policy: f.policy,
      model: { providerId: "test", modelId: "file-test" } });
    const events = []; for await (const event of run.events) events.push(event);
    const completed = events.find(event => event.type === "tool.completed");
    expect(completed.data).toMatchObject({ ok: true, fileReference: { provider: "sandbox",
      accountId: f.principal.userId, workspaceId: "workspace:file-test", path: "/workspace/note.txt", storage: "persistent" },
      executionContext: { provider: "sandbox", sandboxWorkspace: { workspaceId: "workspace:file-test" } } });
    const read = await f.api("read", { path: "/workspace/note.txt" });
    const input = { path: "/workspace/note.txt", content: "edited\n", expected_hash: read.content_hash, operation_id: "save-once" };
    const first = await f.api("write", input, { method: "POST" });
    const calls = f.provider.exec.mock.calls.length;
    expect(await f.api("write", input, { method: "POST" })).toMatchObject({ content_hash: first.content_hash });
    expect(f.provider.exec.mock.calls.length).toBe(calls);
  }, 30000);

  it("keeps persistent references across pause and rebuild but rejects old instance files", async () => {
    const f = await fixture();
    await writeFile(join(f.root, "persistent.txt"), "same mount");
    const read = await f.api("read", { path: "/workspace/persistent.txt" });
    const before = await f.broker.workspaceStatus(f.principal.userId);
    await f.broker.controlWorkspace(f.principal.userId, "pause");
    expect((await f.api("read", { path: read.fileReference.path, file_reference: read.fileReference })).content).toBe("same mount");
    await f.broker.controlWorkspace(f.principal.userId, "release");
    const after = await f.api("read", { path: read.fileReference.path, file_reference: read.fileReference });
    expect(fileReferenceIdentity(after.fileReference)).toBe(fileReferenceIdentity(read.fileReference));
    const temporary = sandboxFileReference({ accountId: f.principal.userId, ...before }, "/tmp/old.txt");
    await expect(f.api("bytes", { path: temporary.path, file_reference: temporary }))
      .rejects.toMatchObject({ statusCode: 410, code: "file_instance_expired" });
  }, 30000);

  it("isolates account/workspace scopes, preserves conflicts, and pages every directory entry", async () => {
    const f = await fixture();
    await mkdir(join(f.root, "many"));
    await Promise.all(Array.from({ length: 245 }, (_, i) => writeFile(join(f.root, "many", `${String(i).padStart(3, "0")}.txt`), `row${i}`)));
    const first = await f.api("entries", { path: "/workspace/many", limit: 120 });
    const second = await f.api("entries", { path: "/workspace/many", limit: 120, offset: first.next_offset });
    const third = await f.api("entries", { path: "/workspace/many", limit: 120, offset: second.next_offset });
    expect([...first.entries, ...second.entries, ...third.entries]).toHaveLength(245);
    expect(third.truncated).toBe(false);
    await expect(f.api("read", { path: "/workspace/many/000.txt", workspace_id: "workspace:other" }))
      .rejects.toMatchObject({ statusCode: 403, code: "file_workspace_mismatch" });
    await expect(f.api("write", { path: "/workspace/many/000.txt", content: "wrong", expected_hash: "old" }, { method: "POST" }))
      .rejects.toMatchObject({ code: "conflict", statusCode: 409 });
    expect((await f.api("read", { path: "/workspace/many/000.txt" })).content).toBe("row0");
  }, 30000);

  it("verifies Bash output markers in the original filesystem and preserves provider artifacts", async () => {
    const f = await fixture();
    const result = await f.broker.invoke({ invocationId: "bash:output", runId: "run:bash", attemptId: "attempt:bash",
      principal: f.principal, policy: f.policy, toolCall: { id: "call:bash", name: "Bash", arguments: {
        command: "printf 'image bytes' > plot.png; printf '%s\\n' 'ZIOON_ARTIFACT:{\"path\":\"/workspace/plot.png\"}'"
      } } }, new CancellationController().signal);
    expect(result.artifacts).toHaveLength(1);
    expect(result.artifacts[0].fileReference).toMatchObject({ path: "/workspace/plot.png", storage: "persistent" });
    const enriched = enrichToolResultWithArtifacts({ invocationId: "write", runId: "run", toolCall: { id: "call", name: "write",
      arguments: { path: "/workspace/a.txt", content: "a" } } }, { ...result, fileReference: result.artifacts[0].fileReference });
    expect(enriched.artifacts).toHaveLength(2);
    expect(enriched.artifacts[0]).toEqual(result.artifacts[0]);
  }, 30000);

  it("recovers only matching original invocation evidence and refuses a receipt for different arguments", async () => {
    const run = { id: "run:legacy", principal: { userId: "account:original" } };
    const events = [
      { type: "tool.requested", data: { turn: 0, callId: "call", name: "read", arguments: { path: "/workspace/a" } } },
      { type: "tool.completed", data: { turn: 0, callId: "call", name: "read", ok: true } }
    ];
    const requestHash = createHash("sha256").update(JSON.stringify({
      arguments: { path: "/workspace/a" }, runId: run.id, toolName: "read"
    })).digest("hex");
    const receipt = { runId: run.id, toolName: "read", requestHash, result: { ok: true,
      content: '{"path":"/workspace/a","content":"historical"}', executionTarget: { workspaceId: "workspace:original", sandboxId: "old", epoch: 1 } } };
    const recovered = await restoreRunFileReferences(run, events, { getToolReceipt: async id => {
      expect(id).toBe("run:legacy:turn:0:tool:0"); return receipt;
    } });
    expect(recovered[1].data.fileReference).toMatchObject({ accountId: "account:original", workspaceId: "workspace:original" });
    expect(await restoreRunFileReferences(run, events, { getToolReceipt: async () => ({ ...receipt, requestHash: "other" }) })).toEqual(events);
  });
});
