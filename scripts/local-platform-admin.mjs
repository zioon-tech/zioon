import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve, extname, sep } from "node:path";
import pg from "pg";
import { PostgresAccountStore } from "../apps/runtime/src/accounts/postgres-account-store.mjs";
import { initializePostgresRuntimeSchema } from "../apps/runtime/src/postgres-runtime-schema.mjs";
import { PlatformAdminService } from "../apps/runtime/src/platform-admin/service.mjs";
import { createPlatformAdminHandler } from "../apps/runtime/src/platform-admin/http-handler.mjs";
import { accountError } from "../apps/runtime/src/accounts/account-policy.mjs";

// Local, disposable sample data. This command never contacts a production service.
const connectionString = process.env.ZIOON_ADMIN_PREVIEW_DATABASE_URL
  || "postgresql://zion@127.0.0.1:55432/zion?sslmode=disable";
const dbURL = new URL(connectionString);
if (!["localhost", "127.0.0.1", "[::1]"].includes(dbURL.hostname)) throw new Error("Preview requires a local PostgreSQL database");
const port = Number(process.env.ZIOON_ADMIN_PREVIEW_PORT || 5190);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid preview port");
const origin = `http://127.0.0.1:${port}`;
const schema = `zioon_admin_preview_${randomBytes(6).toString("hex")}`;
const control = new pg.Pool({ connectionString, max: 1 });
let pool, server, closing = false, loggedIn = true;
async function close() {
  if (closing) return;
  closing = true;
  if (server?.listening) await new Promise(done => { server.close(done); server.closeAllConnections(); });
  await pool?.end();
  await control.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await control.end();
}
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { void close(); });
try {
  await control.query(`CREATE SCHEMA ${schema}`);
  pool = new pg.Pool({ connectionString, max: 4, options: `-c search_path=${schema}` });
  const accounts = await new PostgresAccountStore({ pool }).initialize();
  await initializePostgresRuntimeSchema(pool);
  const issuer = "https://preview.example.invalid";
  const sampleNames = ["本地预览负责人", "林亦辰", "周景然", "陈书宁", "许知远", "沈思齐", "陆明澄", "叶清和",
    "开发体验团队", "企业协作与知识管理验证账户（长名称示例）", "顾云舟", "梁予安"];
  const registrations = Array.from({ length: 43 }, (_, index) => ({
    id: `sample-${index + 1}`, name: sampleNames[index] || `${["产品设计", "平台运维", "研发协作", "内容管理"][index % 4]}示例 ${index + 1}`,
    email: `sample${index + 1}@example.invalid`, emailVerified: index % 3 !== 0,
    createdAt: Date.now() - index * 86400000, updatedAt: Date.now() - index * 3600000,
    adc: { ownedDeviceCount: index % 4 },
    registrationSource: ["unknown", "memory", "workbench", "adc", "direct"][index % 5]
  }));
  const users = [];
  for (const row of registrations.slice(0, 8)) {
    users.push(await accounts.resolveIdentity({ issuer, subject: row.id, name: row.name, email: row.email }));
  }
  await accounts.resolveIdentity({ issuer: "https://legacy.example.invalid", subject: "history",
    name: "历史 Runtime 账户", email: "history@example.invalid" });
  const owner = users[0], principal = { kind: "account", source: "cookie", user: owner };
  const directory = {
    issuer,
    async list({ page, pageSize, q, sort, order, source, verified, from, to }) {
      const filtered = registrations.filter(row => [row.id, row.name, row.email].some(value =>
        value.toLocaleLowerCase().includes(q.toLocaleLowerCase()))
        && (!source || row.registrationSource === source) && (!verified || row.emailVerified === (verified === "true"))
        && (from === null || from === undefined || row.createdAt >= from)
        && (to === null || to === undefined || row.createdAt < to));
      filtered.sort((a, b) => (typeof a[sort] === "number" ? a[sort] - b[sort]
        : String(a[sort]).localeCompare(String(b[sort]), "zh-CN")) * (order === "asc" ? 1 : -1));
      return { issuer, generatedAt: Date.now(), total: filtered.length, page, pageSize,
        data: filtered.slice((page - 1) * pageSize, page * pageSize) };
    }
  };
  const service = await new PlatformAdminService({ pool, directory,
    serviceHealth: async () => ({ generatedAt: Date.now(), data: [
      { id: "auth", name: "统一登录（示例）", status: "ok", checkType: "discovery", checkedAt: Date.now(), message: "示例：发现接口可用", latencyMs: 52 },
      { id: "adc", name: "ADC（示例）", status: "ok", checkType: "liveness", checkedAt: Date.now(), message: "示例：健康接口可用", latencyMs: 36 },
      { id: "memory", name: "Memory（示例）", status: "unavailable", checkType: "liveness", checkedAt: Date.now(), message: "示例异常，供检查提示；未连接生产服务" }
    ] }), health: async () => ({
    status: "warning", generatedAt: Date.now(), checks: [
      { id: "database", status: "ok", message: "本地示例数据库已连接" },
      { id: "system-memory", status: "warning", message: "示例机器内存偏低" }],
    system: { cpuCount: 2, loadAverage: [1.1, 1, 0.8],
      memory: { totalBytes: 2 * 1024 ** 3, availableBytes: 220 * 1024 ** 2, swapTotalBytes: 2 * 1024 ** 3, swapUsedBytes: 480 * 1024 ** 2 },
      disk: { totalBytes: 40 * 1024 ** 3, availableBytes: 12 * 1024 ** 3 } },
    process: { memory: process.memoryUsage() }, database: { latencyMs: 3, sampledAt: Date.now(), pool: { total: pool.totalCount, max: 4, waiting: 0 } },
    uptimeSeconds: process.uptime()
  }) }).initialize();
  await pool.query(`INSERT INTO platform_admin_roles(user_id,role,revision,updated_at)
    VALUES($1,'owner',nextval('platform_admin_role_revision'),$3),
      ($2,'viewer',nextval('platform_admin_role_revision'),$3)`, [owner.id, users[1].id, Date.now()]);
  await service.changeIncident(principal, null, { title: "示例：计划维护已完成", message: "这是本地演示事件，供检查表格、详情和发布流程。",
    status: "resolved", impact: "maintenance", components: ["runtime", "adc"], revision: 0 });
  await pool.query(`CREATE TABLE runtime_account_workspaces(
    account_id TEXT PRIMARY KEY,workspace_id TEXT,status TEXT,error_code TEXT,attempts INT,updated_at BIGINT)`);
  await pool.query(`INSERT INTO runtime_account_workspaces VALUES($1,'workspace:sample','ready',NULL,1,$2)`, [owner.id, Date.now()]);
  await pool.query(`INSERT INTO runtime_account_workspaces VALUES($1,NULL,'failed','sample_provisioning_error',2,$2)`, [users[2].id, Date.now()]);
  const space = await accounts.personalSpace(owner.id);
  await pool.query(`INSERT INTO runtime_runs(id,space_id,status,payload_json,updated_at)
    VALUES('run:sample',$1,'completed',$2,$3)`,
  [space.id, JSON.stringify({ createdAt: Date.now() - 60000, completedAt: Date.now(), usage: { inputTokens: 860, outputTokens: 230 } }), Date.now()]);
  await pool.query(`INSERT INTO runtime_runs(id,space_id,status,payload_json,updated_at)
    VALUES('run:failed-sample',$1,'failed',$2,$3)`, [space.id, JSON.stringify({
      createdAt: Date.now() - 120000, completedAt: Date.now(), error: "network timeout", usage: { inputTokens: 140 }
    }), Date.now()]);
  await pool.query(`INSERT INTO runtime_run_events(space_id,run_id,sequence,event_id,created_at,payload_json)
    SELECT $1,'run:failed-sample',g,'sample:event:'||g,$2::bigint+g,
      jsonb_build_object('type',CASE WHEN g=61 THEN 'run.failed' ELSE 'tool.result' END,
        'data',jsonb_build_object('name','readFile','failureCode',CASE WHEN g=61 THEN 'timeout' ELSE NULL END))
    FROM generate_series(1,61) g`, [space.id, Date.now() - 120000]);
  const handler = createPlatformAdminHandler({ service, access: { requireLogin: async request => {
    if (!["GET", "HEAD"].includes(request.method) && request.headers.origin !== origin) throw accountError(403, "invalid_origin");
    return loggedIn ? principal : null;
  } } });
  const dist = await realpath(fileURLToPath(new URL("../dist/admin", import.meta.url)));
  server = createServer(async (req, res) => {
    try {
      if (req.headers.host !== new URL(origin).host) { res.writeHead(403); res.end(); return; }
      const url = new URL(req.url, origin);
      if (url.pathname === "/api/auth/login" && req.method === "GET") {
        loggedIn = true; res.writeHead(303, { location: "/overview" }); res.end(); return;
      }
      if (url.pathname === "/v1/platform-admin/me") {
        if (!loggedIn) {
          res.writeHead(401, { "content-type": "application/json", "cache-control": "no-store" });
          res.end(JSON.stringify({ code: "authentication_required" })); return;
        }
        const role = await service.requireRole(principal);
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify({ user: owner, ...role, preview: true })); return;
      }
      if (await handler(req, res, url)) return;
      if (url.pathname === "/v1/account/logout" && req.method === "POST" && req.headers.origin === origin) {
        loggedIn = false;
        res.writeHead(200, { "content-type": "application/json" }); res.end("{}"); return;
      }
      if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(404); res.end(); return; }
      const relative = extname(url.pathname) ? decodeURIComponent(url.pathname) : "/index.html";
      const file = await realpath(resolve(dist, "." + relative)).catch(() => "");
      if (!file || !file.startsWith(dist + sep)) { res.writeHead(404); res.end(); return; }
      const bytes = await readFile(file), extension = extname(file);
      res.writeHead(200, { "content-type": { ".html": "text/html; charset=utf-8", ".js": "text/javascript",
        ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2" }[extension] || "application/octet-stream",
        "cache-control": "no-store", "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'" });
      res.end(req.method === "HEAD" ? undefined : bytes);
    } catch (error) {
      if (!res.headersSent) { res.writeHead(503, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "local_preview_unavailable" })); }
      else res.destroy();
    }
  });
  await new Promise((done, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", done); });
  console.log(`Local Admin preview: ${origin}/overview\nSample data only. Ctrl+C removes the preview schema.`);
} catch (error) { await close(); throw error; }
