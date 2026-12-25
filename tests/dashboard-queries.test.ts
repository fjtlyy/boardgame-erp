import { describe, expect, it } from 'vitest'

import {
  DASHBOARD_TODO_COUNTS_SQL,
  allDashboardSql,
} from '@/lib/dashboard-queries'

/**
 * 首页统计 SQL 回归（2026-12-25 事故：异常统计 CTE 少一个闭合括号，
 * PostgreSQL 42601 拖垮整个首页，单测没执行真实 SQL 没发现）。
 *
 * 这里做括号配平 + 结构断言防再漏；改首页 SQL 时还必须在隔离数据库
 * （PGlite 全迁移链 + 合成数据）真实执行 allDashboardSql() 全部语句，
 * 并断言已合并/已取消订单不进异常计数。
 */
function parenDepth(sql: string): { depth: number; wentNegative: boolean } {
  // 去掉字符串字面量，避免字面量里的括号干扰
  const clean = sql.replace(/'[^']*'/g, "''")
  let depth = 0
  let wentNegative = false
  for (const ch of clean) {
    if (ch === '(') depth += 1
    if (ch === ')') {
      depth -= 1
      if (depth < 0) wentNegative = true
    }
  }
  return { depth, wentNegative }
}

describe('dashboard queries SQL', () => {
  it('全部首页统计 SQL 括号配平', () => {
    for (const sql of allDashboardSql()) {
      const { depth, wentNegative } = parenDepth(sql)
      expect(wentNegative).toBe(false)
      expect(depth).toBe(0)
    }
  })

  it('异常统计 CTE 结构完整：终态排除 + CTE 闭合后才是主 SELECT', () => {
    expect(DASHBOARD_TODO_COUNTS_SQL).toContain(
      "o.status::text NOT IN ('cancelled', 'merged', 'closed', 'order_archived') AND (",
    )
    // CTE 闭合括号在主 SELECT 之前（事故版本这里少一个，SELECT 落进 CTE 里）
    const cteClose = DASHBOARD_TODO_COUNTS_SQL.indexOf('\n       )\n       SELECT')
    expect(cteClose).toBeGreaterThan(0)
    expect(DASHBOARD_TODO_COUNTS_SQL).toContain('(SELECT COUNT(*) FROM ex)::int AS c5')
  })

  it('状态分布排除已取消/已合并', () => {
    const statusSql = allDashboardSql()[1]
    expect(statusSql).toContain("WHERE status::text NOT IN ('cancelled', 'merged')")
  })
})
