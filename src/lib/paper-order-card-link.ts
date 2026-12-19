import { calcCardCost, calcPrintCostForFace, round2, type CardCostInput } from './card-cost-calc'
import { calcWasteSheets } from './card-imposition'
import { DEBUG_SHEETS_PER_RUN } from '@/config/card-cost-machine'

/**
 * 订单卡牌 → 订纸工单自动生成（纯逻辑）。
 *
 * 现状盘点结论：
 * - 订纸工单原只有版名/纸名/尺寸/数量文本，无订单、产品、供应商、状态、金额；
 * - 成本计算器已有真实拼版候选（planImposition schemes）与纸张/印刷/上油/分切
 *   成本公式，但吨价等参数只存在计算器页面默认值，没有主数据表；
 * - 订单卡牌在 order_lines/order_components 投影里有 product_id、套数、
 *   每套张数与 values（sizeMm/paperType/paperWeight/colorMode/finish）。
 * 本模块只做可单测的规格解析、历史匹配、候选生成与状态机，DB 编排在
 * src/server/paper-order-generation.ts。缺参数标待确认，绝不编造。
 */

export type PaperOrderSource = 'history' | 'cost_calc' | 'manual' | 'legacy'
export type PaperOrderStatus =
  | 'draft'
  | 'confirmed'
  | 'ordered'
  | 'cancelled'
  | 'legacy'

export const PAPER_ORDER_SOURCE_LABELS: Record<PaperOrderSource, string> = {
  history: '历史工单带入',
  cost_calc: '成本计算生成',
  manual: '手工输入',
  legacy: '历史存量',
}

export const PAPER_ORDER_STATUS_LABELS: Record<PaperOrderStatus, string> = {
  draft: '草稿待确认',
  confirmed: '已确认',
  ordered: '已下单',
  cancelled: '已取消',
  legacy: '历史存量',
}

/** 成本计算器页面现行默认值（无主数据表；快照标注待确认，不冒充实价）。 */
export const CARD_COST_DEFAULTS = {
  paperTonPrice: 6100,
  printSetupFee: 450,
  printPriceMid: 0.08,
  printPriceHigh: 0.09,
  surfacePricePerSqm: 0.44,
  slitPricePerSheet: 0.25,
  bleedPerSideMm: 1.5,
} as const

export type CardComponentSpec = {
  componentId: string
  alias: string | null
  productName: string | null
  productId: string | null
  sets: number
  cardsPerSet: number
  cardWidthMm: number | null
  cardHeightMm: number | null
  sizeMm: string | null
  paperName: string | null
  paperWeightGsm: number | null
  colorMode: string | null
  finish: string | null
  shape: string | null
  supplierId: string | null
  values: Record<string, unknown>
}

export function parseCardSizeMm(
  values: Record<string, unknown>,
): { widthMm: number; heightMm: number; label: string } | null {
  const raw =
    typeof values.sizeMm === 'string'
      ? values.sizeMm
      : typeof values.size === 'string'
        ? values.size
        : ''
  const m = raw.replace(/[×xX*]/g, 'x').match(/(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)/)
  if (!m) return null
  const widthMm = Number(m[1])
  const heightMm = Number(m[2])
  if (!(widthMm > 0) || !(heightMm > 0)) return null
  return { widthMm, heightMm, label: `${widthMm}×${heightMm}` }
}

export function parsePaperWeightGsm(
  values: Record<string, unknown>,
  paperName: string | null,
): number | null {
  const direct = Number(values.paperWeight ?? values.paperWeightGsm)
  if (Number.isFinite(direct) && direct > 0) return Math.round(direct)
  const m = (paperName ?? '').match(/(\d{2,4})\s*(?:g|gsm|克)/i)
  return m ? Number(m[1]) : null
}

