-- =============================================================================
--  0070 · 订单合并：status 'merged' + merged_into 指针
--  同一客人漏下又补下两单合并为一单：后单不删，标记 merged 并记录
--  并入的保留单，默认列表隐藏（与已取消一致），详情可追溯。
--  幂等：ADD VALUE / ADD COLUMN / INDEX IF NOT EXISTS，可重跑。
--  注意：枚举新值本迁移只添加不使用（同事务内不可使用新标签），
--  合并执行在应用层、部署顺序迁移先于代码。
-- =============================================================================

ALTER TYPE erp.order_status ADD VALUE IF NOT EXISTS 'merged';

ALTER TABLE erp.orders
  ADD COLUMN IF NOT EXISTS merged_into_order_id uuid
    REFERENCES erp.orders (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS merged_at timestamptz,
  ADD COLUMN IF NOT EXISTS merged_by uuid REFERENCES erp.users (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_orders_merged_into
  ON erp.orders (merged_into_order_id) WHERE merged_into_order_id IS NOT NULL;
