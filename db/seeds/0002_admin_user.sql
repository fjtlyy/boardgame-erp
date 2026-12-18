-- =============================================================================
--  Seed · 初始管理员（仅首次创建）
--
--  ON CONFLICT DO NOTHING：重跑 db:seed 绝不重置已有管理员密码/角色。
--  忘记密码时走数据库人工 UPDATE password_hash，不要靠重跑 seed。
--
--  使用 scripts/migrate.ts 的模板渲染：
--    {{BCRYPT:INITIAL_ADMIN_PASSWORD}} → bcrypt hash
-- =============================================================================

INSERT INTO erp.users (username, password_hash, role)
VALUES ('fjt', '{{BCRYPT:INITIAL_ADMIN_PASSWORD}}', 'admin')
ON CONFLICT (username) DO NOTHING;

