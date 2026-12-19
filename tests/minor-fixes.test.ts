import { SignJWT } from 'jose'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 轻微问题修复回归测试：
 * - 日期字段严格校验（YYYY-MM-DD 且真实日期，空值转 null）
 * - ILIKE 通配符转义
 * - 演示 seed 开关（生产默认跳过）
 * - 订单/发货/子合同插入写 created_by
 * 只 mock 数据库与 cookie，业务判断走真实代码。
 */

const state = vi.hoisted(() => ({
  token: undefined as string | undefined,
  query: vi.fn(),
  txQuery: vi.fn(),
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
vi.mock('@/lib/db', () => ({
  query: state.query,
  withTransaction: async (cb: (client: { query: typeof state.txQuery }) => Promise<unknown>) =>
    cb({ query: state.txQuery }),
}))

import { isValidDateString, optionalDateString } from '@/lib/date-input'
import { containsLikePattern, escapeLikePattern } from '@/lib/like-pattern'
import { isDemoSeedAllowed, isDemoSeedFile } from '@/lib/seed-policy'
import { createOrder } from '@/server/orders'
import { createShipment } from '@/server/shipments'
import { createSubContract } from '@/server/subcontracts'

process.env.SESSION_SECRET = 'test-session-secret-at-least-32-chars-long!!'

const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ORDER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const SUPPLIER_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const CUSTOMER_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
const COMPONENT_ID = '11111111-2222-4333-8444-555555555555'

async function loginAsStaff() {
  state.token = await new SignJWT({ username: 'staff-user', role: 'staff' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(USER_ID)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(process.env.SESSION_SECRET))
}

beforeEach(() => {
  state.token = undefined
  state.query.mockReset()
  state.txQuery.mockReset()
  state.query.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM erp.users')) {
      return { rows: [{ id: USER_ID, username: 'staff-user', role: 'staff' }] }
    }
    return { rows: [] }
  })
})

describe('日期字段校验', () => {
  it.each(['2026-12-15', '2024-02-29', '2000-01-01', '1999-12-31'])(
    '合法日期 %s 通过',
    (v) => {
      expect(isValidDateString(v)).toBe(true)
      expect(optionalDateString.parse(v)).toBe(v)
    },
  )

  it.each([
    '2026-02-29', // 非闰年 2 月 29 日不存在
    '2026-02-30',
    '2026-13-01',
    '2026-00-10',
    '2026-12-32',
    '2026/12/15',
    '15-12-2026',
    '2026-12-15T00:00:00Z',
    'tomorrow',
    '2026-1-5',
  ])('非法日期 %s 被拒绝', (v) => {
    expect(isValidDateString(v)).toBe(false)
    expect(optionalDateString.safeParse(v).success).toBe(false)
  })

  it('空值语义不变：空字符串转 null，null/undefined 保持', () => {
    expect(optionalDateString.parse('')).toBeNull()
    expect(optionalDateString.parse('  ')).toBeNull()
    expect(optionalDateString.parse(null)).toBeNull()
    expect(optionalDateString.parse(undefined)).toBeUndefined()
  })

  it('建订单传非法 expectedShipDate 在入口被拒且不写库', async () => {
    await loginAsStaff()
    const res = await createOrder({
      customerId: CUSTOMER_ID,
      title: '测试订单',
      expectedShipDate: '2026-02-30',
      components: [{ type: 'custom', values: { kindLabel: '卡牌', quantity: 100 } }],
    })
    expect(res.ok).toBe(false)
    expect(state.txQuery).not.toHaveBeenCalled()
  })
})

describe('ILIKE 通配符转义', () => {
  it('转义 %、_、\\，普通字符不动', () => {
    expect(escapeLikePattern('50%_off\\')).toBe('50\\%\\_off\\\\')
    expect(escapeLikePattern('纸箱 A-1')).toBe('纸箱 A-1')
    expect(containsLikePattern('a%b')).toBe('%a\\%b%')
  })
})

describe('演示 seed 开关', () => {
  it('未设置时一律不写演示数据（与 NODE_ENV 无关，安全默认）', () => {
    expect(isDemoSeedAllowed(undefined, 'development')).toBe(false)
    expect(isDemoSeedAllowed(undefined, undefined)).toBe(false)
    expect(isDemoSeedAllowed(undefined, 'production')).toBe(false)
    expect(isDemoSeedAllowed('', 'production')).toBe(false)
  })

  it('SEED_DEMO=1/true 显式允许（含生产），0/false 显式禁止', () => {
    expect(isDemoSeedAllowed('1', 'production')).toBe(true)
    expect(isDemoSeedAllowed(' TRUE ', 'production')).toBe(true)
    expect(isDemoSeedAllowed('0', 'development')).toBe(false)
    expect(isDemoSeedAllowed('false', 'development')).toBe(false)
  })

  it('乱写值不算显式开关，一律不写', () => {
    expect(isDemoSeedAllowed('yes', 'production')).toBe(false)
    expect(isDemoSeedAllowed('yes', 'development')).toBe(false)
  })

  it('只有 demo 文件受开关影响，字典与管理员种子不受影响', () => {
    expect(isDemoSeedFile('0001_demo.sql')).toBe(true)
    expect(isDemoSeedFile('0000_dictionary.sql')).toBe(false)
    expect(isDemoSeedFile('0002_admin_user.sql')).toBe(false)
  })

  it('生产跳过演示时字典 seed 仍保留，且排序在演示之前', () => {
    const files = ['0000_dictionary.sql', '0001_demo.sql', '0002_admin_user.sql']
    const demoAllowed = isDemoSeedAllowed(undefined, 'production')
    const kept = files.filter((f) => demoAllowed || !isDemoSeedFile(f))
    expect(kept).toEqual(['0000_dictionary.sql', '0002_admin_user.sql'])
    expect([...files].sort()).toEqual(files)
  })
})

describe('created_by 追溯', () => {
  function insertCall(table: string) {
    const call = state.txQuery.mock.calls.find((c) =>
      String(c[0]).includes(`INSERT INTO erp.${table}`),
    )
    expect(call, `应有 INSERT INTO erp.${table}`).toBeTruthy()
    return call as [string, unknown[]]
  }

  it('建订单写入 created_by = 当前用户', async () => {
    await loginAsStaff()
    state.txQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('INSERT INTO erp.orders')) {
        return { rows: [{ id: ORDER_ID, code: 'ORD-2026-0001' }] }
      }
      return { rows: [] }
    })
    const res = await createOrder({
      customerId: CUSTOMER_ID,
      title: '测试订单',
      expectedShipDate: '2027-01-15',
      components: [{ type: 'custom', values: { kindLabel: '卡牌', quantity: 100 } }],
    })
    expect(res.ok).toBe(true)
    const [sql, params] = insertCall('orders')
    expect(sql).toContain('created_by')
    expect(params).toContain(USER_ID)
    expect(params).toContain('2027-01-15')
  })

  it('新建子合同写入 created_by = 当前用户', async () => {
    await loginAsStaff()
    state.txQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('v_component_allocation')) {
        return { rows: [{ component_id: COMPONENT_ID, component_type: 'custom', alias: '配件', bom_quantity: 100, allocated_quantity: 0, unallocated_quantity: 100 }] }
      }
      if (sql.includes('FROM erp.orders')) return { rows: [{ status: 'confirmed' }] }
      if (sql.includes('INSERT INTO erp.sub_contracts')) {
        return { rows: [{ id: 'sub-1', code: 'SUB-1' }] }
      }
      return { rows: [] }
    })
    const res = await createSubContract({
      orderId: ORDER_ID,
      supplierId: SUPPLIER_ID,
      expectedDelivery: '',
      items: [{ componentId: COMPONENT_ID, allocatedQuantity: 10 }],
    })
    expect(res.ok).toBe(true)
    const [sql, params] = insertCall('sub_contracts')
    expect(sql).toContain('created_by')
    expect(params).toContain(USER_ID)
    // 空字符串日期转 null 入库，不把 '' 传给 date 列
    expect(params).toContain(null)
    expect(params).not.toContain('')
  })

  it('新建发货写入 created_by = 当前用户', async () => {
    await loginAsStaff()
    state.txQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM erp.orders')) {
        return { rows: [{ status: 'stocked_awaiting_shipment' }] }
      }
      if (sql.includes('INSERT INTO erp.shipments')) {
        return { rows: [{ id: 'ship-1', code: 'SHP-1', batch_no: 1 }] }
      }
      return { rows: [] }
    })
    const res = await createShipment({
      orderId: ORDER_ID,
      shipDate: '2026-12-20',
      estimatedArrival: '2027-01-05',
      shipAddress: {},
      items: [{ componentId: COMPONENT_ID, quantity: 10 }],
    })
    expect(res.ok).toBe(true)
    const [sql, params] = insertCall('shipments')
    expect(sql).toContain('created_by')
    expect(params).toContain(USER_ID)
  })

  it('发货传非法 shipDate 在入口被拒且不写库', async () => {
    await loginAsStaff()
    const res = await createShipment({
      orderId: ORDER_ID,
      shipDate: '20/12/2026',
      shipAddress: {},
      items: [{ componentId: COMPONENT_ID, quantity: 10 }],
    })
    expect(res.ok).toBe(false)
    expect(state.txQuery).not.toHaveBeenCalled()
  })
})
