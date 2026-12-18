/**
 * 报价成本与利润测算核心纯函数：订单利润口径、多币种折算、
 * 历史成本参考估价、目标毛利率反推报价、利润报表汇总与 Excel 导出。
 * 不碰 DB，可单测；服务端编排在 src/server/quote-profit.ts。
 *
 * 口径约定（界面与导出同步标注）：
 * - 金额一律整数分；收入为订单总金额（订单币种）。
 * - 生产成本二选一防重复：有子合同金额时计子合同（供应商含税口径），
 *   关联供应商进项发票只作参考不重复计；无子合同时计进项发票价税合计。
 * - 运费保费取出口单证（报关单草稿）的运费+保费+杂费（单证币种）。
 * - 费用类进项发票（关联订单）与手动成本项照单计入。
 * - 折算人民币需汇率齐全；缺汇率时分币种列示，不强行合并出毛利。
 */

export type CostCategory = '生产成本' | '运费保费' | '费用发票' | '手动成本'

export type MoneyLine = {
  category: CostCategory
  label: string
  currency: string
  amountCents: number
  /** 口径/来源说明，如「子合同 SUB-… 含税」「进项发票 … 价税合计」 */
  basis: string
  /** false = 仅参考不计入成本（如与子合同重复的供应商发票） */
  counted: boolean
}

export type ExchangeRate = {
  currency: string
  rateToCny: number
  rateDate: string
  note?: string | null
}

export type OrderProfitInput = {
  revenueCurrency: string
  revenueCents: number | null
  costs: MoneyLine[]
  /** 缺失的成本类别，如 ['生产成本', '运费保费'] */
  missingCategories: string[]
  rates: ExchangeRate[]
}

export type OrderProfit = {
  revenueCurrency: string
  revenueCents: number | null
  /** 计入成本按币种小计（分） */
  costByCurrency: Record<string, number>
  /** 折算人民币（分）；汇率不齐或收入缺失时为 null */
  revenueCnyCents: number | null
  costCnyCents: number | null
  grossProfitCnyCents: number | null
  /** 毛利率 = 毛利 / 收入（人民币口径），0-1 小数，可为负 */
  grossMargin: number | null
  /** 用到的汇率（币种→汇率与日期），CNY 固定 1 */
  usedRates: ExchangeRate[]
  missingRateCurrencies: string[]
  missingCategories: string[]
  /** 成本未录全或收入缺失：利润仅供参考 */
  incomplete: boolean
  warnings: string[]
}

export function rateMap(rates: ExchangeRate[]): Map<string, ExchangeRate> {
  const m = new Map<string, ExchangeRate>()
  m.set('CNY', { currency: 'CNY', rateToCny: 1, rateDate: '' })
  for (const r of rates) {
    if (r.currency !== 'CNY' && r.rateToCny > 0) m.set(r.currency.toUpperCase(), r)
  }
  return m
}

/** 分 × 汇率 → 人民币分，四舍五入到分 */
export function convertCentsToCny(cents: number, rateToCny: number): number {
  return Math.round(cents * rateToCny)
}

export function computeOrderProfit(input: OrderProfitInput): OrderProfit {
  const rates = rateMap(input.rates)
  const costByCurrency: Record<string, number> = {}
  for (const c of input.costs) {
    if (!c.counted) continue
    const cur = c.currency.toUpperCase()
    costByCurrency[cur] = (costByCurrency[cur] ?? 0) + c.amountCents
  }

  const currencies = new Set<string>([
    input.revenueCurrency.toUpperCase(),
    ...Object.keys(costByCurrency),
  ])
  const missingRateCurrencies = [...currencies].filter((c) => !rates.has(c))
  const usedRates = [...currencies]
    .filter((c) => rates.has(c) && c !== 'CNY')
    .map((c) => rates.get(c) as ExchangeRate)

  const warnings: string[] = []
  let revenueCnyCents: number | null = null
  let costCnyCents: number | null = null
  let grossProfitCnyCents: number | null = null
  let grossMargin: number | null = null

  if (input.revenueCents === null) {
    warnings.push('订单金额未填写，无法计算利润')
  } else if (missingRateCurrencies.length > 0) {
    warnings.push(
      `缺少 ${missingRateCurrencies.join('、')} 汇率，未折算人民币，成本分币种列示`,
    )
  } else {
    revenueCnyCents = convertCentsToCny(
      input.revenueCents,
      (rates.get(input.revenueCurrency.toUpperCase()) as ExchangeRate).rateToCny,
    )
    costCnyCents = Object.entries(costByCurrency).reduce(
      (sum, [cur, cents]) =>
        sum + convertCentsToCny(cents, (rates.get(cur) as ExchangeRate).rateToCny),
      0,
    )
    grossProfitCnyCents = revenueCnyCents - costCnyCents
    grossMargin = revenueCnyCents > 0 ? grossProfitCnyCents / revenueCnyCents : null
  }

  const incomplete = input.revenueCents === null || input.missingCategories.length > 0
  if (input.missingCategories.length > 0) {
    warnings.push(
      `成本未录全（缺${input.missingCategories.join('、')}），利润仅供参考`,
    )
  }
  if (grossMargin !== null && grossMargin < 0) warnings.push('负毛利，请核对成本与售价')
  else if (grossMargin !== null && grossMargin < 0.1) warnings.push('毛利率低于 10%')

  return {
    revenueCurrency: input.revenueCurrency.toUpperCase(),
    revenueCents: input.revenueCents,
    costByCurrency,
    revenueCnyCents,
    costCnyCents,
    grossProfitCnyCents,
    grossMargin,
    usedRates,
    missingRateCurrencies,
    missingCategories: input.missingCategories,
    incomplete,
    warnings,
  }
}

