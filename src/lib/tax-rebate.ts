/**
 * 出口退税跟踪核心纯函数：应退估算口径、状态流转校验、逾期分级、
 * 月份汇总与 Excel 导出。不碰 DB，可单测；服务端编排在 src/server/tax-rebate.ts。
 *
 * 口径约定（界面与导出同步标注）：
 * - 应退税额为「估算」= min(关联进项专票可抵扣税额合计,
 *   出口金额折人民币 × 退税率)，以税务机关核定为准，不作申报依据。
 *   缺出口金额/汇率/退税率，或尚未关联专票（可抵扣为 0）时估算为空，
 *   不用 0 冒充「应退为零」；退税率明确为 0 时估算为 0。
 * - 退税到账独立列示，不自动计入订单利润与应收（利润测算的成本为含税口径，
 *   再计入退税会重复）；代理服务费单独记录，不从到账金额中自动扣除。
 * - 金额一律整数分；退税率为小数（0.13 = 13%，numeric(6,4) 精度 0.01%）。
 * - 状态只能逐级流转（待申报→已申报→已审核→已到账），可逐级退回修正
 *   （退回时清掉后续日期/金额，审计留痕）；异常可从到账前任一状态进入、
 *   退回待申报/已申报/已审核处理，不能由异常直接跳到已到账，
 *   已到账不能直接转异常（先逐级退回再处理）。
 */

import { isValidDateOnly } from '@/lib/ar-ap'

export type RebateStatus = 'pending' | 'declared' | 'reviewed' | 'received' | 'exception'

export const REBATE_STATUS_LABELS: Record<RebateStatus, string> = {
  pending: '待申报',
  declared: '已申报',
  reviewed: '已审核',
  received: '已到账',
  exception: '异常',
}

export const REBATE_FORMULA_NOTE =
  '应退税额（估算）= min(关联专票可抵扣税额合计, 出口金额折人民币 × 退税率)，以税务机关核定为准；' +
  '退税到账独立列示，不自动计入订单利润/应收，避免与含税成本重复计。'

const DAY_MS = 86_400_000
const STATUS_RANK: Record<Exclude<RebateStatus, 'exception'>, number> = {
  pending: 0,
  declared: 1,
  reviewed: 2,
  received: 3,
}

/** 出口金额折人民币分：缺金额/汇率返回 null（CNY 汇率固定 1 由服务端传入） */
export function exportCnyCents(
  exportAmountCents: number | null,
  rateToCny: number | null,
): number | null {
  if (exportAmountCents === null || rateToCny === null) return null
  if (!Number.isInteger(exportAmountCents) || exportAmountCents < 0) return null
  if (!Number.isFinite(rateToCny) || rateToCny <= 0) return null
  return Math.round(exportAmountCents * rateToCny)
}

/**
 * 应退估算（分）：min(可抵扣税额, 出口折人民币 × 退税率)，四舍五入到分。
 * 可抵扣 ≤ 0（未关联专票/红字冲完）、缺折人民币金额或缺退税率时返回 null。
 */
export function estimateRebateCents(input: {
  deductibleTaxCents: number
  exportCnyCents: number | null
  rebateRate: number | null
}): number | null {
  if (input.exportCnyCents === null || input.rebateRate === null) return null
  if (!Number.isFinite(input.rebateRate) || input.rebateRate < 0 || input.rebateRate > 1) {
    return null
  }
  if (input.deductibleTaxCents <= 0) return null
  const byRate = Math.round(input.exportCnyCents * input.rebateRate)
  return Math.min(input.deductibleTaxCents, byRate)
}

/** 按 HS 编码最长前缀匹配维护表税率；无匹配返回 null（服务端再落全局默认） */
export function matchHsRate(
  hsCode: string | null,
  rates: Array<{ hsCode: string; rebateRate: number }>,
): { hsCode: string; rebateRate: number } | null {
  if (!hsCode) return null
  const code = hsCode.replace(/\D/g, '')
  if (!code) return null
  let best: { hsCode: string; rebateRate: number } | null = null
  for (const r of rates) {
    if (code.startsWith(r.hsCode) && (!best || r.hsCode.length > best.hsCode.length)) {
      best = r
    }
  }
  return best
}

// ─── 状态流转与字段勾稽校验 ──────────────────────────────────────────────────

