'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'

import { query } from '@/lib/db'
import {
  DEFAULT_DELIVERY_REMINDER_SETTINGS,
  ORDER_AWAITING_SHIPMENT_STATUSES,
  ORDER_TERMINAL_STATUSES,
  SUBCONTRACT_OPEN_STATUSES,
  SUBCONTRACT_STATUS_LABELS,
  daysBetween,
  normalizeDeliveryReminderSettings,
  parseDeliveryReminderSettings,
  type DeliveryReminderSettings,
  type SubcontractStatus,
} from '@/lib/delivery-board'
import { ORDER_STATUS_LABELS, type OrderStatus } from '@/lib/order-status-workflow'

import { getAdminUser, requireUser } from './auth'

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

export type SubcontractStatusBucket = {
  status: SubcontractStatus
  label: string
  count: number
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
  /** 距预计出货日天数，负数 = 逾期；无日期或不在提醒范围为 null */
  daysUntilShip: number | null
  isOverdue: boolean
  overdueDays: number
  updatedAt: string
}

export type DeliveryBoardOrder = {
  id: string
  code: string
  title: string
  customerName: string
  status: OrderStatus
  statusLabel: string
  expectedShipDate: string | null
  daysUntilShip: number | null
  totalSets: number
  shippedSets: number
}

export type DeliveryBoardPartialOrder = DeliveryBoardOrder & {
  activeShipmentCount: number
  lastShipmentDate: string | null
  staleDays: number | null
  isStale: boolean
}

export type DeliveryBoardSubcontract = {
  id: string
  code: string
  supplierName: string
  orderId: string
  orderCode: string
  orderTitle: string
  status: SubcontractStatus
  statusLabel: string
  expectedDelivery: string | null
  daysUntilDelivery: number | null
}

export type DeliveryBoard = {
  /** 数据库 current_date（看板所有天数以此为准，避免应用服务器时区偏差） */
  today: string
  settings: DeliveryReminderSettings
  /** false = 设置表还没迁移（0029 未跑），当前用默认值且不可保存 */
  settingsPersisted: boolean
  counts: {
    overdueOrders: number
    dueSoonOrders: number
    overdueSubcontracts: number
    dueSoonSubcontracts: number
    partialUnfinished: number
    partialStale: number
    missingShipDateOrders: number
    missingDeliverySubcontracts: number
    delayedShipments: number
    exceptionShipments: number
  }
  /** 每组最多 8 条（最紧急在前），总数看 counts，全部走订单列表筛选 */
  overdueOrders: DeliveryBoardOrder[]
  dueSoonOrders: DeliveryBoardOrder[]
  overdueSubcontracts: DeliveryBoardSubcontract[]
  partialOrders: DeliveryBoardPartialOrder[]
}

export type DashboardData = {
  isAdmin: boolean
  todos: DashboardTodoCard[]
  statusBuckets: DashboardStatusBucket[]
  subcontractStatusBuckets: SubcontractStatusBucket[]
  board: DeliveryBoard
  focusOrders: DashboardRiskOrder[]
}

const BOARD_LIST_LIMIT = 8

function isUndefinedTable(e: unknown): boolean {
  return (
    typeof e === 'object' &&
    e !== null &&
    'code' in e &&
    (e as { code?: unknown }).code === '42P01'
  )
}

/**
 * 读提醒规则。迁移 0029 未跑时回退默认值而不是让首页崩掉，
 * 这样代码可以先于迁移部署；保存设置则会明确报「未迁移」。
 */
async function loadDeliveryReminderSettings(): Promise<{
  settings: DeliveryReminderSettings
  persisted: boolean
}> {
  try {
    const r = await query<{
      order_lead_days: number
      subcontract_lead_days: number
      partial_stale_days: number
    }>(
      `SELECT order_lead_days, subcontract_lead_days, partial_stale_days
       FROM erp.delivery_reminder_settings WHERE id = 1`,
    )
    const row = r.rows[0]
    if (!row) return { settings: DEFAULT_DELIVERY_REMINDER_SETTINGS, persisted: true }
    return {
      settings: normalizeDeliveryReminderSettings({
        orderLeadDays: row.order_lead_days,
        subcontractLeadDays: row.subcontract_lead_days,
        partialStaleDays: row.partial_stale_days,
      }),
      persisted: true,
    }
  } catch (e) {
    if (isUndefinedTable(e)) {
      return { settings: DEFAULT_DELIVERY_REMINDER_SETTINGS, persisted: false }
    }
    throw e
  }
}

