import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LegacyResourceDrain } from "../src/legacy-resource-drain.mjs";
import { createPostgresTestDatabase } from "./helpers/postgres-test-database.mjs";
const suite = process.env.ZION_TEST_POSTGRES_URL ? describe : describe.skip;
suite("Legacy drain admission and persistent observation", () => {
  let db;
  beforeAll(async () => { db = await createPostgresTestDatabase("legacy_drain"); }, 30000);
  afterAll(async () => { await db?.close(); });
  it("blocks new work, preserves durable existing work and resets observation on gaps", async () => {
    const spaceId = db.nextSpaceId();
    const principal = { kind: "account", space: { id: spaceId }, user: { id: "alice" } };
    const target = { node: { registration: { nodeId: "legacy", instanceId: "instance-1" } },
      resource: { resourceId: "root-1" } };
    let online = true;
    const broker = { registeredTargets: () => [target], isOnline: () => online, pending: new Map(),
      authorizeExecutionTarget: async () => {} };
    let now = 1000, completeInventory = false;
    const persisted = new Map([["old", { createdAt: 500, principal, status: "waiting" }]]);
    const opts = { pool: db.pool, broker, runs: { get: async id => persisted.get(id) },
      now: () => now, observationMs: 100000,
      inventory: async () => ({ verified: completeInventory, sessions: 0, extensions: 0, development: 0 }) };
    const drain = new LegacyResourceDrain(opts), resource = { id: "erb_00000000000000000000000000000001" };
    const input = { nodeId: "legacy", instanceId: "instance-1", resourceId: "root-1",
      state: "draining", expectedRevision: 0 };
    await expect(drain.update({ principal }, resource.id, { ...input, instanceId: "forged" }))
      .rejects.toThrow("legacy_identity_unavailable");
    await drain.update({ principal }, resource.id, input);
    await expect(drain.authorizeAdmission({ principal, target: { nodeId: "legacy" } }))
      .rejects.toThrow("legacy_resource_draining");
    await drain.authorizeAdmission({ principal, target: { nodeId: "different" } });
    await drain.authorizeInvocation({ principal, runId: "old", toolCall: { name: "write" } }, target);
    await expect(drain.authorizeInvocation({ principal, runId: "forged", createdAt: 1, toolCall: { name: "Bash" } }, target))
      .rejects.toThrow("legacy_resource_draining");
    await drain.authorizeInvocation({ principal, toolCall: { name: "zion.internal.deviceService",
      arguments: { method: "POST", path: "/sessions/existing/input" } } }, target);
    await expect(drain.authorizeInvocation({ principal, toolCall: { name: "zion.internal.deviceService",
      arguments: { method: "POST", path: "/sessions" } } }, target)).rejects.toThrow("legacy_resource_draining");
    await expect(drain.authorizeInvocation({ principal, toolCall: { name: "zion.internal.deviceService",
      arguments: { method: "POST", path: "/sessions/existing/activate" } } }, target)).rejects.toThrow("legacy_resource_draining");
    expect((await drain.inspect({ principal }, resource)).blockers).toContain("legacy_consumer_inventory_unverified");
    completeInventory = true;
    const restart = new LegacyResourceDrain(opts);
    for (let i = 0; i < 3; i++) { now += 50000; await restart.inspect({ principal }, resource); }
    expect((await restart.inspect({ principal }, resource)).blockers).toEqual([]);
    now += 60001;
    expect((await restart.inspect({ principal }, resource)).blockers).toContain("legacy_observation_window_incomplete");
    target.node.registration.instanceId = "instance-restarted";
    online = false;
    await drain.update({ principal }, resource.id, { ...input, state: "active", expectedRevision: 1 });
    await drain.authorizeAdmission({ principal, target: { nodeId: "legacy" } });
    online = true;
    const remapped = await drain.update({ principal }, resource.id, { ...input, instanceId: "instance-restarted", expectedRevision: 2 });
    expect(remapped.instance_id).toBe("instance-restarted");
    await expect(drain.update({ principal }, resource.id, { ...input, expectedRevision: 1 }))
      .rejects.toThrow("legacy_identity_unavailable");
    await expect(drain.update({ principal }, resource.id, { ...input, instanceId: "instance-restarted", expectedRevision: 2 }))
      .rejects.toThrow("legacy_drain_revision_conflict");
    const other = { ...principal, user: { id: "bob" } };
    expect(await drain.get(other, resource.id)).toBeNull();
  });
});
