import { appendFile } from "node:fs/promises";

const pending = [];
let flushing = false;
let dropped = 0;
function enqueue(file, record) {
  // Diagnostics must not pace streaming or grow without bound on a slow disk.
  if (pending.length >= 256) { dropped++; return; }
  if (dropped) { record.droppedRecordsBefore = dropped; dropped = 0; }
  pending.push({ file, record });
  if (!flushing) void flush();
}
async function flush() {
  flushing = true;
  try {
    while (pending.length) {
      const { file } = pending[0], records = [];
      while (pending[0]?.file === file) records.push(pending.shift().record);
      await appendFile(file, records.map(record => JSON.stringify(record) + "\n").join(""),
        { mode: 0o600 }).catch(() => {});
    }
  } finally { flushing = false; }
}
export function adcTimingRecord(phase, call, details = {}) {
  const file = process.env.ZIOON_ADC_TIMING_LOG;
  if (!file) return;
  enqueue(file, { phase, startedAt: Date.now(), runId: call?.runId || null,
    invocationId: call?.invocationId || null, turn: call?.turn, ...details });
}

/** Optional local diagnostics. Never records credentials, arguments or output. */
export async function adcTiming(phase, call, operation, details = {}) {
  const file = process.env.ZIOON_ADC_TIMING_LOG;
  if (!file) return operation();
  const startedAt = Date.now();
  const start = performance.now();
  let ok = false;
  try {
    const result = await operation();
    ok = true;
    return result;
  } finally {
    enqueue(file, { phase, startedAt, durationMs: performance.now() - start,
      runId: call?.runId || null, invocationId: call?.invocationId || null,
      turn: call?.turn, ok, ...details });
  }
}