// ─── 报价测算 ────────────────────────────────────────────────────────────────

export type HistoryCostRef = {
  orderId: string
  orderCode: string
  orderTitle: string
  customerName: string
  orderDate: string
  sets: number
  /** 该订单生产成本折人民币（分），子合同口径 */
  productionCostCnyCents: number
  unitCostCnyCents: number
  basis: string
}

export type QuoteEstimate = {
  /** 估算单位成本（人民币分/套），历史不足且无手动成本时为 null */
  unitCostCnyCents: number | null
  totalCostCnyCents: number | null
  /** 建议报价单价区间（报价币种分/套）：低=目标毛利-5pct，高=+5pct */
  suggestedUnitPriceRangeCents: [number, number] | null
  suggestedUnitPriceCents: number | null
  suggestedTotalCents: number | null
  references: HistoryCostRef[]
  warnings: string[]
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2)
}

/** 按目标毛利率反推报价单价（分）：price = cost / (1 - margin) */
export function priceFromMargin(unitCostCents: number, margin: number): number {
  if (margin < 0 || margin >= 1) throw new Error('目标毛利率须在 0%–99% 之间')
  return Math.round(unitCostCents / (1 - margin))
}

export function estimateQuote(input: {
  sets: number
  targetMargin: number
  quoteCurrency: string
  /** 报价币种汇率（1 单位 = ? 元）；CNY 传 1，缺失传 null */
  quoteRateToCny: number | null
  references: HistoryCostRef[]
  /** 手动补充单位成本（人民币分/套），如新工艺加价；与历史中位相加 */
  extraUnitCostCnyCents?: number
  /** 无历史时手动填的单位成本（人民币分/套） */
  manualUnitCostCnyCents?: number | null
}): QuoteEstimate {
  const warnings: string[] = []
  const refs = input.references.filter((r) => r.unitCostCnyCents > 0)
  let unitCost = median(refs.map((r) => r.unitCostCnyCents))
  if (unitCost === null && input.manualUnitCostCnyCents) {
    unitCost = input.manualUnitCostCnyCents
    warnings.push('无历史同类订单成本参考，使用手动填写的单位成本')
  }
  if (refs.length === 1) warnings.push('仅 1 个历史订单可参考，估算偏差可能较大')
  if (refs.length === 0 && !input.manualUnitCostCnyCents) {
    warnings.push('历史数据不足：没有同类订单的子合同成本，请手动填写单位成本')
  }
  if (unitCost !== null && input.extraUnitCostCnyCents) {
    unitCost += input.extraUnitCostCnyCents
  }

  const totalCost = unitCost === null ? null : unitCost * input.sets
  let suggested: number | null = null
  let range: [number, number] | null = null
  if (unitCost !== null) {
    const rate = input.quoteCurrency.toUpperCase() === 'CNY' ? 1 : input.quoteRateToCny
    if (!rate || rate <= 0) {
      warnings.push(`缺少 ${input.quoteCurrency} 汇率，无法给出该币种建议报价`)
    } else {
      const unitCostInQuote = unitCost / rate
      suggested = priceFromMargin(unitCostInQuote, input.targetMargin)
      range = [
        priceFromMargin(unitCostInQuote, Math.max(0, input.targetMargin - 0.05)),
        priceFromMargin(unitCostInQuote, Math.min(0.99, input.targetMargin + 0.05)),
      ]
    }
  }

  return {
    unitCostCnyCents: unitCost,
    totalCostCnyCents: totalCost,
    suggestedUnitPriceRangeCents: range,
    suggestedUnitPriceCents: suggested,
    suggestedTotalCents: suggested === null ? null : suggested * input.sets,
    references: refs,
    warnings,
  }
}