export function cardSpecFromComponent(input: {
  componentId: string
  alias: string | null
  productName: string | null
  productId: string | null
  sets: number
  perSetQuantity: number
  supplierId: string | null
  values: Record<string, unknown>
}): CardComponentSpec {
  const size = parseCardSizeMm(input.values)
  const paperName =
    typeof input.values.paperType === 'string' && input.values.paperType.trim()
      ? input.values.paperType.trim()
      : null
  return {
    componentId: input.componentId,
    alias: input.alias,
    productName: input.productName,
    productId: input.productId,
    sets: Math.max(0, Math.floor(input.sets)),
    cardsPerSet: Math.max(0, Math.floor(input.perSetQuantity)),
    cardWidthMm: size?.widthMm ?? null,
    cardHeightMm: size?.heightMm ?? null,
    sizeMm: size?.label ?? null,
    paperName,
    paperWeightGsm: parsePaperWeightGsm(input.values, paperName),
    colorMode:
      typeof input.values.colorMode === 'string' ? input.values.colorMode : null,
    finish: typeof input.values.finish === 'string' ? input.values.finish : null,
    shape: typeof input.values.shape === 'string' ? input.values.shape : null,
    supplierId: input.supplierId,
    values: input.values,
  }
}

/** 规格指纹：订单改套数/张数/尺寸/纸张后判断草稿是否过期。 */
export function cardSpecFingerprint(spec: CardComponentSpec): string {
  return [
    spec.sets,
    spec.cardsPerSet,
    spec.cardWidthMm ?? '',
    spec.cardHeightMm ?? '',
    spec.paperName ?? '',
    spec.paperWeightGsm ?? '',
    spec.colorMode ?? '',
    spec.finish ?? '',
  ].join('|')
}

export type PaperCandidate = {
  id: string
  label: string
  source: 'history' | 'cost_calc'
  historyPaperOrderId?: string
  historyCode?: string
  plateName: string | null
  frontPlates: number | null
  backPlates: number | null
  paperName: string | null
  paperWeightGsm: number | null
  sheetSize: string | null
  cutSize: string | null
  imposition: number | null
  impositionCols: number | null
  impositionRows: number | null
  actualCardsPerImpression: number | null
  blankCardsPerImpression: number | null
  reelWidthMm: number | null
  cutLengthMm: number | null
  grainDirection: string | null
  rotate90: boolean | null
  /** 成品所需上机纸 */
  goodSheets: number | null
  /** 生产放数上机纸 */
  productionWasteSheets: number | null
  /** 调机纸 */
  debugSheets: number | null
  /** 成品 + 生产放数 + 调机纸 */
  totalSheets: number | null
  paperWeightKg: number | null
  paperReams: number | null
  /** 按整令（500 张）向上取整的订购张数 */
  orderQuantitySheets: number | null
  orderReams: number | null
  /** 兼容旧字段：成品张数 */
  printSheets: number | null
  /** 兼容旧字段：生产放数 + 调机纸 */
  wasteSheets: number | null
  paperTotal: number | null
  colorCount: number | null
  surfaceTreatment: string | null
  supplierId: string | null
  /** 估算总成本（分）；历史无金额时为 null，不编造 */
  estimatedCostCents: number | null
  paperCostCents: number | null
  basis: string
  warnings: string[]
  params: Record<string, unknown>
}

export type HistoryPaperOrderLike = {
  id: string
  code: string
  customerId: string | null
  productId: string | null
  plateName: string | null
  frontPlates: number | null
  backPlates: number | null
  paperName: string | null
  paperWeightGsm: number | null
  sheetSize: string | null
  cutSize: string | null
  imposition: number | null
  printQuantity: string | null
  wasteQuantity: string | null
  colorCount: number | null
  surfaceTreatment: string | null
  paperTotal: number | null
  supplierId: string | null
  cardSnapshot: Record<string, unknown> | null
  candidateOptions?: PaperCandidate[] | null
  selectedCandidateId?: string | null
  generationBasis?: Record<string, unknown> | null
  estimatedCostCents: number | null
  orderDate: string | null
  createdAt: string
}

function num(v: unknown): number | null {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : null
}

export type ParsedPaperQuantity = {
  sheets: number | null
  warnings: string[]
}

/**
 * 旧工单数量文本带单位解析：张 / 令（500 张）/ 公斤 / kg / 吨，
 * 支持 "1100+100" 多项相加。无单位纯数字按张但警告；无法解析或
 * 公斤换算缺纸规克重时返回 null，绝不取第一个整数冒充张数。
 */
