import 'server-only'

import bcrypt from 'bcryptjs'

import { query, withTransaction } from '@/lib/db'
import {
  guardAdminRemoval,
  validateNewAccount,
  validatePassword,
  type UserRole,
} from '@/lib/user-account'

import { getAdminUser, getCurrentUser, refreshSessionCookie } from './auth'
import { recordEntityAudit, type AuditExecutor } from './entity-audit'

/**
 * 账号管理（管理员专属，迁移 0071）。
 * - 建号/重置/停用/启用/改角色/自己改密全部写 entity_audit（entity=user），
 *   密码值绝不入审计（diff 净化剔除，只留 password_changed_at 变化）。
 * - 停用/重置/改密递增 session_version：旧 JWT 立即失效；
 *   自己改密给当前会话重发 cookie，其他设备被踢下线。
 * - 保护：不能停用/降级自己，不能动最后一个在用管理员。
 */

export type UserAccountRow = {
  id: string
  username: string
  role: UserRole
  active: boolean
  createdAt: string
  lastLoginAt: string | null
  disabledAt: string | null
  passwordChangedAt: string | null
  lockedUntil: string | null
}

type DbUser = {
  id: string
  username: string
  role: string
  active: boolean
  created_at: string
  last_login_at: string | null
  disabled_at: string | null
  password_changed_at: string | null
  locked_until: string | null
}

const USER_SELECT = `
  SELECT id, username, role, active,
         created_at::text AS created_at,
         last_login_at::text AS last_login_at,
         disabled_at::text AS disabled_at,
         password_changed_at::text AS password_changed_at,
         locked_until::text AS locked_until
  FROM erp.users`

function toRow(r: DbUser): UserAccountRow {
  return {
    id: r.id,
    username: r.username,
    role: r.role === 'admin' ? 'admin' : 'staff',
    active: r.active,
    createdAt: r.created_at,
    lastLoginAt: r.last_login_at,
    disabledAt: r.disabled_at,
    passwordChangedAt: r.password_changed_at,
    lockedUntil: r.locked_until,
  }
}

export type AccountActionResult =
  | { ok: true; id?: string }
  | { ok: false; error: string }

const NOT_ADMIN: AccountActionResult = { ok: false, error: '仅管理员可管理账号' }

export async function listUserAccounts(): Promise<UserAccountRow[] | null> {
  const admin = await getAdminUser()
  if (!admin) return null
  const r = await query<DbUser>(`${USER_SELECT} ORDER BY active DESC, created_at ASC`)
  return r.rows.map(toRow)
}

/** 操作日志筛选用的操作人清单（管理员） */
export async function listAuditActors(): Promise<Array<{ id: string; username: string }>> {
  const admin = await getAdminUser()
  if (!admin) return []
  const r = await query<{ id: string; username: string }>(
    'SELECT id, username FROM erp.users ORDER BY username ASC',
  )
  return r.rows
}

async function lockTarget(
  client: AuditExecutor,
  targetId: string,
): Promise<(DbUser & { password_hash: string; session_version: number }) | null> {
  const r = await client.query(
    `SELECT id, username, role, active, password_hash, session_version,
            created_at::text AS created_at,
            last_login_at::text AS last_login_at,
            disabled_at::text AS disabled_at,
            password_changed_at::text AS password_changed_at,
            locked_until::text AS locked_until
     FROM erp.users WHERE id = $1 FOR UPDATE`,
    [targetId],
  )
  return (r.rows[0] as never) ?? null
}

async function activeAdminCount(client: AuditExecutor): Promise<number> {
  const r = await client.query(
    `SELECT COUNT(*)::text AS n FROM erp.users WHERE role = 'admin' AND active`,
  )
  return Number((r.rows[0] as { n: string }).n)
}

export async function createUserAccount(input: {
  username: string
  password: string
  role: string
}): Promise<AccountActionResult> {
  const admin = await getAdminUser()
  if (!admin) return NOT_ADMIN
  const v = validateNewAccount(input)
  if (!v.ok) return { ok: false, error: v.error }
  const passwordHash = await bcrypt.hash(input.password, 10)
  try {
    const id = await withTransaction(async (client) => {
      const ins = await client.query(
        `INSERT INTO erp.users (username, password_hash, role, password_changed_at)
         VALUES ($1, $2, $3, now()) RETURNING id`,
        [v.username, passwordHash, v.role],
      )
      const newId = (ins.rows[0] as { id: string }).id
      await recordEntityAudit(client, {
        entityType: 'user',
        entityId: newId,
        entityLabel: v.username,
        action: 'create',
        actorId: admin.id,
        before: null,
        after: { username: v.username, role: v.role, active: true },
      })
      return newId
    })
    return { ok: true, id }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (/unique|duplicate/i.test(msg)) return { ok: false, error: '该用户名已存在' }
    throw e
  }
}

