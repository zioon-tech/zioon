import { randomUUID } from "node:crypto";
import { accountError } from "../accounts/account-policy.mjs";
import { searchLiteral } from "./record-query.mjs";
import { adminRead, snapshotCache } from "./read-query.mjs";

export const COMPONENTS = ["auth", "runtime", "workbench", "mobile", "marketplace", "adc", "memory"];
const ROLES = ["owner", "operator", "viewer"];
const text = (value, max) => {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\x00-\x08\x0b-\x1f]/.test(value)) {
    throw accountError(400, "invalid_input");
  }
  return value.trim();
};
const incident = row => ({ id: row.id, title: row.title, message: row.message,
  status: row.status, impact: row.impact, components: row.components,
  revision: row.revision, createdAt: Number(row.created_at), updatedAt: Number(row.updated_at) });
// Errors can embed prompts, URLs or credentials. Return actionable categories only.
const safeFailure = value => {
  if (!value) return null;
  const reason = String(value).toLowerCase();
  const categories = [
    [/timeout|timed out|超时/, "timeout", "请求超时"],
    [/enotfound|eai_again|dns/, "dns_error", "域名解析失败"],
    [/econn|network|fetch failed|socket/, "network_error", "网络连接失败"],
    [/rate.limit|429/, "rate_limit", "请求频率受限"],
    [/401|403|unauthor|permission|授权/, "permission_denied", "身份或权限校验失败"],
    [/persist|database|postgres/, "persistence_error", "数据保存失败"]
  ];
  const category = categories.find(([pattern]) => pattern.test(reason));
  return category ? { code: category[1], message: category[2] } : { code: "run_error", message: "运行失败，原因未分类" };
};

