import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createPostgresTestDatabase } from "../../runtime/tests/helpers/postgres-test-database.mjs";
import { PlatformAdminService } from "../../runtime/src/platform-admin/service.mjs";
import { createPlatformAdminHandler } from "../../runtime/src/platform-admin/http-handler.mjs";
import { adminRead, acquireAdminClient } from "../../runtime/src/platform-admin/read-query.mjs";
import { createAdminServiceHealth, boundedJson } from "../../runtime/src/platform-admin/service-health.mjs";

test("Admin coalesces snapshots, bounds history, excludes Memory usage and rechecks revoked permissions", {
  skip: !process.env.ZION_TEST_POSTGRES_URL
}, async () => {
  const db = await createPostgresTestDatabase("admin_operations");
  let clock = Date.now(), healthCalls = 0, directoryCalls = 0, unavailable = false, memoryCalls = 0;
  const owner = await db.accounts.resolveIdentity({ issuer: "https://tests.invalid", subject: "owner", name: "Owner" });
  const service = await new PlatformAdminService({ pool: db.pool, now: () => clock,
    memory: { usage() { memoryCalls++; throw new Error("must not call"); } },
    health: async () => { healthCalls++; return { generatedAt: clock, status: unavailable ? "critical" : "ok", checks: [],
      system: { memory: { availableBytes: 123 }, disk: { availableBytes: 456 }, cpuCount: 2, loadAverage: [1, 0, 0] } }; },
    directory: { async list() { directoryCalls++; return { issuer: "https://tests.invalid", total: 1, generatedAt: clock,
      data: [{ id: "owner", name: "Owner", registrationSource: "memory", adc: { ownedDeviceCount: 0 } }] }; } }
  }).initialize();
  await db.pool.query("INSERT INTO platform_admin_roles(user_id,role,updated_at) VALUES($1,'owner',$2)", [owner.id, clock]);
  const handler = createPlatformAdminHandler({ service, access: { requireLogin: async () => ({ kind: "account", user: owner }) } });
  const server = createServer(async (req, res) => { await handler(req, res, new URL(req.url, "http://test")); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const call = path => fetch(`http://127.0.0.1:${server.address().port}/v1/platform-admin/${path}`);
  try {
    const snapshots = await Promise.all(Array.from({ length: 10 }, () => call("overview").then(res => res.json())));
    assert.equal(healthCalls, 1); assert.equal(directoryCalls, 1);
    assert.ok(snapshots.every(value => value.health.status === "ok"));
    const page = await (await call("account-directory")).json();
    assert.equal("memory" in page.data[0], false); assert.equal(memoryCalls, 0);
    assert.equal("memoryUsageConfigured" in snapshots[0], false);
    clock += 61000; unavailable = true;
    const next = await (await call("overview")).json();
    assert.equal(next.health.status, "critical"); assert.equal(healthCalls, 2); assert.equal(directoryCalls, 2); // one explicit list
    assert.equal(next.samples.totals.generatedAt, snapshots[0].samples.totals.generatedAt);
    for (let i = 0; i < 125; i++) { clock += 60000; await service.operations(); }
    const operations = await service.operations();
    assert.ok(operations.history.length <= 120);
    assert.ok(operations.history.every(row => clock - row.checkedAt <= 7200000));
    assert.equal(operations.history.at(-1).loadRatio, 0.5);
    await db.pool.query("DELETE FROM platform_admin_roles WHERE user_id=$1", [owner.id]);
    assert.equal((await call("operations")).status, 403);
    await db.pool.query("ALTER TABLE runtime_runs RENAME TO runtime_runs_unavailable");
    const partial = await service.overview();
    assert.equal(partial.samples.dynamic.status, "unavailable");
    assert.equal(partial.totals.running, null); assert.equal(partial.health.status, "critical");
  } finally { await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }); await db.close(); }
});

