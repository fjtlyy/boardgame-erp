import bcrypt from 'bcryptjs'
import { SignJWT } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 中等问题修复回归测试：
 * - 登录失败锁定 / 用户不存在时 dummy bcrypt / 会话查库（角色以 DB 为准）
 * - SESSION_SECRET 长度校验
 * - 读型 Server Action 与 API 路由自身校验登录（纵深防御）
 * - BOM 配件 id 重复拒绝 / 子合同修改锁订单行并校验订单状态
 * - 发票供应商与发货批次关联校验
 * 只 mock 数据库与 cookie，权限/业务判断走真实代码。
 */

const state = vi.hoisted(() => ({
  token: undefined as string | undefined,
  dbRole: 'staff' as string,
  dbUsername: 'staff-user' as string,
  query: vi.fn(),
  txQuery: vi.fn(),
  cookieSet: vi.fn(),
}))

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
  query: state.query,
  withTransaction: async (cb: (client: { query: typeof state.txQuery }) => Promise<unknown>) =>
    cb({ query: state.txQuery }),
}))

import { GET as dictionaryGet } from '@/app/api/dictionary/route'
import { GET as productTemplatesGet } from '@/app/api/product-templates/route'
import { GET as webInvoiceGet } from '@/app/api/shipments/[id]/web-invoice/route'
import { getSessionSecret } from '@/lib/session-secret'
import { getAdminUser, getCurrentUser, loginAction, requireUser } from '@/server/auth'
import { listCustomers } from '@/server/customers'
import { getDashboardData } from '@/server/dashboard'
import { getInvoiceById, upsertInvoice } from '@/server/invoices'
import { createOrder, listOrders } from '@/server/orders'
import { updateSubContractDraft } from '@/server/subcontracts'

process.env.SESSION_SECRET = 'test-session-secret-at-least-32-chars!!'

const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ORDER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const SUB_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const SUPPLIER_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const SHIPMENT_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const CUSTOMER_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
const COMPONENT_ID = '11111111-2222-4333-8444-555555555555'

const PASSWORD_HASH = bcrypt.hashSync('correct-password', 10)

async function loginAs(tokenRole: 'admin' | 'staff', dbRole: 'admin' | 'staff' = tokenRole) {
  state.dbRole = dbRole
  state.dbUsername = `${dbRole}-user`
  state.token = await new SignJWT({ username: `${tokenRole}-user`, role: tokenRole })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(USER_ID)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(process.env.SESSION_SECRET))
}

function userRow(extra: Record<string, unknown> = {}) {
  return {
    id: USER_ID,
    username: 'alice',
    role: 'staff',
    password_hash: PASSWORD_HASH,
    locked_until: null,
    active: true,
    ...extra,
  }
}

beforeEach(() => {
  state.token = undefined
  state.dbRole = 'staff'
  state.dbUsername = 'staff-user'
  state.query.mockReset()
  state.txQuery.mockReset()
  state.cookieSet.mockReset()
  state.query.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM erp.users')) {
      return { rows: [{ id: USER_ID, username: state.dbUsername, role: state.dbRole }] }
    }
    return { rows: [] }
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('loginAction 失败锁定', () => {
  it('用户不存在返回 INVALID_CREDENTIALS 且不写库（走 dummy bcrypt）', async () => {
    state.query.mockResolvedValue({ rows: [] })
    const res = await loginAction('nobody', 'whatever-password')
    expect(res).toEqual({ ok: false, error: 'INVALID_CREDENTIALS' })
    expect(state.query).toHaveBeenCalledTimes(1)
    expect(String(state.query.mock.calls[0][0])).toContain('SELECT')
  })

  it('密码错误递增失败计数，未达上限返回 INVALID_CREDENTIALS', async () => {
    state.query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT id, username, role, password_hash')) return { rows: [userRow()] }
      if (sql.includes('UPDATE erp.users')) {
        return { rows: [{ failed_login_attempts: 1, locked_until: null }] }
      }
      return { rows: [] }
    })
    const res = await loginAction('alice', 'wrong-password')
    expect(res).toEqual({ ok: false, error: 'INVALID_CREDENTIALS' })
    const updateSql = state.query.mock.calls.map((c) => String(c[0])).join('\n')
    expect(updateSql).toContain('failed_login_attempts')
  })

  it('失败达到上限写入锁定并返回 ACCOUNT_LOCKED', async () => {
    state.query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT id, username, role, password_hash')) return { rows: [userRow()] }
      if (sql.includes('UPDATE erp.users')) {
        return {
          rows: [
            {
              failed_login_attempts: 5,
              locked_until: new Date(Date.now() + 15 * 60_000).toISOString(),
            },
          ],
        }
      }
      return { rows: [] }
    })
    const res = await loginAction('alice', 'wrong-password')
    expect(res).toEqual({ ok: false, error: 'ACCOUNT_LOCKED' })
  })

  it('锁定期间即使密码正确也拒绝，且不更新计数', async () => {
    state.query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT id, username, role, password_hash')) {
        return {
          rows: [userRow({ locked_until: new Date(Date.now() + 10 * 60_000).toISOString() })],
        }
      }
      return { rows: [] }
    })
    const res = await loginAction('alice', 'correct-password')
    expect(res).toEqual({ ok: false, error: 'ACCOUNT_LOCKED' })
    expect(state.query).toHaveBeenCalledTimes(1)
    expect(state.cookieSet).not.toHaveBeenCalled()
  })

  it('登录成功清零失败计数并设置会话 cookie', async () => {
    const sqls: string[] = []
    state.query.mockImplementation(async (sql: string) => {
      sqls.push(sql)
      if (sql.includes('SELECT id, username, role, password_hash')) return { rows: [userRow()] }
      return { rows: [] }
    })
    const res = await loginAction('alice', 'correct-password')
    expect(res).toEqual({ ok: true })
    expect(sqls.join('\n')).toContain('failed_login_attempts = 0')
    expect(state.cookieSet).toHaveBeenCalled()
  })
})

