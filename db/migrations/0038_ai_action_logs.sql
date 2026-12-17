-- =============================================================================
--  0038 · AI 自然语言行动原子幂等与审计日志
--
--  手机端/控制台 AI 助手所有经用户点击「允许」确认后执行的写操作
--  （建单 / 推进订单状态 / 登记分批发货 / 登记收付款）均先按 idempotency_key
--  原子占坑，再执行业务写入并回写状态与回执，防止弱网双击或跨进程并发重复执行，
--  同时留存完整操作人与变更审计。
--  幂等：CREATE TABLE / INDEX IF NOT EXISTS。
-- =============================================================================

CREATE TABLE IF NOT EXISTS erp.ai_action_logs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key uuid NOT NULL UNIQUE,
  action_type     text NOT NULL CHECK (action_type IN (
                    'create_order', 'advance_order_status', 'create_shipment', 'record_payment'
                  )),
  target_type     text,
  target_id       uuid,
  target_label    text,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  result          jsonb,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed')),
  error_message   text,
  executed_by     uuid NOT NULL REFERENCES erp.users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  completed_at    timestamptz
);

CREATE INDEX IF NOT EXISTS idx_ai_action_logs_actor_created
  ON erp.ai_action_logs (executed_by, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ai_action_logs_target
  ON erp.ai_action_logs (target_id)
  WHERE target_id IS NOT NULL;
