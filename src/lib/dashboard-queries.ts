/**
 * 首页控制台统计 SQL（唯一出处，纯字符串构建，可单测可真实执行验证）。
 *
 * 2026-12-25 事故：ca2611d 给异常统计 CTE 加终态排除时把 `WHERE (` 改成
 * `WHERE 排除 AND (` 却没补闭合括号，PostgreSQL 42601 语法错误拖垮整个
 * 首页，单测没执行过真实 SQL 所以没发现。此后首页手写 SQL 全部放这里，
 * tests/dashboard-queries.test.ts 做括号配平/结构断言，改 SQL 时另需在
 * 隔离数据库真实执行一遍（见该测试文件头注释）。
 *
 * 口径：已取消/已合并等终态订单不进任何首页统计（合并后只剩保留单）。
 */

/** 待发货订单统一口径：状态在 $1 内，且套数口径未发完。 */
export const DASHBOARD_AWAITING_WHERE = `o.status::text = ANY($1)
    AND NOT (o.total_sets > 0 AND o.shipped_sets >= o.total_sets)`

/**
 * 待办卡计数；c5 = 异常订单数（子合同逾期/进度过 70%/发货异常/
 * 部分发货后 6 个月无新批次），终态订单（取消/合并/关闭/归档）不算异常。
 */
export const DASHBOARD_TODO_COUNTS_SQL = `WITH ex AS (
         SELECT DISTINCT o.id
         FROM erp.orders o
         LEFT JOIN erp.sub_contracts sc ON sc.order_id = o.id
         LEFT JOIN erp.shipments    sh ON sh.order_id = o.id
         WHERE o.status::text NOT IN ('cancelled', 'merged', 'closed', 'order_archived') AND (
           (sc.expected_delivery IS NOT NULL
             AND sc.expected_delivery < current_date
             AND sc.status::text NOT IN ('delivered','cancelled'))
           OR (sc.expected_delivery IS NOT NULL
             AND (sc.expected_delivery - sc.created_at::date) > 0
             AND sc.status::text NOT IN ('delivered','cancelled')
             AND ((current_date - sc.created_at::date)::numeric
                  / NULLIF((sc.expected_delivery - sc.created_at::date)::numeric, 0)) >= 0.7)
           OR (sh.status::text = 'exception')
           OR (o.status::text = 'partially_shipped' AND NOT EXISTS (
                 SELECT 1 FROM erp.shipments s2
                 WHERE s2.order_id = o.id
                   AND s2.created_at >= now() - interval '6 months'))
         )
       )
       SELECT
         (SELECT COUNT(*) FROM erp.orders WHERE status::text = 'draft')::int     AS c1,
         (SELECT COUNT(*) FROM erp.orders WHERE status::text = 'confirmed')::int AS c2,
         (SELECT COUNT(*) FROM erp.orders WHERE status::text IN
             ('partially_stocked_awaiting_shipment','stocked_awaiting_shipment'))::int AS c3,
         (SELECT COUNT(*) FROM erp.orders WHERE status::text IN
             ('partially_shipped','fully_shipped_awaiting_payment','shipped'))::int   AS c4,
         (SELECT COUNT(*) FROM ex)::int AS c5`

/** 订单状态分布：已取消/已合并不计（与订单列表默认口径一致）。 */
export const DASHBOARD_STATUS_COUNTS_SQL = `SELECT status::text AS status, COUNT(*)::int AS count
       FROM erp.orders
       WHERE status::text NOT IN ('cancelled', 'merged')
       GROUP BY status
       ORDER BY count DESC`

export const DASHBOARD_SUBCONTRACT_STATUS_COUNTS_SQL = `SELECT status::text AS status, COUNT(*)::int AS count
       FROM erp.sub_contracts
       GROUP BY status
       ORDER BY count DESC`

