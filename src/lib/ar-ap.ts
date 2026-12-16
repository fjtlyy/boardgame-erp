/**
 * 应收应付对账核心纯函数：到期日/账龄、核销校验、汇总口径、
 * 对账单构建与 Excel 导出。不碰 DB，可单测；服务端编排在 src/server/ar-ap.ts。
 *
 * 口径约定（界面与导出同步标注）：
 * - 应收默认按订单总金额全额（非取消、非草稿）；可切换「出口单证已出金额」
 *   口径（各批次报关单草稿总价之和），分批出货未出部分不计入该口径。
 * - 应付按子合同金额优先；供应商无子合同时用供应商进项发票价税合计兜底。
 *   进项发票只作对账参考（已开票未付/已付未开票差异提示），
 *   不与子合同重复计入应付余额（沿用利润测算防重复口径）。
 * - 核销金额为付款币种分；核销目标币种必须与付款币种一致，
 *   核销合计不得超过付款总额，单据累计核销不得超过单据金额（超额拒绝）。
 * - 到期日：应收 = 预计出货日 + 客户账期；应付 = 子合同交付日 + 供应商账期。
 *   缺日期时到期日为空，账龄记「未知」不算逾期，界面提示补录。
 * - 金额一律整数分；多币种分币种汇总，折人民币需汇率齐全才合并。
 */

export type AgingBucket = 'not_due' | 'd0_30' | 'd31_60' | 'd61_90' | 'd90_plus' | 'unknown'

export const AGING_LABELS: Record<AgingBucket, string> = {
  not_due: '未到期',
  d0_30: '逾期0-30天',
  d31_60: '逾期31-60天',
  d61_90: '逾期61-90天',
  d90_plus: '逾期90天以上',
  unknown: '到期日未知',
}

const DAY_MS = 86_400_000

function parseDateOnly(v: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v)
  if (!m) return null
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  const d = new Date(t)
  // 拒绝 2026-99-99 这类被 Date 归一化的非法日期
  if (
    d.getUTCFullYear() !== Number(m[1]) ||
    d.getUTCMonth() !== Number(m[2]) - 1 ||
    d.getUTCDate() !== Number(m[3])
  ) {
    return null
  }
  return t
}

export function isValidDateOnly(v: string): boolean {
  return parseDateOnly(v) !== null
}

/** 到期日 = 基准日 + 账期天数；基准日缺失/非法时返回 null */
export function dueDate(baseDate: string | null, termsDays: number): string | null {
  if (!baseDate) return null
  const t = parseDateOnly(baseDate.slice(0, 10))
  if (t === null) return null
  const d = new Date(t + termsDays * DAY_MS)
  return d.toISOString().slice(0, 10)
}

/** 逾期天数：正数=已逾期，0=今天到期，负数=未到期；到期日未知返回 null */
export function overdueDays(due: string | null, today: string): number | null {
  if (!due) return null
  const a = parseDateOnly(due)
  const b = parseDateOnly(today)
  if (a === null || b === null) return null
  return Math.round((b - a) / DAY_MS)
}

export function agingBucket(due: string | null, today: string): AgingBucket {
  const od = overdueDays(due, today)
  if (od === null) return 'unknown'
  if (od <= 0) return 'not_due'
  if (od <= 30) return 'd0_30'
  if (od <= 60) return 'd31_60'
  if (od <= 90) return 'd61_90'
  return 'd90_plus'
}

// ─── 核销校验 ────────────────────────────────────────────────────────────────

export type AllocationTargetKind = 'order' | 'sub_contract' | 'incoming_invoice'

export type AllocationInput = {
  targetKind: AllocationTargetKind
  targetId: string
  amountCents: number
}

export type AllocationTargetInfo = {
  kind: AllocationTargetKind
  id: string
  label: string
  currency: string
  /** 单据金额（分，单据币种） */
  totalCents: number
  /** 已被其他付款核销的累计（分，不含本次编辑的这笔付款） */
  allocatedByOthersCents: number
}

