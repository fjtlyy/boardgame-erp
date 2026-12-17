-- =============================================================================
--  0040 · 订单文稿按游戏/部件归属
--  复用 0032 已有 product_name / component_id / component_label，补稳定键：
--    product_group  游戏（产品组）id，游戏改名不丢归属
--    component_type 部件类型快照（box/card/custom…），部件删除后仍可辨认
--  旧文件两列为空 = 未归属，界面进未归属组可批量指派，不自动猜归属。
--  审计动作新增 assign（指派/重新归属）。幂等：IF NOT EXISTS。
-- =============================================================================

ALTER TABLE erp.order_files ADD COLUMN IF NOT EXISTS product_group text;
ALTER TABLE erp.order_files ADD COLUMN IF NOT EXISTS component_type text;

CREATE INDEX IF NOT EXISTS idx_order_files_order_component
  ON erp.order_files (order_id, component_id, category)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_order_files_unassigned
  ON erp.order_files (order_id, created_at DESC)
  WHERE component_id IS NULL AND deleted_at IS NULL;

ALTER TABLE erp.order_file_audit DROP CONSTRAINT IF EXISTS order_file_audit_action_check;
ALTER TABLE erp.order_file_audit ADD CONSTRAINT order_file_audit_action_check
  CHECK (action IN ('upload', 'carry_reference', 'delete', 'restore', 'rollback', 'assign'));
