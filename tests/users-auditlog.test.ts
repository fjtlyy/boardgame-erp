import bcrypt from 'bcryptjs'
import { SignJWT } from 'jose'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 账号管理 + 操作日志（迁移 0071）合成测试：
 * 建号/重复名/停用后登录拒绝/最后管理员保护/改密踢其他会话/
 * 非管理员服务端拒绝/日志筛选分页参数。只 mock DB 与 cookie。
 */

type FakeUser = {
  id: string
  username: string
  role: string
  active: boolean
  password_hash: string
  session_version: number
  created_at: string
  last_login_at: string | null
  disabled_at: string | null
  password_changed_at: string | null
  locked_until: string | null
  failed_login_attempts: number
}

const ADMIN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const STAFF_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

const state = vi.hoisted(() => ({
  token: null as string | null,
  users: new Map<string, FakeUser>(),
  auditInserts: [] as unknown[][],
  auditQueries: [] as Array<{ sql: string; params: unknown[] }>,
  cookieSet: vi.fn(),
}))

function rowOf(u: FakeUser) {
  return { ...u }
}

async function fakeQuery(sql: string, params: unknown[] = []) {
  const s = sql.replace(/\s+/g, ' ')
  if (s.includes("to_regclass('erp.entity_audit')")) {
    return { rows: [{ regclass: 'erp.entity_audit' }], rowCount: 1 }
  }
  if (s.includes('INSERT INTO erp.entity_audit')) {
    state.auditInserts.push(params)
    return { rows: [], rowCount: 1 }
  }
  if (s.includes('FROM erp.entity_audit a')) {
    state.auditQueries.push({ sql: s, params })
    if (s.includes('COUNT(*)')) return { rows: [{ n: '1' }], rowCount: 1 }
    return {
      rows: [
        {
          id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          entity_type: 'user',
          entity_id: STAFF_ID,
          entity_label: 'staff1',
          action: 'archive',
          actor_id: ADMIN_ID,
          actor_name: 'admin1',
          source: 'manual',
          order_id: null,
          order_code: null,
          customer_id: null,
          before: { active: true },
          after: { active: false },
          changed_fields: ['active'],
          ai_action_log_id: null,
          created_at: '2026-12-21T10:00:00+08:00',
        },
      ],
      rowCount: 1,
    }
  }
  if (s.includes('INSERT INTO erp.users')) {
    const [username, hash, role] = params as [string, string, string]
    for (const u of state.users.values()) {
      if (u.username.toLowerCase() === username.toLowerCase()) {
        throw new Error('duplicate key value violates unique constraint')
      }
    }
    const id = `dddddddd-dddd-4ddd-8ddd-${String(state.users.size).padStart(12, '0')}`
    state.users.set(id, {
      id,
      username,
      role,
      active: true,
      password_hash: hash,
      session_version: 0,
      created_at: '2026-12-21T10:00:00+08:00',
      last_login_at: null,
      disabled_at: null,
      password_changed_at: '2026-12-21T10:00:00+08:00',
      locked_until: null,
      failed_login_attempts: 0,
    })
    return { rows: [{ id }], rowCount: 1 }
  }
  if (s.includes('COUNT(*)') && s.includes("role = 'admin'")) {
    const n = [...state.users.values()].filter((u) => u.role === 'admin' && u.active).length
    return { rows: [{ n: String(n) }], rowCount: 1 }
  }
  if (s.includes('FROM erp.users WHERE id = $1 FOR UPDATE')) {
    const u = state.users.get(params[0] as string)
    return { rows: u ? [rowOf(u)] : [], rowCount: u ? 1 : 0 }
  }
  if (s.includes('FROM erp.users WHERE username = $1')) {
    const u = [...state.users.values()].find((x) => x.username === params[0])
    return { rows: u ? [rowOf(u)] : [], rowCount: u ? 1 : 0 }
  }
  if (s.includes('FROM erp.users WHERE id = $1 AND active')) {
    const u = state.users.get(params[0] as string)
    return { rows: u && u.active ? [rowOf(u)] : [], rowCount: u && u.active ? 1 : 0 }
  }
  if (s.startsWith(' UPDATE erp.users') || s.includes('UPDATE erp.users')) {
    const u = state.users.get(params[0] as string)
    if (!u) return { rows: [], rowCount: 0 }
    if (s.includes('password_hash = $2')) {
      u.password_hash = params[1] as string
      u.password_changed_at = '2026-12-21T11:00:00+08:00'
      u.session_version += 1
      u.failed_login_attempts = 0
      u.locked_until = null
    } else if (s.includes('active = $2')) {
      u.active = params[1] as boolean
      u.disabled_at = u.active ? null : '2026-12-21T11:00:00+08:00'
      u.session_version += 1
    } else if (s.includes('role = $2')) {
      u.role = params[1] as string
    } else if (s.includes('last_login_at = now()')) {
      u.last_login_at = '2026-12-21T11:00:00+08:00'
      u.failed_login_attempts = 0
      u.locked_until = null
    }
    return { rows: [rowOf(u)], rowCount: 1 }
  }
  if (s.includes('FROM erp.users ORDER BY')) {
    return { rows: [...state.users.values()].map(rowOf), rowCount: state.users.size }
  }
  throw new Error(`未 mock 的 SQL: ${s.slice(0, 120)}`)
}

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (state.token ? { name, value: state.token } : undefined),
    set: state.cookieSet,
  }),
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`)
  },
}))
vi.mock('@/lib/db', () => ({
  query: fakeQuery,
  withTransaction: async (cb: (client: { query: typeof fakeQuery }) => Promise<unknown>) =>
    cb({ query: fakeQuery }),
}))

import { getCurrentUser, loginAction } from '@/server/auth'
import { listEntityAudit } from '@/server/entity-audit'
import {
  changeOwnPassword,
  createUserAccount,
  listUserAccounts,
  setUserActive,
  setUserRole,
} from '@/server/users'
import { generateTempPassword, guardAdminRemoval, validateNewAccount } from '@/lib/user-account'

process.env.SESSION_SECRET = 'test-session-secret-at-least-32-chars-long!!'

async function tokenFor(id: string, sv = 0) {
  const u = state.users.get(id)!
  return new SignJWT({ username: u.username, role: u.role, sv })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(id)
    .setIssuedAt()
    .setExpirationTime('30d')
    .sign(new TextEncoder().encode(process.env.SESSION_SECRET))
}

beforeEach(async () => {
  state.users.clear()
  state.auditInserts.length = 0
  state.auditQueries.length = 0
  state.cookieSet.mockClear()
  const hash = await bcrypt.hash('admin-password-1', 4)
  const staffHash = await bcrypt.hash('staff-password-1', 4)
  state.users.set(ADMIN_ID, {
    id: ADMIN_ID, username: 'admin1', role: 'admin', active: true,
    password_hash: hash, session_version: 0,
    created_at: '2026-12-01T10:00:00+08:00', last_login_at: null,
    disabled_at: null, password_changed_at: null, locked_until: null,
    failed_login_attempts: 0,
  })
  state.users.set(STAFF_ID, {
    id: STAFF_ID, username: 'staff1', role: 'staff', active: true,
    password_hash: staffHash, session_version: 0,
    created_at: '2026-12-02T10:00:00+08:00', last_login_at: null,
    disabled_at: null, password_changed_at: null, locked_until: null,
    failed_login_attempts: 0,
  })
  state.token = await tokenFor(ADMIN_ID)
})

describe('账号管理纯逻辑', () => {
  it('校验：短密码/空用户名/非法角色拒绝，临时密码够长', () => {
    expect(validateNewAccount({ username: 'a', password: 'short', role: 'staff' }).ok).toBe(false)
    expect(validateNewAccount({ username: ' ', password: 'long-enough-1', role: 'staff' }).ok).toBe(false)
    expect(validateNewAccount({ username: 'a', password: 'long-enough-1', role: 'root' }).ok).toBe(false)
    expect(generateTempPassword().length).toBeGreaterThanOrEqual(10)
  })
  it('保护：不能动自己/最后一个管理员', () => {
    expect(guardAdminRemoval({ actorId: 'x', targetId: 'x', targetRole: 'admin', targetActive: true, activeAdminCount: 2, kind: 'disable' })).toContain('自己')
    expect(guardAdminRemoval({ actorId: 'x', targetId: 'y', targetRole: 'admin', targetActive: true, activeAdminCount: 1, kind: 'demote' })).toContain('最后一个')
    expect(guardAdminRemoval({ actorId: 'x', targetId: 'y', targetRole: 'staff', targetActive: true, activeAdminCount: 1, kind: 'disable' })).toBeNull()
  })
})

describe('账号管理服务端', () => {
  it('建账号成功并写审计；重复名拒绝', async () => {
    const res = await createUserAccount({ username: 'newstaff', password: 'temp-password-1', role: 'staff' })
    expect(res.ok).toBe(true)
    expect(state.auditInserts.length).toBe(1)
    expect(state.auditInserts[0][0]).toBe('user')
    const dup = await createUserAccount({ username: 'NEWSTAFF', password: 'temp-password-2', role: 'admin' })
    expect(dup).toEqual({ ok: false, error: '该用户名已存在' })
    // 新账号可登录
    const login = await loginAction('newstaff', 'temp-password-1')
    expect(login.ok).toBe(true)
  })

  it('停用后登录拒绝、旧会话失效；启用恢复', async () => {
    const staffToken = await tokenFor(STAFF_ID)
    const res = await setUserActive(STAFF_ID, false)
    expect(res.ok).toBe(true)
    const login = await loginAction('staff1', 'staff-password-1')
    expect(login.ok).toBe(false)
    state.token = staffToken
    expect(await getCurrentUser()).toBeNull()
    state.token = await tokenFor(ADMIN_ID)
    expect((await setUserActive(STAFF_ID, true)).ok).toBe(true)
    expect((await loginAction('staff1', 'staff-password-1')).ok).toBe(true)
  })

  it('不能停用/降级自己；最后一个管理员保护', async () => {
    expect((await setUserActive(ADMIN_ID, false)).ok).toBe(false)
    expect((await setUserRole(ADMIN_ID, 'staff')).ok).toBe(false)
    // 造第二个管理员后可降级，降到只剩一个后保护生效（由 guard 单测覆盖计数）
    await createUserAccount({ username: 'admin2', password: 'temp-password-1', role: 'admin' })
    const admin2 = [...state.users.values()].find((u) => u.username === 'admin2')!
    expect((await setUserRole(admin2.id, 'staff')).ok).toBe(true)
  })

  it('自己改密：旧密码错拒绝；成功后旧 token 失效、新 cookie 重发', async () => {
    state.token = await tokenFor(STAFF_ID)
    const bad = await changeOwnPassword({ oldPassword: 'wrong-password', newPassword: 'new-password-22' })
    expect(bad.ok).toBe(false)
    const ok = await changeOwnPassword({ oldPassword: 'staff-password-1', newPassword: 'new-password-22' })
    expect(ok.ok).toBe(true)
    expect(state.cookieSet).toHaveBeenCalled()
    // 旧 token（sv=0）已失效
    expect(await getCurrentUser()).toBeNull()
    expect((await loginAction('staff1', 'new-password-22')).ok).toBe(true)
  })

  it('非管理员：列表为 null、建号/停用服务端拒绝、日志抛权限错', async () => {
    state.token = await tokenFor(STAFF_ID)
    expect(await listUserAccounts()).toBeNull()
    expect((await createUserAccount({ username: 'x1', password: 'temp-password-1', role: 'staff' })).ok).toBe(false)
    expect((await setUserActive(ADMIN_ID, false)).ok).toBe(false)
    await expect(listEntityAudit({})).rejects.toThrow('仅管理员')
  })

  it('操作日志筛选分页：actor/action/时间/关键词进 SQL 参数', async () => {
    const data = await listEntityAudit({
      actorId: ADMIN_ID,
      action: 'archive',
      entityType: 'user',
      keyword: 'staff1',
      from: '2026-12-01T00:00:00+08:00',
      to: '2026-12-22T00:00:00+08:00',
      limit: 50,
      offset: 50,
    })
    expect(data.total).toBe(1)
    expect(data.items[0].entityType).toBe('user')
    const listSql = state.auditQueries[state.auditQueries.length - 1]
    expect(listSql.sql).toContain('a.actor_id =')
    expect(listSql.sql).toContain('a.action =')
    expect(listSql.sql).toContain('a.created_at >=')
    expect(listSql.params).toContain(50)
  })
})
