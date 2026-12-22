import {
  ORDER_STATUSES_ALLOW_INVOICE,
  type OrderStatus,
} from './order-status-workflow'
import { orderProgressStage } from './progress-dashboard'

/**
 * 订单详情顶部「地铁站」流程图推导。
 * 口径与进度台一致：主线位置由 orderProgressStage / 订单状态机决定，
 * 子订单、订纸、文稿、发货四站再叠加页面已加载的关联数据细化，
 * 不新造状态、不把未发生的环节标成完成。
 */

export type MetroStationState = 'done' | 'current' | 'todo' | 'alert'

export type MetroStation = {
  key: string
  label: string
  state: MetroStationState
  /** 站下小字：当前情况 + 可操作 / 待确认项 */
  note: string
  /** 点击跳转：页内锚点或页面路径 */
  href: string
}

export type MetroInput = {
  status: OrderStatus | string
  totalAmount: number | null
  totalSets: number
  shippedSets: number
  expectedShipDate?: string | null
  /** 今天 yyyy-mm-dd，用于逾期判断；不传则不判逾期 */
  today?: string
  subContracts: Array<{ status: string; amount: number | null }>
  unallocatedCount: number
  cardComponentCount: number
  paperOrders: Array<{ status: string; isStale: boolean }>
  artwork: { confirmed: number; draftPending: number; missingLabels: string[] }
  shipments: Array<{ status: string }>
}

/** 订单状态主线序号：越大越靠后（与状态机流转顺序一致） */
const STATUS_RANK: Record<string, number> = {
  draft: 0,
  confirmed: 1,
  in_production: 2,
  in_rework: 2,
  production_complete_awaiting_qc: 3,
  qc_passed_awaiting_stock_in: 4,
  partially_stocked_awaiting_shipment: 5,
  stocked_awaiting_shipment: 5,
  partially_shipped: 6,
  partially_completed_awaiting_payment: 7,
  fully_shipped_awaiting_payment: 7,
  shipped: 7,
  partially_paid: 8,
  paid_awaiting_tax_refund: 9,
  tax_refund_in_progress: 10,
  order_archived: 11,
}

