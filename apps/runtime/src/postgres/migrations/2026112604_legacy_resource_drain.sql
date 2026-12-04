-- An explicit identity mapping, never inferred from labels, addresses or paths.
CREATE TABLE IF NOT EXISTS runtime_legacy_resource_drain (
  space_id TEXT NOT NULL REFERENCES account_spaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  binding_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  state TEXT NOT NULL CHECK (state IN ('active','draining')),
  drain_started_at BIGINT,
  quiet_since BIGINT,
  checked_at BIGINT,
  PRIMARY KEY (space_id,user_id,binding_id),
  UNIQUE (space_id,user_id,node_id,resource_id)
);
