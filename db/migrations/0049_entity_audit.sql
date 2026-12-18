-- =============================================================================
--  0049 · 通用实体审计 entity_audit（DB 审计第 3 批）
--
--  背景：此前只有 ai_action_logs 覆盖 AI 确认卡路径，手工 UI 写操作
--  （订单改 BOM/金额、子合同改金额、发货改量、主数据修改等）无 before/after，
--  "谁改的、原来是什么"答不出。本表统一记录业务实体的变更：
--    entity_type/entity_id/entity_label 定位实体（label 为当时的人类可读名，
--      实体被硬删后仍可读，故 entity_id 不设 FK）；
--    action 变更种类；actor_id 操作人（删用户置 NULL 不丢审计）；
--    source 来源 manual=人工页面 / ai=AI 确认卡 / import=文件导入 /
--      system=系统自动（如订单保存时商品库 upsert 的内容变化）；
--    order_id/customer_id 检索键（按订单查全链变更、按客户查）；
--      order_id 不设 FK：发货批次等硬删后审计仍要能按订单检索，
--      且订单本身无删除路径，悬空风险低；customer_id 同理不设 FK。
--    before/after 只存变更字段（应用层 diff + 敏感字段掩码/剔除 +
--      大 JSON 截断摘要，见 src/lib/entity-audit.ts），不存整行快照；
--    changed_fields 变更字段名清单，便于列表速览与筛选；
--    ai_action_log_id 关联 AI 确认卡日志（source='ai' 时由幂等键关联，
--      与 ai_action_logs 分工：那边记原话/确认卡载荷/回执，这边记实体 diff）。
--
--  写入纪律：与业务写同事务插入（src/server/entity-audit.ts），审计失败
--  抛错回滚业务写，绝不静默吞；仅本表未迁移（42P01）时降级跳过并打日志，
--  保证"先部署代码、后跑迁移"的窗口不拖垮业务（部署顺序仍建议先迁移）。
--
--  保留策略：建议保留 730 天（2 年），不自动删除；清理走
--  scripts/cleanup-entity-audit.ts（默认 dry-run 只统计，显式
--  --apply --days N 才删）。详见 docs/entity-audit.md。
--  幂等：CREATE TABLE / INDEX IF NOT EXISTS，可重跑。
-- =============================================================================

CREATE TABLE IF NOT EXISTS erp.entity_audit (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type       text NOT NULL CHECK (entity_type IN (
                      'order', 'sub_contract', 'shipment', 'payment',
                      'incoming_invoice', 'tax_rebate', 'tax_rebate_settings',
                      'tax_rebate_rate', 'customer', 'supplier', 'product',
                      'dictionary', 'order_file', 'quote'
                    )),
  -- 单例设置（tax_rebate_settings id=1 为整数）等无 uuid 的实体为 NULL，
  -- 靠 entity_type + entity_label 定位；其余实体填其 uuid。
  entity_id         uuid,
  entity_label      text,
  action            text NOT NULL CHECK (action IN (
                      'create', 'update', 'delete', 'restore', 'status',
                      'confirm', 'archive', 'assign', 'rename', 'rollback',
                      'convert'
                    )),
  actor_id          uuid REFERENCES erp.users (id) ON DELETE SET NULL,
  source            text NOT NULL DEFAULT 'manual'
                    CHECK (source IN ('manual', 'ai', 'import', 'system')),
  order_id          uuid,
  customer_id       uuid,
  before            jsonb,
  after             jsonb,
  changed_fields    text[] NOT NULL DEFAULT ARRAY[]::text[],
  ai_action_log_id  uuid REFERENCES erp.ai_action_logs (id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_entity_audit_entity_created
  ON erp.entity_audit (entity_type, entity_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_entity_audit_order_created
  ON erp.entity_audit (order_id, created_at DESC)
  WHERE order_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_entity_audit_actor_created
  ON erp.entity_audit (actor_id, created_at DESC)
  WHERE actor_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_entity_audit_created
  ON erp.entity_audit (created_at DESC);

COMMENT ON TABLE erp.entity_audit IS
  '通用实体审计（0049）：订单/子合同/发货/收付款/发票/退税/主数据/报价等变更的 before/after diff，与业务写同事务；仅管理员可查；建议保留 730 天，清理走 scripts/cleanup-entity-audit.ts 显式执行，不自动删';
