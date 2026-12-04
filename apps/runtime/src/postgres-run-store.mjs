import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { snapshotContextMessages } from "./conversation-input.mjs";
import { eventArchiveReadSql, hydrateEventRows } from "./run-event-archives.mjs";
import { encodeReceiptBody, hydrateReceiptRows, receiptReadSql, insertReceiptBody } from "./receipt-bodies.mjs";

const SESSION_MESSAGE_COMMAND_STALE_MS = 15 * 60_000;
const DEFAULT_MODEL_REQUEST_DETAIL_MAX_BYTES = 0;
const DEFAULT_MODEL_REQUEST_DETAIL_MAX_ROWS = 200;
const DEFAULT_MODEL_REQUEST_DETAIL_MAX_STORED_BYTES = 16 * 1024 * 1024;
const DEFAULT_MODEL_REQUEST_DETAIL_RETENTION_MS = 24 * 60 * 60_000;
const DEFAULT_MODEL_REQUEST_DETAIL_GLOBAL_MAX_BYTES = 64 * 1024 * 1024;
const DEFAULT_MODEL_REQUEST_DETAIL_GLOBAL_MAX_ROWS = 2_000;
const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);
const conversationInputSelect = `SELECT c.*,
  CASE WHEN c.status='reserved' AND c.reserved_until <= EXTRACT(EPOCH FROM clock_timestamp()) * 1000
    THEN 'rejected' ELSE c.status END AS effective_status,
  CASE WHEN c.messages_ref IS NOT NULL
    THEN runtime_read_message_blob(c.space_id,c.messages_ref) END AS frozen_messages,
  CASE WHEN c.context_ref IS NOT NULL
    THEN runtime_read_message_blob(c.space_id,c.context_ref) END AS frozen_context
  FROM runtime_conversation_inputs c`;
const pendingMessageSpaceSelect = `SELECT space_id FROM (
  SELECT space_id FROM runtime_message_blobs WHERE segment_refs IS NULL
  UNION ALL SELECT space_id FROM runtime_run_inputs
    WHERE messages_ref IS NULL AND jsonb_typeof(messages_json)='array'
  UNION ALL SELECT space_id FROM runtime_conversation_inputs
    WHERE (messages_ref IS NULL AND jsonb_typeof(payload_json->'messages')='array')
      OR (context_ref IS NULL AND jsonb_typeof(payload_json->'contextMessages')='array')
) pending WHERE ($1::text IS NULL OR space_id>$1) ORDER BY space_id LIMIT 1`;

function clone(value) {
  if (value == null) return value;
  return JSON.parse(JSON.stringify(value));
}

function payload(row) {
  const value = row?.payload_json;
  if (value == null) return null;
  return typeof value === "string" ? JSON.parse(value) : clone(value);
}

function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right));
    return `{${entries.map(([key, item]) =>
      `${JSON.stringify(key)}:${canonicalJson(item)}`
    ).join(",")}}`;
  }
  if (typeof value === "number" && !Number.isFinite(value)) return "null";
  if (typeof value === "bigint") return JSON.stringify(String(value));
  return JSON.stringify(value) ?? "null";
}