export type RebateRecordInput = {
  status: RebateStatus
  exportDate: string | null
  declaredOn: string | null
  reviewedOn: string | null
  receivedOn: string | null
  receivedAmountCents: number | null
  agentFeeCents: number
  exportAmountCents: number | null
  rebateRate: number | null
  note: string | null
}

/** 状态流转是否允许：同状态修正、逐级进/退、到账前转异常、异常退回处理 */
export function isTransitionAllowed(from: RebateStatus, to: RebateStatus): boolean {
  if (from === to) return true
  if (to === 'exception') return from !== 'received'
  if (from === 'exception') return to !== 'received'
  return Math.abs(STATUS_RANK[from] - STATUS_RANK[to]) === 1
}

/**
 * 服务端保存校验（新建 prevStatus=null 只能待申报/异常起步）：
 * 返回错误列表，空数组=通过。规则：不跳级；各状态日期/金额齐全且不乱填；
 * 日期先后有序且申报/审核/到账不晚于今天；异常必须备注；
 * 到账必须填到账金额与日期。
 */
export function validateRebateRecord(
  input: RebateRecordInput,
  prevStatus: RebateStatus | null,
  today: string,
): string[] {
  const errors: string[] = []
  const { status } = input

  if (prevStatus === null) {
    if (status !== 'pending' && status !== 'exception') {
      errors.push('新建退税记录只能从待申报（或异常）开始，不能直接跳到已申报/已审核/已到账')
    }
  } else if (!isTransitionAllowed(prevStatus, status)) {
    errors.push(
      `状态不能从「${REBATE_STATUS_LABELS[prevStatus]}」直接跳到「${REBATE_STATUS_LABELS[status]}」，请逐级流转`,
    )
  }

  const dateFields: Array<[string, string | null]> = [
    ['出口日期', input.exportDate],
    ['申报日期', input.declaredOn],
    ['审核日期', input.reviewedOn],
    ['到账日期', input.receivedOn],
  ]
  for (const [label, v] of dateFields) {
    if (v !== null && !isValidDateOnly(v)) errors.push(`${label}不合法：${v}`)
  }
  for (const [label, v] of dateFields.slice(1)) {
    if (v !== null && isValidDateOnly(v) && v > today) {
      errors.push(`${label}不能晚于今天（${today}）`)
    }
  }
  const order: Array<[string, string | null, string, string | null]> = [
    ['出口日期', input.exportDate, '申报日期', input.declaredOn],
    ['申报日期', input.declaredOn, '审核日期', input.reviewedOn],
    ['审核日期', input.reviewedOn, '到账日期', input.receivedOn],
    ['申报日期', input.declaredOn, '到账日期', input.receivedOn],
  ]
  for (const [aLabel, a, bLabel, b] of order) {
    if (a && b && isValidDateOnly(a) && isValidDateOnly(b) && b < a) {
      errors.push(`${bLabel}（${b}）不能早于${aLabel}（${a}）`)
    }
  }

  const need = (cond: boolean, msg: string) => {
    if (!cond) errors.push(msg)
  }
  if (status === 'pending') {
    need(!input.declaredOn && !input.reviewedOn && !input.receivedOn && input.receivedAmountCents === null,
      '待申报不能填申报/审核/到账日期与到账金额')
  } else if (status === 'declared') {
    need(!!input.declaredOn, '已申报必须填申报日期')
    need(!input.reviewedOn && !input.receivedOn && input.receivedAmountCents === null,
      '已申报不能填审核/到账日期与到账金额')
  } else if (status === 'reviewed') {
    need(!!input.declaredOn, '已审核必须填申报日期')
    need(!!input.reviewedOn, '已审核必须填审核日期')
    need(!input.receivedOn && input.receivedAmountCents === null,
      '已审核不能填到账日期与到账金额')
  } else if (status === 'received') {
    need(!!input.declaredOn, '已到账必须填申报日期')
    need(!!input.reviewedOn, '已到账必须填审核日期')
    need(!!input.receivedOn, '已到账必须填到账日期')
    need(input.receivedAmountCents !== null && input.receivedAmountCents > 0,
      '已到账必须填到账金额（大于 0）')
  } else if (status === 'exception') {
    need(!!input.note?.trim(), '异常状态必须填写备注说明原因')
    need((input.receivedOn === null) === (input.receivedAmountCents === null),
      '异常状态下到账日期与到账金额须同时填或同时不填')
    if (input.receivedAmountCents !== null) {
      need(input.receivedAmountCents > 0, '到账金额须大于 0')
    }
  }

  if (!Number.isInteger(input.agentFeeCents) || input.agentFeeCents < 0) {
    errors.push('代理服务费须为不小于 0 的金额')
  }
  if (
    input.exportAmountCents !== null &&
    (!Number.isInteger(input.exportAmountCents) || input.exportAmountCents < 0)
  ) {
    errors.push('出口金额须为不小于 0 的金额')
  }
  if (
    input.rebateRate !== null &&
    (!Number.isFinite(input.rebateRate) || input.rebateRate < 0 || input.rebateRate > 1)
  ) {
    errors.push('退税率须在 0%–100% 之间')
  }
  if (input.receivedAmountCents !== null && !Number.isInteger(input.receivedAmountCents)) {
    errors.push('到账金额须为整数分')
  }
  return errors
}