export async function resetUserPassword(
  targetId: string,
  newPassword: string,
): Promise<AccountActionResult> {
  const admin = await getAdminUser()
  if (!admin) return NOT_ADMIN
  const pwError = validatePassword(newPassword)
  if (pwError) return { ok: false, error: pwError }
  const passwordHash = await bcrypt.hash(newPassword, 10)
  return withTransaction(async (client) => {
    const target = await lockTarget(client, targetId)
    if (!target) return { ok: false as const, error: '账号不存在' }
    const upd = await client.query(
      `UPDATE erp.users
       SET password_hash = $2, password_changed_at = now(),
           session_version = session_version + 1,
           failed_login_attempts = 0, locked_until = NULL
       WHERE id = $1 RETURNING password_changed_at::text AS password_changed_at`,
      [targetId, passwordHash],
    )
    await recordEntityAudit(client, {
      entityType: 'user',
      entityId: targetId,
      entityLabel: target.username,
      action: 'update',
      actorId: admin.id,
      before: { password_changed_at: target.password_changed_at },
      after: {
        password_changed_at: (upd.rows[0] as { password_changed_at: string })
          .password_changed_at,
        passwordResetByAdmin: true,
      },
    })
    return { ok: true as const, id: targetId }
  })
}

export async function setUserActive(
  targetId: string,
  active: boolean,
): Promise<AccountActionResult> {
  const admin = await getAdminUser()
  if (!admin) return NOT_ADMIN
  return withTransaction(async (client) => {
    const target = await lockTarget(client, targetId)
    if (!target) return { ok: false as const, error: '账号不存在' }
    if (target.active === active) return { ok: true as const, id: targetId }
    if (!active) {
      const guard = guardAdminRemoval({
        actorId: admin.id,
        targetId,
        targetRole: target.role,
        targetActive: target.active,
        activeAdminCount: await activeAdminCount(client),
        kind: 'disable',
      })
      if (guard) return { ok: false as const, error: guard }
    }
    await client.query(
      `UPDATE erp.users
       SET active = $2,
           disabled_at = CASE WHEN $2 THEN NULL ELSE now() END,
           session_version = session_version + 1
       WHERE id = $1`,
      [targetId, active],
    )
    await recordEntityAudit(client, {
      entityType: 'user',
      entityId: targetId,
      entityLabel: target.username,
      action: active ? 'restore' : 'archive',
      actorId: admin.id,
      before: { active: target.active },
      after: { active },
    })
    return { ok: true as const, id: targetId }
  })
}

export async function setUserRole(
  targetId: string,
  role: string,
): Promise<AccountActionResult> {
  const admin = await getAdminUser()
  if (!admin) return NOT_ADMIN
  if (role !== 'admin' && role !== 'staff') return { ok: false, error: '角色只能是管理员或员工' }
  return withTransaction(async (client) => {
    const target = await lockTarget(client, targetId)
    if (!target) return { ok: false as const, error: '账号不存在' }
    if (target.role === role) return { ok: true as const, id: targetId }
    if (role === 'staff') {
      const guard = guardAdminRemoval({
        actorId: admin.id,
        targetId,
        targetRole: target.role,
        targetActive: target.active,
        activeAdminCount: await activeAdminCount(client),
        kind: 'demote',
      })
      if (guard) return { ok: false as const, error: guard }
    }
    await client.query('UPDATE erp.users SET role = $2 WHERE id = $1', [targetId, role])
    await recordEntityAudit(client, {
      entityType: 'user',
      entityId: targetId,
      entityLabel: target.username,
      action: 'update',
      actorId: admin.id,
      before: { role: target.role },
      after: { role },
    })
    return { ok: true as const, id: targetId }
  })
}

/** 自己改密码（所有登录用户）：验旧密码，改后其他会话失效、当前会话重发 */
export async function changeOwnPassword(input: {
  oldPassword: string
  newPassword: string
}): Promise<AccountActionResult> {
  const me = await getCurrentUser()
  if (!me) return { ok: false, error: '未登录' }
  const pwError = validatePassword(input.newPassword)
  if (pwError) return { ok: false, error: pwError }
  if (input.oldPassword === input.newPassword) {
    return { ok: false, error: '新密码不能与旧密码相同' }
  }
  const passwordHash = await bcrypt.hash(input.newPassword, 10)
  const result = await withTransaction(async (client) => {
    const target = await lockTarget(client, me.id)
    if (!target || !target.active) return { ok: false as const, error: '账号不存在或已停用' }
    const ok = await bcrypt.compare(input.oldPassword, target.password_hash)
    if (!ok) return { ok: false as const, error: '旧密码不正确' }
    const upd = await client.query(
      `UPDATE erp.users
       SET password_hash = $2, password_changed_at = now(),
           session_version = session_version + 1
       WHERE id = $1
       RETURNING session_version, password_changed_at::text AS password_changed_at`,
      [me.id, passwordHash],
    )
    const row = upd.rows[0] as { session_version: number; password_changed_at: string }
    await recordEntityAudit(client, {
      entityType: 'user',
      entityId: me.id,
      entityLabel: target.username,
      action: 'update',
      actorId: me.id,
      before: { password_changed_at: target.password_changed_at },
      after: { password_changed_at: row.password_changed_at, passwordChangedBySelf: true },
    })
    return { ok: true as const, id: me.id, sessionVersion: row.session_version }
  })
  if (result.ok) {
    await refreshSessionCookie(me, result.sessionVersion)
    return { ok: true, id: me.id }
  }
  return result
}