export async function getDeliveryReminderSettings(): Promise<{
  settings: DeliveryReminderSettings
  persisted: boolean
}> {
  await requireUser()
  return loadDeliveryReminderSettings()
}

/** 首页提醒规则表单（仅管理员）：保存后回首页并带结果标记 */
export async function updateDeliveryReminderSettings(formData: FormData): Promise<void> {
  const admin = await getAdminUser()
  if (!admin) redirect('/?settingsError=forbidden')

  const parsed = parseDeliveryReminderSettings({
    orderLeadDays: formData.get('orderLeadDays'),
    subcontractLeadDays: formData.get('subcontractLeadDays'),
    partialStaleDays: formData.get('partialStaleDays'),
  })
  if (!parsed.ok) redirect('/?settingsError=invalid')

  try {
    await query(
      `INSERT INTO erp.delivery_reminder_settings
         (id, order_lead_days, subcontract_lead_days, partial_stale_days, updated_by)
       VALUES (1, $1, $2, $3, $4)
       ON CONFLICT (id) DO UPDATE SET
         order_lead_days = EXCLUDED.order_lead_days,
         subcontract_lead_days = EXCLUDED.subcontract_lead_days,
         partial_stale_days = EXCLUDED.partial_stale_days,
         updated_by = EXCLUDED.updated_by`,
      [
        parsed.settings.orderLeadDays,
        parsed.settings.subcontractLeadDays,
        parsed.settings.partialStaleDays,
        admin.id,
      ],
    )
  } catch (e) {
    if (isUndefinedTable(e)) redirect('/?settingsError=not_migrated')
    throw e
  }
  revalidatePath('/')
  redirect('/?settingsSaved=1')
}

type BoardOrderRow = {
  id: string
  code: string
  title: string
  status: OrderStatus
  customer_name: string
  expected_ship_date: string | null
  total_sets: number
  shipped_sets: number
}

function toBoardOrder(row: BoardOrderRow, today: string): DeliveryBoardOrder {
  return {
    id: row.id,
    code: row.code,
    title: row.title,
    customerName: row.customer_name,
    status: row.status,
    statusLabel: ORDER_STATUS_LABELS[row.status] ?? row.status,
    expectedShipDate: row.expected_ship_date,
    daysUntilShip: daysBetween(today, row.expected_ship_date),
    totalSets: row.total_sets,
    shippedSets: row.shipped_sets,
  }
}