/**
 * 出货看板计数。参数：$1 待发货状态数组，$2 订单提前天数，
 * $3 子合同提前天数，$4 终态数组，$5 开放子合同状态数组，$6 停滞天数。
 */
export function dashboardBoardCountsSql(awaitingWhere: string): string {
  return `WITH awaiting AS (
         SELECT o.* FROM erp.v_order_summary o WHERE ${awaitingWhere}
       ),
       partial AS (
         SELECT o.id,
                MAX(COALESCE(sh.ship_date, sh.created_at::date)) AS last_shipment_date
         FROM erp.v_order_summary o
         JOIN erp.shipments sh
           ON sh.order_id = o.id AND sh.status::text <> 'cancelled'
         WHERE o.status::text <> ALL($4)
           AND o.total_sets > 0 AND o.shipped_sets < o.total_sets
         GROUP BY o.id
       )
       SELECT
         (SELECT COUNT(*) FROM awaiting
           WHERE expected_ship_date IS NOT NULL AND expected_ship_date < current_date)::int
           AS overdue_orders,
         (SELECT COUNT(*) FROM awaiting
           WHERE expected_ship_date >= current_date
             AND expected_ship_date <= current_date + $2::int)::int
           AS due_soon_orders,
         (SELECT COUNT(*) FROM awaiting WHERE expected_ship_date IS NULL)::int
           AS missing_ship_date_orders,
         (SELECT COUNT(*) FROM erp.sub_contracts
           WHERE status::text = ANY($5)
             AND expected_delivery IS NOT NULL AND expected_delivery < current_date)::int
           AS overdue_subcontracts,
         (SELECT COUNT(*) FROM erp.sub_contracts
           WHERE status::text = ANY($5)
             AND expected_delivery >= current_date
             AND expected_delivery <= current_date + $3::int)::int
           AS due_soon_subcontracts,
         (SELECT COUNT(*) FROM erp.sub_contracts
           WHERE status::text = ANY($5) AND expected_delivery IS NULL)::int
           AS missing_delivery_subcontracts,
         (SELECT COUNT(*) FROM partial)::int AS partial_unfinished,
         (SELECT COUNT(*) FROM partial
           WHERE last_shipment_date <= current_date - $6::int)::int AS partial_stale,
         (SELECT COUNT(*) FROM erp.shipments
           WHERE status::text NOT IN ('delivered','cancelled')
             AND estimated_arrival IS NOT NULL AND estimated_arrival < current_date)::int
           AS delayed_shipments,
         (SELECT COUNT(*) FROM erp.shipments WHERE status::text = 'exception')::int
           AS exception_shipments`
}

/** 逾期未发完订单列表。参数：$1 待发货状态数组。 */
export function dashboardOverdueOrdersSql(awaitingWhere: string, limit: number): string {
  return `SELECT o.id, o.code, o.title, o.status::text AS status, o.customer_name,
              o.expected_ship_date::text AS expected_ship_date, o.total_sets, o.shipped_sets
       FROM erp.v_order_summary o
       WHERE ${awaitingWhere}
         AND o.expected_ship_date IS NOT NULL AND o.expected_ship_date < current_date
       ORDER BY o.expected_ship_date ASC, o.updated_at ASC
       LIMIT ${limit}`
}

/** 临近出货订单列表。参数：$1 待发货状态数组，$2 提前天数。 */
export function dashboardDueSoonOrdersSql(awaitingWhere: string, limit: number): string {
  return `SELECT o.id, o.code, o.title, o.status::text AS status, o.customer_name,
              o.expected_ship_date::text AS expected_ship_date, o.total_sets, o.shipped_sets
       FROM erp.v_order_summary o
       WHERE ${awaitingWhere}
         AND o.expected_ship_date >= current_date
         AND o.expected_ship_date <= current_date + $2::int
       ORDER BY o.expected_ship_date ASC, o.updated_at ASC
       LIMIT ${limit}`
}