export class PlatformAdminService {
  constructor({ pool, health, directory = null, serviceHealth = null, cloudMonitorUrl = "", now = Date.now }) {
    Object.assign(this, { pool, health, directory, serviceHealth, now });
    this.cached = snapshotCache(now);
    this.checkHistory = [];
    this.cloudMonitorUrl = null;
    if (cloudMonitorUrl) {
      const url = new URL(cloudMonitorUrl);
      if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw new Error("Invalid cloud monitor URL");
      this.cloudMonitorUrl = url.href;
    }
  }
  async initialize() {
    await this.pool.query(`CREATE SEQUENCE IF NOT EXISTS platform_admin_role_revision;
    CREATE TABLE IF NOT EXISTS platform_admin_roles (
      user_id TEXT PRIMARY KEY REFERENCES account_users(id), role TEXT NOT NULL
        CHECK(role IN ('owner','operator','viewer')),
      revision INTEGER NOT NULL DEFAULT 1, updated_at BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS platform_admin_audit (
      sequence BIGSERIAL PRIMARY KEY, actor_id TEXT NOT NULL, action TEXT NOT NULL,
      target_id TEXT NOT NULL, details JSONB NOT NULL, created_at BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS platform_status_incidents (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, message TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('investigating','identified','monitoring','resolved','maintenance')),
      impact TEXT NOT NULL CHECK(impact IN ('minor','major','maintenance')),
      components JSONB NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
      created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS platform_status_incidents_updated ON platform_status_incidents(updated_at DESC);`);
    await this.pool.query(`CREATE TABLE IF NOT EXISTS platform_status_updates (
      sequence BIGSERIAL PRIMARY KEY, incident_id TEXT NOT NULL REFERENCES platform_status_incidents(id),
      snapshot JSONB NOT NULL, created_at BIGINT NOT NULL
    )`);
    return this;
  }
  async requireRole(principal, permitted = ROLES, client = this.pool) {
    if (principal?.kind !== "account") throw accountError(401, "authentication_required");
    if (client === this.pool) return adminRead(this.pool, connection => this.requireRole(principal, permitted, connection));
    const row = (await client.query(`SELECT r.role,r.revision FROM platform_admin_roles r
      JOIN account_users u ON u.id=r.user_id WHERE r.user_id=$1 AND u.status='active'`,
    [principal.user.id])).rows[0];
    if (!row || !permitted.includes(row.role)) throw accountError(403, "platform_admin_required");
    return row;
  }
  async write(principal, roles, action) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout = '10s'");
      // Serialize authority changes and recheck after obtaining the lock.
      await client.query("SELECT pg_advisory_xact_lock(983724619)");
      await this.requireRole(principal, roles, client);
      const result = await action(client);
      await client.query("COMMIT");
      return result;
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }
  async audit(client, principal, action, target, details) {
    await client.query(`INSERT INTO platform_admin_audit(actor_id,action,target_id,details,created_at)
      VALUES($1,$2,$3,$4,$5)`, [principal.user.id, action, target, details, this.now()]);
  }
  async overview() {
    const slow = this.cached("slow", 300000, async () => {
      const generatedAt = this.now();
      let totals = { accounts: null, workspaces: null }, status = "unavailable";
      try {
        totals = await adminRead(this.pool, async client => (await client.query(`SELECT
          (SELECT COUNT(*)::int FROM account_users WHERE status='active') AS accounts,
          (SELECT COUNT(*)::int FROM account_spaces) AS workspaces`)).rows[0]);
        status = "available";
      } catch { /* Counts must not hide machine/service health. */ }
      let registration = { status: this.directory ? "unavailable" : "not_configured", total: null };
      if (this.directory) {
        try {
          const snapshot = await this.directory.list({ page: 1, pageSize: 1, q: "", sort: "createdAt", order: "desc" });
          registration = { status: "available", total: snapshot.total, generatedAt: snapshot.generatedAt };
        } catch { /* Runtime health remains usable when the identity directory is unavailable. */ }
      }
      return { totals, registration, status, generatedAt };
    });
    const dynamic = this.cached("dynamic", 60000, async () => {
      const generatedAt = this.now();
      try {
        const totals = await adminRead(this.pool, async client => {
          const row = (await client.query(`SELECT
            (SELECT COUNT(*)::int FROM runtime_runs WHERE status='running') AS running,
            (SELECT COUNT(*)::int FROM runtime_runs WHERE status='failed' AND updated_at>=$1) AS failed_24h,
            (SELECT COUNT(*)::int FROM account_sessions WHERE revoked_at IS NULL AND expires_at>$2) AS sessions,
            (SELECT COUNT(*)::int FROM platform_status_incidents WHERE status<>'resolved') AS open_incidents`,
          [generatedAt - 86400000, generatedAt])).rows[0];
          const exists = (await client.query("SELECT to_regclass('runtime_account_workspaces') AS name")).rows[0].name;
          return { ...row, workspace_failures: exists ? (await client.query(
            "SELECT COUNT(*)::int AS count FROM runtime_account_workspaces WHERE status='failed'")).rows[0].count : null };
        });
        return { totals, generatedAt, status: "available" };
      } catch { return { generatedAt, status: "unavailable", totals: {
        running: null, failed_24h: null, sessions: null, open_incidents: null, workspace_failures: null } }; }
    });
    const [base, current, operations] = await Promise.all([slow, dynamic, this.operations()]);
    return { generatedAt: current.generatedAt, totals: { ...base.totals, ...current.totals },
      registration: base.registration, health: operations.health, services: operations.services,
      samples: { totals: { status: base.status, generatedAt: base.generatedAt },
        dynamic: { status: current.status, generatedAt: current.generatedAt } } };
  }
  async operations() {
    const sample = await this.cached("operations", 60000, async () => {
      const [health, services] = await Promise.all([
        Promise.resolve().then(() => this.health()).catch(() => ({ status: "unavailable", checks: [] })),
        Promise.resolve().then(() => this.serviceHealth?.()).catch(() => null)
      ]);
      const generatedAt = this.now();
      const result = { generatedAt, health, services: services || { generatedAt, data: [] } };
      this.checkHistory.push({ checkedAt: generatedAt, status: health.status,
        availableMemoryBytes: health.system?.memory?.availableBytes ?? null,
        availableDiskBytes: health.system?.disk?.availableBytes ?? null,
        loadRatio: health.system?.cpuCount ? health.system.loadAverage?.[0] / health.system.cpuCount : null,
        services: result.services.data.map(row => ({ id: row.id, status: row.status, latencyMs: row.latencyMs ?? null })) });
      this.checkHistory = this.checkHistory.filter(row => generatedAt - row.checkedAt <= 7200000).slice(-120);
      return result;
    });
    return { ...sample, history: this.checkHistory, cloudMonitorUrl: this.cloudMonitorUrl,
      monitoring: { mode: "on_request", refreshSeconds: 60, historyLimit: 120, continuousAlerts: "external_setup_required" } };
  }
  async accountDirectory(query) {
    if (!this.directory) throw accountError(503, "account_directory_not_configured");
    if (query.status) throw accountError(400, "invalid_query");
    if (query.sort && !["createdAt", "name", "email"].includes(query.sort)) throw accountError(400, "invalid_query");
    const snapshot = await this.directory.list({ ...query, sort: query.sort || "createdAt" });
    const linked = await adminRead(this.pool, async client => (await client.query(`SELECT i.subject,u.id,u.status,
      (SELECT COUNT(*)::int FROM account_memberships m WHERE m.user_id=u.id AND m.status='active') AS workspace_count
      FROM account_identities i JOIN account_users u ON u.id=i.user_id
      WHERE i.issuer=$1 AND i.subject=ANY($2::text[])`,
    [snapshot.issuer, snapshot.data.map(row => row.id)])).rows);
    const bySubject = new Map(linked.map(row => [row.subject, row]));
    return { ...snapshot, data: snapshot.data.map(row => {
      const runtime = bySubject.get(row.id);
      return { ...row, runtime: runtime ? { accountId: runtime.id, status: runtime.status,
        workspaceCount: runtime.workspace_count } : null };
    }) };
  }
  /** Paged management records. Existing array endpoints remain compatible. */
  async records(resource, query) {
    const definitions = {
      accounts: {
        from: `account_users u LEFT JOIN platform_admin_roles r ON r.user_id=u.id`,
        fields: `u.id,u.name,u.email,u.status,u.created_at,r.role AS platform_role,COALESCE(r.revision,0) AS role_revision,
          (SELECT COUNT(*)::int FROM account_memberships m WHERE m.user_id=u.id AND m.status='active') AS workspace_count`,
        search: ["u.id", "u.name", "u.email"], status: "u.status", statuses: ["active", "disabled"], date: "u.created_at",
        sort: { created_at: "u.created_at", name: "u.name", email: "u.email" }, defaultSort: "created_at", key: "u.id"
      },
      roles: { from: "platform_admin_roles r JOIN account_users u ON u.id=r.user_id",
        fields: "r.*,u.name,u.email,u.status",
        search: ["u.id", "u.name", "u.email"], date: "r.updated_at",
        sort: { updated_at: "r.updated_at", name: "u.name", role: "r.role" },
        defaultSort: "updated_at", key: "r.user_id" },
      runs: { from: "runtime_runs",
        fields: "id AS run_id,space_id,status,payload_json->>'createdAt' AS created_at,updated_at",
        search: ["id", "space_id", "status"], status: "status",
        statuses: ["queued", "running", "waiting", "completed", "failed", "aborted", "interrupted"], date: "updated_at",
        sort: { updated_at: "updated_at", status: "status" },
        defaultSort: "updated_at", key: "id,space_id" },
      workspaces: { from: "runtime_account_workspaces",
        fields: "account_id,workspace_id,status,error_code,attempts,updated_at",
        search: ["account_id", "workspace_id", "status"], status: "status",
        statuses: ["pending", "provisioning", "ready", "failed"], date: "updated_at", sort: { updated_at: "updated_at", status: "status" },
        defaultSort: "updated_at", key: "account_id" },
      incidents: { from: "platform_status_incidents",
        fields: "*", search: ["id", "title", "message", "status"], status: "status",
        statuses: ["investigating", "identified", "monitoring", "resolved", "maintenance"], date: "updated_at",
        sort: { updatedAt: "updated_at", title: "title", status: "status" }, defaultSort: "updatedAt", key: "id" },
      audit: { from: `platform_admin_audit a LEFT JOIN account_users actor ON actor.id=a.actor_id
          LEFT JOIN account_users target ON target.id=a.target_id`,
        fields: "a.sequence,a.actor_id,a.action,a.target_id,a.details,a.created_at,actor.name AS actor_name,target.name AS target_name",
        search: ["a.actor_id", "a.action", "a.target_id", "actor.name", "target.name"], date: "a.created_at", sort: { created_at: "a.created_at" },
        defaultSort: "created_at", key: "a.sequence" }
    };
    const def = definitions[resource];
    if (!def || query.sort && !def.sort[query.sort]) throw accountError(400, "invalid_query");
    if (query.source || query.verified || query.status && !def.statuses?.includes(query.status)) throw accountError(400, "invalid_query");
    if (resource === "workspaces"
      && !await adminRead(this.pool, async client => (await client.query("SELECT to_regclass('runtime_account_workspaces') AS name")).rows[0].name)) {
      return { data: [], total: 0, page: query.page, pageSize: query.pageSize, generatedAt: this.now() };
    }
    const search = query.q ? `%${searchLiteral(query.q)}%` : "";
    const filter = `($1='' OR ${def.search.map(field => `${field} ILIKE $1 ESCAPE '\\'`).join(" OR ")})
      ${def.status ? `AND ($2='' OR ${def.status}=$2)` : ""}
      AND ($3::bigint IS NULL OR ${def.date}>=$3) AND ($4::bigint IS NULL OR ${def.date}<$4)`;
    const values = [search, query.status || "", query.from ?? null, query.to ?? null];
    // A resource without status still binds $2 so PostgreSQL can infer its type.
    const where = `${filter} AND $2::text IS NOT NULL`;
    const sort = def.sort[query.sort || def.defaultSort];
    return adminRead(this.pool, async client => {
      const total = (await client.query(`SELECT COUNT(*)::int AS total FROM ${def.from} WHERE ${where}`, values)).rows[0].total;
      const rows = (await client.query(`SELECT ${def.fields} FROM ${def.from} WHERE ${where}
        ORDER BY ${sort} ${query.order},${def.key.split(",").map(key => `${key} ${query.order}`).join(",")} LIMIT $5 OFFSET $6`,
      [...values, query.pageSize, (query.page - 1) * query.pageSize])).rows;
      return { data: resource === "incidents" ? rows.map(incident) : rows,
        total, page: query.page, pageSize: query.pageSize, generatedAt: this.now() };
    });
  }
  async runDetails(params) {
    const spaceId = text(params.get("spaceId"), 128), runId = text(params.get("runId"), 128);
    const afterText = params.get("after") || "0";
    if (!/^\d{1,10}$/.test(afterText) || Number(afterText) > 2147483647
      || [...params.keys()].some(key => !["spaceId", "runId", "after"].includes(key))) throw accountError(400, "invalid_query");
    const after = Number(afterText);
    return adminRead(this.pool, async client => {
      const row = (await client.query(`SELECT id AS run_id,space_id,status,updated_at,
        LEFT(payload_json->>'createdAt',32) AS created_at,LEFT(payload_json->>'completedAt',32) AS completed_at,
        LEFT(payload_json->>'error',512) AS failure,
        LEFT(payload_json->'usage'->>'inputTokens',24) AS input_tokens,
        LEFT(payload_json->'usage'->>'outputTokens',24) AS output_tokens
        FROM runtime_runs WHERE space_id=$1 AND id=$2`, [spaceId, runId])).rows[0];
      if (!row) throw accountError(404, "not_found");
      const events = (await client.query(`SELECT sequence,created_at,archive_ref IS NOT NULL AS archived,
        LEFT(payload_json->>'type',80) AS type,
        LEFT(payload_json->'data'->>'name',80) AS tool,
        LEFT(payload_json->'data'->>'failureCode',80) AS failure_code,
        CASE WHEN payload_json->'data'->'ok'='true'::jsonb THEN true
          WHEN payload_json->'data'->'ok'='false'::jsonb THEN false END AS ok,
        LEFT(payload_json->'data'->>'error',512) AS failure
        FROM runtime_run_events WHERE space_id=$1 AND run_id=$2 AND sequence>$3
        ORDER BY sequence LIMIT 51`, [spaceId, runId, after])).rows;
      const numeric = value => value !== null && value !== undefined && /^\d{1,16}$/.test(String(value))
        && Number.isSafeInteger(Number(value)) ? Number(value) : null;
      const createdAt = numeric(row.created_at), completedAt = numeric(row.completed_at);
      return { generatedAt: this.now(), run: { runId, spaceId, status: row.status, updatedAt: Number(row.updated_at),
        createdAt, completedAt, durationMs: createdAt !== null && completedAt !== null && completedAt >= createdAt
          ? completedAt - createdAt : null,
        failure: safeFailure(row.failure), usage: { inputTokens: numeric(row.input_tokens), outputTokens: numeric(row.output_tokens) } },
        events: events.slice(0, 50).map(event => ({
          sequence: event.sequence, createdAt: Number(event.created_at), archived: event.archived, ok: event.ok,
          type: /^(run|model|tool|context|hook|message|reasoning)\.[a-z_.]+$/.test(event.type || "") ? event.type : "other",
          tool: /^[a-zA-Z][\w.-]{0,79}$/.test(event.tool || "") ? event.tool : null,
          failure: safeFailure(event.failure_code || event.failure)
        })), hasMore: events.length > 50, nextAfter: events.length ? events[Math.min(49, events.length - 1)].sequence : after,
        coverage: "stored_event_metadata" };
    });
  }
  async accounts() {
    return adminRead(this.pool, async client => (await client.query(`SELECT u.id,u.name,u.email,u.status,u.created_at,
      COUNT(m.space_id)::int AS workspace_count FROM account_users u LEFT JOIN account_memberships m
      ON m.user_id=u.id AND m.status='active' GROUP BY u.id ORDER BY u.created_at DESC LIMIT 200`)).rows);
  }
  async runs() {
    return adminRead(this.pool, async client => (await client.query(`SELECT id AS run_id,space_id,status,
      payload_json->>'createdAt' AS created_at,updated_at
      FROM runtime_runs ORDER BY updated_at DESC LIMIT 100`)).rows);
  }
  async workspaces() {
    return adminRead(this.pool, async client => {
      const exists = (await client.query("SELECT to_regclass('runtime_account_workspaces') AS name")).rows[0].name;
      if (!exists) return [];
      return (await client.query(`SELECT account_id,workspace_id,status,error_code,attempts,updated_at
        FROM runtime_account_workspaces ORDER BY updated_at DESC LIMIT 200`)).rows;
    });
  }
  async roles() {
    return adminRead(this.pool, async client => (await client.query(`SELECT r.*,u.name,u.email FROM platform_admin_roles r
      JOIN account_users u ON u.id=r.user_id ORDER BY r.role,u.name`)).rows);
  }
  async changeRole(principal, userId, input) {
    text(userId, 128);
    if (!Number.isSafeInteger(input.revision) || input.revision < 0
      || input.role !== null && !ROLES.includes(input.role)) throw accountError(400, "invalid_input");
    return this.write(principal, ["owner"], async client => {
      const user = (await client.query("SELECT status FROM account_users WHERE id=$1", [userId])).rows[0];
      if (!user || user.status !== "active") throw accountError(400, "active_account_required");
      const before = (await client.query("SELECT * FROM platform_admin_roles WHERE user_id=$1 FOR UPDATE", [userId])).rows[0];
      if ((before?.revision || 0) !== input.revision) throw accountError(409, "revision_conflict");
      if (before?.role === "owner" && input.role !== "owner") {
        const owners = (await client.query(`SELECT COUNT(*)::int AS count FROM platform_admin_roles r
          JOIN account_users u ON u.id=r.user_id WHERE r.role='owner' AND u.status='active'`)).rows[0].count;
        if (owners <= 1) throw accountError(409, "last_platform_owner");
      }
      if (input.role === null) await client.query("DELETE FROM platform_admin_roles WHERE user_id=$1", [userId]);
      else await client.query(`INSERT INTO platform_admin_roles(user_id,role,revision,updated_at)
        VALUES($1,$2,nextval('platform_admin_role_revision'),$3) ON CONFLICT(user_id) DO UPDATE SET role=$2,
        revision=nextval('platform_admin_role_revision'),updated_at=$3`, [userId, input.role, this.now()]);
      await this.audit(client, principal, "platform.role_changed", userId,
        { before: before?.role || null, after: input.role });
      return { changed: true };
    });
  }
  async incidents() {
    return adminRead(this.pool, async client => (await client.query(`SELECT i.*,COALESCE(updates.items,'[]'::jsonb) AS updates
      FROM platform_status_incidents i LEFT JOIN LATERAL (
        SELECT jsonb_agg(snapshot ORDER BY sequence DESC) AS items FROM (
          SELECT snapshot,sequence FROM platform_status_updates WHERE incident_id=i.id
          ORDER BY sequence DESC LIMIT 30
        ) recent
      ) updates ON true ORDER BY i.updated_at DESC LIMIT 100`)).rows
      .map(row => ({ ...incident(row), updates: row.updates })));
  }
  async changeIncident(principal, id, input) {
    const title = text(input.title, 160), message = text(input.message, 3000);
    if (!["investigating", "identified", "monitoring", "resolved", "maintenance"].includes(input.status)
      || !["minor", "major", "maintenance"].includes(input.impact)
      || !Array.isArray(input.components) || !input.components.length
      || input.components.some(c => !COMPONENTS.includes(c))
      || !Number.isSafeInteger(input.revision) || input.revision < 0) throw accountError(400, "invalid_input");
    if (id) text(id, 128);
    return this.write(principal, ["owner", "operator"], async client => {
      const before = id && (await client.query("SELECT * FROM platform_status_incidents WHERE id=$1 FOR UPDATE", [id])).rows[0];
      if ((before?.revision || 0) !== input.revision || id && !before) throw accountError(409, "revision_conflict");
      const target = id || `incident:${randomUUID()}`;
      const result = await client.query(`INSERT INTO platform_status_incidents
        (id,title,message,status,impact,components,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$7)
        ON CONFLICT(id) DO UPDATE SET title=$2,message=$3,status=$4,impact=$5,components=$6,
        revision=platform_status_incidents.revision+1,updated_at=$7 RETURNING *`,
      [target, title, message, input.status, input.impact, JSON.stringify([...new Set(input.components)]), this.now()]);
      await this.audit(client, principal, "platform.incident_updated", target,
        { before: before ? incident(before) : null, after: incident(result.rows[0]),
          status: input.status, revision: result.rows[0].revision });
      await client.query(`INSERT INTO platform_status_updates(incident_id,snapshot,created_at) VALUES($1,$2,$3)`,
        [target, incident(result.rows[0]), this.now()]);
      return incident(result.rows[0]);
    });
  }
  async history() {
return adminRead(this.pool, async client => (await client.query(`SELECT sequence,actor_id,action,target_id,details,created_at
      FROM platform_admin_audit ORDER BY sequence DESC LIMIT 200`)).rows);
  }
}
