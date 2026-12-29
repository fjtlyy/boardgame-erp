import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { progressAlertWhereSql } from '@/lib/order-progress-alert-sql'
import { MISSING_ARTWORK_ORDER_STATUSES } from '@/lib/print-exemption'
import type { ProgressAlert } from '@/lib/progress-dashboard'

/**
 * 进度异常筛选参数对齐回归（2026-12-29 事故：五种条件预拼对象，
 * 缺印刷稿条目白占一个参数，点已逾期/3 天内交期/卡住超 7 天/未收款
 * 四张卡进订单列表时 PostgreSQL 08P01 参数个数不匹配整页报错，
 * digest 2841807156；单测没执行真实 SQL 没发现）。
 *
 * 这里锁定：只有所选异常占参数、占位符与 params 一一对齐、前后
 * 筛选参数不错位。改谓词时还必须在隔离数据库（PGlite 全迁移链 +
 * 合成数据）把五种异常逐个真实执行并断言结果。
 */
const ALERTS: ProgressAlert[] = ['overdue', 'due3', 'stuck7', 'missing_artwork', 'unpaid']

function placeholders(sql: string): number[] {
  return [...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]))
}

describe('progress alert where SQL 参数对齐', () => {
  it('只有缺印刷稿占一个参数，其余四种零参数', () => {
    for (const alert of ALERTS) {
      const params: unknown[] = []
      const sql = progressAlertWhereSql(alert, (v) => {
        params.push(v)
        return `$${params.length}`
      })
      if (alert === 'missing_artwork') {
        expect(params).toEqual([[...MISSING_ARTWORK_ORDER_STATUSES]])
        expect(placeholders(sql)).toEqual([1])
      } else {
        expect(params).toEqual([])
        expect(placeholders(sql)).toEqual([])
      }
    }
  })

  it('与前后筛选组合时占位符不错位（搜索在前、分页在后）', () => {
    for (const alert of ALERTS) {
      const params: unknown[] = ['%关键词%', 'confirmed']
      const P = (v: unknown) => {
        params.push(v)
        return `$${params.length}`
      }
      const sql = `o.code ILIKE $1 AND o.status::text = $2 AND (${progressAlertWhereSql(alert, P)}) LIMIT ${P(50)} OFFSET ${P(0)}`
      const used = placeholders(sql)
      // 占位符集合恰好是 1..params.length，无多传、无漏传、无错位
      expect([...new Set(used)].sort((a, b) => a - b)).toEqual(
        Array.from({ length: params.length }, (_, i) => i + 1),
      )
      expect(params[params.length - 2]).toBe(50)
      expect(params[params.length - 1]).toBe(0)
    }
  })

  it('语义不变：终态排除与缺稿状态白名单保持', () => {
    const noopP = () => '$1'
    for (const alert of ['overdue', 'due3', 'stuck7'] as const) {
      expect(progressAlertWhereSql(alert, noopP)).toContain(
        `o.status::text NOT IN ('closed','cancelled','merged','paid_awaiting_tax_refund','tax_refund_in_progress','order_archived')`,
      )
    }
    expect(MISSING_ARTWORK_ORDER_STATUSES).not.toContain('merged')
    expect(MISSING_ARTWORK_ORDER_STATUSES).not.toContain('cancelled')
    expect(progressAlertWhereSql('unpaid', noopP)).toContain(
      `'partially_completed_awaiting_payment','fully_shipped_awaiting_payment','partially_paid'`,
    )
  })

  it('orders.ts 不再预拼五种条件（同类模式全仓扫描）', () => {
    const orders = readFileSync(
      path.join(process.cwd(), 'src/server/orders.ts'),
      'utf8',
    )
    expect(orders).not.toMatch(/Record<ProgressAlert,\s*string>/)
    expect(orders).toContain('progressAlertWhereSql(filter.progressAlert, P)')
  })
})
