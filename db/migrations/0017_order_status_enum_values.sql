-- =============================================================================
--  0017 · 扩展 erp.order_status 枚举（须单独提交后，下一迁移才能使用新标签）
-- =============================================================================

ALTER TYPE erp.order_status ADD VALUE IF NOT EXISTS 'production_complete_awaiting_qc';
ALTER TYPE erp.order_status ADD VALUE IF NOT EXISTS 'in_rework';
ALTER TYPE erp.order_status ADD VALUE IF NOT EXISTS 'qc_passed_awaiting_stock_in';
ALTER TYPE erp.order_status ADD VALUE IF NOT EXISTS 'partially_stocked_awaiting_shipment';
ALTER TYPE erp.order_status ADD VALUE IF NOT EXISTS 'stocked_awaiting_shipment';
ALTER TYPE erp.order_status ADD VALUE IF NOT EXISTS 'partially_completed_awaiting_payment';
ALTER TYPE erp.order_status ADD VALUE IF NOT EXISTS 'fully_shipped_awaiting_payment';
ALTER TYPE erp.order_status ADD VALUE IF NOT EXISTS 'partially_paid';
ALTER TYPE erp.order_status ADD VALUE IF NOT EXISTS 'paid_awaiting_tax_refund';
ALTER TYPE erp.order_status ADD VALUE IF NOT EXISTS 'tax_refund_in_progress';
ALTER TYPE erp.order_status ADD VALUE IF NOT EXISTS 'order_archived';
