/**
 * 交期提醒与生产看板的纯判定逻辑（无 DB / 无框架依赖，可单测）。
 *
 * 口径（与 src/server/dashboard.ts 的 SQL 必须保持一致，改一处改两处）：
 * - 订单逾期 / 临近：主订单处于「已确认、尚未全部发货」的状态，
 *   以 orders.expected_ship_date 为准；已发套数 >= 总套数（>0）视为已发完，
 *   即使状态还没推进也不再提醒。草稿不提醒（还没确认，不算交期承诺）。
 * - 子合同逾期 / 临近：子合同未交付、未取消，以 expected_delivery 为准。
 * - 批次未发完：已有未取消的发货批次，但已发套数 < 总套数；
 *   距上次发货活动 >= partialStaleDays 天标为停滞（标红）。
 * - 缺日期：待发货订单没填预计出货日 / 未交付子合同没填交付日，
 *   无法提醒，单独计数提示补录。
 */

import type { OrderStatus } from './order-status-workflow'

export type DeliveryReminderSettings = {
  /** 订单预计出货日前多少天开始提醒（0 = 只提醒当天） */
  orderLeadDays: number
  /** 子合同交付日前多少天开始提醒 */
  subcontractLeadDays: number
  /** 部分发货后多少天没有新批次算停滞 */
  partialStaleDays: number
}

export const DEFAULT_DELIVERY_REMINDER_SETTINGS: DeliveryReminderSettings = {
  orderLeadDays: 7,
  subcontractLeadDays: 3,
  partialStaleDays: 14,
}

export const DELIVERY_REMINDER_LIMITS = {
  orderLeadDays: { min: 0, max: 90 },
  subcontractLeadDays: { min: 0, max: 90 },
  partialStaleDays: { min: 1, max: 365 },
} as const

/** 已确认、尚未全部发货的主订单状态（交期提醒对象） */
export const ORDER_AWAITING_SHIPMENT_STATUSES: readonly OrderStatus[] = [
  'confirmed',
  'in_production',
  'production_complete_awaiting_qc',
  'in_rework',
  'qc_passed_awaiting_stock_in',
  'partially_stocked_awaiting_shipment',
  'stocked_awaiting_shipment',
  'partially_shipped',
]

/** 批次未发完判定要排除的终态（其余状态只要发过且没发完就算） */
export const ORDER_TERMINAL_STATUSES: readonly OrderStatus[] = [
  'order_archived',
  'closed',
  'cancelled',
  // 已合并：只剩保留单，源单不进部分发货/重点订单等任何看板口径
  'merged',
]

export type SubcontractStatus =
  | 'draft'
  | 'issued'
  | 'in_production'
  | 'qc'
  | 'delivered'
  | 'cancelled'

export const SUBCONTRACT_STATUS_LABELS: Record<SubcontractStatus, string> = {
  draft: '草稿',
  issued: '已下发',
  in_production: '生产中',
  qc: '质检中',
  delivered: '已交付',
  cancelled: '已取消',
}

/** 未交付、未取消的子合同状态（交期提醒对象） */
export const SUBCONTRACT_OPEN_STATUSES: readonly SubcontractStatus[] = [
  'draft',
  'issued',
  'in_production',
  'qc',
]

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/** 严格解析 YYYY-MM-DD（拒绝 2026-02-30 这类不存在的日期），返回 UTC 毫秒或 null */
export function parseDateOnly(value: string | null | undefined): number | null {
  if (!value) return null
  const m = DATE_RE.exec(value.trim())
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const ms = Date.UTC(y, mo - 1, d)
  const dt = new Date(ms)
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return null
  }
  return ms
}

/** to - from 的天数（同日 0，明日 1，昨日 -1）；任一日期无效返回 null */
export function daysBetween(from: string, to: string | null | undefined): number | null {
  const a = parseDateOnly(from)
  const b = parseDateOnly(to)
  if (a === null || b === null) return null
  return Math.round((b - a) / 86_400_000)
}

export type OrderDeliveryInput = {
  status: OrderStatus
  expectedShipDate: string | null
  totalSets: number
  shippedSets: number
}

/** 套数口径已发完（总套数 >0 且已发 >= 总量）；总套数为 0 时无法判断，按未发完处理 */
export function isFullyShippedBySets(totalSets: number, shippedSets: number): boolean {
  return totalSets > 0 && shippedSets >= totalSets
}

export function isOrderAwaitingShipment(input: OrderDeliveryInput): boolean {
  return (
    ORDER_AWAITING_SHIPMENT_STATUSES.includes(input.status) &&
    !isFullyShippedBySets(input.totalSets, input.shippedSets)
  )
}

/** 距预计出货日天数：负数 = 已逾期天数；无日期 / 不在提醒范围返回 null */
export function orderDaysUntilShip(input: OrderDeliveryInput, today: string): number | null {
  if (!isOrderAwaitingShipment(input)) return null
  return daysBetween(today, input.expectedShipDate)
}

export function isOrderOverdue(input: OrderDeliveryInput, today: string): boolean {
  const days = orderDaysUntilShip(input, today)
  return days !== null && days < 0
}

export function isOrderDueSoon(
  input: OrderDeliveryInput,
  today: string,
  leadDays: number,
): boolean {
  const days = orderDaysUntilShip(input, today)
  return days !== null && days >= 0 && days <= leadDays
}