/**
 * 服务端核销校验（保存/编辑共用）：返回错误列表，空数组=通过。
 * 规则：核销行金额为正整数分；同一单据不重复核销；目标币种须与付款一致；
 * 核销合计 ≤ 付款总额；单据累计核销 ≤ 单据金额。超额一律拒绝，不警告放行。
 */
export function validateAllocations(input: {
  paymentAmountCents: number
  paymentCurrency: string
  allocations: AllocationInput[]
  targets: Map<string, AllocationTargetInfo>
}): string[] {
  const errors: string[] = []
  if (!Number.isInteger(input.paymentAmountCents) || input.paymentAmountCents <= 0) {
    errors.push('收付款金额须为正数')
  }
  const seen = new Set<string>()
  let sum = 0
  for (const a of input.allocations) {
    const key = `${a.targetKind}:${a.targetId}`
    if (seen.has(key)) errors.push(`同一单据重复核销：${key}`)
    seen.add(key)
    if (!Number.isInteger(a.amountCents) || a.amountCents <= 0) {
      errors.push('核销金额须为正整数分')
      continue
    }
    sum += a.amountCents
    const t = input.targets.get(key)
    if (!t) {
      errors.push(`核销单据不存在或无权核销：${key}`)
      continue
    }
    if (t.currency.toUpperCase() !== input.paymentCurrency.toUpperCase()) {
      errors.push(
        `核销币种不一致：${t.label} 为 ${t.currency}，付款为 ${input.paymentCurrency}，请按单据币种收付款或拆分录入`,
      )
      continue
    }
    const cumulative = t.allocatedByOthersCents + a.amountCents
    if (cumulative > t.totalCents) {
      errors.push(
        `核销超额：${t.label} 金额 ${(t.totalCents / 100).toFixed(2)}，` +
          `已被其他收付款核销 ${(t.allocatedByOthersCents / 100).toFixed(2)}，` +
          `本次再核销 ${(a.amountCents / 100).toFixed(2)} 将超过单据金额`,
      )
    }
  }
  if (sum > input.paymentAmountCents) {
    errors.push(
      `核销合计 ${(sum / 100).toFixed(2)} 超过收付款总额 ${(input.paymentAmountCents / 100).toFixed(2)}`,
    )
  }
  return errors
}

// ─── 应收 / 应付行与汇总 ─────────────────────────────────────────────────────

export type OpenItem = {
  kind: 'order' | 'sub_contract' | 'incoming_invoice'
  id: string
  code: string
  title: string
  partyId: string
  partyName: string
  currency: string
  /** 应收/应付金额（分）；口径见 basis */
  totalCents: number
  /** 已核销（分，单据币种） */
  allocatedCents: number
  /** 未收/未付余额（分），可为负（超收/超付或口径切换后已核销超过新口径） */
  balanceCents: number
  baseDate: string | null
  dueDate: string | null
  overdueDays: number | null
  bucket: AgingBucket
  status: string
  basis: string
  warnings: string[]
}

export type PartySummary = {
  partyId: string
  partyName: string
  currency: string
  totalCents: number
  allocatedCents: number
  balanceCents: number
  /** 各账龄桶的未结余额（分） */
  aging: Record<AgingBucket, number>
  overdueCents: number
  itemCount: number
  openCount: number
}

const emptyAging = (): Record<AgingBucket, number> => ({
  not_due: 0,
  d0_30: 0,
  d31_60: 0,
  d61_90: 0,
  d90_plus: 0,
  unknown: 0,
})

/** 按往来单位+币种汇总（多币种不合并，折人民币在服务端另行标注） */
export function summarizeByParty(items: OpenItem[]): PartySummary[] {
  const map = new Map<string, PartySummary>()
  for (const it of items) {
    const key = `${it.partyId}|${it.currency}`
    const s =
      map.get(key) ??
      ({
        partyId: it.partyId,
        partyName: it.partyName,
        currency: it.currency,
        totalCents: 0,
        allocatedCents: 0,
        balanceCents: 0,
        aging: emptyAging(),
        overdueCents: 0,
        itemCount: 0,
        openCount: 0,
      } satisfies PartySummary)
    s.totalCents += it.totalCents
    s.allocatedCents += it.allocatedCents
    s.balanceCents += it.balanceCents
    s.itemCount += 1
    if (it.balanceCents > 0) {
      s.openCount += 1
      s.aging[it.bucket] += it.balanceCents
      if (it.overdueDays !== null && it.overdueDays > 0) s.overdueCents += it.balanceCents
    }
    map.set(key, s)
  }
  return [...map.values()].sort(
    (a, b) => b.overdueCents - a.overdueCents || b.balanceCents - a.balanceCents,
  )
}

