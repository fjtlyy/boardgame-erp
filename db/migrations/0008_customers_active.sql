-- =============================================================================
--  0008 · 为 erp.customers 增加 active 字段（与 suppliers 对齐，支持软删除/停用）
-- =============================================================================

ALTER TABLE erp.customers
  ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true;

CREATE INDEX IF NOT EXISTS idx_customers_active
  ON erp.customers (active) WHERE active;