// ─── 逾期分级（待申报）────────────────────────────────────────────────────────

export type RebateUrgency = 'none' | 'warn' | 'overdue'

/** 出口后天数（today − exportDate）；缺/非法日期返回 null */
export function daysSinceExport(exportDate: string | null, today: string): number | null {
  if (!exportDate || !isValidDateOnly(exportDate) || !isValidDateOnly(today)) return null
  const a = Date.parse(`${exportDate}T00:00:00Z`)
  const b = Date.parse(`${today}T00:00:00Z`)
  return Math.round((b - a) / DAY_MS)
}

/**
 * 待申报逾期分级：出口后超过 warnDays 天标黄（warn），
 * 超过 overdueDays 天标红（overdue）；非待申报/缺出口日期不提醒。
 */
export function rebateUrgency(input: {
  status: RebateStatus
  exportDate: string | null
  today: string
  warnDays: number
  overdueDays: number
}): { level: RebateUrgency; days: number | null } {
  const days = daysSinceExport(input.exportDate, input.today)
  if (input.status !== 'pending' || days === null) return { level: 'none', days }
  if (days > input.overdueDays) return { level: 'overdue', days }
  if (days > input.warnDays) return { level: 'warn', days }
  return { level: 'none', days }
}

// ─── 月份汇总 ────────────────────────────────────────────────────────────────

export type RebateSummaryRow = {
  status: RebateStatus
  exportDate: string | null
  estimatedRebateCents: number | null
  receivedAmountCents: number | null
  agentFeeCents: number
}

export type RebateMonthSummary = {
  /** YYYY-MM；出口日期未填归入 '未知月份' */
  month: string
  count: number
  /** 应退估算合计（分，仅计有估算的记录） */
  estimatedCents: number
  estimatedCount: number
  /** 已申报估算合计：状态已申报/已审核/已到账的估算额 */
  declaredCents: number
  /** 已到账实际合计 */
  receivedCents: number
  /** 未退 = 应退估算 − 已到账实际（可为负，表示实际到账超过估算） */
  outstandingCents: number
  agentFeeCents: number
  pendingCount: number
  exceptionCount: number
}

/** 按出口月份汇总（月份倒序，未知月份排最后） */
export function summarizeByMonth(rows: RebateSummaryRow[]): RebateMonthSummary[] {
  const map = new Map<string, RebateMonthSummary>()
  for (const r of rows) {
    const month =
      r.exportDate && isValidDateOnly(r.exportDate) ? r.exportDate.slice(0, 7) : '未知月份'
    const s =
      map.get(month) ??
      ({
        month,
        count: 0,
        estimatedCents: 0,
        estimatedCount: 0,
        declaredCents: 0,
        receivedCents: 0,
        outstandingCents: 0,
        agentFeeCents: 0,
        pendingCount: 0,
        exceptionCount: 0,
      } satisfies RebateMonthSummary)
    s.count += 1
    if (r.estimatedRebateCents !== null) {
      s.estimatedCents += r.estimatedRebateCents
      s.estimatedCount += 1
      if (r.status === 'declared' || r.status === 'reviewed' || r.status === 'received') {
        s.declaredCents += r.estimatedRebateCents
      }
    }
    if (r.status === 'received' && r.receivedAmountCents !== null) {
      s.receivedCents += r.receivedAmountCents
    }
    s.agentFeeCents += r.agentFeeCents
    if (r.status === 'pending') s.pendingCount += 1
    if (r.status === 'exception') s.exceptionCount += 1
    map.set(month, s)
  }
  for (const s of map.values()) s.outstandingCents = s.estimatedCents - s.receivedCents
  return [...map.values()].sort((a, b) =>
    a.month === '未知月份' ? 1 : b.month === '未知月份' ? -1 : b.month.localeCompare(a.month),
  )
}

