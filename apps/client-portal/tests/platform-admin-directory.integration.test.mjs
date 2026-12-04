import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { createPostgresTestDatabase } from "../../runtime/tests/helpers/postgres-test-database.mjs";
import { PlatformAdminService } from "../../runtime/src/platform-admin/service.mjs";
import { createPlatformAdminHandler } from "../../runtime/src/platform-admin/http-handler.mjs";
import { createAdminDirectoryClient } from "../../runtime/src/platform-admin/directory-client.mjs";

test("Directory maps issuer + subject without email merging, creates no accounts, and paginates beyond old limits", {
  skip: !process.env.ZION_TEST_POSTGRES_URL
}, async () => {
  const db = await createPostgresTestDatabase("admin_directory");
  const issuer = "https://auth.example.invalid", token = randomBytes(32).toString("base64url");
  const temp = await mkdtemp(join(tmpdir(), "zioon-directory-")), tokenFile = join(temp, "token");
  await writeFile(tokenFile, token, { mode: 0o600 });
  const registered = Array.from({ length: 31 }, (_, i) => ({ id: `subject-${i}`, name: `统一用户${i}`,
    email: `user${i}@example.invalid`, emailVerified: true, createdAt: 1000 + i, updatedAt: 2000 + i,
    adc: { ownedDeviceCount: i === 0 ? 2 : 0 }, secret: "must-not-escape" }));
  let upstreamRequests = 0, upstreamStatus = 200, upstreamIssuer = issuer;
  const upstream = createServer((req, res) => {
    upstreamRequests++;
    assert.equal(req.headers.authorization, `Bearer ${token}`);
    assert.equal(req.headers.cookie, undefined);
    const params = new URL(req.url, "http://test").searchParams;
    const page = Number(params.get("page")), pageSize = Number(params.get("pageSize"));
    res.writeHead(upstreamStatus, { "content-type": "application/json" });
    res.end(JSON.stringify({ issuer: upstreamIssuer, generatedAt: Date.now(), total: registered.length,
      page, pageSize, data: registered.slice((page - 1) * pageSize, page * pageSize) }));
  });
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const endpoint = `http://127.0.0.1:${upstream.address().port}/api/v1/zioon/admin/account-directory`;
  const client = await createAdminDirectoryClient({ endpoint, tokenFile, issuer });
  const owner = await db.accounts.resolveIdentity({ issuer, subject: "subject-0", name: "Owner", email: registered[0].email });
  const sameEmail = await db.accounts.resolveIdentity({ issuer: "https://legacy.example.invalid", subject: "subject-1",
    name: "旧身份", email: registered[1].email });
  const service = await new PlatformAdminService({ pool: db.pool, directory: client, health: async () => ({ status: "ok" }) }).initialize();
  await db.pool.query(`INSERT INTO platform_admin_roles(user_id,role,updated_at) VALUES($1,'owner',$2)`, [owner.id, Date.now()]);
  const handler = createPlatformAdminHandler({ service, access: { requireLogin: async req =>
    req.headers.cookie === "owner" ? { kind: "account", user: owner }
      : req.headers.cookie === "ordinary" ? { kind: "account", user: sameEmail } : null } });
  const server = createServer(async (req, res) => {
    if (!await handler(req, res, new URL(req.url, "http://test"))) { res.writeHead(404); res.end(); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}/v1/platform-admin`;
  const call = (path, cookie = "owner") => fetch(`${base}/${path}`, { headers: { cookie } });
  try {
    assert.equal((await call("account-directory", "none")).status, 401);
    assert.equal((await call("account-directory", "ordinary")).status, 403);
    assert.equal(upstreamRequests, 0);
    const counts = async () => (await db.pool.query(`SELECT
      (SELECT COUNT(*) FROM account_users) AS users,(SELECT COUNT(*) FROM account_spaces) AS spaces`)).rows[0];
    const before = await counts();
    const result = await call("account-directory?pageSize=10");
    assert.equal(result.headers.get("cache-control"), "no-store");
    const page = await result.json();
    assert.equal(page.total, 31); assert.equal(page.data.length, 10);
    assert.equal(page.data[0].runtime.accountId, owner.id);
    assert.equal(page.data[1].runtime, null);
    assert.equal("memory" in page.data[0], false);
    assert.equal(JSON.stringify(page).includes("must-not-escape"), false);
    assert.deepEqual(await counts(), before);
    assert.equal((await (await call("account-directory?pageSize=10&page=2")).json()).data[0].id, "subject-10");
    assert.equal((await call("account-directory?pageSize=101")).status, 400);
    assert.equal((await call("account-directory?sort=secret")).status, 400);
    await db.pool.query(`INSERT INTO account_users(id,name,email,status,created_at)
      SELECT 'paged-'||g,CASE WHEN g=1 THEN '含%_字样' ELSE '分页用户'||g END,
        'paged'||g||'@example.invalid','active',10000+g FROM generate_series(1,235) g`);
    const records = await (await call("records/accounts?pageSize=100&page=3")).json();
    assert.equal(records.total, 238); assert.equal(records.data.length, 38);
    const filtered = await (await call("records/accounts?q=" + encodeURIComponent("%_"))).json();
    assert.equal(filtered.total, 1); assert.equal(filtered.data[0].id, "paged-1");
    assert.equal((await call("records/accounts?sort=pg_sleep")).status, 400);
    assert.equal((await call("records/accounts?status=invalid")).status, 400);
    assert.equal((await call("records/accounts?from=10001&to=10011")).status, 200);
    assert.equal((await (await call("records/accounts?from=10001&to=10011&status=active")).json()).total, 10);
    assert.equal((await call("records/accounts?from=10&to=1")).status, 400);
    assert.equal((await call("records/accounts?source=memory")).status, 400);
    assert.equal((await (await call("records/workspaces")).json()).total, 0);
    upstreamStatus = 503;
    assert.equal((await call("account-directory")).status, 503);
    const overview = await (await call("overview")).json();
    assert.equal(overview.registration.status, "unavailable"); assert.equal(overview.health.status, "ok");
    upstreamStatus = 200; upstreamIssuer = "https://wrong.example.invalid";
    assert.equal((await call("account-directory")).status, 503);
    await assert.rejects(createAdminDirectoryClient({ endpoint: "http://example.invalid/api/v1/zioon/admin/account-directory", tokenFile, issuer }));
    await assert.rejects(createAdminDirectoryClient({ endpoint: endpoint + "?token=ignored", tokenFile, issuer }));
    const disabled = new PlatformAdminService({ pool: db.pool, health: async () => ({}) });
    await assert.rejects(disabled.accountDirectory({ page: 1, pageSize: 25, q: "", sort: "", order: "desc" }),
      { code: "account_directory_not_configured" });
  } finally {
    for (const running of [server, upstream]) await new Promise(resolve => { running.close(resolve); running.closeAllConnections(); });
    await db.close(); await rm(temp, { recursive: true, force: true });
  }
});
