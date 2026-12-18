-- =============================================================================
--  0045 · AI 自然语言全覆盖总控第三批：字典停用 + 审计扩动作类型
--
--  1) erp.dictionary 增加 active 列：字典维护（新增/改名/停用/恢复）走软停用，
--     被现有数据引用的值绝不硬删；停用后不再出现在表单候选里，
--     历史单据里已存的文本不受影响。dictionary_touch 不自动恢复停用值。
--  2) ai_action_logs 扩动作类型：客户/供应商增改归档、字典维护、
--     文件重命名/改类别/指派、文件删除/恢复/回滚、出口六单证生成、
--     订纸工单新建/修改。审计沿用 0043 的 original_text / diff 列。
--  幂等：ADD COLUMN IF NOT EXISTS + 约束先删后加（同名约束重跑安全）。
-- =============================================================================

ALTER TABLE erp.dictionary
  ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true;

CREATE INDEX IF NOT EXISTS idx_dictionary_group_active
  ON erp.dictionary (group_key, active, usage_count DESC);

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
    'copy_order', 'update_tax_rebate', 'convert_quote',
    'create_party', 'update_party', 'archive_party',
    'update_dictionary',
    'update_order_file', 'delete_order_file',
    'generate_customs',
    'create_paper_order', 'update_paper_order'
  ));
