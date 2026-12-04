-- Optional frozen device target; legacy project delegations remain unchanged.
ALTER TABLE account_delegations ADD COLUMN IF NOT EXISTS target_json JSONB;
