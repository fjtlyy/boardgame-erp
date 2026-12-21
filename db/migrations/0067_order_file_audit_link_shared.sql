-- =============================================================================
-- 0067 · order_file_audit 审计动作补 link_shared / unlink_shared
-- 多游戏共用文件「设置关联 / 取消关联」写审计时 action='link_shared' /
-- 'unlink_shared'，但 0063 重建的 CHECK 清单漏了这两个值，生产保存被
-- order_file_audit_action_check 拒绝、整事务回滚（不留半关联，但操作失败）。
-- 本迁移以代码实际使用的全集重建约束。幂等可重跑。
-- =============================================================================

ALTER TABLE erp.order_file_audit
  DROP CONSTRAINT IF EXISTS order_file_audit_action_check;
ALTER TABLE erp.order_file_audit
  ADD CONSTRAINT order_file_audit_action_check
  CHECK (action IN (
    'upload', 'carry_reference', 'delete', 'restore', 'rollback',
    'rename', 'assign', 'confirm_version', 'void_version',
    'diff_checked', 'lock_subcontract', 'link_shared', 'unlink_shared'
  ));