/** 逾期子合同列表。参数：$1 开放子合同状态数组。 */
export function dashboardOverdueSubcontractsSql(limit: number): string {
  return `SELECT sc.id, sc.code, s.name AS supplier_name,
              o.id AS order_id, o.code AS order_code, o.title AS order_title,
              sc.status::text AS status,
              sc.expected_delivery::text AS expected_delivery
       FROM erp.sub_contracts sc
       JOIN erp.orders o ON o.id = sc.order_id
       JOIN erp.suppliers s ON s.id = sc.supplier_id
       WHERE sc.status::text = ANY($1)
         AND sc.expected_delivery IS NOT NULL AND sc.expected_delivery < current_date
       ORDER BY sc.expected_delivery ASC, sc.updated_at ASC
       LIMIT ${limit}`
}

/** 部分发货未完成订单列表。参数：$1 终态数组。 */
export function dashboardPartialOrdersSql(limit: number): string {
  return `SELECT o.id, o.code, o.title, o.status::text AS status, o.customer_name,
              o.expected_ship_date::text AS expected_ship_date, o.total_sets, o.shipped_sets,
              sh.active_count::int AS active_shipment_count,
              sh.last_shipment_date::text AS last_shipment_date
       FROM erp.v_order_summary o
       JOIN LATERAL (
         SELECT COUNT(*) AS active_count,
                MAX(COALESCE(ship_date, created_at::date)) AS last_shipment_date
         FROM erp.shipments
         WHERE order_id = o.id AND status::text <> 'cancelled'
       ) sh ON sh.active_count > 0
       WHERE o.status::text <> ALL($1)
         AND o.total_sets > 0 AND o.shipped_sets < o.total_sets
       ORDER BY sh.last_shipment_date ASC NULLS FIRST, o.expected_ship_date ASC NULLS LAST
       LIMIT ${limit}`
}

/**
 * 重点订单列表（逾期在前）。参数：$1 待发货状态数组，$2 终态数组，
 * $3 提前天数。awaitingWhere 在 CASE 里重复出现，参数编号不变。
 */
export function dashboardFocusOrdersSql(awaitingWhere: string, limit: number): string {
  return `SELECT o.id, o.code, o.title, o.status::text AS status, o.customer_name,
              o.expected_ship_date::text AS expected_ship_date, o.total_sets, o.shipped_sets,
              o.updated_at,
              CASE WHEN ${awaitingWhere} AND o.expected_ship_date IS NOT NULL
                   THEN (o.expected_ship_date - current_date) END AS days_until_ship
       FROM erp.v_order_summary o
       WHERE o.status::text <> ALL($2)
       ORDER BY
         (CASE WHEN ${awaitingWhere} AND o.expected_ship_date < current_date
               THEN 0
               WHEN ${awaitingWhere}
                 AND o.expected_ship_date BETWEEN current_date AND current_date + $3::int
               THEN 1 ELSE 2 END) ASC,
         o.expected_ship_date ASC NULLS LAST,
         o.updated_at DESC
       LIMIT ${limit}`
}

/** 首页全部统计 SQL（配平/结构回归测试与真实执行冒烟共用清单）。 */
export function allDashboardSql(limit = 8): string[] {
  return [
    DASHBOARD_TODO_COUNTS_SQL,
    DASHBOARD_STATUS_COUNTS_SQL,
    DASHBOARD_SUBCONTRACT_STATUS_COUNTS_SQL,
    dashboardBoardCountsSql(DASHBOARD_AWAITING_WHERE),
    dashboardOverdueOrdersSql(DASHBOARD_AWAITING_WHERE, limit),
    dashboardDueSoonOrdersSql(DASHBOARD_AWAITING_WHERE, limit),
    dashboardOverdueSubcontractsSql(limit),
    dashboardPartialOrdersSql(limit),
    dashboardFocusOrdersSql(DASHBOARD_AWAITING_WHERE, 12),
  ]
}
