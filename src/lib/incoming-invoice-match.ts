/**
 * 进项发票自动匹配规则（纯函数，可单测）。
 *
 * 用户确认的规则：
 * - 销方抬头匹配到已有供应商 → 供应商发票，并自动匹配订单
 *   （候选 = 该供应商经子合同参与的订单，按金额接近、订单未完结、
 *    日期接近打分排序；强候选自动选中，多候选预选最强可改，
 *    无候选不强行关联）；
 * - 匹配不到供应商 → 默认为费用发票，状态待确认（pending），
 *   管理员确认后才转 confirmed。
 */

import type { IncomingInvoiceType } from '@/lib/incoming-invoice-parse'

export type IncomingInvoiceStatus = 'pending' | 'confirmed'

/** 默认分类：匹配到供应商 → supplier/confirmed（核对保存即确认）；否则 expense/pending。 */
export function defaultClassification(matchedSupplier: boolean): {
  type: IncomingInvoiceType
  status: IncomingInvoiceStatus
} {
  return matchedSupplier
    ? { type: 'supplier', status: 'confirmed' }
    : { type: 'expense', status: 'pending' }
}

/**
 * 保存时落库状态：费用发票一律先 pending，等管理员在台账确认；
 * 供应商发票经核对保存即 confirmed。
 */
export function statusOnSave(type: IncomingInvoiceType): IncomingInvoiceStatus {
  return type === 'expense' ? 'pending' : 'confirmed'
}

export type OrderCandidateInput = {
  orderId: string
  orderCode: string
  orderTitle: string
  orderStatus: string
  orderCreatedAt: string // ISO date/datetime
  expectedShipDate: string | null // YYYY-MM-DD
  subcontractId: string
  subcontractCode: string
  subcontractStatus: string
  /** 子合同金额（分）；币种非 CNY 时不与发票金额比较 */
  subcontractAmountCents: number | null
  subcontractCurrency: string
  expectedDelivery: string | null
  deliveredAt: string | null
}

export type ScoredOrderCandidate = OrderCandidateInput & {
  score: number
  /** 金额是否接近（差额 ≤ max(1 元, 价税合计 1%)） */
  amountClose: boolean
  amountDiffCents: number | null
  reasons: string[]
}

export type OrderMatchResult = {
  candidates: ScoredOrderCandidate[]
  /** 自动选中/预选的订单；无候选为 null（不强行关联） */
  autoMatched: ScoredOrderCandidate | null
  /** strong = 恰好一个强候选自动选中；weak = 预选最强但需人工确认 */
  confidence: 'strong' | 'weak' | null
  /** 展示用依据，如「供应商+金额接近」 */
  basis: string | null
}

const OPEN_ORDER_STATUSES = new Set([
  'draft',
  'confirmed',
  'in_production',
  'partially_shipped',
])

/** 金额接近判定：差额不超过 1 元或价税合计的 1%（取大者）。 */
export function isAmountClose(totalCents: number, candidateCents: number): boolean {
  const diff = Math.abs(totalCents - candidateCents)
  return diff <= Math.max(100, Math.round(Math.abs(totalCents) * 0.01))
}

function daysBetween(a: string, b: string): number | null {
  const ta = Date.parse(a)
  const tb = Date.parse(b)
  if (Number.isNaN(ta) || Number.isNaN(tb)) return null
  return Math.abs(Math.round((ta - tb) / 86_400_000))
}

function scoreCandidate(
  c: OrderCandidateInput,
  invoice: { totalCents: number | null; invoiceDate: string | null },
): ScoredOrderCandidate {
  let score = 0
  const reasons: string[] = ['供应商']
  let amountClose = false
  let amountDiffCents: number | null = null

  // 金额接近程度（仅 CNY 子合同金额可与发票价税合计比较）
  if (
    invoice.totalCents !== null &&
    c.subcontractAmountCents !== null &&
    c.subcontractCurrency === 'CNY'
  ) {
    amountDiffCents = Math.abs(invoice.totalCents - c.subcontractAmountCents)
    amountClose = isAmountClose(invoice.totalCents, c.subcontractAmountCents)
    const ratio =
      invoice.totalCents !== 0 ? amountDiffCents / Math.abs(invoice.totalCents) : Infinity
    if (amountDiffCents === 0) {
      score += 50
      reasons.push('金额完全一致')
    } else if (amountClose) {
      score += 40
      reasons.push('金额接近')
    } else if (ratio <= 0.05) {
      score += 25
      reasons.push('金额相差 5% 内')
    } else if (ratio <= 0.1) {
      score += 10
      reasons.push('金额相差 10% 内')
    }
  }

  // 订单未完结优先；已发货次之；已关闭/取消靠后
  if (OPEN_ORDER_STATUSES.has(c.orderStatus)) {
    score += 20
    reasons.push('订单未完结')
  } else if (c.orderStatus === 'shipped') {
    score += 8
  }

  // 日期接近：子合同交付/预计交付、订单预计发货、订单创建，取最近者
  if (invoice.invoiceDate) {
    const dates = [c.deliveredAt, c.expectedDelivery, c.expectedShipDate, c.orderCreatedAt]
    const gaps = dates
      .map((d) => (d ? daysBetween(invoice.invoiceDate!, d) : null))
      .filter((g): g is number => g !== null)
    if (gaps.length) {
      const gap = Math.min(...gaps)
      if (gap <= 30) {
        score += 15
        reasons.push('日期接近')
      } else if (gap <= 90) {
        score += 8
        reasons.push('日期较近')
      } else if (gap <= 180) {
        score += 3
      }
    }
  }

  return { ...c, score, amountClose, amountDiffCents, reasons }
}

/**
 * 候选排序与自动匹配：
 * - 同一订单多个子合同时只保留得分最高的一条；
 * - 强候选 = 金额接近 + 订单未完结，且（只有一个候选或领先第二名 ≥15 分）；
 * - 有候选时预选最强者（strong 自动选中，weak 预选待人工确认）；
 * - 无候选 autoMatched = null，不强行关联。
 */
export function rankOrderCandidates(
  candidates: OrderCandidateInput[],
  invoice: { totalCents: number | null; invoiceDate: string | null },
): OrderMatchResult {
  const scored = candidates
    .map((c) => scoreCandidate(c, invoice))
    .sort((a, b) => b.score - a.score || a.orderCode.localeCompare(b.orderCode))

  const byOrder = new Map<string, ScoredOrderCandidate>()
  for (const c of scored) {
    if (!byOrder.has(c.orderId)) byOrder.set(c.orderId, c)
  }
  const ranked = [...byOrder.values()]

  if (ranked.length === 0) {
    return { candidates: [], autoMatched: null, confidence: null, basis: null }
  }

  const top = ranked[0]
  const second = ranked[1]
  const strong =
    top.amountClose &&
    OPEN_ORDER_STATUSES.has(top.orderStatus) &&
    (second === undefined || top.score - second.score >= 15)

  return {
    candidates: ranked,
    autoMatched: top,
    confidence: strong ? 'strong' : 'weak',
    basis: top.reasons.join('+'),
  }
}
