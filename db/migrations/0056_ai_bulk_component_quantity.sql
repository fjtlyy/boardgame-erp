-- =============================================================================
-- 0056 · AI 批量改部件每套数量动作类型
-- 自然语言「某客户所有订单旗下，卡牌 150 张的全部改成 151 张」走
-- 管理员确认卡整批执行，ai_action_logs 需登记新动作类型留痕。
-- 幂等：查现有约束后以现行全集 + 新类型重建，可重跑。
-- =============================================================================

DO $$
DECLARE
  v_conname text;
BEGIN
  SELECT conname INTO v_conname
  FROM pg_constraint
  WHERE conrelid = 'erp.ai_action_logs'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%confirm_paper_order%'
  LIMIT 1;
  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE erp.ai_action_logs DROP CONSTRAINT %I', v_conname);
    ALTER TABLE erp.ai_action_logs ADD CONSTRAINT ai_action_logs_action_type_check
      CHECK (action_type IN (
        'create_order', 'advance_order_status', 'create_shipment',
        'record_payment', 'update_order', 'save_dieline_to_order',
        'create_subcontract', 'update_subcontract', 'update_shipment',
        'delete_shipment', 'confirm_invoice', 'update_invoice',
        'copy_order', 'update_tax_rebate', 'convert_quote',
        'create_party', 'update_party', 'archive_party',
        'update_dictionary', 'update_order_file', 'delete_order_file',
        'generate_customs', 'create_paper_order', 'update_paper_order',
        'generate_paper_orders', 'confirm_paper_order',
        'bulk_update_component_quantity'
      )) NOT VALID;
    BEGIN
      ALTER TABLE erp.ai_action_logs VALIDATE CONSTRAINT ai_action_logs_action_type_check;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'ai_action_logs action_type 存量存在清单外值，保持 NOT VALID；清理后重跑 0056。详情：%', SQLERRM;
    END;
  END IF;
END $$;
