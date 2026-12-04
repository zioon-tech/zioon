-- Rollout is admission policy; changing it never rewrites an admitted target.
CREATE TABLE IF NOT EXISTS runtime_adc_rollout (
  space_id TEXT NOT NULL REFERENCES account_spaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  stage TEXT NOT NULL CHECK (stage IN ('off','tools','workspace','preferred')),
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (space_id,user_id,resource_id)
);
