-- =============================================================================
--  0029 · 交期提醒与生产看板
--
--  新增：提醒规则设置（单行，管理员在首页维护提前天数）+ 看板查询索引。
--  默认值：订单提前 7 天、子合同提前 3 天、部分发货停滞 14 天标红。
--  幂等：CREATE TABLE / INDEX IF NOT EXISTS，触发器先 DROP 再 CREATE，
--        默认行 ON CONFLICT DO NOTHING（重跑不覆盖管理员已改的值）。
-- =============================================================================

CREATE TABLE IF NOT EXISTS erp.delivery_reminder_settings (
  id                    smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  order_lead_days       integer NOT NULL DEFAULT 7  CHECK (order_lead_days BETWEEN 0 AND 90),
  subcontract_lead_days integer NOT NULL DEFAULT 3  CHECK (subcontract_lead_days BETWEEN 0 AND 90),
  partial_stale_days    integer NOT NULL DEFAULT 14 CHECK (partial_stale_days BETWEEN 1 AND 365),
  updated_by            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_delivery_reminder_settings_updated_at
  ON erp.delivery_reminder_settings;
CREATE TRIGGER trg_delivery_reminder_settings_updated_at
  BEFORE UPDATE ON erp.delivery_reminder_settings
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

INSERT INTO erp.delivery_reminder_settings (id) VALUES (1)
ON CONFLICT (id) DO NOTHING;

-- 看板按预计出货日 / 子合同交付日扫未完成单据
CREATE INDEX IF NOT EXISTS idx_orders_expected_ship_date
  ON erp.orders (expected_ship_date)
  WHERE expected_ship_date IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sub_contracts_expected_delivery
  ON erp.sub_contracts (expected_delivery)
  WHERE expected_delivery IS NOT NULL
    AND status <> 'delivered'::erp.subcontract_status
    AND status <> 'cancelled'::erp.subcontract_status;

CREATE INDEX IF NOT EXISTS idx_shipments_order_ship_date
  ON erp.shipments (order_id, ship_date);
