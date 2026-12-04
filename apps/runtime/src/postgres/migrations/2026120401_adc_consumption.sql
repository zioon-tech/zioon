CREATE INDEX IF NOT EXISTS runtime_adc_consumption_pending
  ON runtime_adc_invocations(updated_at)
  WHERE payload_json ? 'consumptionReadyAt' AND NOT payload_json ? 'consumedAt';
CREATE INDEX IF NOT EXISTS runtime_adc_consumption_candidates
  ON runtime_adc_invocations(origin_space_id,updated_at)
  WHERE status IN ('succeeded','failed','denied','cancelled')
    AND payload_json ? 'consumptionContext' AND NOT payload_json ? 'consumptionReadyAt';