export function parsePaperQuantityToSheets(
  value: string | null,
  opts: { reelWidthMm?: number | null; cutLengthMm?: number | null; paperWeightGsm?: number | null } = {},
): ParsedPaperQuantity {
  if (!value?.trim()) return { sheets: null, warnings: [] }
  const warnings: string[] = []
  const terms = value.replace(/，/g, ',').split('+').map((t) => t.trim()).filter(Boolean)
  if (terms.length === 0) return { sheets: null, warnings: ['数量文本为空'] }
  let total = 0
  for (const term of terms) {
    const m = term.replace(/,/g, '').match(/^(\d+(?:\.\d+)?)\s*(张|令|公斤|千克|kg|吨|t)?$/i)
    if (!m) {
      return { sheets: null, warnings: [`数量「${value}」无法可靠解析，未按比例缩放`] }
    }
    const qty = Number(m[1])
    const unit = (m[2] ?? '').toLowerCase()
    if (!unit) {
      warnings.push(`数量「${value}」未写单位，按张解析待核对`)
      total += qty
    } else if (unit === '张') {
      total += qty
    } else if (unit === '令') {
      total += qty * 500
    } else {
      const kg = unit === '吨' || unit === 't' ? qty * 1000 : qty
      const { reelWidthMm, cutLengthMm, paperWeightGsm } = opts
      if (!reelWidthMm || !cutLengthMm || !paperWeightGsm) {
        return { sheets: null, warnings: [`数量「${value}」为重量单位但缺纸规/克重，无法换算张数`] }
      }
      const sheetKg = (reelWidthMm / 1000) * (cutLengthMm / 1000) * paperWeightGsm / 1000
      total += kg / sheetKg
    }
  }
  return { sheets: Math.ceil(total), warnings: [...new Set(warnings)] }
}

function parseSheetSize(v: string | null): { reelWidthMm: number; cutLengthMm: number } | null {
  if (!v) return null
  const m = v.replace(/[×xX*]/g, 'x').match(/(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)/)
  if (!m) return null
  return { reelWidthMm: Number(m[1]), cutLengthMm: Number(m[2]) }
}

function paperQuantityFields(input: {
  goodSheets: number | null
  productionWasteSheets: number | null
  debugSheets: number | null
  reelWidthMm: number | null
  cutLengthMm: number | null
  paperWeightGsm: number | null
}) {
  const totalSheets =
    input.goodSheets === null && input.productionWasteSheets === null && input.debugSheets === null
      ? null
      : (input.goodSheets ?? 0) + (input.productionWasteSheets ?? 0) + (input.debugSheets ?? 0)
  const sheetKg =
    input.reelWidthMm && input.cutLengthMm && input.paperWeightGsm
      ? (input.reelWidthMm / 1000) * (input.cutLengthMm / 1000) * input.paperWeightGsm / 1000
      : null
  const paperWeightKg =
    totalSheets !== null && sheetKg !== null ? round2(totalSheets * sheetKg) : null
  const paperReams = totalSheets !== null ? round2(totalSheets / 500) : null
  const orderReams = totalSheets !== null ? Math.ceil(totalSheets / 500) : null
  return {
    totalSheets,
    paperWeightKg,
    paperReams,
    orderQuantitySheets: orderReams === null ? null : orderReams * 500,
    orderReams,
    printSheets: input.goodSheets,
    wasteSheets:
      input.productionWasteSheets === null && input.debugSheets === null
        ? null
        : (input.productionWasteSheets ?? 0) + (input.debugSheets ?? 0),
    paperTotal: totalSheets,
  }
}

/**
 * 历史匹配：同客户 + product_id 相同为强匹配；无 product_id 时同客户 +
 * 版名包含产品名/卡牌别名且纸张克重不冲突为弱匹配。规格（尺寸/克重）
 * 与当前卡牌冲突的历史不硬套，返回空让调用方降级成本计算。
 */
