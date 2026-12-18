-- =============================================================================
--  0043 · AI 自然语言全覆盖总控第一批：审计扩类型 + 原话/差异留存
--
--  全局 AI 入口新增两类经用户确认卡执行的写动作：
--  update_order（订单修改）、save_dieline_to_order（刀线保存到订单部件）。
--  ai_action_logs 增加 original_text（用户原话）与 diff（旧→新差异）列，
--  审计可追溯谁、何时、说了什么、改了什么。确认人即 executed_by。
--  幂等：ADD COLUMN IF NOT EXISTS + 约束先删后加（同名约束重跑安全）。
-- =============================================================================

ALTER TABLE erp.ai_action_logs
  ADD COLUMN IF NOT EXISTS original_text text,
  ADD COLUMN IF NOT EXISTS diff jsonb;

ALTER TABLE erp.ai_action_logs
  DROP CONSTRAINT IF EXISTS ai_action_logs_action_type_check;

ALTER TABLE erp.ai_action_logs
  ADD CONSTRAINT ai_action_logs_action_type_check
  CHECK (action_type IN (
    'create_order', 'advance_order_status', 'create_shipment', 'record_payment',
    'update_order', 'save_dieline_to_order'
  ));
