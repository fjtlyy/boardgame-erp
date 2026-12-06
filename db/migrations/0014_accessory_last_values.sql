-- =============================================================================
--  0014 · 配件最近一次填写值（用于“选择配件类型时自动带出上次填写”）
-- =============================================================================

CREATE TABLE IF NOT EXISTS erp.accessory_last_values (
  accessory_code citext PRIMARY KEY,
  values         jsonb NOT NULL DEFAULT '{}'::jsonb,
  usage_count    integer NOT NULL DEFAULT 1,
  last_used_at   timestamptz NOT NULL DEFAULT now(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_accessory_last_values_updated_at ON erp.accessory_last_values;
CREATE TRIGGER trg_accessory_last_values_updated_at
  BEFORE UPDATE ON erp.accessory_last_values
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_accessory_last_values_usage
  ON erp.accessory_last_values (usage_count DESC, last_used_at DESC);

CREATE OR REPLACE FUNCTION erp.accessory_last_values_touch(
  p_code text,
  p_values jsonb
) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_code IS NULL OR btrim(p_code) = '' THEN
    RETURN;
  END IF;

  INSERT INTO erp.accessory_last_values (accessory_code, values, usage_count, last_used_at)
  VALUES (btrim(p_code), COALESCE(p_values, '{}'::jsonb), 1, now())
  ON CONFLICT (accessory_code) DO UPDATE
    SET values = EXCLUDED.values,
        usage_count = erp.accessory_last_values.usage_count + 1,
        last_used_at = now();
END;
$$;

