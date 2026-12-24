import 'server-only'

import {
  buildConsoleChartMonths,
  describeAuditActivity,
  recentMonthKeys,
  type ConsoleChartAmountRow,
  type ConsoleChartMonth,
} from '@/lib/console-charts'
import { query } from '@/lib/db'
import { ORDER_STATUS_LABELS, type OrderStatus } from '@/lib/order-status-workflow'

import { getAdminUser, requireUser } from './auth'

/**
 * 控制台第 2 批只读数据：经营图表聚合 / 最近订单 / 业务动态。
 *
 * 口径与订单列表默认口径一致（柱子点击 /orders?month=YYYY-MM 可逐月对账）：
 * - 按订单创建月归属，月界 Asia/Shanghai；
 * - 排除已取消 / 已合并（与 buildOrderListWhere 默认谓词相同）；
 * - 套数 total_sets、发货套数 shipped_sets 均取 v_order_summary，
 *   发货套数是该月创建订单至今累计已发（按创建月归属，非发货批次日期）。
 *
 * 权限：
 * - 金额聚合只在管理员分支查询与下发，staff 结果不带金额字段；
 * - 业务动态沿用审计口径仅管理员可见，staff 服务端直接返回 no-permission，
 *   且只选实体/动作/操作人/来源，不下发 before/after diff。
 */

export type ConsoleChartsData = {
  isAdmin: boolean
  /** 近 12 个月（含当月）升序，客户端可切近 6 / 12 月 */
  months: ConsoleChartMonth[]
}

export async function getConsoleCharts(): Promise<ConsoleChartsData> {
  const user = await requireUser()
  const isAdmin = user.role === 'admin'
  const monthKeys = recentMonthKeys(12)
  const firstMonth = monthKeys[0]

  const agg = await query<{
    month: string
    order_count: number
    total_sets: number
    shipped_sets: number
  }>(
    `SELECT to_char(o.created_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM') AS month,
            COUNT(*)::int AS order_count,
            COALESCE(SUM(o.total_sets), 0)::int AS total_sets,
            COALESCE(SUM(o.shipped_sets), 0)::int AS shipped_sets
     FROM erp.v_order_summary o
     WHERE o.status::text NOT IN ('cancelled', 'merged')
       AND to_char(o.created_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM') >= $1
     GROUP BY 1`,
    [firstMonth],
  )

  let amountRows: ConsoleChartAmountRow[] = []
  if (isAdmin) {
    const amounts = await query<{
      month: string
      currency: string
      amount: string
      missing_amount_count: number
    }>(
      `SELECT to_char(o.created_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM') AS month,
              o.currency,
              COALESCE(SUM(o.total_amount), 0)::text AS amount,
              COUNT(*) FILTER (WHERE o.total_amount IS NULL)::int AS missing_amount_count
       FROM erp.v_order_summary o
       WHERE o.status::text NOT IN ('cancelled', 'merged')
         AND to_char(o.created_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM') >= $1
       GROUP BY 1, 2`,
      [firstMonth],
    )
    amountRows = amounts.rows.map((r) => ({
      month: r.month,
      currency: r.currency,
      amount: Number(r.amount),
      missingAmountCount: r.missing_amount_count,
    }))
  }

  return {
    isAdmin,
    months: buildConsoleChartMonths({
      monthKeys,
      rows: agg.rows.map((r) => ({
        month: r.month,
        orderCount: r.order_count,
        totalSets: r.total_sets,
        shippedSets: r.shipped_sets,
      })),
      amountRows,
      isAdmin,
    }),
  }
}

export type RecentOrder = {
  id: string
  code: string
  title: string
  customerName: string
  status: OrderStatus
  statusLabel: string
  totalSets: number
  shippedSets: number
  expectedShipDate: string | null
  /** Asia/Shanghai 创建日期 YYYY-MM-DD */
  createdDate: string
}

/** 最近订单：按创建时间倒序，默认口径排除已取消/已合并，不含金额。 */
export async function getRecentOrders(limit = 8): Promise<RecentOrder[]> {
  await requireUser()
  const n = Math.min(Math.max(limit, 1), 20)
  const r = await query<{
    id: string
    code: string
    title: string
    customer_name: string
    status: OrderStatus
    total_sets: number
    shipped_sets: number
    expected_ship_date: string | null
    created_date: string
  }>(
    `SELECT o.id, o.code, o.title, o.customer_name, o.status::text AS status,
            o.total_sets, o.shipped_sets,
            o.expected_ship_date::text AS expected_ship_date,
            to_char(o.created_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS created_date
     FROM erp.v_order_summary o
     WHERE o.status::text NOT IN ('cancelled', 'merged')
     ORDER BY o.created_at DESC, o.id DESC
     LIMIT $1`,
    [n],
  )
  return r.rows.map((row) => ({
    id: row.id,
    code: row.code,
    title: row.title,
    customerName: row.customer_name,
    status: row.status,
    statusLabel: ORDER_STATUS_LABELS[row.status] ?? row.status,
    totalSets: row.total_sets,
    shippedSets: row.shipped_sets,
    expectedShipDate: row.expected_ship_date,
    createdDate: row.created_date,
  }))
}

export type RecentActivityItem = {
  id: string
  description: string
  orderId: string | null
  /** Asia/Shanghai 时间 YYYY-MM-DD HH24:MI */
  createdAt: string
}

export type RecentActivity =
  | { status: 'ok'; items: RecentActivityItem[] }
  | { status: 'no-permission'; items: [] }
  | { status: 'migration-missing'; items: [] }

/**
 * 业务动态：操作日志最近 N 条。沿用审计权限口径仅管理员；
 * staff 在服务端直接返回 no-permission（不查表、不下发任何动态）。
 */
export async function getRecentActivity(limit = 10): Promise<RecentActivity> {
  const admin = await getAdminUser()
  if (!admin) return { status: 'no-permission', items: [] }
  const n = Math.min(Math.max(limit, 1), 30)
  try {
    const r = await query<{
      id: string
      entity_type: string
      entity_label: string | null
      action: string
      actor_name: string | null
      source: string
      order_id: string | null
      created_at: string
    }>(
      `SELECT a.id, a.entity_type, a.entity_label, a.action,
              u.username AS actor_name, a.source, a.order_id,
              to_char(a.created_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI') AS created_at
       FROM erp.entity_audit a
       LEFT JOIN erp.users u ON u.id = a.actor_id
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT $1`,
      [n],
    )
    return {
      status: 'ok',
      items: r.rows.map((row) => ({
        id: row.id,
        description: describeAuditActivity({
          entityType: row.entity_type,
          entityLabel: row.entity_label,
          action: row.action,
          actorName: row.actor_name,
          source: row.source,
        }),
        orderId: row.order_id,
        createdAt: row.created_at,
      })),
    }
  } catch (e) {
    if ((e as { code?: string })?.code === '42P01') {
      return { status: 'migration-missing', items: [] }
    }
    throw e
  }
}
