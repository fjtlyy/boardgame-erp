-- 0065 进度控制台：阶段进入时间、卡点、负责人、预计完成（订单与打样单共用口径）
ALTER TABLE erp.orders ADD COLUMN IF NOT EXISTS progress_stage_since timestamptz;
ALTER TABLE erp.orders ADD COLUMN IF NOT EXISTS progress_blocker text;
ALTER TABLE erp.orders ADD COLUMN IF NOT EXISTS progress_owner_id uuid REFERENCES erp.users(id) ON DELETE SET NULL;
ALTER TABLE erp.orders ADD COLUMN IF NOT EXISTS progress_expected_at date;
ALTER TABLE erp.sample_orders ADD COLUMN IF NOT EXISTS progress_stage_since timestamptz;
ALTER TABLE erp.sample_orders ADD COLUMN IF NOT EXISTS progress_blocker text;
ALTER TABLE erp.sample_orders ADD COLUMN IF NOT EXISTS progress_owner_id uuid REFERENCES erp.users(id) ON DELETE SET NULL;
ALTER TABLE erp.sample_orders ADD COLUMN IF NOT EXISTS progress_expected_at date;

-- 存量以最后更新时间近似阶段进入时间，不猜更早历史
UPDATE erp.orders SET progress_stage_since = updated_at WHERE progress_stage_since IS NULL;
UPDATE erp.sample_orders SET progress_stage_since = updated_at WHERE progress_stage_since IS NULL;
ALTER TABLE erp.orders ALTER COLUMN progress_stage_since SET DEFAULT now();
ALTER TABLE erp.sample_orders ALTER COLUMN progress_stage_since SET DEFAULT now();

CREATE OR REPLACE FUNCTION erp.touch_progress_stage_since()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status
     AND NEW.progress_stage_since IS NOT DISTINCT FROM OLD.progress_stage_since THEN
    NEW.progress_stage_since := now();
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_orders_progress_stage ON erp.orders;
CREATE TRIGGER trg_orders_progress_stage BEFORE UPDATE ON erp.orders
  FOR EACH ROW EXECUTE FUNCTION erp.touch_progress_stage_since();
DROP TRIGGER IF EXISTS trg_sample_orders_progress_stage ON erp.sample_orders;
CREATE TRIGGER trg_sample_orders_progress_stage BEFORE UPDATE ON erp.sample_orders
  FOR EACH ROW EXECUTE FUNCTION erp.touch_progress_stage_since();

CREATE INDEX IF NOT EXISTS idx_orders_progress_stage_since ON erp.orders(progress_stage_since) WHERE status NOT IN ('closed','cancelled','order_archived');
CREATE INDEX IF NOT EXISTS idx_sample_orders_progress_stage_since ON erp.sample_orders(progress_stage_since) WHERE status NOT IN ('confirmed','void');
