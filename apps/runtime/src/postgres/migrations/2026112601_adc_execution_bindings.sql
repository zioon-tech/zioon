-- Date-based reserved identifier avoids collision with main-external migrations.
-- Additive only. Old Runtime binaries do not consume these tables.
CREATE TABLE IF NOT EXISTS runtime_execution_resources (
  space_id TEXT NOT NULL REFERENCES account_spaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('adc','managed','legacy')),
  revision INTEGER NOT NULL CHECK (revision > 0),
  state TEXT NOT NULL CHECK (state IN ('active','disabled','draining')),
  payload_json JSONB NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (space_id,user_id,id)
);
CREATE TABLE IF NOT EXISTS runtime_adc_invocations (
  origin_space_id TEXT NOT NULL REFERENCES account_spaces(id) ON DELETE CASCADE,
  invocation_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  payload_json JSONB NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (origin_space_id,invocation_id)
);
CREATE INDEX IF NOT EXISTS runtime_adc_invocations_pending
  ON runtime_adc_invocations(origin_space_id,status,updated_at);