/**
 * 应付发票对账差异（参考口径，不改变应付余额）：
 * - 已开票未付：供应商进项发票价税合计 − 核销到发票的付款（正数提示还有发票没付清）
 * - 已付未开票：核销到子合同的付款 − 发票价税合计（正数提示付了钱还没拿到票）
 */
export function invoiceDifferences(input: {
  invoicedCents: number
  paidToInvoicesCents: number
  paidToSubContractsCents: number
}): { invoicedUnpaidCents: number; paidUninvoicedCents: number; warnings: string[] } {
  const invoicedUnpaidCents = Math.max(0, input.invoicedCents - input.paidToInvoicesCents)
  const paidUninvoicedCents = Math.max(0, input.paidToSubContractsCents - input.invoicedCents)
  const warnings: string[] = []
  if (invoicedUnpaidCents > 0) {
    warnings.push(
      `已开票未付（参考）：发票价税合计中还有 ¥${(invoicedUnpaidCents / 100).toFixed(2)} 未核销到发票`,
    )
  }
  if (paidUninvoicedCents > 0) {
    warnings.push(
      `已付未开票（参考）：已付子合同款中有 ¥${(paidUninvoicedCents / 100).toFixed(2)} 尚无对应进项发票`,
    )
  }
  return { invoicedUnpaidCents, paidUninvoicedCents, warnings }
}

// ─── 对账单 ──────────────────────────────────────────────────────────────────

export type StatementLine = {
  date: string
  kind: 'document' | 'payment'
  label: string
  currency: string
  /** 发生额（分）：单据为正（增加应收/应付），收付款为负 */
  amountCents: number
  /** 期内累计余额（分，含期初） */
  runningBalanceCents: number
  note: string
}

export type Statement = {
  partyName: string
  direction: 'receivable' | 'payable'
  currency: string
  from: string
  to: string
  openingCents: number
  documentTotalCents: number
  paymentTotalCents: number
  closingCents: number
  lines: StatementLine[]
  differences: string[]
}

/**
 * 构建对账单（单币种）：期初 = 期前单据 − 期前收付款；
 * 期末 = 期初 + 期间单据 − 期间收付款。单据日期：应收=订单创建日，
 * 应付=子合同创建日（无子合同时发票开票日）；收付款日期=实际收付日。
 */
export function buildStatement(input: {
  partyName: string
  direction: 'receivable' | 'payable'
  currency: string
  from: string
  to: string
  documents: Array<{ date: string; label: string; amountCents: number; note?: string }>
  payments: Array<{ date: string; label: string; amountCents: number; note?: string }>
  differences?: string[]
}): Statement {
  const inPeriod = (d: string) => d >= input.from && d <= input.to
  const openingCents =
    input.documents.filter((d) => d.date < input.from).reduce((s, d) => s + d.amountCents, 0) -
    input.payments.filter((p) => p.date < input.from).reduce((s, p) => s + p.amountCents, 0)
  const periodDocs = input.documents.filter((d) => inPeriod(d.date))
  const periodPays = input.payments.filter((p) => inPeriod(p.date))
  const documentTotalCents = periodDocs.reduce((s, d) => s + d.amountCents, 0)
  const paymentTotalCents = periodPays.reduce((s, p) => s + p.amountCents, 0)

  const merged = [
    ...periodDocs.map((d) => ({
      date: d.date,
      kind: 'document' as const,
      label: d.label,
      amountCents: d.amountCents,
      note: d.note ?? '',
    })),
    ...periodPays.map((p) => ({
      date: p.date,
      kind: 'payment' as const,
      label: p.label,
      amountCents: -p.amountCents,
      note: p.note ?? '',
    })),
  ].sort((a, b) => a.date.localeCompare(b.date) || (a.kind === 'document' ? -1 : 1))

  let running = openingCents
  const lines: StatementLine[] = merged.map((l) => {
    running += l.amountCents
    return { ...l, currency: input.currency, runningBalanceCents: running }
  })

  return {
    partyName: input.partyName,
    direction: input.direction,
    currency: input.currency,
    from: input.from,
    to: input.to,
    openingCents,
    documentTotalCents,
    paymentTotalCents,
    closingCents: openingCents + documentTotalCents - paymentTotalCents,
    lines,
    differences: input.differences ?? [],
  }
}

