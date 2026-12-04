ALTER TABLE runtime_receipt_bodies DROP CONSTRAINT runtime_receipt_bodies_raw_bytes_check;
ALTER TABLE runtime_receipt_bodies ADD CONSTRAINT runtime_receipt_bodies_raw_bytes_check
  CHECK (raw_bytes BETWEEN 64 AND 16777216) NOT VALID;
ALTER TABLE runtime_receipt_bodies VALIDATE CONSTRAINT runtime_receipt_bodies_raw_bytes_check;

-- Production builds the replacement indexes concurrently before activation.
CREATE INDEX IF NOT EXISTS runtime_invocation_receipts_body_pending_v2
  ON runtime_invocation_receipts(space_id,invocation_id)
  WHERE result_ref IS NULL AND result_skip_reason IS NULL AND octet_length(result_json::text)>=64;
CREATE INDEX IF NOT EXISTS runtime_tool_receipts_body_pending_v2
  ON runtime_tool_invocation_receipts(space_id,invocation_id)
  WHERE result_ref IS NULL AND result_skip_reason IS NULL AND octet_length(result_json::text)>=64;
DROP INDEX IF EXISTS runtime_invocation_receipts_body_pending;
DROP INDEX IF EXISTS runtime_tool_receipts_body_pending;
