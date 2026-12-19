import { calcCardCost, calcPrintCostForFace, round2, type CardCostInput } from './card-cost-calc'
import { calcWasteSheets } from './card-imposition'
import {
  CARD_BACK_MODE_LABELS,
  resolveCardBackMode,
  type CardBackMode,
} from './card-back-mode'
import {
  calcMakereadySheets,
  parseSpotColorCounts,
  type MakereadyFace,
  type SpotColorCounts,
} from './print-makeready'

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
  /** 同一背面/不同背面；存量未补选且推断不出为 null（待确认） */
  cardBackMode: CardBackMode | null
  spotColors: SpotColorCounts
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
    cardBackMode: resolveCardBackMode(input.values),
    spotColors: parseSpotColorCounts(input.values),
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
    spec.cardBackMode ?? 'pending',
    spec.spotColors.front ?? 'pending',
    spec.spotColors.back ?? 'pending',
    spec.finish ?? '',
  ].join('|')
}

export type PaperCandidate = {
  id: string
  label: string
  source: 'history' | 'cost_calc'
  historyPaperOrderId?: string
  historyCode?: string
  /** 历史匹配层级：1 同客户同产品共用 / 2 数量尺寸一致跨产品共用 / 3 同产品仅参考 */
  historyMatchTier?: 1 | 2 | 3
  /** 数量+尺寸同时一致才可共用；参考候选不直接套用、不作默认选中 */
  referenceOnly?: boolean
  matchBasis?: string[]
  plateName: string | null
  frontPlates: number | null
  backPlates: number | null
  cardBackMode?: CardBackMode | null
  backImpressions?: number | null
  makereadyFaces?: MakereadyFace[]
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
  /** 以下由服务端关联订单部件补齐（快照缺失时），补不齐保持空不猜 */
  orderCode?: string | null
  productName?: string | null
  cardsPerSet?: number | null
  cardWidthMm?: number | null
  cardHeightMm?: number | null
  cardBackMode?: CardBackMode | null
  componentValues?: Record<string, unknown> | null
  /** matchHistoryPaperOrders 标注 */
  matchTier?: 1 | 2 | 3
  matchBasis?: string[]
  sameCustomer?: boolean
  sameProduct?: boolean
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
 * 历史匹配分层（用户规则）：卡牌数量一致 + 尺寸一致即可共用订纸数据，
 * 不必同客户同产品。缺一不算共用。
 * ① 同客户同产品且数量尺寸一致；② 任意历史数量尺寸一致（跨产品/跨客户
 * 共用，价格待确认）；③ 同客户同产品但数量或尺寸不同，仅参考不直接套。
 * 历史缺数量/尺寸时用关联订单部件补齐（服务端填 cardsPerSet/尺寸/
 * componentValues），补不齐不猜、不进共用层。
 */
export function historyCardFacts(h: HistoryPaperOrderLike): {
  cardsPerSet: number | null
  cardWidthMm: number | null
  cardHeightMm: number | null
  cardBackMode: CardBackMode | null
} {
  const snap = h.cardSnapshot ?? {}
  const comp = h.componentValues ?? {}
  const size =
    parseCardSizeMm(snap as Record<string, unknown>) ??
    parseCardSizeMm(comp)
  // 旧工单 cut_size 有时存卡牌成品尺寸（小尺寸），大尺寸是纸规不冒充卡牌尺寸
  const cut = parseSheetSize(h.cutSize)
  const cutAsCard =
    cut && cut.reelWidthMm <= 250 && cut.cutLengthMm <= 250 ? cut : null
  return {
    cardsPerSet:
      num(h.cardsPerSet) ?? num(snap.cardsPerSet) ?? num(comp.quantity),
    cardWidthMm: num(h.cardWidthMm) ?? num(snap.cardWidthMm) ?? size?.widthMm ?? cutAsCard?.reelWidthMm ?? null,
    cardHeightMm: num(h.cardHeightMm) ?? num(snap.cardHeightMm) ?? size?.heightMm ?? cutAsCard?.cutLengthMm ?? null,
    cardBackMode:
      h.cardBackMode ??
      resolveCardBackMode(snap as Record<string, unknown>) ??
      resolveCardBackMode(comp),
  }
}

export function matchHistoryPaperOrders(
  spec: CardComponentSpec,
  customerId: string,
  history: HistoryPaperOrderLike[],
): HistoryPaperOrderLike[] {
  const scored: Array<{ h: HistoryPaperOrderLike; tier: 1 | 2 | 3; sameCustomer: boolean; sameProduct: boolean }> = []
  for (const h of history) {
    const facts = historyCardFacts(h)
    const quantityMatch =
      facts.cardsPerSet !== null && spec.cardsPerSet > 0 &&
      facts.cardsPerSet === spec.cardsPerSet
    const sizeMatch =
      facts.cardWidthMm !== null && facts.cardHeightMm !== null &&
      spec.cardWidthMm !== null && spec.cardHeightMm !== null &&
      facts.cardWidthMm === spec.cardWidthMm &&
      facts.cardHeightMm === spec.cardHeightMm
    const shared = quantityMatch && sizeMatch
    const sameCustomer = h.customerId === customerId
    const sameProduct = Boolean(spec.productId && h.productId === spec.productId)
    let tier: 1 | 2 | 3
    if (shared && sameCustomer && sameProduct) tier = 1
    else if (shared) tier = 2
    else if (sameCustomer && sameProduct) tier = 3
    else continue
    const matchBasis = [
      ...(quantityMatch ? [`卡牌数量一致（${spec.cardsPerSet} 张/套）`] : [`卡牌数量不同（历史 ${facts.cardsPerSet ?? '未知'} 张/套，当前 ${spec.cardsPerSet} 张/套）`]),
      ...(sizeMatch ? [`尺寸一致（${spec.cardWidthMm}×${spec.cardHeightMm}mm）`] : [`尺寸不同（历史 ${facts.cardWidthMm ?? '?'}×${facts.cardHeightMm ?? '?'}mm，当前 ${spec.cardWidthMm ?? '?'}×${spec.cardHeightMm ?? '?'}mm）`]),
      `来源工单 ${h.code}${h.orderCode ? `（订单 ${h.orderCode}）` : ''}${h.productName ?? h.plateName ? `·${h.productName ?? h.plateName}` : ''}`,
      tier === 1 ? '同客户同产品' : tier === 2 ? (sameCustomer ? '同客户跨产品共用' : '跨客户跨产品共用') : '同客户同产品仅参考',
    ]
    scored.push({
      h: { ...h, matchTier: tier, matchBasis, sameCustomer, sameProduct },
      tier, sameCustomer, sameProduct,
    })
  }
  return scored
    .sort((a, b) =>
      a.tier - b.tier ||
      Number(b.sameCustomer) - Number(a.sameCustomer) ||
      Number(b.sameProduct) - Number(a.sameProduct) ||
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
  const paperWeightGsm = spec.paperWeightGsm ?? h.paperWeightGsm
  const frontPlates = h.frontPlates ?? selectedHistoryCandidate?.frontPlates ?? null
  const historyBackPlates = h.backPlates ?? selectedHistoryCandidate?.backPlates ?? null
  // 当前订单背面模式为准：同一背面只出一个背面版，不同背面逐版对应
  const backPlates =
    spec.cardBackMode === 'same'
      ? 1
      : spec.cardBackMode === 'different'
        ? frontPlates
        : historyBackPlates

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
  let makereadyFaces: MakereadyFace[] = []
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
    void printRuns
    // 跑纸新规则逐上机面计：同一背面只计一次（按背面总印数）
    const impPerFace = Math.ceil((spec.sets + wasteSets) / setsPerImpression)
    const frontSpot = spec.spotColors.front ?? 0
    const backSpot = spec.spotColors.back ?? 0
    makereadyFaces = [
      ...Array.from({ length: plates }, (_, i) => ({
        label: `版${i + 1}正面`,
        impressions: impPerFace,
        spotColorCount: frontSpot,
        sheets: calcMakereadySheets(impPerFace, frontSpot),
      })),
      ...(spec.cardBackMode === 'same'
        ? [{
            label: '背面',
            impressions: plates * impPerFace,
            spotColorCount: backSpot,
            sheets: calcMakereadySheets(plates * impPerFace, backSpot),
          }]
        : Array.from(
            { length: backPlates && backPlates > 0 ? backPlates : plates },
            (_, i) => ({
              label: `版${i + 1}背面`,
              impressions: impPerFace,
              spotColorCount: backSpot,
              sheets: calcMakereadySheets(impPerFace, backSpot),
            }),
          )),
    ]
    debugSheets = makereadyFaces.reduce((sum, f) => sum + f.sheets, 0)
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
      // 同一背面：背面一个版、印数=各正面之和；不同背面：逐版各印一份
      const faceImpressions = [
        ...Array.from({ length: plates }, () => impressionsPerFace),
        ...(spec.cardBackMode === 'same'
          ? [plates * impressionsPerFace]
          : Array.from(
              { length: backPlates && backPlates > 0 ? backPlates : plates },
              () => impressionsPerFace,
            )),
      ]
      const printCost = faceImpressions
        .map((imp) =>
          calcPrintCostForFace(
            imp,
            CARD_COST_DEFAULTS.printSetupFee,
            CARD_COST_DEFAULTS.printPriceMid,
            CARD_COST_DEFAULTS.printPriceHigh,
          ),
        )
        .reduce((a, b) => a + b, 0)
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
  if (spec.spotColors.pending) warnings.push(`专色数量待确认（${spec.spotColors.basis}），跑纸暂按 0 个专色估算`)
  const tier = h.matchTier ?? 1
  const facts = historyCardFacts(h)
  if (tier === 2) warnings.push('跨产品共用，供应商与价格待确认（带入的是来源工单供应商，不冒充当前报价）')
  if (tier === 3) warnings.push('同产品但卡牌数量或尺寸不同，仅作参考不直接套用，请核对拼版后再选用')
  if (h.paperWeightGsm && spec.paperWeightGsm && h.paperWeightGsm !== spec.paperWeightGsm) {
    warnings.push(`克重不同（历史 ${h.paperWeightGsm}g，当前 ${spec.paperWeightGsm}g），纸规可参考，金额已按当前克重重算`)
  }
  if (facts.cardBackMode && spec.cardBackMode && facts.cardBackMode !== spec.cardBackMode) {
    warnings.push(`背面模式不同（历史${CARD_BACK_MODE_LABELS[facts.cardBackMode]}，当前${CARD_BACK_MODE_LABELS[spec.cardBackMode]}），拼版版数与跑纸已按当前背面模式重算`)
  }
  const histSnap = (h.cardSnapshot ?? {}) as Record<string, unknown>
  const histSpotKnown = ['spotColorCount','spotColorCountFront','spotColorCountBack','colorMode'].some((k) => k in histSnap)
  const histSpot = histSpotKnown ? parseSpotColorCounts(histSnap) : { front: null, back: null }
  if (
    (histSpot.front !== null && spec.spotColors.front !== null && histSpot.front !== spec.spotColors.front) ||
    (histSpot.back !== null && spec.spotColors.back !== null && histSpot.back !== spec.spotColors.back)
  ) {
    warnings.push('专色数量与历史不同，跑纸已按当前专色重算')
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
    label: tier === 2 ? `共用历史工单 ${h.code}` : tier === 3 ? `参考历史工单 ${h.code}（不直接套用）` : `历史工单 ${h.code}`,
    source: 'history',
    historyPaperOrderId: h.id,
    historyCode: h.code,
    historyMatchTier: tier,
    referenceOnly: tier === 3,
    matchBasis: h.matchBasis ?? [],
    plateName: h.plateName,
    frontPlates,
    backPlates,
    cardBackMode: spec.cardBackMode,
    makereadyFaces,
    backImpressions:
      spec.cardBackMode === 'same' && frontPlates
        ? frontPlates * Math.ceil((spec.sets + calcWasteSheets(spec.sets)) / (frontPlates === 1 && capacity && capacity >= spec.cardsPerSet ? Math.max(1, Math.floor(capacity / spec.cardsPerSet)) : 1))
        : null,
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
    basis: `${tier === 1 ? '同客户同产品' : tier === 2 ? '跨产品共用' : '同产品参考'}历史订纸工单 ${h.code} 带入纸规/拼版/背面口径/跑纸参数，按当前 ${spec.sets} 套重跑放数与成本；匹配依据：${(h.matchBasis ?? []).join('、')}；跑纸 ${debugSheets ?? '待确认'} 张（${makereadyFaces.map((f) => `${f.label} ${f.impressions}印${f.spotColorCount ? `+${f.spotColorCount}专色` : ''}=${f.sheets}`).join('、')}）`,
    warnings: [...new Set(warnings)],
    params: {
      historyPaperOrderId: h.id,
      match: { tier, shared: tier !== 3, basis: h.matchBasis ?? [], sourceOrderCode: h.orderCode ?? null, sourceProductName: h.productName ?? h.plateName },
      pricePendingConfirmation: tier === 2,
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
    cardBackMode: spec.cardBackMode,
    spotColorCountFront: spec.spotColors.front,
    spotColorCountBack: spec.spotColors.back,
    commonBack: spec.cardBackMode === 'same',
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
      backPlates: r.backPlates,
      cardBackMode: spec.cardBackMode,
      backImpressions: r.backImpressions,
      makereadyFaces: r.makereadyFaces,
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
      basis: `成本计算拼版方案「${s.label}」（${spec.cardBackMode ? CARD_BACK_MODE_LABELS[spec.cardBackMode] : '背面待确认'}，正面 ${r.frontPlates} 版/背面 ${r.backPlates} 版/背面印数 ${r.backImpressions}，纸规与正面一致，跑纸 ${r.debugSheets} 张（${r.makereadyFaces.map((f) => `${f.label} ${f.impressions}印${f.spotColorCount ? `+${f.spotColorCount}专色` : ''}=${f.sheets}`).join('、')}）：门幅 ${s.reelWidthMm}×裁切长 ${s.cutLengthMm}mm、${s.cols}×${s.rows}、实卡 ${actualCardsPerImpression}/印、白牌 ${s.blankCardsPerImpression}/印、${s.numPlates} 版、利用率 ${(s.paperUtilization * 100).toFixed(1)}%${s.tunedPreferred ? '、调优纸规' : ''}`,
      warnings: [
        '吨价/上机费/上油/分切为成本计算器现行默认值，无主数据维护，确认前请核对实价',
        ...r.warnings,
        ...(spec.paperWeightGsm ? [] : ['卡牌未填克重，按默认 300g 铜版纸口径计算']),
        ...(spec.paperName ? [] : ['卡牌未填纸张类型，纸名待确认']),
        ...(spec.spotColors.pending ? [`专色数量待确认（${spec.spotColors.basis}），跑纸暂按 0 个专色估算，请在卡牌配件填专色数`] : []),
        ...(spec.cardBackMode ? [] : ['卡牌背面未补选（同一背面/不同背面待确认），候选暂按不同背面逐版估算，请在订单卡牌配件补选后重新生成']),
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
          makereadyFaces: r.makereadyFaces, cardBackMode: spec.cardBackMode,
          backPlates: r.backPlates, backImpressions: r.backImpressions,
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
