-- Fresh installs create these in the schema transaction. Production must create
-- both indexes CONCURRENTLY before startup, as described in operations docs.
CREATE INDEX IF NOT EXISTS runtime_runs_admin_updated
  ON runtime_runs(updated_at DESC,id DESC,space_id DESC);
CREATE INDEX IF NOT EXISTS runtime_runs_admin_status
  ON runtime_runs(status,updated_at DESC) WHERE status IN ('running','failed');
