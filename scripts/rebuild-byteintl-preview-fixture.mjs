import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile, access } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { PostgresAccountStore } from "../apps/runtime/src/accounts/postgres-account-store.mjs";
import { seedLocalIdentityUser, localDevSubject } from "../apps/runtime/src/accounts/local-dev-oidc.mjs";

// Explicit reconstruction of a disposable test fixture, NOT recovery of the
// missing databases. Preserve only recorded test identity metadata, so the
// existing 207-side connection file can still belong to the same test user.
// No ADC credentials, old sessions, grants or Run history are imported.
const repository = resolve(import.meta.dirname, "..");
const directory = join(repository, ".migration-build/byteintl-preview-rebuilt-20261128");
const pgDirectory = join(repository, ".migration-build/byteintl-preview-postgres-20261128");
const data = join(pgDirectory, "data");
const old = JSON.parse(await readFile(join(tmpdir(), "zioon-byteintl-workbench-20261128/preview.json"), "utf8"));
if (old.email !== "test@zioon.local" || old.runtimeOrigin !== "http://localhost:18867"
  || old.issuer !== "http://localhost:18081") throw new Error("Only the reserved local ByteIntl fixture may be reconstructed.");
const execute = promisify(execFile);
const pgBin = "/opt/homebrew/opt/postgresql@16/bin";
await mkdir(pgDirectory, { recursive: true, mode: 0o700 });
await mkdir(directory, { recursive: true, mode: 0o700 });
try { await access(join(data, "PG_VERSION")); }
catch (error) {
  if (error.code !== "ENOENT") throw error;
  await execute(join(pgBin, "initdb"), ["-D", data, "-U", "zion", "-A", "trust", "--encoding=UTF8", "--locale=C"],
    { timeout: 30000 });
}
try { await execute(join(pgBin, "pg_ctl"), ["status", "-D", data]); }
catch {
  await execute(join(pgBin, "pg_ctl"), ["start", "-D", data, "-l", join(pgDirectory, "postgres.log"),
    "-o", "-p 55433 -h 127.0.0.1 -c unix_socket_directories="], { timeout: 30000 });
}
const adminUrl = "postgresql://zion@127.0.0.1:55433/postgres?sslmode=disable";
const admin = new pg.Pool({ connectionString: adminUrl, max: 1, connectionTimeoutMillis: 10000 });
const configPath = join(directory, "preview.json");
let config;
try { config = JSON.parse(await readFile(configPath, "utf8")); }
catch (error) { if (error.code !== "ENOENT") throw error; }
try {
  if (!config) {
    const database = `byteintl_rebuilt_${randomBytes(5).toString("hex")}`;
    await admin.query(`CREATE DATABASE "${database}"`);
    const url = new URL(adminUrl); url.pathname = `/${database}`;
    const accounts = await new PostgresAccountStore({ connectionString: url.href }).initialize();
    try {
      const now = Date.now();
      await accounts.transaction(async client => {
        await client.query("INSERT INTO account_users(id,name,email,created_at) VALUES($1,$2,$3,$4)",
          [old.userId, "ADC 本地测试", old.email, now]);
        await client.query("INSERT INTO account_identities(issuer,subject,user_id) VALUES($1,$2,$3)",
          [old.issuer, localDevSubject(old.email), old.userId]);
        await client.query("INSERT INTO account_spaces(id,name,kind,created_by,created_at) VALUES($1,$2,'personal',$3,$4)",
          [old.spaceId, "ADC 本地测试", old.userId, now]);
        await client.query(`INSERT INTO account_memberships(space_id,user_id,role,status,created_at,updated_at)
          VALUES($1,$2,'owner','active',$3,$3)`, [old.spaceId, old.userId, now]);
      });
      const password = randomBytes(18).toString("base64url");
      await seedLocalIdentityUser({ pool: accounts.pool, email: old.email, name: "ADC 本地测试", password });
      await writeFile(join(directory, "本地测试登录.txt"),
        `这是新建的本地验收环境，旧会话和 ADC OAuth 未恢复。\n\n入口：${old.runtimeOrigin}/\n账号：${old.email}\n密码：${password}\n\n登录后，在 ADC 中重新选择「ByteIntl Workbench 本地验收 20261128」并授权。\n`,
        { mode: 0o600, flag: "wx" });
      config = { ...old, databaseUrl: url.href, identityDatabaseUrl: url.href,
        fixtureReconstructed: true, reconstructedAt: new Date().toISOString(),
        originalDatabaseRestored: false };
      await writeFile(configPath, JSON.stringify(config, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    } finally { await accounts.close(); }
  }
} finally { await admin.end(); }
console.log(JSON.stringify({ directory, pgDirectory, port: 55433, workbench: config.runtimeOrigin,
  loginInstructions: join(directory, "本地测试登录.txt"), originalDatabaseRestored: false,
  adcAuthorizationRequired: true }));
