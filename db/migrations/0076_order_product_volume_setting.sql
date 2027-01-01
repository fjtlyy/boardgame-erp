-- =============================================================================
--  0076 · 订单商品单套体积口径指定（商品明细批1）
--
--  背景：单套预估体积默认只按盒子外尺寸 L×W×H×盒单套用量。无盒商品由
--  用户指定本商品内一个/多个配件（各配件外尺寸体积相加）或直接输入
--  长宽高；有盒也可改指定/手输覆盖，删除指定行即恢复自动按盒外尺寸。
--  存储在订单商品级（order_id + product_group），product_group 与订单行
--  投影同一约定：有分组用组 id，无分组散件为 '__solo__:<component_id>'。
--  部件本体仍在 orders.components JSON，本表只存口径指定，投影重建不覆盖。
--  entity_audit 增 'order_product' 实体：指定/修改/恢复自动入操作日志。
--  幂等：IF NOT EXISTS / CHECK 重建，可重跑。部署顺序：迁移先于代码。
-- =============================================================================

CREATE TABLE IF NOT EXISTS erp.order_product_volume_settings (
  order_id uuid NOT NULL REFERENCES erp.orders(id) ON DELETE CASCADE,
  product_group text NOT NULL CHECK (btrim(product_group) <> ''),
  product_name text,
  mode text NOT NULL CHECK (mode IN ('components', 'manual')),
  component_ids text[] NOT NULL DEFAULT '{}'::text[],
  manual_length_mm numeric(10, 2),
  manual_width_mm numeric(10, 2),
  manual_height_mm numeric(10, 2),
  updated_by uuid REFERENCES erp.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (order_id, product_group),
  CONSTRAINT order_product_volume_settings_shape_check CHECK (
    (mode = 'components'
      AND cardinality(component_ids) >= 1
      AND manual_length_mm IS NULL
      AND manual_width_mm IS NULL
      AND manual_height_mm IS NULL)
    OR
    (mode = 'manual'
      AND cardinality(component_ids) = 0
      AND manual_length_mm > 0 AND manual_length_mm <= 10000
      AND manual_width_mm > 0 AND manual_width_mm <= 10000
      AND manual_height_mm > 0 AND manual_height_mm <= 10000)
  )
);

CREATE INDEX IF NOT EXISTS idx_order_product_volume_settings_order
  ON erp.order_product_volume_settings (order_id);

COMMENT ON TABLE erp.order_product_volume_settings IS
  '订单商品单套体积口径指定：components=指定配件外尺寸体积相加，manual=手输长宽高；无行=自动按盒外尺寸';

ALTER TABLE erp.entity_audit DROP CONSTRAINT IF EXISTS entity_audit_entity_type_check;
ALTER TABLE erp.entity_audit ADD CONSTRAINT entity_audit_entity_type_check
  CHECK (entity_type IN ('order','sub_contract','shipment','payment','incoming_invoice','tax_rebate','tax_rebate_settings','tax_rebate_rate','customer','supplier','product','dictionary','order_file','quote','paper_order','sample_order','user','agent_token','order_component','order_product')) NOT VALID;