export async function getDashboardData(): Promise<DashboardData> {
  const user = await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const [{ settings, persisted: settingsPersisted }, todayRow] = await Promise.all([
    loadDeliveryReminderSettings(),
    query<{ today: string }>(`SELECT current_date::text AS today`),
  ])
  const today = todayRow.rows[0]?.today ?? new Date().toISOString().slice(0, 10)
  const awaiting = [...ORDER_AWAITING_SHIPMENT_STATUSES]
  const terminal = [...ORDER_TERMINAL_STATUSES]
  const openSubcontracts = [...SUBCONTRACT_OPEN_STATUSES]

  // 待发货订单的统一口径（与 lib/delivery-board.ts 一致）：
  // 状态在 awaiting 内，且套数口径未发完。
  const awaitingWhere = `o.status::text = ANY($1)
    AND NOT (o.total_sets > 0 AND o.shipped_sets >= o.total_sets)`

  const [
    todoCounts,
    statusCounts,
    subcontractStatusCounts,
    boardCounts,
    overdueOrders,
    dueSoonOrders,
    overdueSubcontracts,
    partialOrders,
    focusOrders,
  ] = await Promise.all([
    query<{ c1: number; c2: number; c3: number; c4: number; c5: number }>(
      `WITH ex AS (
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
       SELECT
         (SELECT COUNT(*) FROM erp.orders WHERE status::text = 'draft')::int     AS c1,
         (SELECT COUNT(*) FROM erp.orders WHERE status::text = 'confirmed')::int AS c2,
         (SELECT COUNT(*) FROM erp.orders WHERE status::text IN
             ('partially_stocked_awaiting_shipment','stocked_awaiting_shipment'))::int AS c3,
         (SELECT COUNT(*) FROM erp.orders WHERE status::text IN
             ('partially_shipped','fully_shipped_awaiting_payment','shipped'))::int   AS c4,
         (SELECT COUNT(*) FROM ex)::int AS c5`,
    ),
    query<{ status: OrderStatus; count: number }>(
      `SELECT status::text AS status, COUNT(*)::int AS count
       FROM erp.orders
       WHERE status::text NOT IN ('cancelled', 'merged')
       GROUP BY status
       ORDER BY count DESC`,
    ),
    query<{ status: SubcontractStatus; count: number }>(
      `SELECT status::text AS status, COUNT(*)::int AS count
       FROM erp.sub_contracts
       GROUP BY status
       ORDER BY count DESC`,
    ),
    query<{
      overdue_orders: number
      due_soon_orders: number
      missing_ship_date_orders: number
      overdue_subcontracts: number
      due_soon_subcontracts: number
      missing_delivery_subcontracts: number
      partial_unfinished: number
      partial_stale: number
      delayed_shipments: number
      exception_shipments: number
    }>(
      `WITH awaiting AS (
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
           AS exception_shipments`,
      [
        awaiting,
        settings.orderLeadDays,
        settings.subcontractLeadDays,
        terminal,
        openSubcontracts,
        settings.partialStaleDays,
      ],
    ),
    query<BoardOrderRow>(
      `SELECT o.id, o.code, o.title, o.status::text AS status, o.customer_name,
              o.expected_ship_date::text AS expected_ship_date, o.total_sets, o.shipped_sets
       FROM erp.v_order_summary o
       WHERE ${awaitingWhere}
         AND o.expected_ship_date IS NOT NULL AND o.expected_ship_date < current_date
       ORDER BY o.expected_ship_date ASC, o.updated_at ASC
       LIMIT ${BOARD_LIST_LIMIT}`,
      [awaiting],
    ),
    query<BoardOrderRow>(
      `SELECT o.id, o.code, o.title, o.status::text AS status, o.customer_name,
              o.expected_ship_date::text AS expected_ship_date, o.total_sets, o.shipped_sets
       FROM erp.v_order_summary o
       WHERE ${awaitingWhere}
         AND o.expected_ship_date >= current_date
         AND o.expected_ship_date <= current_date + $2::int
       ORDER BY o.expected_ship_date ASC, o.updated_at ASC
       LIMIT ${BOARD_LIST_LIMIT}`,
      [awaiting, settings.orderLeadDays],
    ),
    query<{
      id: string
      code: string
      supplier_name: string
      order_id: string
      order_code: string
      order_title: string
      status: SubcontractStatus
      expected_delivery: string | null
    }>(
      `SELECT sc.id, sc.code, s.name AS supplier_name,
              o.id AS order_id, o.code AS order_code, o.title AS order_title,
              sc.status::text AS status,
              sc.expected_delivery::text AS expected_delivery
       FROM erp.sub_contracts sc
       JOIN erp.orders o ON o.id = sc.order_id
       JOIN erp.suppliers s ON s.id = sc.supplier_id
       WHERE sc.status::text = ANY($1)
         AND sc.expected_delivery IS NOT NULL AND sc.expected_delivery < current_date
       ORDER BY sc.expected_delivery ASC, sc.updated_at ASC
       LIMIT ${BOARD_LIST_LIMIT}`,
      [openSubcontracts],
    ),
    query<
      BoardOrderRow & {
        active_shipment_count: number
        last_shipment_date: string | null
      }
    >(
      `SELECT o.id, o.code, o.title, o.status::text AS status, o.customer_name,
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
       LIMIT ${BOARD_LIST_LIMIT}`,
      [terminal],
    ),
    query<BoardOrderRow & { updated_at: string; days_until_ship: number | null }>(
      `SELECT o.id, o.code, o.title, o.status::text AS status, o.customer_name,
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
       LIMIT 12`,
      [awaiting, terminal, settings.orderLeadDays],
    ),
  ])

  const c1 = todoCounts.rows[0]?.c1 ?? 0
  const c2 = todoCounts.rows[0]?.c2 ?? 0
  const c3 = todoCounts.rows[0]?.c3 ?? 0
  const c4 = todoCounts.rows[0]?.c4 ?? 0
  const c5 = todoCounts.rows[0]?.c5 ?? 0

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

  const counts = boardCounts.rows[0]

  return {
    isAdmin: user.role === 'admin',
    todos,
    statusBuckets: statusCounts.rows.map((r) => ({
      status: r.status,
      label: ORDER_STATUS_LABELS[r.status] ?? r.status,
      count: r.count,
      href: `/orders?status=${encodeURIComponent(r.status)}`,
    })),
    subcontractStatusBuckets: subcontractStatusCounts.rows.map((r) => ({
      status: r.status,
      label: SUBCONTRACT_STATUS_LABELS[r.status] ?? r.status,
      count: r.count,
    })),
    board: {
      today,
      settings,
      settingsPersisted,
      counts: {
        overdueOrders: counts?.overdue_orders ?? 0,
        dueSoonOrders: counts?.due_soon_orders ?? 0,
        overdueSubcontracts: counts?.overdue_subcontracts ?? 0,
        dueSoonSubcontracts: counts?.due_soon_subcontracts ?? 0,
        partialUnfinished: counts?.partial_unfinished ?? 0,
        partialStale: counts?.partial_stale ?? 0,
        missingShipDateOrders: counts?.missing_ship_date_orders ?? 0,
        missingDeliverySubcontracts: counts?.missing_delivery_subcontracts ?? 0,
        delayedShipments: counts?.delayed_shipments ?? 0,
        exceptionShipments: counts?.exception_shipments ?? 0,
      },
      overdueOrders: overdueOrders.rows.map((r) => toBoardOrder(r, today)),
      dueSoonOrders: dueSoonOrders.rows.map((r) => toBoardOrder(r, today)),
      overdueSubcontracts: overdueSubcontracts.rows.map((r) => ({
        id: r.id,
        code: r.code,
        supplierName: r.supplier_name,
        orderId: r.order_id,
        orderCode: r.order_code,
        orderTitle: r.order_title,
        status: r.status,
        statusLabel: SUBCONTRACT_STATUS_LABELS[r.status] ?? r.status,
        expectedDelivery: r.expected_delivery,
        daysUntilDelivery: daysBetween(today, r.expected_delivery),
      })),
      partialOrders: partialOrders.rows.map((r) => {
        const staleDays = r.last_shipment_date
          ? Math.max(0, daysBetween(r.last_shipment_date, today) ?? 0)
          : null
        return {
          ...toBoardOrder(r, today),
          activeShipmentCount: r.active_shipment_count,
          lastShipmentDate: r.last_shipment_date,
          staleDays,
          isStale: staleDays !== null && staleDays >= settings.partialStaleDays,
        }
      }),
    },
    focusOrders: focusOrders.rows.map((o) => ({
      id: o.id,
      code: o.code,
      title: o.title,
      customerName: o.customer_name,
      status: o.status,
      statusLabel: ORDER_STATUS_LABELS[o.status] ?? o.status,
      expectedShipDate: o.expected_ship_date,
      totalSets: o.total_sets,
      shippedSets: o.shipped_sets,
      daysUntilShip: o.days_until_ship,
      isOverdue: o.days_until_ship !== null && o.days_until_ship < 0,
      overdueDays:
        o.days_until_ship !== null && o.days_until_ship < 0 ? -o.days_until_ship : 0,
      updatedAt: o.updated_at,
    })),
  }
}
