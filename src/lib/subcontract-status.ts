/**
 * 子订单（定制工单）状态中文标签。
 * 口径：拆单确认即视为已下发供应商，不再有单独下发/推进按钮；
 * 存量 draft 子订单同样按「已下发供应商」显示，不再提示待下发。
 */
export const SUBCONTRACT_STATUS_LABELS: Record<string, string> = {
  draft: '已下发供应商',
  issued: '已下发供应商',
  in_production: '生产中',
  qc: '质检中',
  delivered: '已交付',
  cancelled: '已作废',
}

export function subcontractStatusLabel(status: string): string {
  return SUBCONTRACT_STATUS_LABELS[status] ?? status
}
