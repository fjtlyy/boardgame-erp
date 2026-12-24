import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  user: { id: 'u1', username: 'staff-user', role: 'staff' as 'admin' | 'staff' } as {
    id: string
    username: string
    role: 'admin' | 'staff'
  } | null,
  query: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/db', () => ({ query: state.query }))
vi.mock('@/server/auth', () => ({
  requireUser: async () => {
    if (!state.user) throw new Error('UNAUTHORIZED')
    return state.user
  },
}))

import {
  extractQueryKeyword,
  parseOrderQueryFilter,
  parseRelativeDateRange,
} from '@/lib/dashboard-assistant'
import { summarizeOrderLines } from '@/lib/order-projection'
import { listOrderLineStats } from '@/server/order-projection'

const TODAY = '2026-12-18'

describe('任意指定日期区间解析与客户统计问法', () => {
  it('解析显式起止日期、年月范围、单月、季度与半年', () => {
    expect(parseRelativeDateRange('统计 2026-03-01 到 2026-06-30 客户甲下单数量', TODAY)).toEqual({
      from: '2026-03-01',
      to: '2026-06-30',
      label: '2026-03-01 至 2026-06-30',
    })
    expect(parseRelativeDateRange('2026年1月到3月订单', TODAY)).toEqual({
      from: '2026-01-01',
      to: '2026-03-31',
      label: '2026年1月-3月',
    })
    expect(parseRelativeDateRange('1月到3月客户下单', TODAY)).toEqual({
      from: '2026-01-01',
      to: '2026-03-31',
      label: '2026年1月-3月',
    })
    expect(parseRelativeDateRange('2025年上半年', TODAY)).toEqual({
      from: '2025-01-01',
      to: '2025-06-30',
      label: '2025年上半年',
    })
    expect(parseRelativeDateRange('Q2 订单', TODAY)).toEqual({
      from: '2026-04-01',
      to: '2026-06-30',
      label: '2026年Q2',
    })
    expect(parseRelativeDateRange('5月份的订单', TODAY)).toEqual({
      from: '2026-05-01',
      to: '2026-05-31',
      label: '2026年5月',
    })
  })

  it('extractQueryKeyword 剥离日期与统计停用词并保留客户名', () => {
    const q = '统计 2026-03-01 到 2026-06-30 星辰桌游 下单数量'
    expect(extractQueryKeyword(q)).toBe('星辰桌游')
    const parsed = parseOrderQueryFilter(q, TODAY)
    expect(parsed.createdFrom).toBe('2026-03-01')
    expect(parsed.createdTo).toBe('2026-06-30')
    expect(parsed.keyword).toBe('星辰桌游')
    expect(parsed.countOnly).toBe(true)
  })
})

describe('summarizeOrderLines 分币种金额统计', () => {
  it('按币种分别累加并标记 hasMixedCurrency', () => {
    const rows = summarizeOrderLines([
      {
        productId: 'p1',
        productName: 'GameX',
        customerId: 'c1',
        orderId: 'o1',
        sets: 1000,
        lineAmount: 5000,
        currency: 'USD',
      },
      {
        productId: 'p1',
        productName: 'GameX',
        customerId: 'c1',
        orderId: 'o2',
        sets: 500,
        lineAmount: 20000,
        currency: 'CNY',
      },
    ])
    expect(rows[0].orderCount).toBe(2)
    expect(rows[0].totalSets).toBe(1500)
    expect(rows[0].amountByCurrency).toEqual({ USD: 5000, CNY: 20000 })
    expect(rows[0].hasMixedCurrency).toBe(true)
  })
})

describe('listOrderLineStats 权限、取消单排除与日期区间过滤', () => {
  beforeEach(() => {
    state.user = { id: 'u1', username: 'staff-user', role: 'staff' }
    state.query.mockReset()
  })

  it('未登录调用直接拒绝', async () => {
    state.user = null
    await expect(listOrderLineStats()).rejects.toThrow('UNAUTHORIZED')
    expect(state.query).not.toHaveBeenCalled()
  })

  it('非管理员金额字段严格脱敏，SQL 默认排除 cancelled 并带日期条件', async () => {
    let statsSql = ''
    let statsParams: unknown[] = []
    state.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('information_schema.columns')) return { rows: [{ ok: true }] }
      if (sql.includes("to_regclass('erp.order_lines')")) return { rows: [{ ok: true }] }
      statsSql = sql
      statsParams = params ?? []
      return {
        rows: [
          {
            product_id: 'p1',
            product_name: '测试桌游',
            customer_id: 'c1',
            customer_name: '客户甲',
            order_id: 'o1',
            sets: 1200,
            line_amount: '9800',
            currency: 'USD',
          },
        ],
      }
    })

    const staffRes = await listOrderLineStats({ dateFrom: '2026-01-01', dateTo: '2026-06-30' })
    expect(statsSql).toContain("o.status::text NOT IN ('cancelled', 'merged')")
    expect(statsParams).toContain('2026-01-01')
    expect(statsParams).toContain('2026-06-30')
    expect(staffRes.rows[0].totalSets).toBe(1200)
    expect(staffRes.rows[0].lineAmountTotal).toBe(0)
    expect(staffRes.rows[0].amountByCurrency).toEqual({})

    state.user = { id: 'u2', username: 'admin', role: 'admin' }
    const adminRes = await listOrderLineStats({ dateFrom: '2026-01-01', dateTo: '2026-06-30' })
    expect(adminRes.rows[0].lineAmountTotal).toBe(9800)
    expect(adminRes.rows[0].amountByCurrency).toEqual({ USD: 9800 })
  })
})

describe('迁移 0054 结构检查', () => {
  it('包含 order_date、复合外键 fk_oc_line_order 与散件商品名修复', () => {
    const sql = readFileSync(
      join(process.cwd(), 'db/migrations/0054_order_date_and_projection_fixes.sql'),
      'utf8',
    )
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS order_date date')
    expect(sql).toContain('uq_order_lines_id_order')
    expect(sql).toContain('fk_oc_line_order')
    expect(sql).toContain('FILTER (WHERE pname IS NOT NULL)')
  })
})