describe('会话查库（角色以数据库为准）', () => {
  it('token 里是 staff、库里已提为 admin → 按 admin 生效', async () => {
    await loginAs('staff', 'admin')
    const user = await getCurrentUser()
    expect(user?.role).toBe('admin')
    expect((await getAdminUser())?.role).toBe('admin')
  })

  it('token 里是 admin、库里已降为 staff → 管理员权限立即失效', async () => {
    await loginAs('admin', 'staff')
    expect((await getCurrentUser())?.role).toBe('staff')
    expect(await getAdminUser()).toBeNull()
  })

  it('用户已被删除 → 会话无效，requireUser 跳登录', async () => {
    await loginAs('admin')
    state.query.mockResolvedValue({ rows: [] })
    expect(await getCurrentUser()).toBeNull()
    await expect(requireUser()).rejects.toThrow('REDIRECT:/login')
  })
})

describe('SESSION_SECRET 长度校验', () => {
  it('未设置时抛错并给出修复指引', () => {
    vi.stubEnv('SESSION_SECRET', '')
    expect(() => getSessionSecret()).toThrow(/未设置/)
    expect(() => getSessionSecret('')).toThrow(/未设置/)
  })

  it('少于 32 字符抛错，32 字符通过', () => {
    expect(() => getSessionSecret('short-secret')).toThrow(/太短/)
    expect(getSessionSecret('x'.repeat(32))).toBe('x'.repeat(32))
  })

  it('密钥太短时 getCurrentUser 显式抛错而不是当作未登录', async () => {
    await loginAs('staff')
    vi.stubEnv('SESSION_SECRET', 'too-short')
    await expect(getCurrentUser()).rejects.toThrow(/太短/)
  })
})

describe('读入口纵深防御（未登录被拒）', () => {
  it('读型 Server Action 未登录跳 /login 且不查业务数据', async () => {
    await expect(listOrders()).rejects.toThrow('REDIRECT:/login')
    await expect(getDashboardData()).rejects.toThrow('REDIRECT:/login')
    await expect(listCustomers()).rejects.toThrow('REDIRECT:/login')
    await expect(getInvoiceById(SHIPMENT_ID)).rejects.toThrow('REDIRECT:/login')
    expect(state.query).not.toHaveBeenCalled()
  })

  it('API 路由未登录返回 401 JSON', async () => {
    const dict = await dictionaryGet(
      new Request('http://localhost/api/dictionary?group=card.paperType') as never,
    )
    expect(dict.status).toBe(401)
    const tpl = await productTemplatesGet(
      new Request('http://localhost/api/product-templates') as never,
    )
    expect(tpl.status).toBe(401)
    const inv = await webInvoiceGet(
      new Request(
        `http://localhost/api/shipments/${SHIPMENT_ID}/web-invoice?supplierId=${SUPPLIER_ID}`,
      ) as never,
      { params: Promise.resolve({ id: SHIPMENT_ID }) },
    )
    expect(inv.status).toBe(401)
    expect(state.query).not.toHaveBeenCalled()
  })
})

