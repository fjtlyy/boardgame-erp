-- =============================================================================
--  0048 · users.active 停用 + role CHECK（DB 审计第 2 批）
--
--  - active：停用账号（离职等）登录与既有会话立即失效，不必删行丢历史引用。
--  - role 只允许 admin/staff；存量非法值先降级 staff 并 NOTICE，不中断部署。
--  幂等：可重跑。
-- =============================================================================

ALTER TABLE erp.users
  ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true;

DO $$
DECLARE
  v_bad integer;
BEGIN
  UPDATE erp.users SET role = 'staff' WHERE role NOT IN ('admin', 'staff');
  GET DIAGNOSTICS v_bad = ROW_COUNT;
  IF v_bad > 0 THEN
    RAISE NOTICE '0048: % 个用户 role 非法，已降级为 staff，请人工核对', v_bad;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'users_role_check'
      AND conrelid = 'erp.users'::regclass
  ) THEN
    ALTER TABLE erp.users
      ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'staff'));
  END IF;
END $$;
