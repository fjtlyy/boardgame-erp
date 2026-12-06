-- =============================================================================
--  0018 · 主订单状态历史数据迁移（依赖 0017 已提交）
-- =============================================================================

UPDATE erp.orders
SET status = 'fully_shipped_awaiting_payment'::erp.order_status
WHERE status = 'shipped'::erp.order_status;

UPDATE erp.orders
SET status = 'order_archived'::erp.order_status
WHERE status = 'closed'::erp.order_status;

COMMENT ON TYPE erp.order_status IS
  '主订单生命周期：draft→confirmed→in_production→…→order_archived；closed=异常终止/报废；cancelled=取消；shipped=历史枚举保留';