describe('BOM 配件 id 重复', () => {
  it('建订单时组件 id 重复被拒绝且不写库', async () => {
    await loginAs('staff')
    const component = {
      id: COMPONENT_ID,
      type: 'custom',
      values: { kindLabel: '卡牌', quantity: 100 },
    }
    const res = await createOrder({
      customerId: CUSTOMER_ID,
      title: '测试订单',
      components: [component, { ...component }],
    })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.errors.some((e) => e.message.includes('配件 id 重复'))).toBe(true)
    }
    expect(state.txQuery).not.toHaveBeenCalled()
  })
})

describe('子合同修改并发与订单状态', () => {
  const input = {
    subContractId: SUB_ID,
    orderId: ORDER_ID,
    supplierId: SUPPLIER_ID,
    items: [{ componentId: COMPONENT_ID, allocatedQuantity: 10 }],
  }

  it('先锁订单行再锁子合同行，订单状态不允许时拒绝', async () => {
    await loginAs('staff')
    const sqls: string[] = []
    state.txQuery.mockImplementation(async (sql: string) => {
      sqls.push(sql)
      if (sql.includes('SELECT order_id FROM erp.sub_contracts')) {
        return { rows: [{ order_id: ORDER_ID }] }
      }
      if (sql.includes('FROM erp.orders')) {
        return { rows: [{ status: 'stocked_awaiting_shipment' }] }
      }
      return { rows: [] }
    })
    const res = await updateSubContractDraft(input)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.errors[0].message).toContain('当前订单状态不允许修改拆单')
    expect(sqls[1]).toContain('FROM erp.orders')
    expect(sqls[1]).toContain('FOR UPDATE')
    expect(sqls.some((s) => s.includes('DELETE FROM erp.sub_contract_items'))).toBe(false)
  })

  it('订单状态允许时按 订单行→子合同行 顺序加锁并保存', async () => {
    await loginAs('staff')
    const sqls: string[] = []
    state.txQuery.mockImplementation(async (sql: string) => {
      sqls.push(sql)
      if (sql.includes('SELECT order_id FROM erp.sub_contracts')) {
        return { rows: [{ order_id: ORDER_ID }] }
      }
      if (sql.includes('v_component_allocation')) {
        return { rows: [{ component_id: COMPONENT_ID, component_type: 'custom', alias: '配件', bom_quantity: 100, allocated_quantity: 0, unallocated_quantity: 100 }] }
      }
      if (sql.includes('FROM erp.orders')) return { rows: [{ status: 'confirmed' }] }
      if (sql.includes('FROM erp.sub_contracts WHERE id = $1 FOR UPDATE')) {
        return { rows: [{ order_id: ORDER_ID, status: 'draft', supplier_id: SUPPLIER_ID, currency: 'USD', amount: null }] }
      }
      // 第 5 批：已有核销复核查询，mock 无核销
      if (sql.includes('FROM erp.payment_allocations')) {
        return { rows: [{ cents: '0' }] }
      }
      return { rows: [] }
    })
    const res = await updateSubContractDraft(input)
    expect(res).toEqual({ ok: true })
    const orderLockIdx = sqls.findIndex((s) => s.includes('FROM erp.orders') && s.includes('FOR UPDATE'))
    const subLockIdx = sqls.findIndex((s) =>
      s.includes('FROM erp.sub_contracts WHERE id = $1 FOR UPDATE'),
    )
    expect(orderLockIdx).toBeGreaterThanOrEqual(0)
    expect(subLockIdx).toBeGreaterThan(orderLockIdx)
  })
})

describe('发票供应商关联校验', () => {
  it('供应商与发货批次无关联时拒绝开票且不写发票', async () => {
    await loginAs('admin')
    const txSqls: string[] = []
    state.txQuery.mockImplementation(async (sql: string) => {
      txSqls.push(sql)
      if (sql.includes('EXISTS')) return { rows: [{ ok: false }] }
      return { rows: [] }
    })
    const res = await upsertInvoice({
      shipmentId: SHIPMENT_ID,
      supplierId: SUPPLIER_ID,
      lines: [{ itemName: '纸箱', quantity: 1, unitPrice: 10 }],
    })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.errors[0].message).toContain('无关联')
    expect(txSqls.some((s) => s.includes('INSERT INTO erp.invoices'))).toBe(false)
  })
})
