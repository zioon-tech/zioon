import { resourceIdentity } from "./execution-resource-store.mjs";
/** Counts only; no command, file content, stdin, credential or receipt body. */
export function createAdcResourceMonitor({ pool, connection, legacyInventory = null }) {
  return async (context, resource) => {
    const { spaceId, userId } = resourceIdentity(context.principal);
    const [invocations, runs, state, legacy] = await Promise.all([
      pool.query(`SELECT status,count(*)::int AS count,sum(pg_column_size(payload_json))::bigint AS bytes,
          min(updated_at) AS oldest FROM runtime_adc_invocations
        WHERE payload_json->'identity'->>'spaceId'=$1 AND payload_json->'identity'->>'userId'=$2
          AND payload_json->'target'->>'resourceBindingId'=$3 GROUP BY status`, [spaceId, userId, resource.id]),
      pool.query(`SELECT status,count(*)::int AS count FROM runtime_runs
        WHERE payload_json->'target'->>'resourceBindingId'=$3 AND
        ((payload_json->'principal'->>'spaceId'=$1 AND payload_json->'principal'->>'userId'=$2)
          OR (payload_json->'principal'->'space'->>'id'=$1 AND payload_json->'principal'->'user'->>'id'=$2))
        GROUP BY status`, [spaceId, userId, resource.id]),
      connection.read(context),
      legacyInventory ? Promise.resolve().then(() => legacyInventory(context, resource)).catch(() => ({ verified: false })) : null
    ]);
    const sessions = Object.values(state.workspaces?.sessions || {})
      .filter(s => s.target?.resourceBindingId === resource.id && s.expiresAt > Date.now());
    const pending = invocations.rows.filter(r => !["succeeded","failed","denied","cancelled","offline"].includes(r.status));
    const activeRuns = runs.rows.filter(r => !["completed","failed","aborted"].includes(r.status));
    const blockers = [];
    if (resource.state !== "draining") blockers.push("resource_not_draining");
    if (pending.length) blockers.push("pending_adc_invocations");
    if (activeRuns.length) blockers.push("active_runs");
    if (sessions.length) blockers.push("workspace_sessions");
    // A same-name/IP/root match cannot establish a legacy device identity.
    // Retirement also needs an explicitly verified legacy mapping and a full
    // observation window; a quiet point-in-time snapshot never suffices.
    if (!legacy?.verified) blockers.push("legacy_mapping_or_observation_unverified");
    else if (legacy.blockers?.length) blockers.push(...legacy.blockers);
    return { resourceBindingId: resource.id, state: resource.state, checkedAt: Date.now(),
      invocations: invocations.rows.map(r => ({ status: r.status, count: r.count, metadataBytes: Number(r.bytes || 0),
        oldestAt: Number(r.oldest || 0) })), runs: runs.rows, workspaceSessions: sessions.length,
      terminals: Object.values(state.workspaces?.terminals || {}).filter(t => sessions.some(s => s.id === t.workspaceSessionId)).length,
      databasePool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount },
      runtimeMemory: process.memoryUsage(), legacy: legacy || { verified: false },
      retirementReady: blockers.length === 0, blockers };
  };
}