// ─── 利润报表 ────────────────────────────────────────────────────────────────

export type ProfitReportRow = {
  orderId: string
  orderCode: string
  orderTitle: string
  customerName: string
  gameNames: string[]
  month: string // YYYY-MM（订单创建月）
  profit: OrderProfit
}

export type ProfitAggregate = {
  key: string
  orderCount: number
  revenueCnyCents: number
  costCnyCents: number
  grossProfitCnyCents: number
  grossMargin: number | null
  /** 未能折算/成本未录全的订单数 */
  incompleteCount: number
}

export function aggregateProfit(
  rows: ProfitReportRow[],
  groupBy: 'month' | 'customer' | 'game',
): ProfitAggregate[] {
  const map = new Map<string, ProfitAggregate>()
  const add = (key: string, row: ProfitReportRow) => {
    const agg =
      map.get(key) ??
      ({
        key,
        orderCount: 0,
        revenueCnyCents: 0,
        costCnyCents: 0,
        grossProfitCnyCents: 0,
        grossMargin: null,
        incompleteCount: 0,
      } satisfies ProfitAggregate)
    agg.orderCount += 1
    if (
      row.profit.revenueCnyCents !== null &&
      row.profit.costCnyCents !== null &&
      row.profit.grossProfitCnyCents !== null
    ) {
      agg.revenueCnyCents += row.profit.revenueCnyCents
      agg.costCnyCents += row.profit.costCnyCents
      agg.grossProfitCnyCents += row.profit.grossProfitCnyCents
    }
    if (row.profit.incomplete || row.profit.grossProfitCnyCents === null) {
      agg.incompleteCount += 1
    }
    map.set(key, agg)
  }
  for (const row of rows) {
    if (groupBy === 'month') add(row.month, row)
    else if (groupBy === 'customer') add(row.customerName, row)
    else {
      const games = row.gameNames.length ? row.gameNames : ['（未命名商品）']
      // 一单多游戏时整单计入每个游戏会重复汇总，故只计入第一个游戏并在界面注明
      add(games[0], row)
    }
  }
  const out = [...map.values()]
  for (const agg of out) {
    agg.grossMargin =
      agg.revenueCnyCents > 0 ? agg.grossProfitCnyCents / agg.revenueCnyCents : null
  }
  return out.sort((a, b) =>
    groupBy === 'month' ? b.key.localeCompare(a.key) : b.revenueCnyCents - a.revenueCnyCents,
  )
}

// ─── Excel 导出（SpreadsheetML .xls，沿用出口单证方式） ─────────────────────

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
const pct = (v: number | null) => (v === null ? null : Math.round(v * 10000) / 100)

export function buildProfitExcelXml(rows: ProfitReportRow[]): string {
  const detail: string[] = [
    xrow(['订单利润明细（人民币折算口径；成本未录全的订单利润仅供参考）']),
    xrow([
      '月份', '订单号', '订单标题', '客户', '游戏', '收入币种', '收入',
      '收入(元)', '成本(元)', '毛利(元)', '毛利率%', '成本完整性', '警告',
    ]),
    ...rows.map((r) =>
      xrow([
        r.month, r.orderCode, r.orderTitle, r.customerName, r.gameNames.join('、'),
        r.profit.revenueCurrency, yuan(r.profit.revenueCents),
        yuan(r.profit.revenueCnyCents), yuan(r.profit.costCnyCents),
        yuan(r.profit.grossProfitCnyCents), pct(r.profit.grossMargin),
        r.profit.incomplete ? `未录全（缺${r.profit.missingCategories.join('、') || '收入'}）` : '完整',
        r.profit.warnings.join('；'),
      ]),
    ),
  ]
  const aggSheet = (title: string, groupBy: 'month' | 'customer' | 'game') => [
    xrow([title]),
    xrow(['分组', '订单数', '收入(元)', '成本(元)', '毛利(元)', '毛利率%', '未录全订单数']),
    ...aggregateProfit(rows, groupBy).map((a) =>
      xrow([
        a.key, a.orderCount, yuan(a.revenueCnyCents), yuan(a.costCnyCents),
        yuan(a.grossProfitCnyCents), pct(a.grossMargin), a.incompleteCount,
      ]),
    ),
  ]
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<?mso-application progid="Excel.Sheet"?>',
    '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">',
    sheet('订单利润明细', detail),
    sheet('按月份汇总', aggSheet('按月份汇总（订单创建月）', 'month')),
    sheet('按客户汇总', aggSheet('按客户汇总', 'customer')),
    sheet('按游戏汇总', aggSheet('按游戏汇总（一单多游戏只计入第一个游戏）', 'game')),
    '</Workbook>',
  ].join('\n')
}
