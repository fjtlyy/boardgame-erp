-- =============================================================================
--  0071 · 账号管理 + 操作日志（账号实体入审计）
--  - users.disabled_at：停用时间（active=false 时记录，启用清空）
--  - users.password_changed_at：最近改密/重置时间
--  - users.session_version：会话版本，重置/改密/停用时递增，
--    JWT 带 sv 声明，旧 token 与库中版本不一致即失效（其他会话被踢下线）
--  - entity_audit 增 'user' 实体类型：建账号/重置/停用/改角色/改密全审计
--  幂等：ADD COLUMN IF NOT EXISTS / CHECK 重建，可重跑。
-- =============================================================================

ALTER TABLE erp.users
  ADD COLUMN IF NOT EXISTS disabled_at timestamptz,
  ADD COLUMN IF NOT EXISTS password_changed_at timestamptz,
  ADD COLUMN IF NOT EXISTS session_version integer NOT NULL DEFAULT 0;

ALTER TABLE erp.entity_audit DROP CONSTRAINT IF EXISTS entity_audit_entity_type_check;
ALTER TABLE erp.entity_audit ADD CONSTRAINT entity_audit_entity_type_check
  CHECK (entity_type IN ('order','sub_contract','shipment','payment','incoming_invoice','tax_rebate','tax_rebate_settings','tax_rebate_rate','customer','supplier','product','dictionary','order_file','quote','paper_order','sample_order','user')) NOT VALID;
