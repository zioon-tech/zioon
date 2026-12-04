import { createHash } from "node:crypto";
import { resourceError, resourceIdentity } from "./execution-resource-store.mjs";
const canonical = (v) => Array.isArray(v) ? v.map(canonical) : v && typeof v === "object"
  ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v;
export const adcHash = (v) => createHash("sha256").update(JSON.stringify(canonical(v))).digest("hex");
export const invocationOrigin = (invocation) => invocation.principal?.contentScope?.originSpaceId
  || resourceIdentity(invocation.principal).spaceId;
export class AdcInvocationStore {
  constructor(pool) { this.pool = pool; }
  async get(originSpaceId, id) {
    const rows = await this.pool.query("SELECT payload_json FROM runtime_adc_invocations WHERE origin_space_id=$1 AND invocation_id=$2", [originSpaceId, id]);
    return rows.rows[0]?.payload_json || null;
  }
  async prepare(invocation, translated) {
    const originSpaceId = invocationOrigin(invocation);
    const identity = resourceIdentity(invocation.principal);
    const requestHash = adcHash({ originSpaceId, identity, runId: invocation.runId,
      invocationId: invocation.invocationId, tool: invocation.toolCall, target: invocation.target, translated });
    const stableKey = `zioon:${adcHash([originSpaceId, invocation.runId, invocation.invocationId, invocation.target, identity])}`;
    const record = { originSpaceId, invocationId: invocation.invocationId, runId: invocation.runId,
      identity, target: invocation.target, requestHash, tool: translated.tool,
      adcInvocationId: `inv_${adcHash([originSpaceId, invocation.invocationId]).slice(0, 40)}`,
      idempotencyKey: stableKey, idempotencyKeyHash: `sha256:${createHash("sha256").update(JSON.stringify(stableKey)).digest("hex")}`,
      status: "prepared", updatedAt: Date.now() };
    await this.pool.query(`INSERT INTO runtime_adc_invocations
      (origin_space_id,invocation_id,run_id,request_hash,status,payload_json,updated_at)
      VALUES($1,$2,$3,$4,$5,$6::jsonb,$7) ON CONFLICT DO NOTHING`,
      [originSpaceId, invocation.invocationId, invocation.runId, requestHash, record.status, JSON.stringify(record), record.updatedAt]);
    const saved = await this.get(originSpaceId, invocation.invocationId);
    if (saved.requestHash !== requestHash) throw resourceError("adc_invocation_conflict", 409);
    return saved;
  }
  async update(record, patch) {
    const updatedAt = Date.now();
    const rows = await this.pool.query(`UPDATE runtime_adc_invocations SET status=COALESCE($4,status),
      payload_json=payload_json || $5::jsonb,updated_at=$6
      WHERE origin_space_id=$1 AND invocation_id=$2 AND request_hash=$3 RETURNING payload_json`,
      [record.originSpaceId, record.invocationId, record.requestHash, patch.status || null,
        JSON.stringify({ ...patch, updatedAt }), updatedAt]);
    if (!rows.rows[0]) throw resourceError("adc_invocation_conflict", 409);
    return rows.rows[0].payload_json;
  }
  async completeConsumption(context) {
    await this.pool.query(`UPDATE runtime_adc_invocations SET
      payload_json=payload_json || jsonb_build_object('consumptionReadyAt',$4::bigint)
      WHERE origin_space_id=$1 AND run_id=$2
        AND (invocation_id=$3 OR payload_json->>'consumerInvocationId'=$3)
        AND status IN ('succeeded','failed','denied','cancelled')
        AND payload_json ? 'consumptionContext' AND NOT payload_json ? 'consumptionReadyAt'`,
      [invocationOrigin(context), context.runId, context.invocationId, Date.now()]);
  }
  async consumptionPending(now = Date.now(), limit = 100, originSpaceId = null) {
    const rows = await this.pool.query(`SELECT payload_json FROM runtime_adc_invocations
      WHERE payload_json ? 'consumptionReadyAt' AND NOT payload_json ? 'consumedAt'
        AND ($3::text IS NULL OR origin_space_id=$3)
        AND status IN ('succeeded','failed','denied','cancelled')
        AND COALESCE((payload_json->>'consumptionRetryAt')::bigint,0) <= $1
      ORDER BY COALESCE((payload_json->>'consumptionRetryAt')::bigint,0),updated_at LIMIT $2`,
      [now, limit, originSpaceId]);
    return rows.rows.map(row => row.payload_json);
  }
  async confirmPersistedConsumers(originSpaceId = null) {
    // Streaming deltas are transient. The assistant transcript, including
    // reasoning and tool calls, is the authoritative per-turn durability seam.
    // Repair crashes between transcript/receipt commit and acknowledgement,
    // without making another copy of model or tool result bodies.
    await this.pool.query(`WITH batch AS (
      SELECT d.origin_space_id,d.invocation_id FROM runtime_adc_invocations d
      WHERE ($1::text IS NULL OR d.origin_space_id=$1)
        AND d.status IN ('succeeded','failed','denied','cancelled')
        AND d.payload_json ? 'consumptionContext'
        AND NOT d.payload_json ? 'consumptionReadyAt'
        AND (d.payload_json ? 'providerResult' OR EXISTS (
          SELECT 1 FROM runtime_tool_invocation_receipts r
          WHERE r.space_id=COALESCE(d.payload_json->>'consumerTranscriptSpaceId',d.origin_space_id)
            AND r.run_id=d.run_id
            AND r.invocation_id=COALESCE(d.payload_json->>'consumerInvocationId',d.invocation_id)
        ) OR (d.payload_json->>'consumerKind'='model' AND EXISTS (SELECT 1 FROM runtime_run_transcript t
          WHERE t.space_id=COALESCE(d.payload_json->>'consumerTranscriptSpaceId',d.origin_space_id)
            AND t.run_id=d.run_id AND t.ordinal=0
            AND t.turn=(d.payload_json->>'consumerTurn')::integer
            AND t.payload_json->>'attemptId'=d.payload_json->>'consumerAttemptId'
            AND t.payload_json->>'role'='assistant')))
      ORDER BY d.updated_at LIMIT 100
    ) UPDATE runtime_adc_invocations d SET payload_json=d.payload_json ||
      jsonb_build_object('consumptionReadyAt',$2::bigint)
      FROM batch WHERE d.origin_space_id=batch.origin_space_id AND d.invocation_id=batch.invocation_id`,
      [originSpaceId, Date.now()]);
  }
  async pending(originSpaceId, runId) {
    const rows = await this.pool.query(`SELECT payload_json FROM runtime_adc_invocations
      WHERE origin_space_id=$1 AND run_id=$2 AND status NOT IN ('succeeded','failed','denied','cancelled','offline')`, [originSpaceId, runId]);
    return rows.rows.map((row) => row.payload_json);
  }
}
