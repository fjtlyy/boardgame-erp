import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { DASHBOARD_AWAITING_WHERE } from '@/lib/dashboard-queries'
import { ORDER_MISSING_ARTWORK_SQL } from '@/lib/print-exemption'

/**
 * 缺印刷稿筛选 SQL 回归（2026-12-25 事故：首页「缺印刷稿」卡点击跳
 * /orders?progressAlert=missing_artwork 报错 column o.components does
 * not exist）。订单列表查 erp.v_order_summary o（视图无 components 列），
 * 而 ORDER_MISSING_ARTWORK_SQL 假设 o 是 erp.orders 直接用 o.components；
 * 首页计数 FROM erp.orders o 所以数字正确、点进去才炸。
 *
 * 别名契约：共用谓词对外层别名 o 只许依赖 o.id（视图与 orders 表都有），
 * 部件展开必须走 erp.orders oo 子查询。改谓词/筛选 SQL 时还必须在隔离
 * 数据库（PGlite 全迁移链 + 合成数据）真实执行两个场景：订单列表筛选
 * 上下文 FROM erp.v_order_summary o 与首页计数上下文 FROM erp.orders o，
 * 断言结果一致（缺稿命中、已豁免/有当前稿/已合并/已取消不命中）。
 */

// erp.v_order_summary 视图列（迁移 0015 定义，2026-12-25 对生产
// information_schema 核对一致）。视图增删列时同步更新这里。
const V_ORDER_SUMMARY_COLUMNS = new Set([
  'id', 'code', 'title', 'status', 'customer_id', 'customer_code',
  'customer_name', 'total_quantity', 'item_count', 'currency',
  'total_amount', 'expected_ship_date', 'sub_contract_count',
  'sub_contracts_delivered', 'shipment_count', 'total_shipped_quantity',
  'total_sets', 'shipped_sets', 'created_at', 'updated_at',
])

const root = join(__dirname, '..')
const read = (p: string) => readFileSync(join(root, p), 'utf8')

/** SQL 片段里外层别名 o 引用的全部列（oo. 子查询别名不算）。 */
function outerAliasColumns(sql: string): string[] {
  return [...sql.matchAll(/\bo\.([a-z_]+)/g)].map((m) => m[1])
}

describe('missing artwork filter SQL alias contract', () => {
  it('ORDER_MISSING_ARTWORK_SQL 对外层 o 只依赖 o.id，部件走 oo 子查询', () => {
    expect(ORDER_MISSING_ARTWORK_SQL).not.toMatch(/\bo\.components\b/)
    expect(ORDER_MISSING_ARTWORK_SQL).toContain('FROM erp.orders oo')
    expect(ORDER_MISSING_ARTWORK_SQL).toContain('oo.id = o.id')
    expect(ORDER_MISSING_ARTWORK_SQL).toContain("oo.components->'items'")
    expect(new Set(outerAliasColumns(ORDER_MISSING_ARTWORK_SQL))).toEqual(
      new Set(['id']),
    )
  })

  it('buildOrderListWhere 引用的 o.* 列全部在 v_order_summary 视图里', () => {
    const orders = read('src/server/orders.ts')
    const start = orders.indexOf('async function buildOrderListWhere')
    const end = orders.indexOf('const ORDER_SUMMARY_COLUMNS')
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const cols = outerAliasColumns(orders.slice(start, end))
    // 扫描量下限：切片失效时不能静默全绿
    expect(cols.length).toBeGreaterThanOrEqual(40)
    for (const col of new Set(cols)) {
      expect(V_ORDER_SUMMARY_COLUMNS.has(col), `o.${col} 不在视图里`).toBe(true)
    }
  })

  it('DASHBOARD_AWAITING_WHERE（视图上下文复用）引用的 o.* 列都在视图里', () => {
    const cols = outerAliasColumns(DASHBOARD_AWAITING_WHERE)
    expect(cols.length).toBeGreaterThanOrEqual(3)
    for (const col of new Set(cols)) {
      expect(V_ORDER_SUMMARY_COLUMNS.has(col), `o.${col} 不在视图里`).toBe(true)
    }
  })
})
