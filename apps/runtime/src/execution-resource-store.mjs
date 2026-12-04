import { randomBytes } from "node:crypto";
export const resourceError = (code, statusCode = 403) => Object.assign(new Error(code), { code, statusCode });
export function resourceIdentity(principal) {
  const spaceId = principal?.kind === "account" ? principal.space?.id : principal?.spaceId;
  const userId = principal?.kind === "account" ? principal.user?.id : principal?.userId;
  if (!spaceId || !userId || (principal?.kind !== "account" && (!principal?.grantId || principal.version !== 1)))
    throw resourceError("resource_account_required");
  return { spaceId, userId };
}
const decode = (row) => row ? { ...row.payload_json, revision: Number(row.revision), state: row.state } : null;
export const executionRevision = (binding) => binding.executionRevision ?? binding.revision;
export class ExecutionResourceStore {
  constructor(pool) { this.pool = pool; }
  async list(principal) {
    const { spaceId, userId } = resourceIdentity(principal);
    const rows = await this.pool.query("SELECT * FROM runtime_execution_resources WHERE space_id=$1 AND user_id=$2 ORDER BY updated_at DESC",
      [spaceId, userId]);
    return rows.rows.map(decode);
  }
  async get(principal, id) {
    const { spaceId, userId } = resourceIdentity(principal);
    const rows = await this.pool.query("SELECT * FROM runtime_execution_resources WHERE space_id=$1 AND user_id=$2 AND id=$3",
      [spaceId, userId, id]);
    return decode(rows.rows[0]);
  }
  async create(principal, input) {
    const { spaceId, userId } = resourceIdentity(principal);
    const id = `erb_${randomBytes(16).toString("hex")}`;
    const record = { ...input, id, spaceId, userId, revision: 1, executionRevision: 1,
      state: "active", connectionGeneration: input.connectionGeneration || 1 };
    await this.pool.query(`INSERT INTO runtime_execution_resources
      (space_id,user_id,id,provider,revision,state,payload_json,updated_at) VALUES ($1,$2,$3,$4,1,'active',$5::jsonb,$6)`,
      [spaceId, userId, id, input.provider, JSON.stringify(record), Date.now()]);
    return record;
  }
  async register(principal, input) {
    const owner = resourceIdentity(principal), client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const key = JSON.stringify([owner, input.provider, input.adcAccountId, input.connectionGeneration,
        input.providerNodeId, input.rootId, input.rootPath, input.platform]);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [key]);
      const store = new ExecutionResourceStore(client);
      const existing = (await store.list(principal)).find(r => r.state === "active" && r.provider === input.provider
        && r.adcAccountId === input.adcAccountId && r.connectionGeneration === input.connectionGeneration
        && r.providerNodeId === input.providerNodeId && r.rootId === input.rootId
        && r.rootPath === input.rootPath && r.platform === input.platform);
      const result = existing || await store.create(principal, input);
      await client.query("COMMIT");
      return result;
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }
  async update(principal, id, expectedRevision, patch) {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw resourceError("resource_revision_required", 422);
    const current = await this.get(principal, id);
    if (!current) throw resourceError("resource_not_found", 404);
    const state = patch.state ?? current.state;
    if (!["active", "disabled", "draining"].includes(state)) throw resourceError("resource_state_invalid", 422);
    // Device/root identity is immutable; selecting another one creates a binding.
    if (Object.keys(patch).some((key) => !["state", "label"].includes(key))) throw resourceError("resource_patch_invalid", 422);
    // A drain/label edit keeps the admitted execution identity. Disabling or
    // reactivating a disabled binding invalidates every prior target.
    const next = { ...current, ...patch, state, revision: expectedRevision + 1,
      executionRevision: state !== current.state && (state === "disabled" || current.state === "disabled")
        ? expectedRevision + 1 : executionRevision(current) };
    const result = await this.pool.query(`UPDATE runtime_execution_resources
      SET revision=revision+1,state=$5,payload_json=$6::jsonb,updated_at=$7
      WHERE space_id=$1 AND user_id=$2 AND id=$3 AND revision=$4 RETURNING *`,
      [current.spaceId, current.userId, id, expectedRevision, state, JSON.stringify(next), Date.now()]);
    if (!result.rows[0]) throw resourceError("resource_revision_conflict", 409);
    return decode(result.rows[0]);
  }
  async reconnect(principal, binding, generation) {
    const { spaceId, userId } = resourceIdentity(principal);
    if (!Number.isSafeInteger(generation) || generation <= binding.connectionGeneration)
      throw resourceError("adc_connection_generation_changed");
    const next = { ...binding, connectionGeneration: generation,
      revision: binding.revision + 1, executionRevision: binding.revision + 1 };
    const result = await this.pool.query(`UPDATE runtime_execution_resources
      SET revision=revision+1,payload_json=$5::jsonb,updated_at=$6
      WHERE space_id=$1 AND user_id=$2 AND id=$3 AND revision=$4 AND state='active' RETURNING *`,
      [spaceId, userId, binding.id, binding.revision, JSON.stringify(next), Date.now()]);
    if (result.rows[0]) return decode(result.rows[0]);
    const current = await this.get(principal, binding.id);
    // Concurrent admissions may share the same successful refresh. A disable,
    // reactivation or any intervening edit must require a fresh admission.
    if (current?.state === "active" && current.revision === next.revision
      && executionRevision(current) === next.executionRevision
      && current.connectionGeneration === generation) return current;
    throw resourceError("resource_revision_conflict", 409);
  }
}
