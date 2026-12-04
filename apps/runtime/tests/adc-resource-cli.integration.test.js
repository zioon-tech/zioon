import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPostgresTestDatabase } from "./helpers/postgres-test-database.mjs";
import { ExecutionResourceStore } from "../src/execution-resource-store.mjs";
import { LegacyResourceDrain } from "../src/legacy-resource-drain.mjs";
import { ExecutionResourceRouter } from "../src/execution-resource-router.mjs";
import { ExecutionResourceService } from "../src/execution-resource-service.mjs";
import { createExecutionResourceHttpHandler } from "../src/execution-resource-http-handler.mjs";
import { createRuntimeServer } from "../src/server.mjs";
import { PostgresRunStore } from "../src/postgres-run-store.mjs";
import { runRuntimeCli } from "../src/runtime-cli.mjs";
const suite = process.env.ZION_TEST_POSTGRES_URL ? describe : describe.skip;
suite("public resource CLI against actual Runtime HTTP", () => {
  let database;
  beforeAll(async () => { database = await createPostgresTestDatabase("resource_cli"); }, 30000);
  afterAll(async () => { await database?.close(); });
  it("registers immediately usable directories, maps legacy identity and keeps delegation input out of output", async () => {
    const spaceId = database.nextSpaceId(), principal = { kind: "account", user: { id: "alice" }, space: { id: spaceId } };
    const runs = new PostgresRunStore(database.pool, { spaceId });
    const connection = { read: async () => ({ generation: 1 }), withTransport: async (_call, operation) => operation({
      status: async () => ({ accountId: "acct_cli" }),
      discover: async () => ({ devices: [{ nodeId: "node_cli", platform: "darwin",
        roots: [{ rootId: "root_cli", path: "/workspace", label: "CLI workspace" }] }] })
    }), delegate: async (_call, target, credential) => {
      expect(credential).toBe("test-agent-credential-from-file");
      return { serviceDelegationId: "adg_00000000000000000000000000000001", target };
    } };
    const selected = { node: { registration: { nodeId: "legacy_cli", instanceId: "instance-cli" } },
      resource: { resourceId: "root-old" } };
    const broker = { registeredTargets: () => [selected], isOnline: () => true, authorizeExecutionTarget: async () => {} };
    const legacyDrain = new LegacyResourceDrain({ pool: database.pool, broker, runs });
    const store = new ExecutionResourceStore(database.pool);
    const router = new ExecutionResourceRouter({ store, connection,
      enabled: true, delegated: {}, legacyDrain });
    const service = new ExecutionResourceService({ store, router, connection, authorize: async () => {} });
    const runtime = createRuntimeServer({ executor: { execute: () => { throw new Error("No execution in admission test"); } },
      runs, accessControl: { authorizeRuntimeRequest: async () => principal },
      serviceHttpHandlers: [createExecutionResourceHttpHandler({ service })] });
    const address = await runtime.start(), directory = await mkdtemp(join(tmpdir(), "adc-cli-credential-"));
    let output = "";
    const cli = async args => {
      const stream = new PassThrough(); stream.on("data", data => { output += data.toString(); });
      return runRuntimeCli({ argv: ["resource", ...args, "--url",address.url,"--jsonl"], output: stream, environment: {} });
    };
    try {
      const resource = await cli(["register","--node-id","node_cli","--root","root_cli"]);
      expect((await cli(["dry-run",resource.id])).admitted).toBe(true);
      expect((await cli(["dry-run",resource.id,"--capability","workspace"])).admitted).toBe(true);
      const listed = await cli(["list"]);
      expect(listed).not.toHaveProperty("rollout");
      expect(listed.resources[0]).not.toHaveProperty("rollout");
      await expect(cli(["rollout",resource.id,"--stage","workspace","--revision","0"]))
        .rejects.toThrow("Unknown resource action");
      for (const path of ["/v1/execution-resources/rollout", `/v1/execution-resources/${resource.id}/rollout`]) {
        const removed = await fetch(`${address.url}${path}`, { method: "PATCH",
          headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedRevision: 0, stage: "workspace" }) });
        expect(removed.status).toBe(404);
      }
      await expect(cli(["dry-run",resource.id,"--capability","unknown"])).rejects.toThrow("resource_dry_run_invalid");
      const file = join(directory, "credential.txt"); await writeFile(file, "test-agent-credential-from-file", { mode: 0o600 });
      expect((await cli(["delegate",resource.id,"--credential-file",file,"--revision","1"])).serviceDelegationId).toMatch(/^adg_/);
      expect(output).not.toContain("test-agent-credential-from-file");
      await cli(["legacy-drain",resource.id,"--node-id","legacy_cli","--root","root-old",
        "--instance-id","instance-cli","--state","draining","--revision","0"]);
      await expect(router.admit({ principal, target: { nodeId: "legacy_cli" } })).rejects.toThrow("legacy_resource_draining");
      router.enabled = false;
      const reopened = await cli(["legacy-drain",resource.id,"--node-id","legacy_cli","--root","root-old",
        "--instance-id","instance-cli","--state","active","--revision","1"]);
      expect(reopened.state).toBe("active");
      await router.admit({ principal, target: { nodeId: "legacy_cli" } });
      await expect(cli(["legacy-drain",resource.id,"--node-id","legacy_cli","--root","root-old",
        "--instance-id","instance-cli","--state","draining","--revision","2"])).rejects.toThrow("adc_resources_disabled");
      router.enabled = true;
      await cli(["state",resource.id,"--state","draining","--revision","1"]);
      await expect(cli(["dry-run",resource.id])).rejects.toThrow("resource_draining");
      await expect(cli(["state",resource.id,"--state","active","--revision","1"])).rejects.toThrow("resource_revision_conflict");
    } finally { await runtime.close(); await rm(directory, { recursive: true, force: true }); }
  });
});