export function matchHistoryPaperOrders(
  spec: CardComponentSpec,
  customerId: string,
  history: HistoryPaperOrderLike[],
): HistoryPaperOrderLike[] {
  const scored: Array<{ h: HistoryPaperOrderLike; score: number }> = []
  for (const h of history) {
    if (h.customerId !== customerId) continue
    const snap = h.cardSnapshot ?? {}
    const snapW = num(snap.cardWidthMm)
    const snapH = num(snap.cardHeightMm)
    if (
      snapW && snapH && spec.cardWidthMm && spec.cardHeightMm &&
      (snapW !== spec.cardWidthMm || snapH !== spec.cardHeightMm)
    ) continue
    if (
      h.paperWeightGsm && spec.paperWeightGsm &&
      h.paperWeightGsm !== spec.paperWeightGsm
    ) continue
    let score = 0
    if (spec.productId && h.productId === spec.productId) score += 100
    const plate = (h.plateName ?? '').toLowerCase()
    if (spec.productName && plate.includes(spec.productName.toLowerCase())) score += 40
    if (spec.alias && plate.includes(spec.alias.toLowerCase())) score += 20
    if (snapW && snapH) score += 10
    if (score === 0) continue
    scored.push({ h, score })
  }
  return scored
    .sort((a, b) =>
      b.score - a.score ||
      String(b.h.orderDate ?? b.h.createdAt).localeCompare(
        String(a.h.orderDate ?? a.h.createdAt),
      ),
    )
    .map((x) => x.h)
}

/**
 * 历史候选：只带入纸规/拼版/版数/供应商等参数，用当前套数重跑
 * 放数与成本（固定上机费、调机纸不按比例缩放）。历史数量文本只作
 * 单位解析核对；参数不足时数量/金额留空并警告，不整单比例缩放。
 */
