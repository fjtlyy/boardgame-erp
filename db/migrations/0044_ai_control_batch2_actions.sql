-- =============================================================================
--  0044 · AI 自然语言全覆盖总控第二批：审计扩动作类型
--
--  新增经确认卡执行的写动作：拆单新建/调整、发货批次修改/删除、
--  发票确认/改匹配、复制订单、退税登记、报价转订单。
--  审计沿用 0043 的 original_text / diff 列（谁、何时、原话、旧→新）。
--  幂等：约束先删后加（同名约束重跑安全）。
-- =============================================================================

ALTER TABLE erp.ai_action_logs
  DROP CONSTRAINT IF EXISTS ai_action_logs_action_type_check;

ALTER TABLE erp.ai_action_logs
  ADD CONSTRAINT ai_action_logs_action_type_check
  CHECK (action_type IN (
    'create_order', 'advance_order_status', 'create_shipment', 'record_payment',
    'update_order', 'save_dieline_to_order',
    'create_subcontract', 'update_subcontract',
    'update_shipment', 'delete_shipment',
    'confirm_invoice', 'update_invoice',
    'copy_order', 'update_tax_rebate', 'convert_quote'
  ));
