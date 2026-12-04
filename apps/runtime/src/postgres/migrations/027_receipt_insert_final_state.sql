-- Check body ownership at COMMIT so the winning receipt can be inserted in
-- its final state. Missing bodies still roll back the entire transaction.
ALTER TABLE runtime_invocation_receipts
  ALTER CONSTRAINT runtime_invocation_receipt_body_fk DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE runtime_tool_invocation_receipts
  ALTER CONSTRAINT runtime_tool_receipt_body_fk DEFERRABLE INITIALLY DEFERRED;
