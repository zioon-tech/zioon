import { accountError } from "../accounts/account-policy.mjs";

export async function acquireAdminClient(pool, timeoutMs = 1500) {
  let expired = false, timer;
  const pending = pool.connect().then(client => {
    if (expired) { client.release(); throw accountError(503, "admin_query_timeout"); }
    return client;
  });
  try {
    return await Promise.race([pending, new Promise((_, reject) => {
      timer = setTimeout(() => { expired = true; reject(accountError(503, "admin_query_timeout")); }, timeoutMs);
    })]);
  } finally { clearTimeout(timer); }
}

export async function adminRead(pool, action, { timeoutMs = 3000, acquireTimeoutMs = 1500 } = {}) {
  const client = await acquireAdminClient(pool, acquireTimeoutMs);
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query(`SET LOCAL statement_timeout = '${Math.max(1, Math.min(5000, timeoutMs))}ms'`);
    const value = await action(client);
    await client.query("COMMIT");
    return value;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
}

// Only fixed service snapshot keys use this cache; errors never return old successes.
export function snapshotCache(now) {
  const entries = new Map();
  return (key, ttl, load) => {
    const entry = entries.get(key);
    if (entry?.flight) return entry.flight;
    if (entry && now() - entry.at < ttl) return Promise.resolve(entry.value);
    const next = {};
    next.flight = Promise.resolve().then(load).then(value => {
      entries.set(key, { at: now(), value });
      return value;
    }).catch(error => { entries.delete(key); throw error; });
    entries.set(key, next);
    return next.flight;
  };
}