// ─── Excel 导出（SpreadsheetML .xls，沿用应收应付方式）───────────────────────

function esc(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return ''
  return String(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function cell(v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === '')
    return '<Cell><Data ss:Type="String"></Data></Cell>'
  if (typeof v === 'number' && Number.isFinite(v))
    return `<Cell><Data ss:Type="Number">${v}</Data></Cell>`
  return `<Cell><Data ss:Type="String">${esc(v)}</Data></Cell>`
}

const xrow = (cells: Array<string | number | null | undefined>) =>
  `<Row>${cells.map(cell).join('')}</Row>`
const sheet = (name: string, rows: string[]) =>
  `<Worksheet ss:Name="${esc(name)}"><Table>${rows.join('')}</Table></Worksheet>`
const yuan = (cents: number | null) => (cents === null ? null : cents / 100)

export type RebateExportRow = {
  customsNo: string | null
  contractNo: string | null
  orderCode: string
  orderTitle: string
  customerName: string
  shipmentCode: string
  exportDate: string | null
  currency: string
  exportAmountCents: number | null
  rateToCny: number | null
  exportCnyCents: number | null
  hsCode: string | null
  rebateRate: number | null
  rebateRateSource: string | null
  deductibleTaxCents: number
  estimatedRebateCents: number | null
  status: RebateStatus
  declaredOn: string | null
  reviewedOn: string | null
  receivedOn: string | null
  receivedAmountCents: number | null
  agentFeeCents: number
  invoiceNumbers: string[]
  urgency: RebateUrgency
  daysSinceExport: number | null
  note: string | null
}

export function buildTaxRebateExcelXml(input: {
  rows: RebateExportRow[]
  filterNote: string
}): string {
  const detail = [
    xrow([`出口退税跟踪（${input.filterNote}）`]),
    xrow([REBATE_FORMULA_NOTE]),
    xrow([
      '报关单号', '合同号', '订单号', '订单标题', '客户', '发货批次', '出口日期',
      '出口币种', '出口金额', '汇率快照', '出口金额折人民币', 'HS编码', '退税率',
      '退税率来源', '关联专票可抵扣税额', '应退税额（估算）', '状态', '申报日期',
      '审核日期', '到账日期', '实际到账金额', '代理服务费', '关联专票号',
      '出口后天数', '逾期提醒', '备注',
    ]),
    ...input.rows.map((r) =>
      xrow([
        r.customsNo, r.contractNo, r.orderCode, r.orderTitle, r.customerName,
        r.shipmentCode, r.exportDate, r.currency, yuan(r.exportAmountCents),
        r.rateToCny, yuan(r.exportCnyCents), r.hsCode,
        r.rebateRate === null ? null : `${(r.rebateRate * 100).toFixed(2)}%`,
        r.rebateRateSource, yuan(r.deductibleTaxCents),
        yuan(r.estimatedRebateCents), REBATE_STATUS_LABELS[r.status],
        r.declaredOn, r.reviewedOn, r.receivedOn, yuan(r.receivedAmountCents),
        yuan(r.agentFeeCents), r.invoiceNumbers.join('；'), r.daysSinceExport,
        r.urgency === 'overdue' ? '标红：超期未申报' : r.urgency === 'warn' ? '标黄：待申报提醒' : '',
        r.note,
      ]),
    ),
  ]
  const months = summarizeByMonth(input.rows)
  const summary = [
    xrow(['按出口月份汇总（应退/已申报为估算口径，已到账为实际金额）']),
    xrow([REBATE_FORMULA_NOTE]),
    xrow([
      '出口月份', '记录数', '应退（估算）', '其中已申报（估算）', '已到账（实际）',
      '未退（估算−到账）', '代理服务费', '待申报数', '异常数', '无估算记录数',
    ]),
    ...months.map((m) =>
      xrow([
        m.month, m.count, yuan(m.estimatedCents), yuan(m.declaredCents),
        yuan(m.receivedCents), yuan(m.outstandingCents), yuan(m.agentFeeCents),
        m.pendingCount, m.exceptionCount, m.count - m.estimatedCount,
      ]),
    ),
  ]
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<?mso-application progid="Excel.Sheet"?>',
    '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">',
    sheet('退税明细', detail),
    sheet('月份汇总', summary),
    '</Workbook>',
  ].join('\n')
}
