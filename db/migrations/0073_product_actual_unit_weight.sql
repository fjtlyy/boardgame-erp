-- =============================================================================
--  0073 · 产品实称单盒重量：erp.products.actual_unit_weight_g
--
--  背景：装箱装托可按订单部件规格估算单盒重量（±10%），但发货/报关净重
--  应以实样称重为准。实称值存产品层（客户+商品名唯一），同客户同商品后续
--  订单装箱带入时优先于估算；无实称值时继续用估算并标注。
--  幂等：ADD COLUMN IF NOT EXISTS，可重跑。
-- =============================================================================

ALTER TABLE erp.products
  ADD COLUMN IF NOT EXISTS actual_unit_weight_g numeric(10, 1)
  CHECK (actual_unit_weight_g IS NULL OR actual_unit_weight_g > 0);

COMMENT ON COLUMN erp.products.actual_unit_weight_g IS
  '实样称重单盒重量（克）；有值时装箱/发货/报关净重优先于规格估算';