test("Real PostgreSQL Admin details isolate duplicate run IDs, paginate and exclude content and credentials", {
  skip: !process.env.ZION_TEST_POSTGRES_URL
}, async () => {
  const db = await createPostgresTestDatabase("admin_detail"), space = db.nextSpaceId(), other = db.nextSpaceId();
  const service = await new PlatformAdminService({ pool: db.pool, health: async () => ({}) }).initialize();
  try {
    await db.pool.query(`INSERT INTO runtime_runs(space_id,id,status,updated_at,payload_json) VALUES
      ($1,'duplicate','failed',2000,$3),($2,'duplicate','completed',2000,$4)`,
    [space, other, JSON.stringify({ createdAt: 1000, completedAt: 2000, error: "network failure Bearer SECRET https://private.invalid",
      usage: { inputTokens: 42 }, prompt: "PRIVATE" }), JSON.stringify({ createdAt: 1000 })]);
    await db.pool.query(`INSERT INTO runtime_run_events(space_id,run_id,sequence,event_id,created_at,payload_json)
      SELECT $1,'duplicate',g,'event:'||g,1000+g,
      jsonb_build_object('type','tool.result','data',jsonb_build_object('name','readFile','error','timeout SECRET',
      'content','PRIVATE','arguments','PRIVATE')) FROM generate_series(1,61) g`, [space]);
    const params = new URLSearchParams({ spaceId: space, runId: "duplicate" });
    const first = await service.runDetails(params);
    assert.equal(first.run.status, "failed"); assert.equal(first.run.durationMs, 1000);
    assert.equal(first.run.failure.code, "network_error"); assert.equal(first.run.usage.inputTokens, 42);
    assert.equal(first.run.usage.outputTokens, null);
    assert.equal(first.events.length, 50); assert.equal(first.nextAfter, 50); assert.equal(first.hasMore, true);
    assert.equal(first.events[0].failure.code, "timeout");
    assert.ok(!/SECRET|PRIVATE|private\.invalid|arguments/.test(JSON.stringify(first)));
    params.set("after", "50");
    const second = await service.runDetails(params);
    assert.equal(second.events.length, 11); assert.equal(second.hasMore, false);
    params.set("spaceId", other); params.delete("after");
    const isolated = await service.runDetails(params);
    assert.equal(isolated.run.status, "completed"); assert.equal(isolated.events.length, 0);
    assert.equal(isolated.run.durationMs, null);
    params.set("after", "-1"); await assert.rejects(service.runDetails(params), error => error.statusCode === 400);
    params.set("after", "9999999999"); await assert.rejects(service.runDetails(params));
    params.delete("after"); params.set("runId", "missing"); await assert.rejects(service.runDetails(params), error => error.statusCode === 404);
    await assert.rejects(adminRead(db.pool, client => client.query("SELECT pg_sleep(0.2)"), { timeoutMs: 30 }), error => error.code === "57014");
    assert.equal((await adminRead(db.pool, client => client.query("SELECT 1 AS ok"))).rows[0].ok, 1);
  } finally { await db.close(); }
});

test("Timed-out pool acquisition releases its late client", async () => {
  let resolve, releases = 0;
  const pending = new Promise(done => { resolve = done; });
  await assert.rejects(acquireAdminClient({ connect: () => pending }, 10), error => error.code === "admin_query_timeout");
  resolve({ release: () => releases++ });
  await new Promise(done => setImmediate(done));
  assert.equal(releases, 1);
});

test("Public probes distinguish discovery and liveness, reject redirects and bound bodies", async () => {
  let fail = false;
  const server = createServer((req, res) => {
    res.writeHead(fail ? 503 : 200, { "content-type": "application/json" });
    res.end(JSON.stringify(req.url.startsWith("/.well-known") ? { issuer: `http://127.0.0.1:${server.address().port}` } : { ok: true }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const health = createAdminServiceHealth({ issuer: origin, adcOrigin: origin, memoryOrigin: undefined });
    const snapshot = await health();
    assert.equal(snapshot.data[0].checkType, "discovery"); assert.equal(snapshot.data[1].checkType, "liveness");
    assert.equal(snapshot.data[2].checkedAt, null);
    fail = true; assert.equal((await health()).data[1].status, "unavailable");
    assert.throws(() => createAdminServiceHealth({ issuer: "http://untrusted.invalid" }));
    await assert.rejects(boundedJson(new Response("a".repeat(100)), 50), /too large/);
  } finally { await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }); }
});
