-- =============================================================================
--  0042 · 刀线项目关联 ERP 订单
--  一个刀线项目可关联一个订单；订单删除时只解除关联，不删除刀线项目。
-- =============================================================================

ALTER TABLE erp.dieline_projects
  ADD COLUMN IF NOT EXISTS order_id uuid REFERENCES erp.orders(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_dieline_projects_order
  ON erp.dieline_projects (order_id, updated_at DESC)
  WHERE order_id IS NOT NULL;