function hashJson(value) {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function toolName(value) {
  const tool = value && typeof value === "object" ? value : {};
  const fn = tool.function && typeof tool.function === "object"
    ? tool.function
    : {};
  return String(fn.name || tool.name || "").trim();
}

export function summarizeModelRequestEvent(event, { detailAvailable = false } = {}) {
  const data = event?.data && typeof event.data === "object" ? event.data : {};
  const requestPayload = data.payload && typeof data.payload === "object"
    ? data.payload
    : null;
  if (!requestPayload) {
    const { detailAvailable: _detailAvailable, rawRunId: _rawRunId,
      rawEventSequence: _rawEventSequence, ...summary } = data;
    return detailAvailable ? {
      ...event,
      data: {
        ...summary,
        detailAvailable: true,
        rawRunId: String(event.runId || ""),
        rawEventSequence: Number(event.sequence)
      }
    } : event?.type === "model.request" ? { ...event, data: summary } : event;
  }
  const messages = Array.isArray(requestPayload.messages) ? requestPayload.messages : [];
  const tools = Array.isArray(requestPayload.tools) ? requestPayload.tools : [];
  const configKeys = [
    "frequency_penalty", "max_completion_tokens", "max_tokens",
    "model", "presence_penalty", "reasoning_effort", "seed", "stop", "stream",
    "temperature", "thinking", "top_p"
  ];
  const { payload: _payload, detailAvailable: _detailAvailable, rawRunId: _rawRunId,
    rawEventSequence: _rawEventSequence, ...metadata } = data;
  const canonicalPayload = canonicalJson(requestPayload);
  return {
    ...event,
    data: {
      ...metadata,
      summaryVersion: 1,
      messageCount: messages.length,
      toolCount: tools.length,
      toolNames: Array.from(new Set(tools.map(toolName).filter(Boolean))),
      payloadBytes: Buffer.byteLength(canonicalPayload, "utf8"),
      payloadHash: createHash("sha256").update(canonicalPayload).digest("hex"),
      messagesHash: hashJson(messages),
      toolsHash: hashJson(tools),
      ...(detailAvailable ? {
        detailAvailable: true,
        rawRunId: String(event.runId || ""),
        rawEventSequence: Number(event.sequence)
      } : {}),
      config: Object.fromEntries(configKeys
        .filter((key) => requestPayload[key] !== undefined)
        .map((key) => [key, requestPayload[key]]))
    }
  };
}

function receiptFromRow(row) {
  return row ? {
    invocationId: String(row.invocation_id),
    runId: String(row.run_id),
    toolName: String(row.tool_name),
    requestHash: String(row.request_hash),
    result: clone(row.result_json),
    completedAt: Number(row.completed_at)
  } : null;
}

export class PostgresRunStore {
  backend = "postgres";

  constructor(pool, {
    spaceId,
    webhooks = null,
    modelRequestDetailMaxBytes = DEFAULT_MODEL_REQUEST_DETAIL_MAX_BYTES,
    modelRequestDetailMaxRows = DEFAULT_MODEL_REQUEST_DETAIL_MAX_ROWS,
    modelRequestDetailMaxStoredBytes =
      DEFAULT_MODEL_REQUEST_DETAIL_MAX_STORED_BYTES,
    modelRequestDetailRetentionMs = DEFAULT_MODEL_REQUEST_DETAIL_RETENTION_MS,
    modelRequestDetailGlobalMaxBytes = DEFAULT_MODEL_REQUEST_DETAIL_GLOBAL_MAX_BYTES,
    modelRequestDetailGlobalMaxRows = DEFAULT_MODEL_REQUEST_DETAIL_GLOBAL_MAX_ROWS,
    now = () => Date.now()
  }) {
    if (!pool?.query || !pool?.connect) throw new Error("PostgreSQL Run Store requires a Pool");
    if (!spaceId) throw new Error("PostgreSQL Run Store requires a Space ID");
    this.pool = pool;
    this.spaceId = String(spaceId);
    if (webhooks && webhooks.spaceId !== this.spaceId) throw new Error("Webhook Space mismatch");
    this.webhooks = webhooks;
    this.modelRequestDetailMaxBytes = Math.max(
      0,
      Number(modelRequestDetailMaxBytes) || 0
    );
    this.modelRequestDetailMaxRows = Math.max(
      0,
      Math.floor(Number(modelRequestDetailMaxRows) || 0)
    );
    this.modelRequestDetailMaxStoredBytes = Math.max(
      0,
      Number(modelRequestDetailMaxStoredBytes) || 0
    );
    this.modelRequestDetailRetentionMs = Math.max(
      0,
      Number(modelRequestDetailRetentionMs) || 0
    );
    this.modelRequestDetailGlobalMaxBytes = Math.max(0, Number(modelRequestDetailGlobalMaxBytes) || 0);
    this.modelRequestDetailGlobalMaxRows = Math.max(0, Math.floor(Number(modelRequestDetailGlobalMaxRows) || 0));
    this.now = now;
    this.eventListeners = new Set();
  }

  async transaction(action, { client: externalClient } = {}) {
    if (externalClient) return action(externalClient);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await action(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async runStorageMaintenanceBatch({ maxRows = 128 } = {}) {
    const limit = Math.max(1, Math.min(128, Math.floor(Number(maxRows) || 128)));
    const startedAt = this.now();
    let phase = "checkpoints";
    const result = await this.transaction(async client => {
      await client.query("SET LOCAL lock_timeout = '500ms'");
      await client.query("SET LOCAL statement_timeout = '2000ms'");
      // Never remove a waiting/running recovery point, or one whose durable
      // terminal projection has not finished. Receipts and frozen inputs survive.
      const checkpoints = await client.query(`WITH eligible AS (
        SELECT c.space_id,c.run_id,c.sequence FROM runtime_run_checkpoints c
        JOIN runtime_runs r ON r.space_id=c.space_id AND r.id=c.run_id
        WHERE EXISTS (SELECT 1 FROM runtime_run_checkpoints newer
            WHERE newer.space_id=c.space_id AND newer.run_id=c.run_id AND newer.sequence>c.sequence)
          OR (r.status = 'completed' AND r.updated_at<$1
            AND NOT EXISTS (SELECT 1 FROM runtime_run_completion_tasks t
              WHERE t.space_id=c.space_id AND t.run_id=c.run_id AND t.status<>'completed'))
        ORDER BY c.created_at LIMIT $2 FOR UPDATE OF c SKIP LOCKED
      ) DELETE FROM runtime_run_checkpoints c USING eligible e
        WHERE c.space_id=e.space_id AND c.run_id=e.run_id AND c.sequence=e.sequence`,
      [this.now() - 7 * 24 * 60 * 60_000, limit]);
      phase = "model-details";
      const details = await this.maintainModelDetails(client, limit);
      phase = "message-segments";
      const inputs = await this.migrateGlobalMessageSegments(client, 1);
      // Stream deltas are transient. Legacy fragments were retired after
      // preserving final output and consolidating incomplete historical text.
      const transientEvents = {
        complete: true, rewrittenRows: 0, rawBytes: 0, compressedBytes: 0
      };
      return {
        complete: checkpoints.rowCount < limit && details.complete && inputs.complete && transientEvents.complete,
        checkpoints: { complete: checkpoints.rowCount < limit, deletedRows: checkpoints.rowCount },
        modelRequests: details,
        inputs,
        transientEvents
      };
    }).catch(error => {
      this.maintenanceStats = { ...this.maintenanceStats, lastFailedAt: this.now(),
        phase, elapsedMs: this.now() - startedAt, errorCode: String(error?.code || "unknown"),
        failures: (this.maintenanceStats?.failures || 0) + 1 };
      error.maintenancePhase = phase;
      throw error;
    });
    this.maintenanceStats = { ...result, lastCompletedAt: this.now(),
      phase: "complete", elapsedMs: this.now() - startedAt, failures: this.maintenanceStats?.failures || 0,
      totalDeletedCheckpoints: (this.maintenanceStats?.totalDeletedCheckpoints || 0) + result.checkpoints.deletedRows,
      totalDeletedDetails: (this.maintenanceStats?.totalDeletedDetails || 0) + result.modelRequests.deletedDetails,
      totalSegmentedInputs: (this.maintenanceStats?.totalSegmentedInputs || 0) + result.inputs.rewrittenRows,
      totalArchivedEvents: (this.maintenanceStats?.totalArchivedEvents || 0) + result.transientEvents.rewrittenRows,
      totalArchivedRawBytes: (this.maintenanceStats?.totalArchivedRawBytes || 0) + result.transientEvents.rawBytes,
      totalArchivedCompressedBytes: (this.maintenanceStats?.totalArchivedCompressedBytes || 0) + result.transientEvents.compressedBytes };
    return result;
  }

  async create(record) {
    const { inputMessages, ...storedRecord } = record;
    try {
      await this.transaction(async client => {
      await client.query(
        `INSERT INTO runtime_runs (space_id, id, payload_json, status, updated_at)
         VALUES ($1, $2, $3::jsonb, $4, $5)`,
        [this.spaceId, record.id, JSON.stringify(storedRecord), record.status, record.updatedAt]
      );
      if (Array.isArray(inputMessages)) {
        const ref = await this.storeMessages(client, inputMessages);
        await client.query(
          `INSERT INTO runtime_run_inputs (space_id, run_id, messages_json, messages_ref)
           VALUES ($1, $2, 'null'::jsonb, $3)`, [this.spaceId, record.id, ref]);
      }
      const inputId = record.metadata?.conversationInputId;
      if (inputId) {
        const claimed = await client.query(
          `UPDATE runtime_conversation_inputs
           SET status = 'accepted', run_id = $3,
             response_json = COALESCE(response_json, '{}'::jsonb) || $4::jsonb
           WHERE space_id = $1 AND id = $2 AND session_id = $5 AND status = 'reserved'
             AND reserved_until > EXTRACT(EPOCH FROM clock_timestamp()) * 1000
           RETURNING id`,
          [this.spaceId, inputId, record.id, JSON.stringify({
            runId: record.id, attemptId: record.attemptId, status: "accepted",
            inputSnapshotId: inputId, model: record.model || null, policy: record.policy
          }), record.sessionId]
        );
        if (!claimed.rowCount) throw new Error("Conversation input is no longer reserved");
      }
      });
    } catch (error) {
      if (error?.code === "23505") throw new Error(`Run already exists: ${record.id}`);
      throw error;
    }
  }

  async append(inputEvent, patch, detailEvent = null, outbox = [], checkpoint = null, waitId = null) {
    if (!Array.isArray(outbox) || outbox.length > 100) throw new Error("invalid_run_outbox");
    const rawDetailEvent = detailEvent || inputEvent;
    const captureEnabled = this.modelRequestDetailMaxBytes > 0
      && this.modelRequestDetailMaxRows > 0
      && this.modelRequestDetailMaxStoredBytes > 0
      && this.modelRequestDetailGlobalMaxBytes > 0
      && this.modelRequestDetailGlobalMaxRows > 0
      && this.modelRequestDetailRetentionMs > 0;
    const rawEvent = captureEnabled && rawDetailEvent?.type === "model.request"
      && rawDetailEvent?.data?.payload
      ? JSON.stringify(rawDetailEvent)
      : "";
    const rawBytes = rawEvent ? Buffer.byteLength(rawEvent, "utf8") : 0;
    const detail = rawBytes > 0 && rawBytes <= this.modelRequestDetailMaxBytes
      ? await gzipAsync(Buffer.from(rawEvent, "utf8"), { level: 1 })
      : null;
    const retainedDetail = detail?.length <= this.modelRequestDetailMaxStoredBytes
      ? detail
      : null;
    let event = summarizeModelRequestEvent(inputEvent, {
      detailAvailable: !!retainedDetail
    });
    const written = await this.transaction(async (client) => {
      const currentResult = await client.query(
        `SELECT payload_json FROM runtime_runs
         WHERE space_id = $1 AND id = $2 FOR UPDATE`,
        [this.spaceId, event.runId]
      );
      const current = payload(currentResult.rows[0]);
      if (waitId !== null && (!current || current.status !== "waiting"
        || current.attemptId !== event.attemptId || current.waiting?.id !== waitId)) return false;
      if (!current) throw new Error(`Run not found: ${event.runId}`);
      if (event.attemptId !== current.attemptId && patch?.attemptId !== event.attemptId) {
        throw new Error("Run attempt no longer owns execution");
      }
      const previous = await client.query(
        `SELECT sequence FROM runtime_run_events
         WHERE space_id = $1 AND run_id = $2
         ORDER BY sequence DESC LIMIT 1`,
        [this.spaceId, event.runId]
      );
      const minimum = previous.rows[0] ? Number(previous.rows[0].sequence) + 1 : 1;
      if (!Number.isSafeInteger(event.sequence) || event.sequence < minimum) {
        throw new Error(
          `Run event sequence conflict: expected at least ${minimum}, received ${event.sequence}`
        );
      }
      const next = {
        ...current,
        status: event.type === "run.started" ? "running" : current.status,
        updatedAt: event.timestamp,
        ...(patch || {})
      };
      await client.query(
        `INSERT INTO runtime_run_events
         (space_id, run_id, sequence, event_id, payload_json, created_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
        [
          this.spaceId, event.runId, event.sequence, event.eventId,
          JSON.stringify(event), event.timestamp
        ]
      );
      if (retainedDetail) {
        const captured = await client.query(
          `SELECT runtime_capture_model_detail($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS captured`,
          [
            this.spaceId, event.runId, event.sequence, retainedDetail, rawBytes, event.timestamp,
            this.modelRequestDetailMaxRows,
            this.modelRequestDetailMaxStoredBytes,
            this.modelRequestDetailGlobalMaxRows,
            this.modelRequestDetailGlobalMaxBytes
          ]
        );
        if (!captured.rows[0]?.captured) {
          event = summarizeModelRequestEvent(inputEvent, { detailAvailable: false });
          await client.query(`UPDATE runtime_run_events SET payload_json=$4::jsonb
            WHERE space_id=$1 AND run_id=$2 AND sequence=$3`,
          [this.spaceId, event.runId, event.sequence, JSON.stringify(event)]);
        }
      }
      await client.query(
        `UPDATE runtime_runs SET payload_json = $1::jsonb, status = $2, updated_at = $3
         WHERE space_id = $4 AND id = $5`,
        [JSON.stringify(next), next.status, next.updatedAt, this.spaceId, event.runId]
      );
      if (["run.completed", "run.failed", "run.aborted", "run.waiting"].includes(event.type)) {
        await client.query(
          `INSERT INTO runtime_run_completion_tasks
           (space_id, run_id, attempt_id, terminal_sequence, payload_json, available_at)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6) ON CONFLICT DO NOTHING`,
          [this.spaceId, event.runId, event.attemptId, event.sequence, JSON.stringify(next), event.timestamp]
        );
      }
      for (const entry of outbox) {
        if (!/^[a-zA-Z0-9_.:-]{1,200}$/.test(entry.id || "")
          || !/^[a-zA-Z0-9_.:-]{1,100}$/.test(entry.kind || "")
          || Buffer.byteLength(JSON.stringify(entry.payload)) > 150000) throw new Error("invalid_run_outbox");
        const inserted = await client.query(`INSERT INTO runtime_run_outbox
          (space_id,id,run_id,attempt_id,kind,payload_json,available_at,created_at,updated_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$7) ON CONFLICT (space_id,id) DO NOTHING RETURNING id`,
        [this.spaceId, entry.id, event.runId, event.attemptId, entry.kind, entry.payload, event.timestamp]);
        if (!inserted.rowCount) {
          const prior = (await client.query(`SELECT run_id,attempt_id,kind,payload_json FROM runtime_run_outbox
            WHERE space_id=$1 AND id=$2`, [this.spaceId, entry.id])).rows[0];
          if (prior.run_id !== event.runId || prior.attempt_id !== event.attemptId
            || prior.kind !== entry.kind || hashJson(prior.payload_json) !== hashJson(entry.payload)) throw new Error("outbox_conflict");
        }
      }
      if (event.type === "run.completed" || waitId !== null) {
        await client.query(
          "DELETE FROM runtime_run_checkpoints WHERE space_id = $1 AND run_id = $2",
          [this.spaceId, event.runId]
        );
      }
      if (checkpoint) await this.writeCheckpoint(client, checkpoint);
      await this.webhooks?.enqueue(client, event, next);
      return true;
    });
    if (!written) return false;
    for (const listener of this.eventListeners) {
      try {
        Promise.resolve(listener(event)).catch(() => {});
      } catch {}
    }
    return true;
  }

  subscribeEvents(listener) {
    if (typeof listener !== "function") throw new Error("Runtime event listener must be a function");
    this.eventListeners.add(listener);
    return { dispose: () => this.eventListeners.delete(listener) };
  }

  async get(runId, client = this.pool) {
    const result = await client.query(
      "SELECT payload_json FROM runtime_runs WHERE space_id = $1 AND id = $2",
      [this.spaceId, String(runId)]
    );
    return payload(result.rows[0]);
  }

  // Goal inspectors need metadata, not every Run's prompt/output payload.
  async getGoalRunSummaries(runIds, sessionId, userId) {
    const result = await this.pool.query(
      `SELECT jsonb_build_object(
         'id', id, 'status', status, 'createdAt', payload_json->'createdAt',
         'updatedAt', updated_at, 'usage', payload_json->'usage',
         'terminalReason', left(payload_json->>'terminalReason', 1000),
         'error', left(payload_json->>'error', 1000),
         'preview', left(payload_json->>'output', 240)
       ) AS payload_json FROM runtime_runs
       WHERE space_id = $1 AND id = ANY($2::text[])
         AND payload_json->>'sessionId' = $3
         AND (payload_json->'principal'->>'userId') IS NOT DISTINCT FROM $4::text`,
      [this.spaceId, runIds.slice(0, 32).map(String), String(sessionId), userId || null]
    );
    return result.rows.map(payload);
  }

  async listRuns({ since = 0, statuses, limit = 100 } = {}) {
    const normalizedStatuses = Array.isArray(statuses)
      ? [...new Set(statuses.map(String).filter(Boolean))]
      : [];
    const result = await this.pool.query(
      `SELECT payload_json FROM runtime_runs
       WHERE space_id = $1 AND updated_at >= $2
         AND ($3::text[] IS NULL OR status = ANY($3::text[]))
       ORDER BY updated_at DESC, id DESC LIMIT $4`,
      [
        this.spaceId,
        Math.max(0, Number(since) || 0),
        normalizedStatuses.length ? normalizedStatuses : null,
        Math.max(1, Math.min(500, Math.floor(Number(limit) || 100)))
      ]
    );
    return result.rows.map(payload);
  }

  async getEvents(runId, afterSequence = 0) {
    const result = await this.pool.query(
      eventArchiveReadSql("space_id=$1 AND run_id=$2 AND sequence>$3::bigint"),
      [this.spaceId, String(runId), Number(afterSequence) || 0]
    );
    return hydrateEventRows(result.rows);
  }

  async getRunForSpace(runId, spaceId) {
    if (String(spaceId) !== this.spaceId) return null;
    return this.get(runId);
  }

  async getEventsForSpace(runId, spaceId, {
    fromSequence = 1,
    toSequence = Number.MAX_SAFE_INTEGER
  } = {}) {
    if (String(spaceId) !== this.spaceId) return [];
    const result = await this.pool.query(
      eventArchiveReadSql("space_id=$1 AND run_id=$2 AND sequence BETWEEN $3::bigint AND $4::bigint"),
      [
        this.spaceId,
        String(runId),
        Math.max(1, Number(fromSequence) || 1),
        Math.max(1, Number(toSequence) || Number.MAX_SAFE_INTEGER)
      ]
    );
    return hydrateEventRows(result.rows);
  }

  async getToolCallEventsForSpace(runId, attemptId, callId, spaceId) {
    if (String(spaceId) !== this.spaceId) return [];
    const result = await this.pool.query(
      `SELECT payload_json FROM runtime_run_events
       WHERE space_id = $1 AND run_id = $2
         AND payload_json->>'attemptId' = $3
         AND payload_json->'data'->>'callId' = $4
         AND payload_json->>'type' = ANY($5::text[])
       ORDER BY sequence LIMIT 3`,
      [
        this.spaceId,
        String(runId),
        String(attemptId),
        String(callId),
        ["tool.requested", "tool.completed", "tool.denied"]
      ]
    );
    return result.rows.map(payload);
  }

  async getToolRequestIndexForSpace(runId, attemptId, turn, sequence, spaceId) {
    if (String(spaceId) !== this.spaceId) return 0;
    const result = await this.pool.query(
      `SELECT COUNT(*)::int AS count FROM runtime_run_events
       WHERE space_id = $1 AND run_id = $2 AND sequence < $3
         AND payload_json->>'attemptId' = $4
         AND payload_json->>'type' = 'tool.requested'
         AND (payload_json->'data'->>'turn')::int = $5`,
      [this.spaceId, String(runId), Number(sequence), String(attemptId), Number(turn)]
    );
    return Number(result.rows[0]?.count || 0);
  }

  async projectionAnchor(cursor) {
    const result = await this.pool.query(
      "SELECT event_id FROM runtime_run_events WHERE space_id = $1 AND cursor = $2",
      [this.spaceId, Number(cursor)]
    );
    return result.rows[0]?.event_id || null;
  }

  async projectionStart(since) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN READ ONLY");
      await client.query("SET LOCAL statement_timeout = '3s'");
      // Fence MIN's cursor-first optimization: with a sparse recent range it
      // otherwise walks the entire old ledger looking for one qualifying row.
      const result = await client.query(
        `WITH recent AS MATERIALIZED (
           SELECT cursor FROM runtime_run_events
           WHERE space_id = $1 AND created_at >= $2
         )
         SELECT COALESCE(MIN(cursor), 1)::bigint - 1 AS position FROM recent`,
        [this.spaceId, Number(since)]
      );
      await client.query("COMMIT");
      return Number(result.rows[0]?.position || 0);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async projectionPage(after, limit = 500) {
    const result = await this.pool.query(
      `SELECT e.cursor, e.event_id AS anchor,
         jsonb_build_object(
           'runId', e.run_id,
           'sequence', e.sequence,
           'attemptId', e.payload_json->'attemptId',
           'timestamp', e.created_at,
           'type', e.payload_json->'type',
           'data', jsonb_build_object(
             'turn', e.payload_json->'data'->'turn',
             'name', e.payload_json->'data'->'name',
             'ok', e.payload_json->'data'->'ok',
             'denialType', e.payload_json->'data'->'denialType',
             'failureCode', e.payload_json->'data'->'failureCode',
             'usage', e.payload_json->'data'->'usage'
           )
         ) AS event_json,
         jsonb_build_object(
           'status', r.status,
           'createdAt', r.payload_json->'createdAt',
           'updatedAt', r.updated_at,
           'completedAt', r.payload_json->'completedAt',
           'sessionId', r.payload_json->'sessionId',
           'projectId', r.payload_json->'projectId',
           'userId', r.payload_json->'principal'->'userId',
           'terminalReason', r.payload_json->'terminalReason',
           'traceId', r.payload_json->'metadata'->'zionTelemetry'->'traceId',
           'traceFlags', r.payload_json->'metadata'->'zionTelemetry'->'traceFlags',
           'usage', r.payload_json->'usage'
         ) AS run_json
       FROM runtime_run_events e
       JOIN runtime_runs r ON r.space_id = e.space_id AND r.id = e.run_id
       WHERE e.space_id = $1 AND e.cursor > $2
       ORDER BY e.cursor LIMIT $3`,
      [
        this.spaceId,
        Number(after) || 0,
        Math.max(1, Math.min(1000, Number(limit) || 500))
      ]
    );
    return result.rows.map((row) => ({
      cursor: Number(row.cursor),
      anchor: row.anchor,
      event: payload({ payload_json: row.event_json }),
      run: payload({ payload_json: row.run_json })
    }));
  }

  async getEvent(runId, sequence) {
    const result = await this.pool.query(
      `SELECT event.*, 'event' AS row_kind,
         detail.codec AS detail_codec,detail.payload_blob AS detail_blob,
         a.codec,a.payload_blob,a.raw_bytes,a.event_count
       FROM runtime_run_events event
       LEFT JOIN runtime_run_event_archives a ON a.space_id=event.space_id
         AND a.run_id=event.run_id AND a.ref=event.archive_ref
       LEFT JOIN runtime_run_event_details detail
         ON detail.space_id = event.space_id
        AND detail.run_id = event.run_id
        AND detail.sequence = event.sequence
       WHERE event.space_id = $1 AND event.run_id = $2 AND event.sequence = $3`,
      [this.spaceId, String(runId), Number(sequence)]
    );
    const row = result.rows[0];
    if (!row) return null;
    if (row.archive_ref != null) {
      return (await hydrateEventRows([row, { ...row, row_kind: "archive" }]))[0];
    }
    if (row.detail_codec === "gzip-json-v1" && row.detail_blob) {
      try {
        return JSON.parse((await gunzipAsync(row.detail_blob)).toString("utf8"));
      } catch {
        // Keep the summary readable if one diagnostic detail is corrupted.
      }
    }
    return payload(row);
  }

  async appendTranscript(entry) {
    const result = await this.pool.query(
      `INSERT INTO runtime_run_transcript
       (space_id, run_id, turn, ordinal, message_id, payload_json, created_at)
       SELECT $1, $2, $3, $4, $5, $6::jsonb, $7
       WHERE EXISTS (
         SELECT 1 FROM runtime_runs WHERE space_id = $1 AND id = $2
       )
       ON CONFLICT (space_id, run_id, turn, ordinal) DO UPDATE SET
         message_id = EXCLUDED.message_id,
         payload_json = EXCLUDED.payload_json,
         created_at = EXCLUDED.created_at
       RETURNING run_id`,
      [
        this.spaceId, entry.runId, entry.turn, entry.ordinal, entry.id,
        JSON.stringify(entry), entry.createdAt
      ]
    );
    if (!result.rowCount) throw new Error(`Run not found: ${entry.runId}`);
  }

  async getTranscript(runId, client = this.pool) {
    const result = await client.query(
      `SELECT payload_json FROM runtime_run_transcript
       WHERE space_id = $1 AND run_id = $2 ORDER BY turn, ordinal`,
      [this.spaceId, String(runId)]
    );
    return result.rows.map(payload);
  }

  async saveCheckpoint(checkpoint) {
    await this.transaction(async (client) => {
      const run = await client.query(
        `SELECT status FROM runtime_runs
         WHERE space_id = $1 AND id = $2 FOR UPDATE`,
        [this.spaceId, checkpoint.runId]
      );
      if (!run.rowCount) throw new Error(`Run not found: ${checkpoint.runId}`);
      if (run.rows[0].status === "completed") {
        throw new Error(`Cannot save a checkpoint for completed Run: ${checkpoint.runId}`);
      }
      await this.writeCheckpoint(client, checkpoint);
    });
  }

  async writeCheckpoint(client, checkpoint) {
      const current = await client.query(
        `SELECT sequence FROM runtime_run_checkpoints
         WHERE space_id = $1 AND run_id = $2
         ORDER BY sequence DESC LIMIT 1`,
        [this.spaceId, checkpoint.runId]
      );
      if (current.rows[0] && checkpoint.sequence < Number(current.rows[0].sequence)) {
        throw new Error(
          `Checkpoint sequence conflict: current ${current.rows[0].sequence}, received ${checkpoint.sequence}`
        );
      }
      await client.query(
        `INSERT INTO runtime_run_checkpoints
         (space_id, run_id, sequence, attempt_id, payload_json, created_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6)
         ON CONFLICT (space_id, run_id, sequence) DO UPDATE SET
           attempt_id = EXCLUDED.attempt_id,
           payload_json = EXCLUDED.payload_json,
           created_at = EXCLUDED.created_at`,
        [
          this.spaceId, checkpoint.runId, checkpoint.sequence, checkpoint.attemptId,
          JSON.stringify(checkpoint), checkpoint.createdAt
        ]
      );
      await client.query(
        `DELETE FROM runtime_run_checkpoints
         WHERE space_id = $1 AND run_id = $2 AND sequence <> $3`,
        [this.spaceId, checkpoint.runId, checkpoint.sequence]
      );
  }

  async suspend(event, checkpoint, waiting) {
    await this.append(event, {
      status: "waiting", updatedAt: event.timestamp, waiting,
      output: checkpoint.output, usage: checkpoint.usage
    }, null, [], checkpoint);
  }

  async cancelWait(event, waitId, outbox = []) {
    if (event.type !== "run.aborted" || !waitId) throw new Error("Invalid wait cancellation");
    return this.append(event, {
      status: "aborted", updatedAt: event.timestamp, completedAt: event.timestamp,
      terminalReason: String(event.data.reason || "user"), waiting: undefined
    }, null, outbox, null, waitId);
  }

  async claimResume({ runId, previousAttemptId, attemptId, checkpointSequence, waitId, input }) {
    return this.transaction(async (client) => {
      const current = await client.query(
        `SELECT payload_json FROM runtime_runs WHERE space_id = $1 AND id = $2 FOR UPDATE`,
        [this.spaceId, runId]
      );
      const run = payload(current.rows[0]);
      if (!run || run.attemptId !== previousAttemptId
        || !["waiting", "interrupted", "failed", "aborted"].includes(run.status)
        || (run.status === "waiting" ? run.waiting?.id !== waitId : waitId !== undefined)) return false;
      const checkpoint = await client.query(
        `SELECT sequence, payload_json FROM runtime_run_checkpoints WHERE space_id = $1 AND run_id = $2
         ORDER BY sequence DESC LIMIT 1`, [this.spaceId, runId]
      );
      if (Number(checkpoint.rows[0]?.sequence) !== checkpointSequence) return false;
      // Upgrade recovery uses this Run's checkpoint, never the current session.
      // Drop generated turns after the caller's last user message so replaying
      // the durable transcript does not duplicate earlier tool/assistant turns.
      const checkpointMessages = payload(checkpoint.rows[0])?.messages || [];
      const lastUser = checkpointMessages.findLastIndex(message => message.role === "user");
      const existingInput = await client.query("SELECT 1 FROM runtime_run_inputs WHERE space_id=$1 AND run_id=$2",
        [this.spaceId, runId]);
      if (!existingInput.rowCount) {
        const inputRef = await this.storeMessages(client, checkpointMessages.slice(0, lastUser + 1));
        await client.query(
          `INSERT INTO runtime_run_inputs
           (space_id, run_id, messages_json, source, source_checkpoint_sequence, messages_ref)
           VALUES ($1, $2, 'null'::jsonb, 'checkpoint', $3, $4) ON CONFLICT DO NOTHING`,
          [this.spaceId, runId, checkpointSequence, inputRef]
        );
      }
      if (waitId) {
        const saved = payload(checkpoint.rows[0]);
        if (!saved.pending) return false;
        saved.pending.resume = { waitId, input };
        await this.writeCheckpoint(client, saved);
      }
      const next = { ...run, status: "queued", attemptId, waiting: undefined };
      await client.query(
        `UPDATE runtime_runs SET payload_json = $1::jsonb, status = $2
         WHERE space_id = $3 AND id = $4`,
        [JSON.stringify(next), next.status, this.spaceId, runId]
      );
      return true;
    });
  }

  async getLatestCheckpoint(runId) {
    const result = await this.pool.query(
      `SELECT payload_json FROM runtime_run_checkpoints
       WHERE space_id = $1 AND run_id = $2
       ORDER BY sequence DESC LIMIT 1`,
      [this.spaceId, String(runId)]
    );
    return payload(result.rows[0]);
  }

  async createSession(record, { client = this.pool } = {}) {
    try {
      await client.query(
        `INSERT INTO runtime_sessions (space_id, id, payload_json, status, updated_at)
         VALUES ($1, $2, $3::jsonb, $4, $5)`,
        [this.spaceId, record.id, JSON.stringify(record), record.status, record.updatedAt]
      );
    } catch (error) {
      if (error?.code === "23505") throw new Error(`Session already exists: ${record.id}`);
      throw error;
    }
  }

  async getSession(sessionId) {
    const result = await this.pool.query(
      "SELECT payload_json FROM runtime_sessions WHERE space_id = $1 AND id = $2",
      [this.spaceId, String(sessionId)]
    );
    return payload(result.rows[0]);
  }

  async getActiveRunForSession(sessionId) {
    const result = await this.pool.query(
      `SELECT payload_json FROM runtime_runs
       WHERE space_id = $1 AND status = ANY($2::text[])
         AND payload_json->>'sessionId' = $3
       ORDER BY updated_at DESC LIMIT 1`,
      [this.spaceId, ["queued", "running", "waiting"], String(sessionId)]
    );
    return payload(result.rows[0]);
  }

  async claimCompletionTask(owner, leaseMs = 180_000) {
    const result = await this.pool.query(
      `UPDATE runtime_run_completion_tasks SET owner = $2, status = 'running',
         lease_until = $3 + $4, attempts = attempts + 1
       WHERE (space_id, run_id, attempt_id, terminal_sequence) = (
         SELECT space_id, run_id, attempt_id, terminal_sequence FROM runtime_run_completion_tasks
         WHERE space_id = $1 AND status <> 'completed' AND available_at <= $3
           AND lease_until <= $3 ORDER BY available_at, run_id
         FOR UPDATE SKIP LOCKED LIMIT 1
       ) RETURNING *`,
      [this.spaceId, owner, this.now(), leaseMs]
    );
    const row = result.rows[0];
    return row ? { run: payload(row), terminalSequence: Number(row.terminal_sequence),
      completedSteps: row.completed_steps, attempts: row.attempts, owner } : null;
  }

  async getRunInputMessages(runId) {
    const result = await this.pool.query(
      `SELECT CASE WHEN i.messages_ref IS NOT NULL
         THEN runtime_read_message_blob(i.space_id,i.messages_ref) ELSE i.messages_json END AS messages_json
       FROM runtime_run_inputs i
       WHERE i.space_id = $1 AND i.run_id = $2`,
      [this.spaceId, runId]
    );
    return result.rows[0]?.messages_json ?? null;
  }

  async completionTaskState(runId, attemptId) {
    const row = (await this.pool.query(`SELECT status,completed_steps FROM runtime_run_completion_tasks
      WHERE space_id=$1 AND run_id=$2 AND attempt_id=$3 ORDER BY terminal_sequence DESC LIMIT 1`,
    [this.spaceId, runId, attemptId])).rows[0];
    return row ? { status: row.status, completedSteps: row.completed_steps || [] } : null;
  }

  async updateCompletionTask(task, { step, complete = false, retryMs, leaseMs = 180_000 } = {}) {
    const result = await this.pool.query(
      `UPDATE runtime_run_completion_tasks SET
         completed_steps = CASE WHEN $5::text IS NULL THEN completed_steps
           ELSE completed_steps || to_jsonb($5::text) END,
         status = CASE WHEN $6 THEN 'completed' WHEN $7::bigint IS NOT NULL THEN 'queued' ELSE status END,
         available_at = CASE WHEN $7::bigint IS NULL THEN available_at ELSE $8 + $7 END,
         lease_until = CASE WHEN $6 OR $7::bigint IS NOT NULL THEN 0 ELSE $8 + $9 END
       WHERE space_id = $1 AND run_id = $2 AND attempt_id = $3 AND owner = $4
         AND lease_until > $8 AND terminal_sequence = $10 RETURNING run_id`,
      [this.spaceId, task.run.id, task.run.attemptId, task.owner, step || null,
        complete, retryMs ?? null, this.now(), leaseMs, task.terminalSequence]
    );
    if (!result.rowCount) throw new Error("Completion task lease lost");
  }

  async updateSession(sessionId, patch = {}, updatedAt = Date.now()) {
    return this.transaction(async (client) => {
      const result = await client.query(
        `SELECT payload_json FROM runtime_sessions
         WHERE space_id = $1 AND id = $2 FOR UPDATE`,
        [this.spaceId, String(sessionId)]
      );
      const current = payload(result.rows[0]);
      if (!current) throw new Error(`Session not found: ${sessionId}`);
      const input = clone(patch);
      const session = {
        ...current,
        ...input,
        id: current.id,
        createdAt: current.createdAt,
        updatedAt: Math.max(
          Number(current.updatedAt) || 0,
          Number(updatedAt) || Date.now()
        )
      };
      await client.query(
        `UPDATE runtime_sessions
         SET payload_json = $1::jsonb, status = $2, updated_at = $3
         WHERE space_id = $4 AND id = $5`,
        [JSON.stringify(session), session.status, session.updatedAt, this.spaceId, session.id]
      );
      return session;
    });
  }

  async getSessionMessageCommand(sessionId, clientRequestId, client = this.pool) {
    const result = await client.query(
      `SELECT status, response_json, created_at, updated_at
       FROM runtime_session_message_commands
       WHERE space_id = $1 AND session_id = $2 AND client_request_id = $3`,
      [this.spaceId, String(sessionId), String(clientRequestId)]
    );
    const row = result.rows[0];
    return row ? {
      sessionId: String(sessionId),
      clientRequestId: String(clientRequestId),
      status: String(row.status),
      response: row.response_json == null
        ? null
        : payload({ payload_json: row.response_json }),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    } : null;
  }

  async reserveSessionMessageCommand(sessionId, clientRequestId, createdAt = Date.now()) {
    return this.transaction(async (client) => {
      await client.query(
        `DELETE FROM runtime_session_message_commands
         WHERE space_id = $1 AND status = 'submitting' AND updated_at < $2`,
        [this.spaceId, Number(createdAt) - SESSION_MESSAGE_COMMAND_STALE_MS]
      );
      const inserted = await client.query(
        `INSERT INTO runtime_session_message_commands
         (space_id, session_id, client_request_id, status, response_json, created_at, updated_at)
         VALUES ($1, $2, $3, 'submitting', NULL, $4, $4)
         ON CONFLICT (space_id, session_id, client_request_id) DO NOTHING
         RETURNING session_id`,
        [this.spaceId, String(sessionId), String(clientRequestId), Number(createdAt)]
      );
      return {
        reserved: inserted.rowCount === 1,
        command: await this.getSessionMessageCommand(sessionId, clientRequestId, client)
      };
    });
  }

  async completeSessionMessageCommand(
    sessionId,
    clientRequestId,
    response,
    updatedAt = Date.now()
  ) {
    await this.pool.query(
      `UPDATE runtime_session_message_commands
       SET status = 'accepted', response_json = $1::jsonb, updated_at = $2
       WHERE space_id = $3 AND session_id = $4 AND client_request_id = $5`,
      [
        JSON.stringify(response), Number(updatedAt), this.spaceId,
        String(sessionId), String(clientRequestId)
      ]
    );
    return this.getSessionMessageCommand(sessionId, clientRequestId);
  }

  async releaseSessionMessageCommand(sessionId, clientRequestId) {
    await this.pool.query(
      `DELETE FROM runtime_session_message_commands
       WHERE space_id = $1 AND session_id = $2 AND client_request_id = $3
         AND status = 'submitting'`,
      [this.spaceId, String(sessionId), String(clientRequestId)]
    );
  }

  async listSessions({ limit = 100, offset = 0, allowedSessionIds = null } = {}) {
    const result = await this.pool.query(
      `SELECT payload_json FROM runtime_sessions
       WHERE space_id = $1 AND ($4::text[] IS NULL OR id=ANY($4))
       ORDER BY updated_at DESC, id LIMIT $2 OFFSET $3`,
      [
        this.spaceId,
        Math.min(500, Math.max(1, Number(limit) || 100)),
        Math.max(0, Number(offset) || 0),
        allowedSessionIds
      ]
    );
    return result.rows.map(payload);
  }

  async saveSessionSeedTranscript(sessionId, messages, createdAt = Date.now()) {
    if (!Array.isArray(messages) || !messages.length) return [];
    return this.transaction(async (client) => {
      const session = await client.query(
        `SELECT id FROM runtime_sessions
         WHERE space_id = $1 AND id = $2 FOR UPDATE`,
        [this.spaceId, String(sessionId)]
      );
      if (!session.rowCount) throw new Error(`Session not found: ${sessionId}`);
      const existing = await client.query(
        `SELECT 1 FROM runtime_session_seed_transcript
         WHERE space_id = $1 AND session_id = $2 LIMIT 1`,
        [this.spaceId, String(sessionId)]
      );
      if (!existing.rowCount) {
        for (let index = 0; index < messages.length; index += 1) {
          const message = {
            ...clone(messages[index]),
            schemaVersion: 1,
            id: `seed:${sessionId}:${index + 1}`,
            sessionId: String(sessionId),
            createdAt: Number(createdAt)
          };
          await client.query(
            `INSERT INTO runtime_session_seed_transcript
             (space_id, session_id, ordinal, payload_json, created_at)
             VALUES ($1, $2, $3, $4::jsonb, $5)`,
            [
              this.spaceId, String(sessionId), index + 1,
              JSON.stringify(message), Number(createdAt)
            ]
          );
        }
      }
      return this.getSessionSeedTranscript(sessionId, client);
    });
  }

  async getSessionSeedTranscript(sessionId, client = this.pool) {
    const result = await client.query(
      `SELECT payload_json FROM runtime_session_seed_transcript
       WHERE space_id = $1 AND session_id = $2 ORDER BY ordinal`,
      [this.spaceId, String(sessionId)]
    );
    return result.rows.map(payload);
  }

  async forkSession(sourceSessionId, {
    id,
    title,
    createdAt = Date.now(),
    createId = () => `message_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
  } = {}, transactionOptions) {
    const source = await this.getSession(sourceSessionId);
    if (!source) throw new Error(`Session not found: ${sourceSessionId}`);
    const targetId = String(id || "").trim();
    if (!targetId) throw new Error("Forked Session id is required");
    const sourceVersion = await this.getSessionTranscriptVersion(sourceSessionId);
    const sourceTranscript = sourceVersion.messages;
    const sourceInputId = sourceVersion.inputSnapshotId;
    // A fork takes the current conversation version. Historical Run records
    // remain on the source Session, with provenance retained in the seed.
    const sourceSeedTranscript = sourceInputId
      ? sourceTranscript : await this.getSessionSeedTranscript(sourceSessionId);
    const sourceMessages = sourceInputId ? [] : await this.getSessionMessages(sourceSessionId);
    const session = {
      ...source,
      id: targetId,
      status: "active",
      title: String(title || `${source.title || "Session"} (fork)`),
      metadata: {
        ...(source.metadata || {}),
        forkedFrom: {
          sessionId: sourceSessionId,
          transcriptSequence: sourceTranscript.at(-1)?.sequence || 0,
          ...(sourceInputId ? { inputSnapshotId: sourceInputId } : {}),
          forkedAt: createdAt
        }
      },
      createdAt,
      updatedAt: createdAt
    };
    await this.transaction(async (client) => {
      await client.query(
        `INSERT INTO runtime_sessions (space_id, id, payload_json, status, updated_at)
         VALUES ($1, $2, $3::jsonb, $4, $5)`,
        [this.spaceId, targetId, JSON.stringify(session), session.status, session.updatedAt]
      );
      for (let index = 0; index < sourceSeedTranscript.length; index += 1) {
        const message = {
          ...sourceSeedTranscript[index],
          id: `seed:${targetId}:${index + 1}`,
          sessionId: targetId
        };
        await client.query(
          `INSERT INTO runtime_session_seed_transcript
           (space_id, session_id, ordinal, payload_json, created_at)
           VALUES ($1, $2, $3, $4::jsonb, $5)`,
          [
            this.spaceId, targetId, index + 1,
            JSON.stringify(message), Number(message.createdAt || createdAt)
          ]
        );
      }
      for (const sourceMessage of sourceMessages) {
        const message = {
          ...sourceMessage,
          id: createId("message"),
          sessionId: targetId
        };
        await client.query(
          `INSERT INTO runtime_session_messages
           (space_id, session_id, sequence, message_id, run_id, role, payload_json, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
          [
            this.spaceId, targetId, message.sequence, message.id, message.runId,
            message.role, JSON.stringify(message), message.createdAt
          ]
        );
      }
    }, transactionOptions);
    return {
      session,
      copiedSeedTranscriptEntries: sourceSeedTranscript.length,
      copiedMessages: sourceMessages.length,
      copiedTranscriptEntries: sourceTranscript.length
    };
  }

  async getSessionMessages(sessionId, afterSequence = 0, client = this.pool) {
    const result = await client.query(
      `SELECT payload_json FROM runtime_session_messages
       WHERE space_id = $1 AND session_id = $2 AND sequence > $3
       ORDER BY sequence`,
      [this.spaceId, String(sessionId), Number(afterSequence) || 0]
    );
    return result.rows.map(payload);
  }

  conversationInputRow(row) {
    return row ? {
      ...payload(row),
      ...(row.messages_ref ? { messages: clone(row.frozen_messages) } : {}),
      ...(row.context_ref ? { contextMessages: clone(row.frozen_context) } : {}),
      status: row.effective_status || row.status,
      runId: row.run_id,
      baseSequence: Number(row.base_sequence), ordinal: Number(row.ordinal),
      reservedUntil: Number(row.reserved_until),
      response: payload({ payload_json: row.response_json })
    } : null;
  }

  async getConversationInput(sessionId, clientRequestId, client = this.pool) {
    const result = await client.query(
      `${conversationInputSelect}
       WHERE c.space_id = $1 AND c.session_id = $2 AND c.client_request_id = $3`,
      [this.spaceId, sessionId, clientRequestId]
    );
    return this.conversationInputRow(result.rows[0]);
  }

  async getLatestConversationInput(sessionId, client = this.pool) {
    const result = await client.query(
      `${conversationInputSelect}
       WHERE c.space_id = $1 AND c.session_id = $2 AND c.status = 'accepted'
       ORDER BY c.ordinal DESC LIMIT 1`, [this.spaceId, sessionId]
    );
    return this.conversationInputRow(result.rows[0]);
  }

  async getRunConversationInput(runId) {
    const result = await this.pool.query(
      `${conversationInputSelect} WHERE c.space_id = $1 AND c.run_id = $2`,
      [this.spaceId, runId]
    );
    return this.conversationInputRow(result.rows[0]);
  }

  async reserveConversationInput(snapshot, response = {}) {
    return this.transaction(async client => {
      const session = await client.query(
        `SELECT id FROM runtime_sessions WHERE space_id = $1 AND id = $2 FOR UPDATE`,
        [this.spaceId, snapshot.sessionId]
      );
      if (!session.rowCount) throw new Error("Conversation Session does not exist");
      const existing = await this.getConversationInput(snapshot.sessionId, snapshot.clientRequestId, client);
      if (existing) return { reserved: false, input: existing };
      const busy = await client.query(
        `SELECT 1 FROM runtime_conversation_inputs
         WHERE space_id = $1 AND session_id = $2 AND status = 'reserved'
           AND reserved_until > EXTRACT(EPOCH FROM clock_timestamp()) * 1000
         UNION ALL
         SELECT 1 FROM runtime_runs WHERE space_id = $1
           AND payload_json->>'sessionId' = $2 AND status IN ('queued', 'running', 'waiting')
         LIMIT 1`, [this.spaceId, snapshot.sessionId]
      );
      if (busy.rowCount) throw Object.assign(new Error("Session already has an active submission"), { statusCode: 409 });
      if (snapshot.parentInputId) {
        const parent = await client.query(
          `SELECT 1 FROM runtime_conversation_inputs WHERE space_id = $1 AND session_id = $2 AND id = $3`,
          [this.spaceId, snapshot.sessionId, snapshot.parentInputId]
        );
        if (!parent.rowCount) throw Object.assign(new Error("Input parent does not belong to this Session"), { statusCode: 400 });
      }
      const { messages, contextMessages, ...storedSnapshot } = snapshot;
      const messagesRef = hashJson(messages), contextRef = hashJson(contextMessages);
      const arrays = new Map([[messagesRef, messages], [contextRef, contextMessages]]);
      for (const [, array] of [...arrays].sort(([a], [b]) => a.localeCompare(b))) {
        await this.storeMessages(client, array);
      }
      const result = await client.query(
        `INSERT INTO runtime_conversation_inputs
         (space_id, session_id, id, client_request_id, fingerprint, principal_id,
          base_sequence, status, payload_json, response_json, created_at, reserved_until, messages_ref, context_ref)
         VALUES ($1, $2, $3, $4, $5, $6,
           (SELECT COALESCE(MAX(sequence), 0) FROM runtime_session_messages
            WHERE space_id = $1 AND session_id = $2),
           'reserved', $7::jsonb, $8::jsonb, $9,
           EXTRACT(EPOCH FROM clock_timestamp()) * 1000 + 120000, $10, $11) RETURNING *`,
        [this.spaceId, snapshot.sessionId, snapshot.id, snapshot.clientRequestId,
          snapshot.fingerprint, snapshot.principalId, JSON.stringify(storedSnapshot),
          JSON.stringify(response), snapshot.createdAt, messagesRef, contextRef]
      );
      return { reserved: true, input: this.conversationInputRow({
        ...result.rows[0], frozen_messages: messages, frozen_context: contextMessages
      }) };
    });
  }

  async storeMessages(client, messages) {
    if (!Array.isArray(messages)) throw new Error("Immutable messages must be an array");
    const json = canonicalJson(messages);
    const ref = createHash("sha256").update(json).digest("hex");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 73198425))", [this.spaceId]);
    const existing = await client.query(`SELECT 1 FROM runtime_message_blobs
      WHERE space_id=$1 AND ref=$2 AND segment_refs IS NOT NULL`, [this.spaceId, ref]);
    if (existing.rowCount) return ref;
    const segments = new Map();
    const refs = messages.map(message => {
      const body = canonicalJson(message);
      const key = createHash("sha256").update(body).digest("hex");
      segments.set(key, body);
      return key;
    });
    // Take the manifest lock before segment locks, matching the converter.
    // Neither representation is visible until every segment commits.
    await client.query(`INSERT INTO runtime_message_blobs (space_id,ref,messages_json,segment_refs,created_at)
      VALUES ($1,$2,NULL,$3::text[],$4) ON CONFLICT (space_id,ref) DO UPDATE
      SET messages_json=NULL,segment_refs=EXCLUDED.segment_refs
      WHERE runtime_message_blobs.segment_refs IS NULL`,
    [this.spaceId, ref, refs, this.now()]);
    // Deterministic insertion order avoids concurrent histories taking shared
    // segment locks in opposite orders. Batch parameters, preserving all bodies.
    const entries = [...segments].sort(([a], [b]) => a.localeCompare(b));
    for (let start = 0; start < entries.length; start += 128) {
      const batch = entries.slice(start, start + 128);
      await client.query(`INSERT INTO runtime_message_segments (space_id,ref,message_json,created_at)
        SELECT $1,item.ref,item.body::jsonb,$4 FROM unnest($2::text[],$3::text[]) AS item(ref,body)
        ON CONFLICT (space_id,ref) DO NOTHING`,
      [this.spaceId, batch.map(([key]) => key), batch.map(([, body]) => body), this.now()]);
    }
    return ref;
  }

  async migrateMessageSegments(client, limit) {
    const gate = await client.query("SELECT pg_try_advisory_xact_lock(hashtextextended($1, 73198425)) AS acquired", [this.spaceId]);
    if (!gate.rows[0]?.acquired) return { complete: false, rewrittenRows: 0, busy: true };
    const blobs = await client.query(`SELECT ref,messages_json,messages_json::text AS original_json FROM runtime_message_blobs
      WHERE space_id=$1 AND segment_refs IS NULL ORDER BY ref
      LIMIT $2 FOR UPDATE SKIP LOCKED`, [this.spaceId, limit]);
    for (const row of blobs.rows) {
      if (hashJson(row.messages_json) !== row.ref) throw new Error("Immutable message blob hash mismatch");
      await this.storeMessages(client, row.messages_json);
      const restored = await client.query(`SELECT runtime_read_message_blob($1,$2)=$3::jsonb AS equal`,
        [this.spaceId, row.ref, row.original_json]);
      if (!restored.rows[0]?.equal) throw new Error("Immutable message segmentation changed input");
    }
    const inputs = await client.query(`SELECT run_id,messages_json FROM runtime_run_inputs
      WHERE space_id=$1 AND messages_ref IS NULL AND jsonb_typeof(messages_json)='array'
      ORDER BY run_id LIMIT $2 FOR UPDATE SKIP LOCKED`, [this.spaceId, limit]);
    for (const row of inputs.rows) {
      const ref = await this.storeMessages(client, row.messages_json);
      const converted = await client.query(`UPDATE runtime_run_inputs SET messages_json='null'::jsonb,messages_ref=$3
        WHERE space_id=$1 AND run_id=$2 AND runtime_read_message_blob(space_id,$3)=messages_json RETURNING run_id`,
      [this.spaceId, row.run_id, ref]);
      if (!converted.rowCount) throw new Error("Immutable input conversion changed input");
    }
    const snapshots = await client.query(`SELECT id,payload_json,messages_ref,context_ref FROM runtime_conversation_inputs
      WHERE space_id=$1 AND ((messages_ref IS NULL AND jsonb_typeof(payload_json->'messages')='array')
        OR (context_ref IS NULL AND jsonb_typeof(payload_json->'contextMessages')='array'))
      ORDER BY ordinal LIMIT $2 FOR UPDATE SKIP LOCKED`, [this.spaceId, limit]);
    for (const row of snapshots.rows) {
      const value = payload(row);
      const messagesRef = row.messages_ref || (Array.isArray(value.messages)
        ? await this.storeMessages(client, value.messages) : null);
      const contextRef = row.context_ref || (Array.isArray(value.contextMessages)
        ? await this.storeMessages(client, value.contextMessages) : null);
      const converted = await client.query(`UPDATE runtime_conversation_inputs
        SET payload_json=CASE WHEN $4::text IS NOT NULL
          THEN (CASE WHEN $3::text IS NOT NULL THEN payload_json-'messages' ELSE payload_json END)-'contextMessages'
          ELSE (CASE WHEN $3::text IS NOT NULL THEN payload_json-'messages' ELSE payload_json END) END,
          messages_ref=$3,context_ref=$4 WHERE space_id=$1 AND id=$2
          AND ($3::text IS NULL OR messages_ref IS NOT NULL OR runtime_read_message_blob(space_id,$3)=payload_json->'messages')
          AND ($4::text IS NULL OR context_ref IS NOT NULL OR runtime_read_message_blob(space_id,$4)=payload_json->'contextMessages')
          RETURNING id`,
      [this.spaceId, row.id, messagesRef, contextRef]);
      if (!converted.rowCount) throw new Error("Immutable snapshot conversion changed input");
    }
    return { complete: blobs.rowCount < limit && inputs.rowCount < limit && snapshots.rowCount < limit,
      rewrittenRows: blobs.rowCount + inputs.rowCount + snapshots.rowCount };
  }

  async migrateGlobalMessageSegments(client, limit) {
    const gate = await client.query("SELECT pg_try_advisory_xact_lock(hashtextextended(current_schema(), 73198426)) AS acquired");
    if (!gate.rows[0]?.acquired) return { complete: false, rewrittenRows: 0, busy: true };
    const cursor = this.messageMigrationCursor || null;
    let spaceId = (await client.query(pendingMessageSpaceSelect, [cursor])).rows[0]?.space_id;
    if (!spaceId && cursor) spaceId = (await client.query(pendingMessageSpaceSelect, [null])).rows[0]?.space_id;
    if (!spaceId) return { complete: true, rewrittenRows: 0 };
    // Advance even when this owner's writer is busy, so another owner can
    // progress on the next pass. Empty/finished scopes naturally drop out.
    this.messageMigrationCursor = spaceId;
    // Inactive accounts have no worker of their own. The internal converter
    // scopes every lookup/write to the selected owner and shares no bodies.
    const owner = spaceId === this.spaceId ? this
      : new PostgresRunStore(this.pool, { spaceId, now: this.now });
    const result = await owner.migrateMessageSegments(client, limit);
    return { ...result, complete: !(await client.query(pendingMessageSpaceSelect, [null])).rowCount };
  }

  async maintainModelDetails(client, limit) {
    const owned = (await client.query("SELECT * FROM runtime_model_detail_usage WHERE scope_key=$1",
      [`space:${this.spaceId}`])).rows[0];
    const details = await client.query(`WITH candidates AS (
      SELECT space_id,run_id,sequence,created_at,compressed_bytes FROM runtime_run_event_details
      WHERE space_id=$1 ORDER BY created_at,run_id,sequence LIMIT $2 FOR UPDATE SKIP LOCKED
    ), ranked AS (
      SELECT *,row_number() OVER (ORDER BY created_at,run_id,sequence) AS ordinal,
        sum(compressed_bytes) OVER (ORDER BY created_at,run_id,sequence) - compressed_bytes AS prior_bytes
      FROM candidates
    ) DELETE FROM runtime_run_event_details d USING ranked r
      WHERE d.space_id=r.space_id AND d.run_id=r.run_id AND d.sequence=r.sequence
        AND (r.created_at<$3
          OR ($4::bigint >= floor($5::numeric*0.95) AND $4::bigint-r.ordinal+1 > floor($5::numeric*0.9))
          OR ($6::bigint >= floor($7::numeric*0.95) AND $6::bigint-r.prior_bytes > floor($7::numeric*0.9)))`,
    [this.spaceId, limit, this.now() - this.modelRequestDetailRetentionMs,
      owned?.stored_rows || 0, this.modelRequestDetailMaxRows,
      owned?.stored_bytes || 0, this.modelRequestDetailMaxStoredBytes]);
    const total = (await client.query("SELECT * FROM runtime_model_detail_usage WHERE scope_key='global'")).rows[0];
    const globalDetails = await client.query(`WITH candidates AS (
      SELECT space_id,run_id,sequence,created_at,compressed_bytes FROM runtime_run_event_details
      WHERE created_at<$6 OR ($2::bigint >= floor($3::numeric*0.95) OR $4::bigint >= floor($5::numeric*0.95))
      ORDER BY created_at,space_id,run_id,sequence LIMIT $1 FOR UPDATE SKIP LOCKED
    ), ranked AS (
      SELECT *,row_number() OVER (ORDER BY created_at,space_id,run_id,sequence) AS ordinal,
        sum(compressed_bytes) OVER (ORDER BY created_at,space_id,run_id,sequence)-compressed_bytes AS prior_bytes
      FROM candidates
    ) DELETE FROM runtime_run_event_details d USING ranked r
      WHERE d.space_id=r.space_id AND d.run_id=r.run_id AND d.sequence=r.sequence
        AND (r.created_at<$6 OR ($2::bigint >= floor($3::numeric*0.95) AND $2::bigint-r.ordinal+1 > floor($3::numeric*0.9))
          OR ($4::bigint >= floor($5::numeric*0.95) AND $4::bigint-r.prior_bytes > floor($5::numeric*0.9)))`,
    [limit, total?.stored_rows || 0, this.modelRequestDetailGlobalMaxRows,
      total?.stored_bytes || 0, this.modelRequestDetailGlobalMaxBytes,
      this.now() - this.modelRequestDetailRetentionMs]);
    return { complete: details.rowCount < limit && globalDetails.rowCount < limit,
      deletedDetails: details.rowCount + globalDetails.rowCount, deletedGlobalDetails: globalDetails.rowCount };
  }

  async rejectConversationInput(inputId) {
    // Never release an accepted receipt: a tool may already have run.
    await this.pool.query(
      `UPDATE runtime_conversation_inputs SET status = 'rejected'
       WHERE space_id = $1 AND id = $2 AND status = 'reserved'`, [this.spaceId, inputId]
    );
  }

  async getSessionTranscript(sessionId, afterSequence = 0) {
    return (await this.getSessionTranscriptVersion(sessionId, afterSequence)).messages;
  }

  async getSessionTranscriptVersion(sessionId, afterSequence = 0) {
    return this.transaction(async client => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const messages = await this.getSessionMessages(sessionId, 0, client);
    const input = await this.getLatestConversationInput(sessionId, client);
    const canonical = [];
    let sequence = 0;
    for (const entry of input ? snapshotContextMessages(input) : await this.getSessionSeedTranscript(sessionId, client)) {
      canonical.push({ ...entry, schemaVersion: 1, sessionId, sequence: ++sequence });
    }
    if (input && messages.some(message => message.runId === input.runId && message.role === "assistant")) {
      const transcript = await this.getTranscript(input.runId, client);
      const output = transcript.length ? transcript : messages.filter(message =>
        message.runId === input.runId && message.role === "assistant");
      for (const entry of output) canonical.push({ ...entry, sessionId, sequence: ++sequence });
    }
    for (const userMessage of messages.filter((message) => message.role === "user"
      && (!input || (message.sequence > input.baseSequence && message.runId !== input.runId)))) {
      const { canonicalContent, ...displayUserMessage } = userMessage;
      canonical.push({
        ...displayUserMessage,
        content: canonicalContent ?? userMessage.content,
        schemaVersion: 1,
        sequence: ++sequence
      });
      const assistantMessage = messages.find((message) =>
        message.runId === userMessage.runId && message.role === "assistant"
      );
      if (!assistantMessage) continue;
      const transcript = await this.getTranscript(userMessage.runId, client);
      if (transcript.length) {
        for (const entry of transcript) {
          canonical.push({ ...entry, sessionId, sequence: ++sequence });
        }
      } else {
        canonical.push({ ...assistantMessage, schemaVersion: 1, sequence: ++sequence });
      }
    }
    return { inputSnapshotId: input?.id || null,
      messages: canonical.filter((message) => message.sequence > afterSequence) };
    });
  }

  async appendSessionMessages(sessionId, messages) {
    if (!Array.isArray(messages) || !messages.length) return [];
    return this.transaction(async (client) => {
      const sessionResult = await client.query(
        `SELECT payload_json FROM runtime_sessions
         WHERE space_id = $1 AND id = $2 FOR UPDATE`,
        [this.spaceId, String(sessionId)]
      );
      const session = payload(sessionResult.rows[0]);
      if (!session) throw new Error(`Session not found: ${sessionId}`);
      const sequenceResult = await client.query(
        `SELECT COALESCE(MAX(sequence), 0)::int AS sequence
         FROM runtime_session_messages WHERE space_id = $1 AND session_id = $2`,
        [this.spaceId, String(sessionId)]
      );
      let sequence = Number(sequenceResult.rows[0].sequence || 0);
      let updatedAt = Number(session.updatedAt) || 0;
      const stored = [];
      for (const input of messages) {
        if (input.sessionId !== sessionId) {
          throw new Error(`Session message belongs to another Session: ${input.id}`);
        }
        if (!["user", "assistant"].includes(input.role)) {
          throw new Error(`Unsupported Session message role: ${input.role}`);
        }
        const existing = await client.query(
          `SELECT payload_json FROM runtime_session_messages
           WHERE space_id = $1 AND session_id = $2 AND run_id = $3 AND role = $4`,
          [this.spaceId, sessionId, input.runId, input.role]
        );
        if (existing.rowCount) {
          stored.push(payload(existing.rows[0]));
          continue;
        }
        const message = {
          ...clone(input),
          schemaVersion: 1,
          sessionId,
          sequence: ++sequence,
          content: String(input.content || "")
        };
        await client.query(
          `INSERT INTO runtime_session_messages
           (space_id, session_id, sequence, message_id, run_id, role, payload_json, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
          [
            this.spaceId, sessionId, message.sequence, message.id, message.runId,
            message.role, JSON.stringify(message), message.createdAt
          ]
        );
        stored.push(message);
        updatedAt = Math.max(updatedAt, Number(message.createdAt) || 0);
      }
      const updated = { ...session, updatedAt };
      await client.query(
        `UPDATE runtime_sessions SET payload_json = $1::jsonb, status = $2, updated_at = $3
         WHERE space_id = $4 AND id = $5`,
        [JSON.stringify(updated), updated.status, updatedAt, this.spaceId, sessionId]
      );
      return stored;
    });
  }

  async reconcileCompletedSessionMessages({
    now = () => Date.now(),
    createId = () => `message_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
  } = {}) {
    const result = await this.pool.query(
      `SELECT payload_json FROM runtime_runs
       WHERE space_id = $1 AND status = 'completed' ORDER BY updated_at`,
      [this.spaceId]
    );
    const projected = [];
    for (const row of result.rows) {
      const run = payload(row);
      if (!run.sessionId || typeof run.output !== "string") continue;
      const messages = await this.getSessionMessages(run.sessionId);
      if (!messages.some((message) => message.runId === run.id && message.role === "user")) continue;
      if (messages.some((message) => message.runId === run.id && message.role === "assistant")) continue;
      const transcript = await this.getTranscript(run.id);
      const finalAssistant = transcript.findLast((message) => message.role === "assistant");
      const [message] = await this.appendSessionMessages(run.sessionId, [{
        schemaVersion: 1,
        id: createId("message"),
        sessionId: run.sessionId,
        role: "assistant",
        content: finalAssistant ? String(finalAssistant.content || "") : run.output,
        runId: run.id,
        createdAt: run.completedAt || now()
      }]);
      projected.push(message);
    }
    return projected;
  }

  async reconcileActiveRuns({
    reason = "runtime-restart",
    now = () => Date.now(),
    createId = () => `event_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
  } = {}) {
    const interrupted = [];
    await this.transaction(async (client) => {
      const result = await client.query(
        `SELECT payload_json FROM runtime_runs
         WHERE space_id = $1 AND status = ANY($2::text[])
         ORDER BY updated_at FOR UPDATE`,
        [this.spaceId, ["queued", "running"]]
      );
      for (const row of result.rows) {
        const run = payload(row);
        const sequenceResult = await client.query(
          `SELECT COALESCE(MAX(sequence), 0)::int AS sequence
           FROM runtime_run_events WHERE space_id = $1 AND run_id = $2`,
          [this.spaceId, run.id]
        );
        const timestamp = now();
        const event = {
          schemaVersion: 1,
          eventId: createId("event"),
          runId: run.id,
          attemptId: run.attemptId,
          sequence: Number(sequenceResult.rows[0].sequence || 0) + 1,
          type: "run.interrupted",
          timestamp,
          data: { reason }
        };
        const next = {
          ...run,
          status: "interrupted",
          updatedAt: timestamp,
          completedAt: timestamp,
          terminalReason: reason,
          error: "Run interrupted because no live Runtime owner is available"
        };
        await client.query(
          `INSERT INTO runtime_run_events
           (space_id, run_id, sequence, event_id, payload_json, created_at)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
          [
            this.spaceId, run.id, event.sequence, event.eventId,
            JSON.stringify(event), timestamp
          ]
        );
        await client.query(
          `UPDATE runtime_runs SET payload_json = $1::jsonb, status = $2, updated_at = $3
           WHERE space_id = $4 AND id = $5`,
          [JSON.stringify(next), next.status, timestamp, this.spaceId, run.id]
        );
        interrupted.push(next);
        await this.webhooks?.enqueue(client, event, next);
      }
    });
    return interrupted;
  }

  async getToolReceipt(invocationId) {
    const result = await this.pool.query(
      receiptReadSql(`SELECT * FROM runtime_tool_invocation_receipts
        WHERE space_id=$1 AND invocation_id=$2`),
      [this.spaceId, String(invocationId)]
    );
    return receiptFromRow((await hydrateReceiptRows(result.rows))[0]);
  }

  async getToolReceiptForSpace(invocationId, runId, spaceId) {
    if (String(spaceId) !== this.spaceId) return null;
    const receipt = await this.getToolReceipt(invocationId);
    return receipt?.runId === String(runId) ? receipt : null;
  }

  async findToolReceiptByRequestHash(runId, toolName, requestHash) {
    const result = await this.pool.query(
      receiptReadSql(`SELECT * FROM runtime_tool_invocation_receipts
       WHERE space_id = $1 AND run_id = $2 AND tool_name = $3
         AND request_hash = $4
       ORDER BY completed_at DESC
       LIMIT 1`),
      [
        this.spaceId,
        String(runId),
        String(toolName),
        String(requestHash)
      ]
    );
    return receiptFromRow((await hydrateReceiptRows(result.rows))[0]);
  }

  async saveToolReceipt({
    invocationId,
    runId,
    toolName,
    requestHash,
    result,
    completedAt = Date.now()
  }) {
    const encoded = await encodeReceiptBody(result);
    const inserted = await this.transaction(async client => {
      const write = await client.query(
      `INSERT INTO runtime_tool_invocation_receipts
        (space_id, invocation_id, run_id, tool_name, request_hash, result_json, completed_at, result_skip_reason, result_ref)
        VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9)
       ON CONFLICT (space_id, invocation_id) DO NOTHING
       RETURNING invocation_id`,
      [
        this.spaceId, String(invocationId), String(runId), String(toolName),
        String(requestHash), JSON.stringify(encoded.body ? encoded.header : encoded.value), Number(completedAt),
        encoded.skipReason || null, encoded.body?.ref || null
      ]
      );
      if (write.rowCount) await insertReceiptBody(client, this.spaceId, encoded);
      return write;
    });
    if (inserted.rowCount) return {
      invocationId: String(invocationId), runId: String(runId), toolName: String(toolName),
      requestHash: String(requestHash), result: encoded.value,
      completedAt: Number(completedAt), duplicate: false
    };
    const receipt = await this.getToolReceipt(invocationId);
    if (!receipt) throw new Error(`Tool receipt was not persisted: ${invocationId}`);
    return { ...receipt, duplicate: inserted.rowCount === 0 };
  }

  async countToolReceipts(runId = "", toolName = "") {
    const result = await this.pool.query(
      `SELECT COUNT(*)::int AS count FROM runtime_tool_invocation_receipts
       WHERE space_id = $1
         AND ($2 = '' OR run_id = $2)
         AND ($3 = '' OR tool_name = $3)`,
      [this.spaceId, String(runId), String(toolName)]
    );
    return Number(result.rows[0].count);
  }

  async saveRunArtifacts({ runId, invocationId, artifacts = [], changes = [] }) {
    await this.transaction(async (client) => {
      for (const artifact of artifacts) {
        await client.query(
          `INSERT INTO runtime_artifacts
           (space_id, artifact_id, run_id, invocation_id, payload_json, created_at)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6)
           ON CONFLICT (space_id, artifact_id) DO UPDATE SET
             payload_json = EXCLUDED.payload_json, created_at = EXCLUDED.created_at`,
          [
            this.spaceId, String(artifact.id), String(runId), String(invocationId),
            JSON.stringify(artifact), Number(artifact.createdAt || Date.now())
          ]
        );
      }
      for (const change of changes) {
        await client.query(
          `INSERT INTO runtime_change_sets
           (space_id, change_id, artifact_id, run_id, invocation_id, payload_json, created_at)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
           ON CONFLICT (space_id, change_id) DO UPDATE SET
             payload_json = EXCLUDED.payload_json, created_at = EXCLUDED.created_at`,
          [
            this.spaceId, String(change.id), String(change.artifactId),
            String(runId), String(invocationId), JSON.stringify(change),
            Number(change.createdAt || Date.now())
          ]
        );
      }
    });
    return this.listRunArtifacts(runId);
  }

  async listRunArtifacts(runId) {
    const [artifacts, changes] = await Promise.all([
      this.pool.query(
        `SELECT payload_json FROM runtime_artifacts
         WHERE space_id = $1 AND run_id = $2 ORDER BY created_at, artifact_id`,
        [this.spaceId, String(runId)]
      ),
      this.pool.query(
        `SELECT payload_json FROM runtime_change_sets
         WHERE space_id = $1 AND run_id = $2 ORDER BY created_at, change_id`,
        [this.spaceId, String(runId)]
      )
    ]);
    return {
      runId: String(runId),
      artifacts: artifacts.rows.map(payload),
      changes: changes.rows.map(payload)
    };
  }

  async listSessionArtifacts(sessionId) {
    const result = await this.pool.query(
      `SELECT DISTINCT run_id FROM runtime_session_messages
       WHERE space_id = $1 AND session_id = $2 ORDER BY run_id`,
      [this.spaceId, String(sessionId)]
    );
    const artifacts = [];
    const changes = [];
    for (const row of result.rows) {
      const values = await this.listRunArtifacts(row.run_id);
      artifacts.push(...values.artifacts);
      changes.push(...values.changes);
    }
    return { sessionId: String(sessionId), artifacts, changes };
  }

  async saveTodoList(ownerId, todos, updatedAt = Date.now(), metadata = {}) {
    const taskId = String(metadata?.taskId || "").trim();
    const sessionId = String(metadata?.sessionId || "").trim();
    const runId = String(metadata?.runId || "").trim();
    const value = {
      ownerId: String(ownerId),
      ...(taskId ? { taskId } : {}),
      ...(sessionId ? { sessionId } : {}),
      ...(runId ? { runId } : {}),
      todos: Array.isArray(todos) ? todos : [],
      updatedAt: Number(updatedAt)
    };
    await this.pool.query(
      `INSERT INTO runtime_todo_lists (space_id, owner_id, payload_json, updated_at)
       VALUES ($1, $2, $3::jsonb, $4)
       ON CONFLICT (space_id, owner_id) DO UPDATE SET
         payload_json = EXCLUDED.payload_json, updated_at = EXCLUDED.updated_at`,
      [this.spaceId, value.ownerId, JSON.stringify(value), value.updatedAt]
    );
    return value;
  }

  async getTodoList(ownerId) {
    const result = await this.pool.query(
      `SELECT payload_json FROM runtime_todo_lists
       WHERE space_id = $1 AND owner_id = $2`,
      [this.spaceId, String(ownerId)]
    );
    return payload(result.rows[0]);
  }

  async listTodoLists({ limit = 100, updatedAfter = 0, allowedSessionIds = null } = {}) {
    const result = await this.pool.query(
      `SELECT payload_json FROM runtime_todo_lists
       WHERE space_id = $1 AND updated_at > $2
         AND ($4::text[] IS NULL OR COALESCE(payload_json->>'sessionId',
           (SELECT r.payload_json->>'sessionId' FROM runtime_runs r
            WHERE r.space_id=runtime_todo_lists.space_id AND r.id=runtime_todo_lists.payload_json->>'runId'),
           owner_id)=ANY($4::text[]))
       ORDER BY updated_at DESC LIMIT $3`,
      [
        this.spaceId,
        Math.max(0, Math.floor(Number(updatedAfter) || 0)),
        Math.min(500, Math.max(1, Math.floor(Number(limit) || 100))),
        allowedSessionIds
      ]
    );
    return result.rows.map(payload);
  }

  async close() {
    this.eventListeners.clear();
  }
}