// ─── Excel 导出（SpreadsheetML .xls，沿用利润报表方式） ─────────────────────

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

export function buildArApExcelXml(input: {
  receivableItems: OpenItem[]
  payableItems: OpenItem[]
  receivableBasisNote: string
}): string {
  const itemSheet = (title: string, items: OpenItem[]) => [
    xrow([title]),
    xrow([
      '往来单位', '单据号', '标题', '币种', '金额', '已核销', '未结余额',
      '基准日', '到期日', '逾期天数', '账龄', '状态', '口径', '警告',
    ]),
    ...items.map((it) =>
      xrow([
        it.partyName, it.code, it.title, it.currency, yuan(it.totalCents),
        yuan(it.allocatedCents), yuan(it.balanceCents), it.baseDate, it.dueDate,
        it.overdueDays, AGING_LABELS[it.bucket], it.status, it.basis,
        it.warnings.join('；'),
      ]),
    ),
  ]
  const summarySheet = (title: string, items: OpenItem[]) => [
    xrow([title]),
    xrow([
      '往来单位', '币种', '单据数', '未结单据数', '总金额', '已核销', '未结余额',
      '逾期金额', '未到期', '逾期0-30', '逾期31-60', '逾期61-90', '逾期90+',
      '到期日未知',
    ]),
    ...summarizeByParty(items).map((s) =>
      xrow([
        s.partyName, s.currency, s.itemCount, s.openCount, yuan(s.totalCents),
        yuan(s.allocatedCents), yuan(s.balanceCents), yuan(s.overdueCents),
        yuan(s.aging.not_due), yuan(s.aging.d0_30), yuan(s.aging.d31_60),
        yuan(s.aging.d61_90), yuan(s.aging.d90_plus), yuan(s.aging.unknown),
      ]),
    ),
  ]
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<?mso-application progid="Excel.Sheet"?>',
    '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">',
    sheet('应收明细', itemSheet(`应收明细（${input.receivableBasisNote}）`, input.receivableItems)),
    sheet('应收汇总', summarySheet('应收按客户+币种汇总', input.receivableItems)),
    sheet(
      '应付明细',
      itemSheet('应付明细（子合同口径优先，无子合同时进项发票兜底；发票不重复计）', input.payableItems),
    ),
    sheet('应付汇总', summarySheet('应付按供应商+币种汇总', input.payableItems)),
    '</Workbook>',
  ].join('\n')
}

export function buildStatementExcelXml(st: Statement): string {
  const dirLabel = st.direction === 'receivable' ? '应收' : '应付'
  const rows = [
    xrow([`${st.partyName} ${dirLabel}对账单（${st.currency}，${st.from} 至 ${st.to}）`]),
    xrow(['期初余额', yuan(st.openingCents)]),
    xrow(['日期', '类型', '单据/收付款', '发生额', '累计余额', '备注']),
    ...st.lines.map((l) =>
      xrow([
        l.date,
        l.kind === 'document' ? '单据' : st.direction === 'receivable' ? '收款' : '付款',
        l.label,
        yuan(l.amountCents),
        yuan(l.runningBalanceCents),
        l.note,
      ]),
    ),
    xrow(['期间单据合计', yuan(st.documentTotalCents)]),
    xrow(['期间收付款合计', yuan(st.paymentTotalCents)]),
    xrow(['期末余额', yuan(st.closingCents)]),
    ...st.differences.map((d) => xrow(['差异待处理', d])),
  ]
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<?mso-application progid="Excel.Sheet"?>',
    '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">',
    sheet('对账单', rows),
    '</Workbook>',
  ].join('\n')
}
