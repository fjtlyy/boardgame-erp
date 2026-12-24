/**
 * 主订单状态机（与 erp.order_status 枚举一致，单枚举方案 A）。
 * 合法跳转由此表驱动；发货、归档等场景另见辅助常量。
 */

export type OrderStatus =
  | 'draft'
  | 'confirmed'
  | 'in_production'
  | 'production_complete_awaiting_qc'
  | 'in_rework'
  | 'qc_passed_awaiting_stock_in'
  | 'partially_stocked_awaiting_shipment'
  | 'stocked_awaiting_shipment'
  | 'partially_shipped'
  | 'partially_completed_awaiting_payment'
  | 'fully_shipped_awaiting_payment'
  | 'partially_paid'
  | 'paid_awaiting_tax_refund'
  | 'tax_refund_in_progress'
  | 'order_archived'
  | 'closed'
  | 'cancelled'
  | 'merged'
  /** @deprecated 迁移后请使用 fully_shipped_awaiting_payment；仅兼容读库 */
  | 'shipped'

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  draft: '草稿',
  confirmed: '已确认 / 待排产',
  in_production: '生产中 / 备料中',
  production_complete_awaiting_qc: '生产完成 / 待质检',
  in_rework: '返工中',
  qc_passed_awaiting_stock_in: '质检完成 / 待入库',
  partially_stocked_awaiting_shipment: '部分入库 / 待发货',
  stocked_awaiting_shipment: '已入库 / 待发货',
  partially_shipped: '部分发货',
  partially_completed_awaiting_payment: '部分完成 / 待收款',
  fully_shipped_awaiting_payment: '全部发货 / 待收款',
  partially_paid: '部分收款',
  paid_awaiting_tax_refund: '已收款 / 待退税申报',
  tax_refund_in_progress: '退税申报中',
  order_archived: '退税完成 / 订单归档',
  closed: '已关闭（终止）',
  cancelled: '已取消',
  merged: '已合并到其他订单',
  shipped: '已全部发货（旧）',
}

/** 允许创建发货批次的主订单状态 */
export const ORDER_STATUSES_ALLOW_SHIPMENT: ReadonlySet<OrderStatus> = new Set([
  'stocked_awaiting_shipment',
  'partially_stocked_awaiting_shipment',
  'partially_shipped',
  /** 历史数据或未跑迁移时的读兼容 */
  'shipped',
])

/** 允许新建拆单（子合同）— 入库前可调整分配 */
export const ORDER_STATUSES_ALLOW_SUBCONTRACT: ReadonlySet<OrderStatus> = new Set([
  'draft',
  'confirmed',
  'in_production',
  'production_complete_awaiting_qc',
  'in_rework',
])

/** 允许导出「开票样式/要求」文档（从质检完成起，到退税完成前） */
export const ORDER_STATUSES_ALLOW_INVOICE: ReadonlySet<OrderStatus> = new Set([
  'qc_passed_awaiting_stock_in',
  'partially_stocked_awaiting_shipment',
  'stocked_awaiting_shipment',
  'partially_shipped',
  'partially_completed_awaiting_payment',
  'fully_shipped_awaiting_payment',
  'partially_paid',
  'paid_awaiting_tax_refund',
  'tax_refund_in_progress',
  // 兼容历史
  'shipped',
])

const TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  draft: ['confirmed', 'cancelled'],
  confirmed: ['in_production', 'cancelled'],
  in_production: ['production_complete_awaiting_qc', 'cancelled'],
  production_complete_awaiting_qc: ['qc_passed_awaiting_stock_in', 'in_rework', 'closed', 'cancelled'],
  in_rework: ['production_complete_awaiting_qc', 'cancelled'],
  qc_passed_awaiting_stock_in: ['partially_stocked_awaiting_shipment', 'stocked_awaiting_shipment', 'cancelled'],
  partially_stocked_awaiting_shipment: ['stocked_awaiting_shipment', 'cancelled'],
  stocked_awaiting_shipment: ['cancelled'],
  partially_shipped: ['partially_completed_awaiting_payment', 'closed', 'cancelled'],
  partially_completed_awaiting_payment: ['partially_paid', 'paid_awaiting_tax_refund'],
  fully_shipped_awaiting_payment: ['partially_paid', 'paid_awaiting_tax_refund'],
  partially_paid: ['paid_awaiting_tax_refund'],
  paid_awaiting_tax_refund: ['tax_refund_in_progress'],
  tax_refund_in_progress: ['order_archived', 'paid_awaiting_tax_refund'],
  order_archived: [],
  closed: [],
  cancelled: [],
  merged: [],
  shipped: ['fully_shipped_awaiting_payment'],
}

/**
 * 订单终态统一集合（唯一出处）：归档/关闭/取消/已合并。
 * 所有提醒、统计、看板、筛选的排除谓词都从这里派生——2026-12-24 事故：
 * 首页缺稿提醒自带排除名单漏了后加的 merged，已合并订单被误报缺稿。
 * 新增终态只改这里，禁止各处再手写名单。
 */
export const ORDER_TERMINAL_ORDER_STATUSES: readonly OrderStatus[] = [
  'order_archived',
  'closed',
  'cancelled',
  'merged',
]

/** 默认列表/统计口径隐藏的状态：已取消 + 已合并（合并后只剩保留单）。 */
export const ORDER_HIDDEN_STATUSES: readonly OrderStatus[] = ['cancelled', 'merged']

export function isTerminalOrderStatus(status: OrderStatus | string): boolean {
  return (ORDER_TERMINAL_ORDER_STATUSES as readonly string[]).includes(status)
}

export function allowedOrderTransitions(from: OrderStatus): readonly OrderStatus[] {
  return TRANSITIONS[from] ?? []
}

export function canTransitionOrderStatus(from: OrderStatus, to: OrderStatus): boolean {
  return (TRANSITIONS[from] ?? []).includes(to)
}

export function orderStatusIsEditable(status: OrderStatus): boolean {
  return status === 'draft'
}

export type OrderStatusBadgeVariant = 'secondary' | 'success' | 'warn' | 'info' | 'destructive'

export function orderStatusBadgeVariant(status: OrderStatus): OrderStatusBadgeVariant {
  switch (status) {
    case 'draft':
      return 'secondary'
    case 'cancelled':
    case 'merged':
    case 'closed':
      return 'destructive'
    case 'order_archived':
      return 'success'
    case 'partially_shipped':
    case 'fully_shipped_awaiting_payment':
    case 'partially_completed_awaiting_payment':
    case 'partially_paid':
    case 'shipped':
      return 'warn'
    default:
      return 'info'
  }
}
