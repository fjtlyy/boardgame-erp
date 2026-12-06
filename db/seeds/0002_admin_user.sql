-- =============================================================================
--  Seed · 初始管理员（幂等）
--
--  使用 scripts/migrate.ts 的模板渲染：
--    {{BCRYPT:INITIAL_ADMIN_PASSWORD}} → bcrypt hash
-- =============================================================================

INSERT INTO erp.users (username, password_hash, role)
VALUES ('fjt', '{{BCRYPT:INITIAL_ADMIN_PASSWORD}}', 'admin')
ON CONFLICT (username) DO UPDATE
SET
  password_hash = EXCLUDED.password_hash,
  role = EXCLUDED.role;