export function deriveOrderMetroStations(input: MetroInput): MetroStation[] {
  const status = input.status
  const rank = STATUS_RANK[status] ?? -1
  const terminalBad = status === 'cancelled' || status === 'merged' || status === 'closed'
  const stage = orderProgressStage(status)
  const overdue =
    !!input.today &&
    !!input.expectedShipDate &&
    input.expectedShipDate.slice(0, 10) < input.today &&
    rank >= 1 &&
    rank < 7

  const stations: MetroStation[] = []

  // 1 订单确认
  stations.push({
    key: 'confirm',
    label: '订单确认',
    href: '#components',
    state: terminalBad ? 'alert' : status === 'draft' ? 'current' : 'done',
    note: terminalBad
      ? status === 'merged'
        ? '已合并到保留单'
        : status === 'cancelled'
          ? '订单已取消'
          : '订单已关闭'
      : status === 'draft'
        ? input.totalAmount === null
          ? '草稿待确认 · 金额待补'
          : '草稿，核对后确认订单'
        : input.totalAmount === null
          ? '已确认 · 金额待补'
          : '已确认',
  })

  // 2 子订单（定制工单）
  const subs = input.subContracts.filter((s) => s.status !== 'cancelled')
  const subDraft = subs.filter((s) => s.status === 'draft').length
  const subDelivered = subs.filter((s) => s.status === 'delivered').length
  stations.push({
    key: 'subcontract',
    label: '子订单',
    href: '#subcontracts',
    state:
      subs.length === 0
        ? rank >= 1
          ? 'current'
          : 'todo'
        : subDraft > 0 || input.unallocatedCount > 0
          ? 'current'
          : 'done',
    note:
      subs.length === 0
        ? rank >= 1
          ? '尚未拆单，可新建子订单'
          : '确认订单后拆单'
        : subDraft > 0
          ? `${subDraft} 张草稿待下发供应商`
          : input.unallocatedCount > 0
            ? `${input.unallocatedCount} 个部件未分配完`
            : subDelivered === subs.length
              ? `${subs.length} 张已全部交付`
              : `${subs.length} 张已下发`,
  })

  // 3 订纸
  const papers = input.paperOrders.filter((p) => p.status !== 'cancelled')
  // 已确认/已下单不再提示过期核对，只有草稿过期才报警
  const paperStale = papers.filter((p) => p.isStale && p.status === 'draft').length
  const paperDraft = papers.filter((p) => p.status === 'draft').length
  stations.push({
    key: 'paper',
    label: '订纸',
    href: '#paper-orders',
    state:
      input.cardComponentCount === 0
        ? 'done'
        : paperStale > 0
          ? 'alert'
          : papers.length === 0
            ? rank >= 1
              ? 'current'
              : 'todo'
            : paperDraft > 0
              ? 'current'
              : 'done',
    note:
      input.cardComponentCount === 0
        ? '无卡牌部件，无需订纸'
        : paperStale > 0
          ? `${paperStale} 张已过期，刷新数量后确认`
          : papers.length === 0
            ? rank >= 1
              ? '尚无订纸工单，可生成'
              : '确认订单后生成订纸工单'
            : paperDraft > 0
              ? `${paperDraft} 张草稿待确认`
              : `${papers.length} 张已确认/已下单`,
  })

  // 4 文稿确认
  const art = input.artwork
  const artMissing = art.missingLabels.length
  stations.push({
    key: 'artwork',
    label: '文稿确认',
    href: '#files',
    state:
      artMissing > 0 || (art.confirmed === 0 && rank >= 2)
        ? 'alert'
        : art.draftPending > 0
          ? 'current'
          : art.confirmed > 0
            ? 'done'
            : rank >= 1
              ? 'current'
              : 'todo',
    note:
      artMissing > 0
        ? `缺已确认印刷稿：${art.missingLabels.slice(0, 2).join('、')}${artMissing > 2 ? ` 等 ${artMissing} 处` : ''}`
        : art.draftPending > 0
          ? `${art.draftPending} 份新版待客户确认生产版`
          : art.confirmed > 0
            ? '印刷稿已确认生产版'
            : '尚无已确认印刷稿，可上传/带入',
  })

  // 5 生产（含质检入库，与进度台 production/qc/awaiting_ship 对齐）
  stations.push({
    key: 'production',
    label: '生产',
    href: '#subcontracts',
    state:
      status === 'in_rework'
        ? 'alert'
        : rank >= 4
          ? 'done'
          : rank >= 1
            ? 'current'
            : 'todo',
    note:
      status === 'in_rework'
        ? '返工中，质检未通过'
        : status === 'in_production'
          ? '生产中 / 备料中'
          : status === 'production_complete_awaiting_qc'
            ? '生产完成，待质检'
            : rank >= 4
              ? '质检完成，已入库/待发货'
              : status === 'confirmed'
                ? stage === 'sample_pending' || stage === 'sample_confirm'
                  ? '打样环节完成后排产'
                  : '已确认，待排产（推进状态）'
                : '确认订单后排产',
  })

  // 6 发货
  const shipException = input.shipments.some((s) => s.status === 'exception')
  const fullyShipped = input.totalSets > 0 && input.shippedSets >= input.totalSets
  stations.push({
    key: 'shipment',
    label: '发货',
    href: '#shipments',
    state: shipException
      ? 'alert'
      : fullyShipped || rank >= 7
        ? 'done'
        : rank >= 5
          ? 'current'
          : 'todo',
    note: shipException
      ? '有发货批次异常，点开处理'
      : fullyShipped || rank >= 7
        ? `已发货 ${input.shippedSets.toLocaleString()} / ${input.totalSets.toLocaleString()} 套`
        : input.shippedSets > 0
          ? `已发 ${input.shippedSets.toLocaleString()} / ${input.totalSets.toLocaleString()} 套，可继续发货`
          : rank >= 5
            ? '已入库，可创建发货批次'
            : overdue
              ? `预计出货 ${input.expectedShipDate!.slice(0, 10)} 已逾期`
              : '生产入库后发货',
  })

  // 7 开票（按状态机允许开票区间；系统无单独开票完成标记，不假装已开）
  const canInvoice = ORDER_STATUSES_ALLOW_INVOICE.has(status as OrderStatus)
  stations.push({
    key: 'invoice',
    label: '开票',
    href: '#shipments',
    state: rank >= 9 ? 'done' : canInvoice ? 'current' : 'todo',
    note:
      rank >= 9
        ? '已过开票阶段'
        : canInvoice
          ? '可开票：在发货批次里开票/出单证'
          : '质检完成后可开票',
  })

  // 8 收款
  stations.push({
    key: 'payment',
    label: '收款',
    href: '/finance',
    state:
      rank >= 9
        ? 'done'
        : status === 'partially_paid' || rank === 7
          ? 'current'
          : 'todo',
    note:
      rank >= 9
        ? '已收款'
        : status === 'partially_paid'
          ? '部分收款，余款待收（财务页核销）'
          : rank === 7
            ? '已发货待收款（财务页核销）'
            : '发货后收款',
  })

  // 9 退税
  stations.push({
    key: 'tax',
    label: '退税',
    href: '/tax-rebates',
    state:
      status === 'order_archived'
        ? 'done'
        : status === 'tax_refund_in_progress' || status === 'paid_awaiting_tax_refund'
          ? 'current'
          : 'todo',
    note:
      status === 'order_archived'
        ? '退税完成，订单归档'
        : status === 'tax_refund_in_progress'
          ? '退税申报中'
          : status === 'paid_awaiting_tax_refund'
            ? '已收款，待退税申报'
            : '收款后申报退税',
  })

  return stations
}