export function historyCandidate(
  spec: CardComponentSpec,
  h: HistoryPaperOrderLike,
): PaperCandidate {
  const warnings: string[] = []
  const selectedHistoryCandidate = (h.candidateOptions ?? []).find(
    (c) => c.id === h.selectedCandidateId,
  ) ?? (h.candidateOptions ?? [])[0]
  const sheet = parseSheetSize(h.sheetSize)
  const reelWidthMm = selectedHistoryCandidate?.reelWidthMm ?? sheet?.reelWidthMm ?? null
  const cutLengthMm = selectedHistoryCandidate?.cutLengthMm ?? sheet?.cutLengthMm ?? null
  const capacity = h.imposition ?? selectedHistoryCandidate?.imposition ?? null
  const paperWeightGsm = h.paperWeightGsm ?? spec.paperWeightGsm
  const frontPlates = h.frontPlates ?? selectedHistoryCandidate?.frontPlates ?? null
  const backPlates = h.backPlates ?? selectedHistoryCandidate?.backPlates ?? null

  // 旧数量文本带单位解析仅作核对，解析不了明确警告且不参与缩放。
  for (const raw of [h.printQuantity, h.wasteQuantity]) {
    const parsed = parsePaperQuantityToSheets(raw, {
      reelWidthMm, cutLengthMm, paperWeightGsm,
    })
    warnings.push(...parsed.warnings)
  }

  let goodSheets: number | null = null
  let productionWasteSheets: number | null = null
  let debugSheets: number | null = null
  let estimatedCostCents: number | null = null
  let paperCostCents: number | null = null
  let cols = selectedHistoryCandidate?.impositionCols ?? null
  let rows = selectedHistoryCandidate?.impositionRows ?? null
  let actualCardsPerImpression: number | null = null
  let blankCardsPerImpression: number | null = null

  if (capacity && capacity > 0 && spec.sets > 0 && spec.cardsPerSet > 0) {
    const plates = frontPlates && frontPlates > 0
      ? frontPlates
      : Math.ceil(spec.cardsPerSet / capacity)
    const setsPerImpression = plates === 1 && capacity >= spec.cardsPerSet
      ? Math.max(1, Math.floor(capacity / spec.cardsPerSet))
      : 1
    const wasteSets = calcWasteSheets(spec.sets)
    goodSheets = plates * Math.ceil(spec.sets / setsPerImpression)
    const orderSheets = plates * Math.ceil((spec.sets + wasteSets) / setsPerImpression)
    productionWasteSheets = Math.max(0, orderSheets - goodSheets)
    const printRuns = plates + (backPlates && backPlates > 0 ? backPlates : plates)
    debugSheets = printRuns * DEBUG_SHEETS_PER_RUN
    actualCardsPerImpression = setsPerImpression > 1
      ? spec.cardsPerSet * setsPerImpression
      : Math.min(capacity, Math.ceil(spec.cardsPerSet / plates))
    blankCardsPerImpression = Math.max(0, capacity - actualCardsPerImpression)

    if (reelWidthMm && cutLengthMm && paperWeightGsm) {
      const areaSqm = (reelWidthMm / 1000) * (cutLengthMm / 1000)
      const sheetPrice = areaSqm * paperWeightGsm / 1000 * (CARD_COST_DEFAULTS.paperTonPrice / 1000)
      const total = goodSheets + productionWasteSheets + debugSheets
      const paperCost = total * sheetPrice
      const impressionsPerFace = Math.ceil((spec.sets + wasteSets) / setsPerImpression)
      const printCost = Array.from({ length: printRuns }, () =>
        calcPrintCostForFace(
          impressionsPerFace,
          CARD_COST_DEFAULTS.printSetupFee,
          CARD_COST_DEFAULTS.printPriceMid,
          CARD_COST_DEFAULTS.printPriceHigh,
        ),
      ).reduce((a, b) => a + b, 0)
      const noFinish = /^(无|不覆膜|不上油|none)$/i.test((spec.finish ?? h.surfaceTreatment ?? '').trim())
      const finishCost = noFinish
        ? 0
        : orderSheets * areaSqm * CARD_COST_DEFAULTS.surfacePricePerSqm
      const slitCost = orderSheets * CARD_COST_DEFAULTS.slitPricePerSheet
      paperCostCents = Math.round(paperCost * 100)
      estimatedCostCents = Math.round((paperCost + printCost + finishCost + slitCost) * 100)
      warnings.push('历史参数带入后按当前数量重算；吨价/上机费/上油/分切为默认值待确认')
    } else {
      warnings.push('历史工单缺纸规或克重，金额无法重算待确认')
    }
    if (cols === null && reelWidthMm && cutLengthMm && spec.cardWidthMm && spec.cardHeightMm) {
      const bleed = CARD_COST_DEFAULTS.bleedPerSideMm
      cols = Math.floor((cutLengthMm - 9) / (spec.cardHeightMm + 2 * bleed))
      rows = Math.floor((reelWidthMm - 10) / (spec.cardWidthMm + 2 * bleed))
      if (cols <= 0 || rows <= 0 || cols * rows !== capacity) {
        warnings.push('历史拼版行列无法由纸规与卡牌尺寸可靠反推，行列待核对')
        cols = null
        rows = null
      }
    }
  } else {
    warnings.push('历史工单缺拼版容量或当前套数/张数不完整，数量未比例缩放，待手工输入')
  }
  if (h.estimatedCostCents === null && estimatedCostCents === null) {
    warnings.push('历史工单无金额，价格待确认')
  }

  const qty = paperQuantityFields({
    goodSheets, productionWasteSheets, debugSheets,
    reelWidthMm, cutLengthMm, paperWeightGsm,
  })
  return {
    id: `history:${h.id}`,
    label: `历史工单 ${h.code}`,
    source: 'history',
    historyPaperOrderId: h.id,
    historyCode: h.code,
    plateName: h.plateName,
    frontPlates,
    backPlates,
    paperName: h.paperName ?? spec.paperName,
    paperWeightGsm,
    sheetSize: reelWidthMm && cutLengthMm ? `${reelWidthMm}×${cutLengthMm}` : h.sheetSize,
    cutSize: reelWidthMm && cutLengthMm ? `${reelWidthMm}×${cutLengthMm}` : h.cutSize,
    imposition: capacity,
    impositionCols: cols,
    impositionRows: rows,
    actualCardsPerImpression,
    blankCardsPerImpression,
    reelWidthMm,
    cutLengthMm,
    grainDirection: selectedHistoryCandidate?.grainDirection ?? (reelWidthMm ? 'along_cut_length' : null),
    rotate90: selectedHistoryCandidate?.rotate90 ?? null,
    goodSheets,
    productionWasteSheets,
    debugSheets,
    ...qty,
    colorCount: h.colorCount,
    surfaceTreatment: h.surfaceTreatment ?? spec.finish,
    supplierId: h.supplierId ?? spec.supplierId,
    estimatedCostCents,
    paperCostCents,
    basis: `同客户${spec.productId && h.productId === spec.productId ? '同产品' : ''}历史订纸工单 ${h.code} 带入纸规/拼版/供应商，按当前 ${spec.sets} 套重跑放数与成本`,
    warnings: [...new Set(warnings)],
    params: {
      historyPaperOrderId: h.id,
      carried: { reelWidthMm, cutLengthMm, capacity, frontPlates, backPlates, supplierId: h.supplierId },
      recalculatedFor: { sets: spec.sets, cardsPerSet: spec.cardsPerSet },
      defaultsUsed: { ...CARD_COST_DEFAULTS },
    },
  }
}

