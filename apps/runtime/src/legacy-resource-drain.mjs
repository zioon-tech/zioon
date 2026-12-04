import { resourceError, resourceIdentity } from "./execution-resource-store.mjs";
import { EXTENSION_HOST_TOOL } from "../../../packages/plugin-sdk/src/host-contract.mjs";

const sameTarget = (target, row) => target?.nodeId === row.node_id
  && (!target.resourceId || target.resourceId === row.resource_id);
const terminalState = new Set(["completed", "failed", "aborted"]);
const recordIdentity = (record) => {
  try { return resourceIdentity(record?.principal); } catch { return {}; }
};

/** Admission only. Existing work must still pass the original authorization. */
export class LegacyResourceDrain {
  constructor({ pool, broker, runs, inventory, now = () => Date.now(), observationMs = 86400000 }) {
    Object.assign(this, { pool, broker, runs, inventory, now, observationMs });
  }
  async get(principal, bindingId) {
    const { spaceId, userId } = resourceIdentity(principal);
    const result = await this.pool.query(`SELECT * FROM runtime_legacy_resource_drain
      WHERE space_id=$1 AND user_id=$2 AND binding_id=$3`, [spaceId, userId, bindingId]);
    return result.rows[0] || null;
  }
  async update(context, bindingId, input) {
    if (context.principal?.kind !== "account") throw resourceError("resource_human_registration_required");
    if (Object.keys(input).some(k => !["nodeId","resourceId","instanceId","state","expectedRevision"].includes(k))
      || !["active","draining"].includes(input.state) || !Number.isSafeInteger(input.expectedRevision)
      || input.expectedRevision < 0 || !input.nodeId || !input.instanceId || typeof input.resourceId !== "string")
      throw resourceError("legacy_drain_input_invalid", 422);
    const previous = input.expectedRevision ? await this.get(context.principal, bindingId) : null;
    const releasesSavedMapping = input.state === "active" && previous
      && previous.node_id === input.nodeId && previous.resource_id === input.resourceId
      && previous.instance_id === input.instanceId;
    // Clearing one's saved admission fence must work after a feature rollback,
    // disconnection or instance restart. It does not bypass execution grants.
    if (!releasesSavedMapping) {
      const target = this.broker?.registeredTargets().find(({ node, resource }) =>
        node.registration.nodeId === input.nodeId && node.registration.instanceId === input.instanceId
        && (resource?.resourceId || "") === input.resourceId);
      if (!target || !this.broker.isOnline(target.node)) throw resourceError("legacy_identity_unavailable", 409);
      await this.broker.authorizeExecutionTarget(context, target);
    }
    const { spaceId, userId } = resourceIdentity(context.principal);
    const params = [spaceId, userId, bindingId, input.nodeId, input.resourceId, input.instanceId,
      input.state, input.state === "draining" ? this.now() : null];
    const result = input.expectedRevision === 0
      ? await this.pool.query(`INSERT INTO runtime_legacy_resource_drain
          (space_id,user_id,binding_id,node_id,resource_id,instance_id,revision,state,drain_started_at)
          VALUES ($1,$2,$3,$4,$5,$6,1,$7,$8) ON CONFLICT DO NOTHING RETURNING revision`, params)
      : await this.pool.query(`UPDATE runtime_legacy_resource_drain SET revision=revision+1,
          state=$7,instance_id=$6,drain_started_at=CASE WHEN state=$7 THEN drain_started_at ELSE $8 END,
          quiet_since=NULL,checked_at=NULL WHERE space_id=$1 AND user_id=$2 AND binding_id=$3
          AND node_id=$4 AND resource_id=$5 AND (instance_id=$6 OR state='active') AND revision=$9 RETURNING revision`,
          [...params, input.expectedRevision]);
    if (!result.rows[0]) throw resourceError("legacy_drain_revision_conflict", 409);
    return this.get(context.principal, bindingId);
  }
  async authorizeAdmission(context, target = context.target) {
    if (target?.provider === "adc" || target?.resourceBindingId || !target?.nodeId || !context.principal) return;
    const { spaceId, userId } = resourceIdentity(context.principal);
    const result = await this.pool.query(`SELECT node_id,resource_id FROM runtime_legacy_resource_drain
      WHERE space_id=$1 AND user_id=$2 AND state='draining' AND node_id=$3`, [spaceId, userId, target.nodeId]);
    if (result.rows.some(row => sameTarget(target, row))) throw resourceError("legacy_resource_draining", 409);
  }
  async authorizeInvocation(context, selected) {
    if (!context.principal) return;
    const target = { nodeId: selected.node.registration.nodeId, resourceId: selected.resource?.resourceId || "" };
    const { spaceId, userId } = resourceIdentity(context.principal);
    const result = await this.pool.query(`SELECT * FROM runtime_legacy_resource_drain
      WHERE space_id=$1 AND user_id=$2 AND node_id=$3 AND resource_id=$4 AND state='draining'`,
      [spaceId, userId, target.nodeId, target.resourceId]);
    const row = result.rows[0];
    if (!row) return;
    const call = context.toolCall, args = call?.arguments || {};
    // Inventory, stop/cancel/dispose and interaction with existing terminals
    // remain usable. Creating/reactivating a terminated terminal is new work.
    if (call?.name === "zion.internal.deviceService") {
      const path = new URL(args.path || "/", "http://device").pathname;
      if (["GET","HEAD","DELETE"].includes(args.method)) return;
      if (/^\/sessions\/[^/]+\/(exec|input|resize)$/.test(path)) return;
    }
    if (context.extensionCleanup || (call?.name === EXTENSION_HOST_TOOL
      && ["poll","cancel","dispose"].includes(args.action))) return;
    // Trust durable server records, never a caller-supplied timestamp.
    const run = context.runId ? await this.runs.get(context.runId) : null;
    const owner = recordIdentity(run);
    if (run && owner.spaceId === spaceId && owner.userId === userId
      && !terminalState.has(run.status) && Number(run.createdAt) < Number(row.drain_started_at)) return;
    throw resourceError("legacy_resource_draining", 409);
  }
  async inspect(context, resource) {
    const row = await this.get(context.principal, resource.id);
    if (!row) return { verified: false, blockers: ["legacy_mapping_unverified"] };
    const target = this.broker?.registeredTargets().find(({ node, resource: root }) =>
      node.registration.nodeId === row.node_id && node.registration.instanceId === row.instance_id
      && (root?.resourceId || "") === row.resource_id);
    const blockers = [];
    if (row.state !== "draining") blockers.push("legacy_not_draining");
    if (!target || !this.broker.isOnline(target.node)) blockers.push("legacy_identity_or_presence_unverified");
    const pending = [...(this.broker?.pending?.values() || [])].filter(p => p.nodeId === row.node_id).length;
    if (pending) blockers.push("pending_legacy_invocations");
    const counts = await this.pool.query(`SELECT
      (SELECT count(*)::int FROM runtime_runs WHERE space_id=$1 AND status NOT IN ('completed','failed','aborted')
        AND (payload_json->'target'->>'nodeId'=$2 OR payload_json->'target' IS NULL)) AS runs,
      (SELECT count(*)::int FROM runtime_scheduler_tasks WHERE space_id=$1 AND enabled=true
        AND (payload_json->'target'->>'nodeId'=$2 OR payload_json->>'nodeId'=$2
          OR (payload_json->'target' IS NULL AND payload_json->>'nodeId' IS NULL))) AS schedules`,
      [row.space_id, row.node_id]);
    const { runs, schedules } = counts.rows[0];
    if (runs) blockers.push("active_legacy_runs");
    if (schedules) blockers.push("legacy_scheduled_consumers");
    let inventory;
    try { inventory = target && await this.inventory(context, row); } catch { /* unavailable remains a blocker */ }
    if (!inventory?.verified) blockers.push("legacy_consumer_inventory_unverified");
    if (inventory?.sessions) blockers.push("legacy_terminal_sessions");
    if (inventory?.extensions) blockers.push("legacy_extension_consumers");
    if (inventory?.development) blockers.push("legacy_development_consumers");
    const now = this.now();
    const quietSince = !blockers.length ? (row.checked_at && now - Number(row.checked_at) <= 60000
      ? Number(row.quiet_since || now) : now) : null;
    await this.pool.query(`UPDATE runtime_legacy_resource_drain SET quiet_since=$4,checked_at=$5
      WHERE space_id=$1 AND user_id=$2 AND binding_id=$3 AND revision=$6`,
      [row.space_id,row.user_id,row.binding_id,quietSince,now,row.revision]);
    if (!quietSince || now - quietSince < this.observationMs) blockers.push("legacy_observation_window_incomplete");
    return { verified: true, mapping: { nodeId: row.node_id, resourceId: row.resource_id,
      instanceId: row.instance_id, revision: row.revision, state: row.state },
      pendingInvocations: pending, runs, schedules, inventory: inventory || { verified: false },
      observation: { requiredMs: this.observationMs, quietSince, checkedAt: now, maxSampleGapMs: 60000 },
      blockers };
  }
}
