-- =============================================================================
--  0016 · 子合同分配行：含税单价（按套，可选）
-- =============================================================================

ALTER TABLE erp.sub_contract_items
  ADD COLUMN IF NOT EXISTS unit_price_inc_tax numeric(14, 4);

COMMENT ON COLUMN erp.sub_contract_items.unit_price_inc_tax IS
  '含税单价（每套）；与 allocated_quantity 对应的套数相乘得行金额（导出/打印用）';
