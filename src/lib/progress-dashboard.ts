import type { OrderStatus } from './order-status-workflow'
import type { SampleStatus } from './sample-order'

export const ORDER_PROGRESS_STAGES = [
  { key: 'confirm', label: '待确认' },
  { key: 'sample_pending', label: '待打样' },
  { key: 'sample_confirm', label: '打样确认' },
  { key: 'production', label: '生产中' },
  { key: 'qc', label: '质检' },
  { key: 'awaiting_ship', label: '待出货' },
  { key: 'shipped', label: '已出货' },
  { key: 'paid', label: '已收款' },
] as const
export type OrderProgressStage = (typeof ORDER_PROGRESS_STAGES)[number]['key']

export const SAMPLE_PROGRESS_STAGES = [
  { key: 'pending', label: '待打样' },
  { key: 'sampling', label: '打样中' },
  { key: 'shipped', label: '待客户确认' },
  { key: 'confirmed', label: '已确认' },
] as const

export type ProgressHealth = 'red' | 'amber' | 'green'
export type ProgressAlert = 'overdue' | 'due3' | 'stuck7' | 'missing_artwork' | 'unpaid'

export function orderProgressStage(
  status: OrderStatus | string,
  linkedSampleStatus?: SampleStatus | string | null,
): OrderProgressStage | null {
  switch (status) {
    case 'draft': return 'confirm'
    case 'confirmed':
      if (linkedSampleStatus === 'pending' || linkedSampleStatus === 'sampling') return 'sample_pending'
      if (linkedSampleStatus === 'shipped') return 'sample_confirm'
      return 'production'
    case 'in_production':
    case 'in_rework': return 'production'
    case 'production_complete_awaiting_qc': return 'qc'
    case 'qc_passed_awaiting_stock_in':
    case 'partially_stocked_awaiting_shipment':
    case 'stocked_awaiting_shipment': return 'awaiting_ship'
    case 'partially_shipped':
    case 'partially_completed_awaiting_payment':
    case 'fully_shipped_awaiting_payment':
    case 'partially_paid':
    case 'shipped': return 'shipped'
    case 'paid_awaiting_tax_refund':
    case 'tax_refund_in_progress':
    case 'order_archived': return 'paid'
    default: return null
  }
}

export function isUnpaidOrderStatus(status: string): boolean {
  return ['partially_completed_awaiting_payment', 'fully_shipped_awaiting_payment', 'partially_paid'].includes(status)
}

export function daysBetweenDates(from: string, to: string | null | undefined): number | null {
  if (!to) return null
  const a = Date.parse(`${from.slice(0, 10)}T00:00:00Z`)
  const b = Date.parse(`${to.slice(0, 10)}T00:00:00Z`)
  if (Number.isNaN(a) || Number.isNaN(b)) return null
  return Math.round((b - a) / 86400000)
}

export type ProgressAssessment = {
  health: ProgressHealth
  alerts: ProgressAlert[]
  reason: string
  daysUntilDue: number | null
  stageDays: number | null
}

export function assessProgress(input: {
  today: string
  dueDate?: string | null
  stageSince?: string | null
  active: boolean
  missingArtwork?: boolean
  unpaid?: boolean
  blocker?: string | null
}): ProgressAssessment {
  const daysUntilDue = daysBetweenDates(input.today, input.dueDate)
  const since = input.stageSince ? daysBetweenDates(input.stageSince.slice(0, 10), input.today) : null
  const stageDays = since === null ? null : Math.max(0, since)
  const alerts: ProgressAlert[] = []
  if (input.active && daysUntilDue !== null && daysUntilDue < 0) alerts.push('overdue')
  else if (input.active && daysUntilDue !== null && daysUntilDue <= 3) alerts.push('due3')
  if (input.active && stageDays !== null && stageDays >= 7) alerts.push('stuck7')
  if (input.active && input.missingArtwork) alerts.push('missing_artwork')
  if (input.unpaid) alerts.push('unpaid')
  const health: ProgressHealth = alerts.includes('overdue') ? 'red' : alerts.length ? 'amber' : 'green'
  const derived = alerts.includes('overdue')
    ? `已逾期 ${Math.abs(daysUntilDue ?? 0)} 天`
    : alerts.includes('missing_artwork')
      ? '缺已确认印刷稿件'
      : alerts.includes('stuck7')
        ? `当前阶段已停留 ${stageDays} 天`
        : alerts.includes('due3')
          ? daysUntilDue === 0 ? '今天到期' : `${daysUntilDue} 天内到期`
          : alerts.includes('unpaid')
            ? '已出货待收款'
            : '进度正常'
  return { health, alerts, reason: input.blocker?.trim() || derived, daysUntilDue, stageDays }
}

export function progressStageIndex(stage: OrderProgressStage): number {
  return ORDER_PROGRESS_STAGES.findIndex((s) => s.key === stage)
}
export function sampleStageIndex(status: string): number {
  return SAMPLE_PROGRESS_STAGES.findIndex((s) => s.key === status)
}
