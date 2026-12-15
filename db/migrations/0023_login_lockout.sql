-- =============================================================================
--  0023 · 登录失败锁定（防单个账号在线爆破）
--  failed_login_attempts: 连续失败次数，登录成功清零
--  locked_until:          锁定截止时间，NULL = 未锁定；到期自动解除
--  阈值与锁定时长在应用层（src/server/auth.ts：5 次 / 15 分钟）。
--  运维解锁（不等到期）：UPDATE erp.users
--    SET failed_login_attempts = 0, locked_until = NULL WHERE username = '<用户名>';
-- =============================================================================

ALTER TABLE erp.users
  ADD COLUMN IF NOT EXISTS failed_login_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS locked_until timestamptz;
