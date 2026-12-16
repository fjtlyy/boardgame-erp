import { SignJWT } from 'jose'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 生产看板提醒规则保存的权限与校验：
 * - 只有管理员能改（staff / 未登录直接拒绝且不写库）
 * - 非法天数不写库
 * - 设置表未迁移（42P01）时明确报错而不是抛 500
 * 只 mock 数据库与 cookie，权限/校验走真实代码。
 */

const state = vi.hoisted(() => ({
  token: undefined as string | undefined,
  dbRole: 'staff' as string,
  query: vi.fn(),
  revalidatePath: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (state.token ? { name, value: state.token } : undefined),
    set: () => {},
  }),
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`)
  },
}))
vi.mock('next/cache', () => ({
  revalidatePath: state.revalidatePath,
}))
vi.mock('@/lib/db', () => ({
  query: state.query,
  withTransaction: async () => {
    throw new Error('not used')
  },
}))

import { getDeliveryReminderSettings, updateDeliveryReminderSettings } from '@/server/dashboard'

process.env.SESSION_SECRET = 'test-session-secret-at-least-32-chars-long!!'

const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

async function loginAs(role: 'admin' | 'staff') {
  state.dbRole = role
  state.token = await new SignJWT({ username: `${role}-user`, role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(USER_ID)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(process.env.SESSION_SECRET))
}

function form(order = '10', subcontract = '5', stale = '21'): FormData {
  const fd = new FormData()
  fd.set('orderLeadDays', order)
  fd.set('subcontractLeadDays', subcontract)
  fd.set('partialStaleDays', stale)
  return fd
}

function settingsWrites(): unknown[][] {
  return state.query.mock.calls.filter(([sql]) =>
    String(sql).includes('INSERT INTO erp.delivery_reminder_settings'),
  )
}

beforeEach(() => {
  state.token = undefined
  state.dbRole = 'staff'
  state.query.mockReset()
  state.revalidatePath.mockReset()
  state.query.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM erp.users')) {
      return { rows: [{ id: USER_ID, username: `${state.dbRole}-user`, role: state.dbRole }] }
    }
    return { rows: [] }
  })
})

describe('updateDeliveryReminderSettings', () => {
  it('staff 不能改规则且不写库', async () => {
    await loginAs('staff')
    await expect(updateDeliveryReminderSettings(form())).rejects.toThrow(
      'REDIRECT:/?settingsError=forbidden',
    )
    expect(settingsWrites()).toHaveLength(0)
  })

  it('未登录不能改规则', async () => {
    await expect(updateDeliveryReminderSettings(form())).rejects.toThrow(
      'REDIRECT:/?settingsError=forbidden',
    )
    expect(settingsWrites()).toHaveLength(0)
  })

  it('管理员非法天数不写库', async () => {
    await loginAs('admin')
    await expect(updateDeliveryReminderSettings(form('999'))).rejects.toThrow(
      'REDIRECT:/?settingsError=invalid',
    )
    expect(settingsWrites()).toHaveLength(0)
  })

  it('管理员合法保存：upsert 单行并记录 updated_by', async () => {
    await loginAs('admin')
    await expect(updateDeliveryReminderSettings(form())).rejects.toThrow(
      'REDIRECT:/?settingsSaved=1',
    )
    const writes = settingsWrites()
    expect(writes).toHaveLength(1)
    expect(writes[0][1]).toEqual([10, 5, 21, USER_ID])
    expect(state.revalidatePath).toHaveBeenCalledWith('/')
  })

  it('设置表未迁移时明确报 not_migrated', async () => {
    await loginAs('admin')
    state.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM erp.users')) {
        return { rows: [{ id: USER_ID, username: 'admin-user', role: 'admin' }] }
      }
      const e = new Error('relation does not exist') as Error & { code: string }
      e.code = '42P01'
      throw e
    })
    await expect(updateDeliveryReminderSettings(form())).rejects.toThrow(
      'REDIRECT:/?settingsError=not_migrated',
    )
  })
})

describe('getDeliveryReminderSettings', () => {
  it('设置表未迁移时回退默认值（首页不崩）', async () => {
    await loginAs('staff')
    state.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM erp.users')) {
        return { rows: [{ id: USER_ID, username: 'staff-user', role: 'staff' }] }
      }
      const e = new Error('relation does not exist') as Error & { code: string }
      e.code = '42P01'
      throw e
    })
    await expect(getDeliveryReminderSettings()).resolves.toEqual({
      settings: { orderLeadDays: 7, subcontractLeadDays: 3, partialStaleDays: 14 },
      persisted: false,
    })
  })
})
