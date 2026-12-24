-- =============================================================================
--  0075 · 部件「无需印刷稿件」人工确认标记
--  - order_component_print_exemptions：部件级标记（棋子、素面牛卡盒等本来
--    就不需要印刷稿的部件），标记后所有缺必备印刷稿口径统一排除该部件。
--    部件本体在 orders.components JSON 里，标记单独成表，避免投影重建覆盖，
--    也便于合并/复制/历史带入时按部件映射迁移并审计。
--  - entity_audit 增 'order_component' 实体：标记/撤销/自动解除入操作日志。
--  - ai_action_logs 增 'set_print_exemption' 动作：自然语言标记走确认卡。
--  幂等：IF NOT EXISTS / CHECK 重建，可重跑。部署顺序：迁移先于代码。
-- =============================================================================

CREATE TABLE IF NOT EXISTS erp.order_component_print_exemptions (
  order_id uuid NOT NULL REFERENCES erp.orders(id) ON DELETE CASCADE,
  component_id text NOT NULL,
  product_name text,
  component_label text,
  marked_by uuid REFERENCES erp.users(id) ON DELETE SET NULL,
  marked_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL DEFAULT 'manual'
    CHECK (source IN ('manual', 'ai', 'copy', 'history', 'merge')),
  source_order_id uuid REFERENCES erp.orders(id) ON DELETE SET NULL,
  note text,
  PRIMARY KEY (order_id, component_id)
);

CREATE INDEX IF NOT EXISTS idx_print_exemptions_order
  ON erp.order_component_print_exemptions (order_id);

ALTER TABLE erp.entity_audit DROP CONSTRAINT IF EXISTS entity_audit_entity_type_check;
ALTER TABLE erp.entity_audit ADD CONSTRAINT entity_audit_entity_type_check
  CHECK (entity_type IN ('order','sub_contract','shipment','payment','incoming_invoice','tax_rebate','tax_rebate_settings','tax_rebate_rate','customer','supplier','product','dictionary','order_file','quote','paper_order','sample_order','user','agent_token','order_component')) NOT VALID;

DO $$
DECLARE
  con_name text;
BEGIN
  SELECT conname INTO con_name
  FROM pg_constraint
  WHERE conrelid = 'erp.ai_action_logs'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%action_type%'
  LIMIT 1;
  IF con_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE erp.ai_action_logs DROP CONSTRAINT %I', con_name);
  END IF;
END $$;

ALTER TABLE erp.ai_action_logs ADD CONSTRAINT ai_action_logs_action_type_check
  CHECK (action_type IN ('create_order','advance_order_status','create_shipment','record_payment','update_order','save_dieline_to_order','create_subcontract','update_subcontract','update_shipment','delete_shipment','confirm_invoice','update_invoice','copy_order','update_tax_rebate','convert_quote','create_party','update_party','archive_party','update_dictionary','update_order_file','delete_order_file','generate_customs','create_paper_order','update_paper_order','generate_paper_orders','confirm_paper_order','bulk_update_component_quantity','set_print_exemption')) NOT VALID;