/**
 * 成本计算候选：复用 calcCardCost 的全部拼版 schemes，逐方案算总成本，
 * 按总成本升序（同价按总用纸升序）取前 N 条。参数为计算器现行默认值，
 * 快照标注待确认；卡牌尺寸/张数/套数缺失时返回空 + 缺项说明。
 */
export function costCalcCandidates(
  spec: CardComponentSpec,
  opts: { limit?: number; overrides?: Partial<CardCostInput> } = {},
): { candidates: PaperCandidate[]; missing: string[] } {
  const missing: string[] = []
  if (!spec.cardWidthMm || !spec.cardHeightMm) missing.push('卡牌尺寸')
  if (spec.cardsPerSet <= 0) missing.push('每套卡牌张数')
  if (spec.sets <= 0) missing.push('订单套数')
  if (missing.length) return { candidates: [], missing }

  const base: CardCostInput = {
    cardWidthMm: spec.cardWidthMm!,
    cardHeightMm: spec.cardHeightMm!,
    cardsPerSet: spec.cardsPerSet,
    paperGsm: spec.paperWeightGsm ?? 300,
    paperTonPrice: CARD_COST_DEFAULTS.paperTonPrice,
    bleedPerSideMm: CARD_COST_DEFAULTS.bleedPerSideMm,
    orderSets: spec.sets,
    commonBack: spec.colorMode === '4c-1c',
    rotationMode: 'auto',
    finish: spec.finish,
    colorMode: spec.colorMode,
    shape: spec.shape,
    printSetupFee: CARD_COST_DEFAULTS.printSetupFee,
    printPriceMid: CARD_COST_DEFAULTS.printPriceMid,
    printPriceHigh: CARD_COST_DEFAULTS.printPriceHigh,
    surfacePricePerSqm: CARD_COST_DEFAULTS.surfacePricePerSqm,
    slitPricePerSheet: CARD_COST_DEFAULTS.slitPricePerSheet,
    dieCost: 0,
    laborCost: 0,
    transportCost: 0,
    ...opts.overrides,
  }
  let first
  try {
    first = calcCardCost(base)
  } catch {
    return { candidates: [], missing: ['现有拼版规则无法排版（尺寸或张数超出机器限制），请手工输入'] }
  }
  const schemes = first.schemes.length ? first.schemes : [first.scheme]
  const candidates: PaperCandidate[] = []
  for (const scheme of schemes) {
    let r
    try {
      r = calcCardCost({ ...base, schemeId: scheme.id })
    } catch {
      continue
    }
    const s = r.scheme
    const qty = paperQuantityFields({
      goodSheets: r.goodSheets,
      productionWasteSheets: r.productionWasteSheets,
      debugSheets: r.debugSheets,
      reelWidthMm: s.reelWidthMm,
      cutLengthMm: s.cutLengthMm,
      paperWeightGsm: base.paperGsm,
    })
    const actualCardsPerImpression = Math.max(
      ...s.steps.map((st) => st.cardsOnPlate * st.setsPerImpression),
    )
    candidates.push({
      id: `cost:${s.id}`,
      label: s.label,
      source: 'cost_calc',
      plateName: spec.productName
        ? `${spec.productName}${spec.alias ? `-${spec.alias}` : ''}`
        : spec.alias,
      frontPlates: s.numPlates,
      backPlates: base.commonBack ? 1 : s.numPlates,
      paperName: spec.paperName,
      paperWeightGsm: base.paperGsm,
      sheetSize: `${s.reelWidthMm}×${s.cutLengthMm}`,
      cutSize: `${s.reelWidthMm}×${s.cutLengthMm}`,
      imposition: s.capacity,
      impositionCols: s.cols,
      impositionRows: s.rows,
      actualCardsPerImpression,
      blankCardsPerImpression: s.blankCardsPerImpression,
      reelWidthMm: s.reelWidthMm,
      cutLengthMm: s.cutLengthMm,
      grainDirection: s.grainDirection,
      rotate90: s.rotate90,
      goodSheets: r.goodSheets,
      productionWasteSheets: r.productionWasteSheets,
      debugSheets: r.debugSheets,
      ...qty,
      colorCount: spec.colorMode?.startsWith('1c') ? 1 : 4,
      surfaceTreatment: spec.finish,
      supplierId: spec.supplierId,
      estimatedCostCents: Math.round(r.totalCost * 100),
      paperCostCents: Math.round(r.paperCost * 100),
      basis: `成本计算拼版方案「${s.label}」：门幅 ${s.reelWidthMm}×裁切长 ${s.cutLengthMm}mm、${s.cols}×${s.rows}、实卡 ${actualCardsPerImpression}/印、白牌 ${s.blankCardsPerImpression}/印、${s.numPlates} 版、利用率 ${(s.paperUtilization * 100).toFixed(1)}%${s.tunedPreferred ? '、调优纸规' : ''}`,
      warnings: [
        '吨价/上机费/上油/分切为成本计算器现行默认值，无主数据维护，确认前请核对实价',
        ...r.warnings,
        ...(spec.paperWeightGsm ? [] : ['卡牌未填克重，按默认 300g 铜版纸口径计算']),
        ...(spec.paperName ? [] : ['卡牌未填纸张类型，纸名待确认']),
      ],
      params: {
        input: { ...base, schemeId: s.id },
        cardSizeMm: spec.sizeMm,
        scheme: {
          id: s.id, label: s.label, ruleTag: s.ruleTag,
          reelWidthMm: s.reelWidthMm, cutLengthMm: s.cutLengthMm,
          grainDirection: s.grainDirection, rotate90: s.rotate90,
          tunedPreferred: s.tunedPreferred,
          numPlates: s.numPlates, cols: s.cols, rows: s.rows,
          capacity: s.capacity, actualCardsPerImpression,
          blankCardsPerImpression: s.blankCardsPerImpression,
          paperUtilization: s.paperUtilization,
          goodSheets: r.goodSheets,
          productionWasteSheets: r.productionWasteSheets,
          orderSheets: r.orderSheets, debugSheets: r.debugSheets,
          totalSheets: r.totalSheets,
          paperWeightKg: qty.paperWeightKg,
          paperReams: qty.paperReams,
          orderQuantitySheets: qty.orderQuantitySheets,
          orderReams: qty.orderReams,
        },
        costs: {
          paperCost: r.paperCost, printCost: r.printCost,
          finishCost: r.finishCost, slitCost: r.slitCost,
          totalCost: r.totalCost, costPerSet: r.costPerSet,
          sheetPrice: r.sheetPrice,
        },
        defaultsUsed: { ...CARD_COST_DEFAULTS },
        paramsAsOf: new Date().toISOString().slice(0, 10),
      },
    })
  }
  candidates.sort(
    (a, b) =>
      (a.estimatedCostCents ?? Infinity) - (b.estimatedCostCents ?? Infinity) ||
      (a.paperTotal ?? Infinity) - (b.paperTotal ?? Infinity),
  )
  return { candidates: candidates.slice(0, opts.limit ?? 5), missing: [] }
}

/** 状态机：草稿→已确认→已下单；草稿/已确认可取消；已下单不可改不可取消。 */
export function canTransitionPaperOrder(
  from: PaperOrderStatus,
  to: PaperOrderStatus,
): boolean {
  if (from === to) return false
  if (from === 'draft') return to === 'confirmed' || to === 'cancelled'
  if (from === 'confirmed') return to === 'ordered' || to === 'cancelled' || to === 'draft'
  if (from === 'legacy') return to === 'confirmed' || to === 'cancelled'
  return false
}
