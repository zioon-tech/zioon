import { mkdtemp, rm, mkdir, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { vi } from "vitest";
import { createPostgresTestDatabase } from "../../apps/runtime/tests/helpers/postgres-test-database.mjs";
import { PostgresSandboxStore } from "../../apps/runtime/src/sandbox/postgres-sandbox-store.mjs";
import { SandboxToolBroker } from "../../apps/runtime/src/sandbox/sandbox-tool-broker.mjs";
import { SandboxTerminalService } from "../../apps/runtime/src/sandbox/sandbox-terminal-service.mjs";

const exec = promisify(execFile);
export async function sandboxFilesHarness() {
  const db = await createPostgresTestDatabase("file_chain");
  const root = await realpath(await mkdtemp(join(tmpdir(), "sandbox-file-chain-")));
  await mkdir(join(root, ".zion/home"), { recursive: true });
  const accountId = db.defaultSpaceId.replace("space:", "account:");
  const principal = { userId: accountId, spaceId: db.defaultSpaceId, grantId: "grant:file-test" };
  const policy = { preset: "trusted-automation", allowedTools: ["Bash", "read", "write", "edit", "tree", "glob", "grep"],
    fileRoots: ["/"], allowedCommandPrefixes: [], allowedTerminalSessionIds: [], allowedRecipients: [],
    maxToolCalls: 10, maxMailPerRun: 0 };
  const handles = new Map();
  const provider = {
    supportsPause: true,
    async create(scope, requestKey) {
      const handle = { sandboxId: randomUUID(), requestKey };
      handles.set(handle.sandboxId, "running"); return handle;
    },
    inspect: async handle => ({ state: handles.get(handle.sandboxId) || "destroyed" }),
    pause: async handle => handles.set(handle.sandboxId, "paused"),
    resume: async handle => handles.set(handle.sandboxId, "running"),
    destroy: async handle => handles.delete(handle.sandboxId),
    touch: async () => {}, prepareEnvironment: async () => {}, stopExecution: async () => true,
    exec: vi.fn(async (_handle, _scope, options) => {
      await options.onStarted?.(options.execution);
      const encoded = options.command.match(/printf '%s' '([^']+)' \| base64 -d/)?.[1];
      let python = encoded && Buffer.from(encoded, "base64").toString("utf8");
      if (!python?.includes("raw_roots=")) {
        const command = options.command.replace("cd /workspace", `cd '${root}'`);
        const value = await exec("bash", ["-c", command]);
        return { stdout: value.stdout, stderr: value.stderr, exitCode: 0 };
      }
      python = python.replace("raw_roots=", `a['path']=a.get('path','/workspace').replace('/workspace',${JSON.stringify(root)},1)\na['fileRoots']=[r.replace('/workspace',${JSON.stringify(root)},1) for r in a.get('fileRoots',[])]\nraw_roots=`);
      try {
        const value = await exec("python3", ["-c", python], { maxBuffer: 8 * 1024 * 1024 });
        const payload = JSON.parse(value.stdout);
        const restore = path => path.replace(root, "/workspace");
        payload.path = restore(payload.path);
        if (payload.entries) payload.entries.forEach(entry => { entry.path = restore(entry.path); });
        return { exitCode: 0, stdout: JSON.stringify(payload), stderr: "" };
      } catch (error) {
        return { exitCode: error.code || 1, stdout: error.stdout || "", stderr: error.stderr || error.message };
      }
    })
  };
  const store = await new PostgresSandboxStore(db.pool, { spaceId: db.defaultSpaceId }).initialize();
  const broker = new SandboxToolBroker({
    provider, store, authorizeInvocation: async input => input,
    bindings: [{ accountId, workspaceId: "workspace:file-test",
      storageMetadata: { "fc.sandbox.storage.agenticfs": JSON.stringify({ mountPoints: [{ serverAddr: "nas-test:/", mountDir: "/workspace" }] }),
        "fc.sandbox.auth.role": "role:test" }, storageNetwork: { allowOut: ["10.0.0.0/24"] } }]
  });
  const service = new SandboxTerminalService({
    sandbox: broker, provider, store, authorizeActor: async () => principal,
    withLifecycleGrant: async (_context, run) => run({ principal, policy })
  });
  const context = { principal };
  async function api(operation, input = {}, { method = "GET" } = {}) {
    const url = new URL(`/files/${operation}`, "http://test.invalid");
    if (method === "GET") for (const [key, value] of Object.entries(input))
      if (value !== undefined) url.searchParams.set(key, typeof value === "object" ? JSON.stringify(value) : String(value));
    const response = await service.handleRequest({ path: url.pathname + url.search, method,
      ...(method === "POST" ? { body: Buffer.from(JSON.stringify(input)) } : {}), runContext: context });
    return response.body;
  }
  return { db, root, principal, policy, broker, provider, store, service, api, handles,
    async close() { await service.close(); await broker.close(); await db.close(); await rm(root, { recursive: true, force: true }); } };
}
