import { MISSING_ARTWORK_ORDER_STATUSES, ORDER_MISSING_ARTWORK_SQL } from './print-exemption'
import type { ProgressAlert } from './progress-dashboard'

/**
 * 订单列表「进度异常」筛选谓词（控制台五张异常卡点进列表的口径）。
 *
 * 惰性生成：只为所选异常拼 SQL、占参数位。2026-12-29 事故：五种条件
 * 预拼在一个对象里，缺印刷稿条目在拼的时候就占用了一个参数，不管点
 * 哪张卡都带上；点其他四张卡时 SQL 里没有对应占位符，PostgreSQL
 * 08P01「bind message supplies 1 parameters, but prepared statement
 * requires 0」整页报错（digest 2841807156）。回归见
 * tests/progress-alert-where.test.ts；改这里还必须在隔离数据库
 * （PGlite 全迁移链 + 合成数据）把五种异常逐个真实执行。
 *
 * 别名契约：外层订单别名 o（erp.v_order_summary），只用视图列与 o.id；
 * 缺印刷稿部件展开走 ORDER_MISSING_ARTWORK_SQL 的 oo 子查询。
 * P 是调用方的参数分配器（push 后返回 $n），保证与前后筛选参数对齐。
 */
export function progressAlertWhereSql(
  alert: ProgressAlert,
  P: (value: unknown) => string,
): string {
  const active = `o.status::text NOT IN ('closed','cancelled','merged','paid_awaiting_tax_refund','tax_refund_in_progress','order_archived')`
  const due = `(SELECT COALESCE(po.progress_expected_at,po.expected_ship_date) FROM erp.orders po WHERE po.id=o.id)`
  switch (alert) {
    case 'overdue':
      return `${active} AND ${due} IS NOT NULL AND ${due} < current_date`
    case 'due3':
      return `${active} AND ${due} BETWEEN current_date AND current_date + 3`
    case 'stuck7':
      return `${active} AND EXISTS (SELECT 1 FROM erp.orders po WHERE po.id=o.id AND po.progress_stage_since <= now() - interval '7 days')`
    case 'missing_artwork':
      return `o.status::text = ANY(${P([...MISSING_ARTWORK_ORDER_STATUSES])}::text[]) AND ${ORDER_MISSING_ARTWORK_SQL}`
    case 'unpaid':
      return `o.status::text IN ('partially_completed_awaiting_payment','fully_shipped_awaiting_payment','partially_paid')`
  }
}
