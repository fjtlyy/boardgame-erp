'use server'

import { query } from '@/lib/db'
import { ORDER_STATUS_LABELS, type OrderStatus } from '@/lib/order-status-workflow'

import { requireUser } from './auth'

export type DashboardTodoCard = {
  key: 'confirm' | 'schedule' | 'ship' | 'logistics' | 'exceptions'
  title: string
  primary: { label: string; count: number; href: string }
  secondary?: { label: string; count: number; href: string }
}

export type DashboardStatusBucket = {
  status: OrderStatus
  label: string
  count: number
  href: string
}

export type DashboardRiskOrder = {
  id: string
  code: string
  title: string
  customerName: string
  status: OrderStatus
  statusLabel: string
  expectedShipDate: string | null
  totalSets: number
  shippedSets: number
  orderTimeProgress: number | null
  isOverdue: boolean
  overdueDays: number
  updatedAt: string
}

export type DashboardData = {
  todos: DashboardTodoCard[]
  statusBuckets: DashboardStatusBucket[]
  risk: {
    overdueOrders: number
    dueSoonOrders: number
    delayedShipments: number
    exceptionShipments: number
  }
  focusOrders: DashboardRiskOrder[]
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n))
}

export async function getDashboardData(): Promise<DashboardData> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const [
    todoCounts,
    logisticsCounts,
    statusCounts,
    focusOrders,
  ] = await Promise.all([
    query<{ c1: number; c2: number; c3: number; c4: number; c5: number }>(
      `WITH ex AS (
         SELECT DISTINCT o.id
         FROM erp.orders o
         LEFT JOIN erp.sub_contracts sc ON sc.order_id = o.id
         LEFT JOIN erp.shipments    sh ON sh.order_id = o.id
         WHERE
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
       SELECT
         (SELECT COUNT(*) FROM erp.orders WHERE status::text = 'draft')::int     AS c1,
         (SELECT COUNT(*) FROM erp.orders WHERE status::text = 'confirmed')::int AS c2,
         (SELECT COUNT(*) FROM erp.orders WHERE status::text IN
             ('partially_stocked_awaiting_shipment','stocked_awaiting_shipment'))::int AS c3,
         (SELECT COUNT(*) FROM erp.orders WHERE status::text IN
             ('partially_shipped','fully_shipped_awaiting_payment','shipped'))::int   AS c4,
         (SELECT COUNT(*) FROM ex)::int AS c5`,
    ),
    query<{ pending: number; delayed: number; exception: number }>(
      `SELECT
         COUNT(*) FILTER (WHERE status <> 'delivered'::erp.shipment_status AND status <> 'cancelled'::erp.shipment_status)::int AS pending,
         COUNT(*) FILTER (
           WHERE status <> 'delivered'::erp.shipment_status
             AND status <> 'cancelled'::erp.shipment_status
             AND estimated_arrival IS NOT NULL
             AND estimated_arrival < current_date
         )::int AS delayed,
         COUNT(*) FILTER (WHERE status = 'exception'::erp.shipment_status)::int AS exception
       FROM erp.shipments`,
    ),
    query<{ status: OrderStatus; count: number }>(
      `SELECT status::text AS status, COUNT(*)::int AS count
       FROM erp.orders
       GROUP BY status
       ORDER BY count DESC`,
    ),
    query<{
      id: string
      code: string
      title: string
      status: OrderStatus
      customer_name: string
      expected_ship_date: string | null
      total_sets: number
      shipped_sets: number
      updated_at: string
      time_progress: number | null
      is_overdue: boolean
      overdue_days: number
      is_due3: boolean
    }>(
      `WITH sc AS (
         SELECT
           order_id,
           MAX(
             CASE
               WHEN expected_delivery IS NULL THEN NULL
               WHEN (expected_delivery - created_at::date) <= 0 THEN
                 CASE WHEN current_date >= expected_delivery THEN 1::numeric ELSE 0::numeric END
               ELSE
                 LEAST(
                   1::numeric,
                   GREATEST(
                     0::numeric,
                     ((current_date - created_at::date)::numeric / (expected_delivery - created_at::date)::numeric)
                   )
                 )
             END
           ) AS time_progress,
           BOOL_OR(expected_delivery IS NOT NULL AND current_date > expected_delivery) AS is_overdue,
           MAX(GREATEST(0, (current_date - expected_delivery)))::int AS overdue_days,
           BOOL_OR(expected_delivery IS NOT NULL AND expected_delivery >= current_date AND expected_delivery <= current_date + 3) AS is_due3
         FROM erp.sub_contracts
         GROUP BY order_id
       )
       SELECT
         o.id, o.code, o.title, o.status::text AS status,
         o.customer_name,
         o.expected_ship_date,
         o.total_sets,
         o.shipped_sets,
         o.updated_at,
         sc.time_progress,
         COALESCE(sc.is_overdue, false) AS is_overdue,
         COALESCE(sc.overdue_days, 0) AS overdue_days,
         COALESCE(sc.is_due3, false) AS is_due3
       FROM erp.v_order_summary o
       LEFT JOIN sc ON sc.order_id = o.id
       ORDER BY
         COALESCE(sc.is_overdue, false) DESC,
         COALESCE(sc.is_due3, false) DESC,
         o.updated_at DESC
       LIMIT 12`,
    ),
  ])

  const c1 = todoCounts.rows[0]?.c1 ?? 0
  const c2 = todoCounts.rows[0]?.c2 ?? 0
  const c3 = todoCounts.rows[0]?.c3 ?? 0
  const c4 = todoCounts.rows[0]?.c4 ?? 0
  const c5 = todoCounts.rows[0]?.c5 ?? 0

  const logisticsDelayed = logisticsCounts.rows[0]?.delayed ?? 0
  const logisticsException = logisticsCounts.rows[0]?.exception ?? 0

  const todos: DashboardTodoCard[] = [
    {
      key: 'confirm',
      title: '待我确认',
      primary: { label: '草稿订单', count: c1, href: `/orders?status=draft` },
    },
    {
      key: 'schedule',
      title: '待排产',
      primary: { label: '已确认订单', count: c2, href: `/orders?status=confirmed` },
    },
    {
      key: 'ship',
      title: '待发货',
      primary: {
        label: '入库待发货',
        count: c3,
        href: `/orders?status=partially_stocked_awaiting_shipment,stocked_awaiting_shipment`,
      },
    },
    {
      key: 'logistics',
      title: '待签收 / 物流异常',
      primary: {
        label: '已发货订单',
        count: c4,
        href: `/orders?status=partially_shipped,fully_shipped_awaiting_payment,shipped`,
      },
    },
    {
      key: 'exceptions',
      title: '异常处理',
      primary: { label: '需关注的订单', count: c5, href: `/orders?exceptions=1` },
    },
  ]

  const statusBuckets: DashboardStatusBucket[] = statusCounts.rows.map((r) => ({
    status: r.status,
    label: ORDER_STATUS_LABELS[r.status],
    count: r.count,
    href: `/orders?status=${encodeURIComponent(r.status)}`,
  }))

  return {
    todos,
    statusBuckets,
    risk: {
      overdueOrders: focusOrders.rows.filter((o) => o.is_overdue).length,
      dueSoonOrders: focusOrders.rows.filter((o) => o.is_due3 && !o.is_overdue).length,
      delayedShipments: logisticsDelayed,
      exceptionShipments: logisticsException,
    },
    focusOrders: focusOrders.rows.map((o) => ({
      id: o.id,
      code: o.code,
      title: o.title,
      customerName: o.customer_name,
      status: o.status,
      statusLabel: ORDER_STATUS_LABELS[o.status],
      expectedShipDate: o.expected_ship_date,
      totalSets: o.total_sets,
      shippedSets: o.shipped_sets,
      orderTimeProgress: o.time_progress === null ? null : clamp01(Number(o.time_progress)),
      isOverdue: o.is_overdue,
      overdueDays: o.overdue_days,
      updatedAt: o.updated_at,
    })),
  }
}