/** 待发货但没填预计出货日：提醒不了，单独提示补录 */
export function isOrderMissingShipDate(input: OrderDeliveryInput): boolean {
  return isOrderAwaitingShipment(input) && parseDateOnly(input.expectedShipDate) === null
}

export type PartialShipmentInput = OrderDeliveryInput & {
  /** 未取消的发货批次数 */
  activeShipmentCount: number
  /** 上次发货活动日期（ship_date，缺省用批次创建日）；无批次为 null */
  lastShipmentDate: string | null
}

/** 已有发货批次但没发完 */
export function isPartiallyShippedUnfinished(input: PartialShipmentInput): boolean {
  return (
    !ORDER_TERMINAL_STATUSES.includes(input.status) &&
    input.activeShipmentCount > 0 &&
    input.totalSets > 0 &&
    input.shippedSets < input.totalSets
  )
}

/** 部分发货后停滞天数（距上次发货活动）；不适用返回 null */
export function partialStaleDays(input: PartialShipmentInput, today: string): number | null {
  if (!isPartiallyShippedUnfinished(input)) return null
  const days = daysBetween(input.lastShipmentDate ?? '', today)
  return days === null ? null : Math.max(0, days)
}

export function isPartialStale(
  input: PartialShipmentInput,
  today: string,
  staleDays: number,
): boolean {
  const days = partialStaleDays(input, today)
  return days !== null && days >= staleDays
}

export type SubcontractDeliveryInput = {
  status: SubcontractStatus
  expectedDelivery: string | null
}

export function isSubcontractOpen(status: SubcontractStatus): boolean {
  return SUBCONTRACT_OPEN_STATUSES.includes(status)
}

/** 距子合同交付日天数：负数 = 已逾期；已交付/取消/无日期返回 null */
export function subcontractDaysUntilDelivery(
  input: SubcontractDeliveryInput,
  today: string,
): number | null {
  if (!isSubcontractOpen(input.status)) return null
  return daysBetween(today, input.expectedDelivery)
}

export function isSubcontractOverdue(input: SubcontractDeliveryInput, today: string): boolean {
  const days = subcontractDaysUntilDelivery(input, today)
  return days !== null && days < 0
}

export function isSubcontractDueSoon(
  input: SubcontractDeliveryInput,
  today: string,
  leadDays: number,
): boolean {
  const days = subcontractDaysUntilDelivery(input, today)
  return days !== null && days >= 0 && days <= leadDays
}

export function isSubcontractMissingDeliveryDate(input: SubcontractDeliveryInput): boolean {
  return isSubcontractOpen(input.status) && parseDateOnly(input.expectedDelivery) === null
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

/** 把库里 / 外部传入的设置收敛到合法范围（读路径用，永不抛错） */
export function normalizeDeliveryReminderSettings(
  raw: Partial<Record<keyof DeliveryReminderSettings, unknown>> | null | undefined,
): DeliveryReminderSettings {
  const d = DEFAULT_DELIVERY_REMINDER_SETTINGS
  return {
    orderLeadDays: clampInt(
      raw?.orderLeadDays,
      DELIVERY_REMINDER_LIMITS.orderLeadDays.min,
      DELIVERY_REMINDER_LIMITS.orderLeadDays.max,
      d.orderLeadDays,
    ),
    subcontractLeadDays: clampInt(
      raw?.subcontractLeadDays,
      DELIVERY_REMINDER_LIMITS.subcontractLeadDays.min,
      DELIVERY_REMINDER_LIMITS.subcontractLeadDays.max,
      d.subcontractLeadDays,
    ),
    partialStaleDays: clampInt(
      raw?.partialStaleDays,
      DELIVERY_REMINDER_LIMITS.partialStaleDays.min,
      DELIVERY_REMINDER_LIMITS.partialStaleDays.max,
      d.partialStaleDays,
    ),
  }
}

export type DeliveryReminderSettingsParse =
  | { ok: true; settings: DeliveryReminderSettings }
  | { ok: false; error: string }

/** 表单提交校验（写路径用：非法输入明确报错，不静默钳制） */
export function parseDeliveryReminderSettings(input: {
  orderLeadDays: unknown
  subcontractLeadDays: unknown
  partialStaleDays: unknown
}): DeliveryReminderSettingsParse {
  const fields: Array<{
    key: keyof DeliveryReminderSettings
    label: string
    value: unknown
  }> = [
    { key: 'orderLeadDays', label: '订单提前提醒天数', value: input.orderLeadDays },
    { key: 'subcontractLeadDays', label: '子合同提前提醒天数', value: input.subcontractLeadDays },
    { key: 'partialStaleDays', label: '部分发货停滞天数', value: input.partialStaleDays },
  ]
  const settings = { ...DEFAULT_DELIVERY_REMINDER_SETTINGS }
  for (const f of fields) {
    const text = typeof f.value === 'string' ? f.value.trim() : f.value
    if (text === '' || text === null || text === undefined) {
      return { ok: false, error: `${f.label}不能为空` }
    }
    const n = Number(text)
    const { min, max } = DELIVERY_REMINDER_LIMITS[f.key]
    if (!Number.isInteger(n) || n < min || n > max) {
      return { ok: false, error: `${f.label}须为 ${min}–${max} 的整数` }
    }
    settings[f.key] = n
  }
  return { ok: true, settings }
}
