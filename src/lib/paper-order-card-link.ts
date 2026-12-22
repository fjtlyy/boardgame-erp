import { calcCardCost, calcPrintCostForFace, round2, type CardCostInput } from './card-cost-calc'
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
import { normalizeProductName } from './product-identity'
import { paperOpenCountValue } from './paper-open-count'
import {
  calcProductionSpoilage,
  detectSpoilageDifficulty,
  detectSpoilageProcesses,
  summarizeProductionSpoilage,
  type ProductionSpoilageResult,
} from './production-spoilage'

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

export type PaperOrderSource =
  | 'history'
  | 'cost_calc'
  | 'manual'
  | 'legacy'
  | 'manual_link'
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
  manual_link: '手动关联订单',
}

export const PAPER_ORDER_STATUS_LABELS: Record<PaperOrderStatus, string> = {
  draft: '草稿待确认',
  confirmed: '已确认',
  ordered: '已下单',
  cancelled: '已取消',
  legacy: '历史存量',
}

/**
 * 过期提示口径（用户定）：订纸工单已确认/已下单后不再提示「已过期核对」，
 * 确认了就 OK、已下单就行；只有草稿过期才提示刷新。
 * 存量已确认/已下单工单的过期标记保留在库里但不显示、不拦截。
 */
export function showPaperStaleBadge(status: string, isStale: boolean): boolean {
  return isStale && status === 'draft'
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

/**
 * 候选匹配优先级（用户 2026-12-19 原则）：
 * 1 同一游戏名卡牌的历史订纸工单；2 不同游戏但尺寸+每套数量都一致的
 * 历史共用；3 成本计算公式推荐尺寸/候选。默认选中最高层级第一条。
 */
export type PaperMatchPriority = 1 | 2 | 3

export const PAPER_MATCH_PRIORITY_LABELS: Record<PaperMatchPriority, string> = {
  1: '第一优先·同一游戏名',
  2: '第二优先·相同尺寸及数量',
  3: '第三优先·成本计算推荐',
}

/** 商品别名（erp.aliases kind='product'）：alias 与 target 指同一游戏。 */
export type ProductAliasLike = {
  alias: string
  target: string
  customerId?: string | null
}

export type PaperCandidate = {
  id: string
  label: string
  source: 'history' | 'cost_calc'
  historyPaperOrderId?: string
  historyCode?: string
  /** 匹配优先级层级：1 同一游戏名 / 2 相同尺寸及数量 / 3 成本计算推荐 */
  matchPriority?: PaperMatchPriority
  matchPriorityLabel?: string
  /** 历史候选层级（与 matchPriority 同值，仅历史候选有） */
  historyMatchTier?: 1 | 2
  /** 兼容旧存量候选字段；新规则下历史候选均可选用，恒为 false */
  referenceOnly?: boolean
  matchBasis?: string[]
  /** 与当前卡牌的差异（数量/尺寸/克重/背面/专色等），醒目标注不静默 */
  matchDifferences?: string[]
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
  /** 开数：备纸尺寸与裁切尺寸之比（可裁张数），非拼版容量 */
  imposition: number | null
  impositionCols: number | null
  impositionRows: number | null
  actualCardsPerImpression: number | null
  blankCardsPerImpression: number | null
  reelWidthMm: number | null
  cutLengthMm: number | null
  grainDirection: string | null
  rotate90: boolean | null
  /** 印刷数量（净印张） */
  goodSheets: number | null
  /** 生产放数（后道固定 + 变动损耗） */
  productionWasteSheets: number | null
  /** 调机数量（仅印刷机上机调机） */
  debugSheets: number | null
  /** 订纸总数量 = 印刷数量 + 生产放数 + 调机数量 */
  totalSheets: number | null
  /** 生产放数新公式明细 */
  spoilage?: ProductionSpoilageResult | null
  paperWeightKg: number | null
  paperReams: number | null
  /** 按整令（500 张）向上取整的订购张数 */
  orderQuantitySheets: number | null
  orderReams: number | null
  /** 兼容旧字段：印刷数量 */
  printSheets: number | null
  /** 兼容旧字段：生产放数 + 调机数量 */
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
  /** 历史产品被合并到的产品 id（erp.products.merged_into_id） */
  productMergedIntoId?: string | null
  /** matchHistoryPaperOrders 标注 */
  matchTier?: 1 | 2
  matchBasis?: string[]
  matchDifferences?: string[]
  sameCustomer?: boolean
  /** 同一游戏（product_id/归一游戏名/别名/版名任一命中） */
  sameProduct?: boolean
  /** 同一游戏的认定依据：product_id / 游戏名归一 / 别名 / 版名含游戏名 */
  gameMatchBasis?: string | null
  quantityMatch?: boolean
  sizeMatch?: boolean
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
 * 历史匹配分层（用户 2026-12-19 原则）：订纸工单数据匹配优先同一
 * 游戏名的卡片，其次相同尺寸及数量的卡片，最后成本计算公式推荐。
 * ① 同一游戏名历史（同客户最前、跨客户其次并标注；数量尺寸也一致
 *    的排在同层最前；数量/尺寸有变化仍属第一优先，差异标注并按
 *    当前数量尺寸重算，不直接套旧数量）；
 * ② 不同游戏但卡牌尺寸+每套数量都一致的历史共用（标来源、供应商
 *    价格待确认），缺一不算共用；
 * ③ 成本计算候选（costCalcCandidates），不在本函数内。
 * 同一游戏认定顺序：product_id（含合并指向）→ 游戏名归一相等 →
 * 别名（erp.aliases）→ 版名以游戏名开头（存量工单无产品关联时）。
 * 历史缺数量/尺寸时用关联订单部件补齐（服务端填 cardsPerSet/尺寸/
 * componentValues），补不齐不猜：同游戏仍进第一优先并标注未知，
 * 不同游戏不进第二优先。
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

function canonicalGameName(
  name: string,
  aliasToTarget: Map<string, string>,
): string {
  let cur = normalizeProductName(name)
  const seen = new Set<string>()
  while (aliasToTarget.has(cur) && !seen.has(cur)) {
    seen.add(cur)
    cur = aliasToTarget.get(cur)!
  }
  return cur
}

function sameGameBasis(
  spec: CardComponentSpec,
  h: HistoryPaperOrderLike,
  aliasToTarget: Map<string, string>,
): string | null {
  if (
    spec.productId &&
    (h.productId === spec.productId || h.productMergedIntoId === spec.productId)
  ) {
    return 'product_id 一致'
  }
  const specName = spec.productName?.trim()
  if (!specName) return null
  const snapName =
    typeof h.cardSnapshot?.productName === 'string'
      ? (h.cardSnapshot.productName as string)
      : null
  const historyName = h.productName?.trim() || snapName?.trim() || null
  if (historyName) {
    if (normalizeProductName(historyName) === normalizeProductName(specName)) {
      return '游戏名归一一致'
    }
    if (
      canonicalGameName(historyName, aliasToTarget) ===
      canonicalGameName(specName, aliasToTarget)
    ) {
      return `别名一致（历史「${historyName}」与当前「${specName}」为同一游戏）`
    }
    return null
  }
  // 存量工单无产品名：版名以游戏名开头（后接分隔符或即游戏名本身）才认
  const plate = h.plateName?.trim()
  if (plate) {
    const plateNorm = normalizeProductName(plate)
    const specNorm = normalizeProductName(specName)
    const specCanon = canonicalGameName(specName, aliasToTarget)
    for (const prefix of new Set([specNorm, specCanon])) {
      if (
        plateNorm === prefix ||
        (plateNorm.startsWith(prefix) &&
          /[\s\-_·・/\\]/.test(plateNorm.charAt(prefix.length)))
      ) {
        return `版名含游戏名（${plate}）`
      }
    }
  }
  return null
}

export function matchHistoryPaperOrders(
  spec: CardComponentSpec,
  customerId: string,
  history: HistoryPaperOrderLike[],
  aliases: ProductAliasLike[] = [],
): HistoryPaperOrderLike[] {
  const aliasToTarget = new Map<string, string>()
  for (const a of aliases) {
    if (!a.alias?.trim() || !a.target?.trim()) continue
    aliasToTarget.set(
      normalizeProductName(a.alias),
      normalizeProductName(a.target),
    )
  }
  type Scored = {
    h: HistoryPaperOrderLike
    tier: 1 | 2
    sameCustomer: boolean
    exact: boolean
    quantityMatch: boolean
    sizeMatch: boolean
    identityRank: number
  }
  const scored: Scored[] = []
  for (const h of history) {
    const facts = historyCardFacts(h)
    const quantityKnown = facts.cardsPerSet !== null && spec.cardsPerSet > 0
    const sizeKnown =
      facts.cardWidthMm !== null && facts.cardHeightMm !== null &&
      spec.cardWidthMm !== null && spec.cardHeightMm !== null
    const quantityMatch = quantityKnown && facts.cardsPerSet === spec.cardsPerSet
    const sizeMatch =
      sizeKnown &&
      facts.cardWidthMm === spec.cardWidthMm &&
      facts.cardHeightMm === spec.cardHeightMm
    const gameBasis = sameGameBasis(spec, h, aliasToTarget)
    const sameGame = gameBasis !== null
    const sameCustomer = h.customerId === customerId
    let tier: 1 | 2
    if (sameGame) tier = 1
    else if (quantityMatch && sizeMatch) tier = 2
    else continue
    const differences: string[] = []
    if (!quantityMatch) {
      differences.push(
        quantityKnown
          ? `卡牌数量不同（历史 ${facts.cardsPerSet} 张/套，当前 ${spec.cardsPerSet} 张/套）`
          : '历史卡牌数量未知，无法核对数量差异',
      )
    }
    if (!sizeMatch) {
      differences.push(
        sizeKnown
          ? `卡牌尺寸不同（历史 ${facts.cardWidthMm}×${facts.cardHeightMm}mm，当前 ${spec.cardWidthMm}×${spec.cardHeightMm}mm）`
          : '历史卡牌尺寸未知，无法核对尺寸差异',
      )
    }
    const matchBasis = [
      tier === 1
        ? `${PAPER_MATCH_PRIORITY_LABELS[1]}（${sameCustomer ? '同客户' : '跨客户'}，${gameBasis}）`
        : `${PAPER_MATCH_PRIORITY_LABELS[2]}（不同游戏，尺寸与每套数量都一致）`,
      ...(quantityMatch
        ? [`卡牌数量一致（${spec.cardsPerSet} 张/套）`]
        : [differences.find((d) => d.includes('数量'))!]),
      ...(sizeMatch
        ? [`尺寸一致（${spec.cardWidthMm}×${spec.cardHeightMm}mm）`]
        : [differences.find((d) => d.includes('尺寸'))!]),
      `来源工单 ${h.code}${h.orderCode ? `（订单 ${h.orderCode}）` : ''}${h.productName ?? h.plateName ? `·${h.productName ?? h.plateName}` : ''}`,
    ]
    scored.push({
      h: {
        ...h,
        matchTier: tier,
        matchBasis,
        matchDifferences: differences,
        sameCustomer,
        sameProduct: sameGame,
        gameMatchBasis: gameBasis,
        quantityMatch,
        sizeMatch,
      },
      tier,
      sameCustomer,
      exact: quantityMatch && sizeMatch,
      quantityMatch,
      sizeMatch,
      identityRank: gameBasis?.startsWith('product_id')
        ? 0
        : gameBasis?.startsWith('游戏名')
          ? 1
          : gameBasis?.startsWith('别名')
            ? 2
            : 3,
    })
  }
  return scored
    .sort((a, b) =>
      a.tier - b.tier ||
      // 同一游戏名层内：同客户最前，跨客户其次
      Number(b.sameCustomer) - Number(a.sameCustomer) ||
      // 数量尺寸也一致的同游戏排最前，其次单项一致
      Number(b.exact) - Number(a.exact) ||
      Number(b.quantityMatch) - Number(a.quantityMatch) ||
      Number(b.sizeMatch) - Number(a.sizeMatch) ||
      a.identityRank - b.identityRank ||
      String(b.h.orderDate ?? b.h.createdAt).localeCompare(
        String(a.h.orderDate ?? a.h.createdAt),
      ),
    )
    .map((x) => x.h)
}

/** 调机依据汇总（不逐版枚举）：正面 X 版×每版 Y 印、背面 …。 */
export function summarizeMakereadyFaces(faces: MakereadyFace[]): string {
  if (!faces.length) return '待确认'
  const front = faces.filter((f) => f.label.includes('正面'))
  const back = faces.filter((f) => f.label.includes('背面'))
  const part = (label: string, list: MakereadyFace[]) => {
    if (!list.length) return null
    const per = list[0]
    const uniform = list.every(
      (f) => f.impressions === per.impressions && f.sheets === per.sheets &&
        f.spotColorCount === per.spotColorCount,
    )
    const total = list.reduce((s, f) => s + f.sheets, 0)
    return uniform
      ? `${label} ${list.length} 版×每版 ${per.impressions} 印${per.spotColorCount ? `+${per.spotColorCount} 专色` : ''}，调机 ${per.sheets} 张/版共 ${total} 张`
      : `${label} ${list.length} 版，调机共 ${total} 张`
  }
  return [part('正面', front), part('背面', back)].filter(Boolean).join('；')
}

/**
 * 历史候选（用户 2026-12-19 规则）：引用历史数据只使用历史的备纸
 * 尺寸与裁切尺寸，其余参数（拼版容量/行列、正面/背面版数、印数、
 * 成品/放数/跑纸、纸量、成本）一律按当前订单套数、每套张数、卡牌
 * 尺寸与背面模式重新计算，历史版数/印数/数量/金额/供应商一律不带入。
 * 纸张克重、纸张名称、表面处理以当前订单为准，当前缺失才用历史补齐
 * 并标注来源。历史纸规放不下当前卡牌时数量留空并警告改选成本推荐。
 */
export function historyCandidate(
  spec: CardComponentSpec,
  h: HistoryPaperOrderLike,
): PaperCandidate {
  const warnings: string[] = []
  const tier = h.matchTier ?? 1
  const facts = historyCardFacts(h)

  // —— 历史只带两个尺寸：备纸尺寸（sheetSize）与裁切尺寸（cutSize）——
  const stock = parseSheetSize(h.sheetSize)
  const cut = parseSheetSize(h.cutSize)
  // 裁切尺寸为大尺寸时是裁切后上机纸规；小尺寸是卡牌成品裁切尺寸，
  // 拼版上机纸规用备纸尺寸。两者原样保留在候选 sheetSize/cutSize。
  const printSheet = cut && (cut.reelWidthMm > 250 || cut.cutLengthMm > 250) ? cut : stock
  const reelWidthMm = printSheet?.reelWidthMm ?? null
  const cutLengthMm = printSheet?.cutLengthMm ?? null
  const stockSizeLabel = stock ? `${stock.reelWidthMm}×${stock.cutLengthMm}` : h.sheetSize
  const cutSizeLabel = h.cutSize

  // —— 克重/纸名/表面处理：当前订单优先，缺失历史补齐，标来源 ——
  const paperWeightGsm = spec.paperWeightGsm ?? h.paperWeightGsm
  const paperName = spec.paperName ?? h.paperName
  const surfaceTreatment = spec.finish ?? h.surfaceTreatment
  const sources = {
    paperWeightGsm: spec.paperWeightGsm ? '当前订单' : h.paperWeightGsm ? '历史补齐' : '待确认',
    paperName: spec.paperName ? '当前订单' : h.paperName ? '历史补齐' : '待确认',
    surfaceTreatment: spec.finish ? '当前订单' : h.surfaceTreatment ? '历史补齐' : '待确认',
  }
  if (sources.paperWeightGsm === '历史补齐') warnings.push(`当前订单未填克重，克重 ${h.paperWeightGsm}g 由历史工单补齐待确认`)
  if (sources.paperName === '历史补齐') warnings.push(`当前订单未填纸张名称，纸名「${h.paperName}」由历史工单补齐待确认`)
  if (sources.surfaceTreatment === '历史补齐') warnings.push(`当前订单未填表面处理，「${h.surfaceTreatment}」由历史工单补齐待确认`)

  // —— 拼版容量：历史纸规 + 当前卡牌尺寸重排，不套历史容量/版数 ——
  let capacity: number | null = null
  let cols: number | null = null
  let rows: number | null = null
  let rotate90: boolean | null = null
  if (reelWidthMm && cutLengthMm && spec.cardWidthMm && spec.cardHeightMm) {
    const bleed = CARD_COST_DEFAULTS.bleedPerSideMm
    const grid = (cardW: number, cardH: number) => ({
      cols: Math.floor((cutLengthMm - 9) / (cardH + 2 * bleed)),
      rows: Math.floor((reelWidthMm - 10) / (cardW + 2 * bleed)),
    })
    const normal = grid(spec.cardWidthMm, spec.cardHeightMm)
    const rotated = grid(spec.cardHeightMm, spec.cardWidthMm)
    const pick =
      rotated.cols * rotated.rows > normal.cols * normal.rows
        ? { ...rotated, rotated: true }
        : { ...normal, rotated: false }
    if (pick.cols > 0 && pick.rows > 0) {
      capacity = pick.cols * pick.rows
      cols = pick.cols
      rows = pick.rows
      rotate90 = pick.rotated
    } else {
      warnings.push(
        `历史纸规 ${reelWidthMm}×${cutLengthMm}mm 放不下当前卡牌 ${spec.cardWidthMm}×${spec.cardHeightMm}mm，数量未套用历史，请改选成本计算推荐或手工输入`,
      )
    }
  } else if (!reelWidthMm || !cutLengthMm) {
    warnings.push('历史工单缺备纸/裁切尺寸，无法按当前订单重算拼版，请改选成本计算推荐或手工输入')
  } else {
    warnings.push('当前卡牌尺寸缺失，无法按历史纸规重算拼版，待手工输入')
  }

  // —— 版数/印数/放数/跑纸/纸量/成本：全部按当前订单重算 ——
  const frontPlates =
    capacity && capacity > 0 && spec.cardsPerSet > 0
      ? Math.ceil(spec.cardsPerSet / capacity)
      : null
  const backPlates =
    frontPlates === null
      ? null
      : spec.cardBackMode === 'same'
        ? 1
        : frontPlates
  if (frontPlates !== null && !spec.cardBackMode) {
    warnings.push('卡牌背面未补选（同一背面/不同背面待确认），背面暂按不同背面逐版估算，请补选后重新生成')
  }

  let goodSheets: number | null = null
  let productionWasteSheets: number | null = null
  let debugSheets: number | null = null
  let estimatedCostCents: number | null = null
  let paperCostCents: number | null = null
  let makereadyFaces: MakereadyFace[] = []
  let spoilage: ProductionSpoilageResult | null = null
  let actualCardsPerImpression: number | null = null
  let blankCardsPerImpression: number | null = null
  let backImpressions: number | null = null

  if (capacity && frontPlates && spec.sets > 0 && spec.cardsPerSet > 0) {
    const setsPerImpression =
      frontPlates === 1 && capacity >= spec.cardsPerSet
        ? Math.max(1, Math.floor(capacity / spec.cardsPerSet))
        : 1
    const impPerFace = Math.ceil(spec.sets / setsPerImpression)
    goodSheets = frontPlates * impPerFace
    const frontSpot = spec.spotColors.front ?? 0
    const backSpot = spec.spotColors.back ?? 0
    backImpressions =
      spec.cardBackMode === 'same' ? frontPlates * impPerFace : impPerFace
    makereadyFaces = [
      ...Array.from({ length: frontPlates }, (_, i) => ({
        label: `版${i + 1}正面`,
        impressions: impPerFace,
        spotColorCount: frontSpot,
        sheets: calcMakereadySheets(impPerFace, frontSpot),
      })),
      ...(spec.cardBackMode === 'same'
        ? [{
            label: '背面',
            impressions: backImpressions,
            spotColorCount: backSpot,
            sheets: calcMakereadySheets(backImpressions, backSpot),
          }]
        : Array.from({ length: backPlates ?? frontPlates }, (_, i) => ({
            label: `版${i + 1}背面`,
            impressions: impPerFace,
            spotColorCount: backSpot,
            sheets: calcMakereadySheets(impPerFace, backSpot),
          }))),
    ]
    spoilage = calcProductionSpoilage({
      netSheets: goodSheets,
      faces: makereadyFaces.map((f) => ({ label: f.label, spotColorCount: f.spotColorCount })),
      processes: detectSpoilageProcesses({ finish: surfaceTreatment, values: spec.values }),
      difficultyFlags: detectSpoilageDifficulty({
        paperName, paperWeightGsm, values: spec.values,
      }),
    })
    productionWasteSheets = spoilage.productionSpoilage
    debugSheets = spoilage.fixedSpoilage
    // 表面处理/分切计价基数保持净印张+变动损耗，分类调整不改价。
    const orderSheets = goodSheets + spoilage.varSpoilage
    actualCardsPerImpression =
      setsPerImpression > 1
        ? spec.cardsPerSet * setsPerImpression
        : Math.min(capacity, Math.ceil(spec.cardsPerSet / frontPlates))
    blankCardsPerImpression = Math.max(0, capacity - actualCardsPerImpression)

    if (reelWidthMm && cutLengthMm && paperWeightGsm) {
      const areaSqm = (reelWidthMm / 1000) * (cutLengthMm / 1000)
      const sheetPrice =
        areaSqm * paperWeightGsm / 1000 * (CARD_COST_DEFAULTS.paperTonPrice / 1000)
      const total = goodSheets + productionWasteSheets + debugSheets
      const paperCost = total * sheetPrice
      const faceImpressions = [
        ...Array.from({ length: frontPlates }, () => impPerFace),
        ...(spec.cardBackMode === 'same'
          ? [backImpressions]
          : Array.from({ length: backPlates ?? frontPlates }, () => impPerFace)),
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
      const noFinish = /^(无|不覆膜|不上油|none)$/i.test((surfaceTreatment ?? '').trim())
      const finishCost = noFinish
        ? 0
        : orderSheets * areaSqm * CARD_COST_DEFAULTS.surfacePricePerSqm
      const slitCost = orderSheets * CARD_COST_DEFAULTS.slitPricePerSheet
      paperCostCents = Math.round(paperCost * 100)
      estimatedCostCents = Math.round((paperCost + printCost + finishCost + slitCost) * 100)
      warnings.push('历史只带备纸/裁切尺寸，其余按当前订单重算；吨价/上机费/上油/分切为默认值待确认')
    } else {
      warnings.push('缺纸规或克重，金额无法重算待确认')
    }
  } else if (capacity) {
    warnings.push('当前套数/每套张数不完整，数量待手工输入')
  }

  if (spec.spotColors.pending) warnings.push(`专色数量待确认（${spec.spotColors.basis}），调机暂按 0 个专色估算`)
  if (tier === 2) warnings.push('不同游戏共用（相同尺寸及数量），供应商与价格待确认（历史供应商不带入）')
  if (tier === 1 && h.sameCustomer === false) warnings.push('跨客户同一游戏名，供应商与价格待确认（历史供应商不带入）')
  for (const d of h.matchDifferences ?? []) {
    if (d.includes('未知')) warnings.push(`${d}，请核对后再确认工单`)
  }
  if (h.paperWeightGsm && spec.paperWeightGsm && h.paperWeightGsm !== spec.paperWeightGsm) {
    warnings.push(`克重不同（历史 ${h.paperWeightGsm}g，当前 ${spec.paperWeightGsm}g），已按当前订单克重重算`)
  }
  if (facts.cardBackMode && spec.cardBackMode && facts.cardBackMode !== spec.cardBackMode) {
    warnings.push(`背面模式不同（历史${CARD_BACK_MODE_LABELS[facts.cardBackMode]}，当前${CARD_BACK_MODE_LABELS[spec.cardBackMode]}），版数与调机已按当前背面模式重算`)
  }
  const histSnap = (h.cardSnapshot ?? {}) as Record<string, unknown>
  const histSpotKnown = ['spotColorCount','spotColorCountFront','spotColorCountBack','colorMode'].some((k) => k in histSnap)
  const histSpot = histSpotKnown ? parseSpotColorCounts(histSnap) : { front: null, back: null }
  if (
    (histSpot.front !== null && spec.spotColors.front !== null && histSpot.front !== spec.spotColors.front) ||
    (histSpot.back !== null && spec.spotColors.back !== null && histSpot.back !== spec.spotColors.back)
  ) {
    warnings.push('专色数量与历史不同，调机已按当前专色重算')
  }
  if (estimatedCostCents === null) warnings.push('价格待确认')

  const qty = paperQuantityFields({
    goodSheets, productionWasteSheets, debugSheets,
    reelWidthMm, cutLengthMm, paperWeightGsm,
  })
  const differences = [
    ...(h.matchDifferences ?? []),
    ...(h.paperWeightGsm && spec.paperWeightGsm && h.paperWeightGsm !== spec.paperWeightGsm
      ? [`克重不同（历史 ${h.paperWeightGsm}g，当前 ${spec.paperWeightGsm}g）`]
      : []),
    ...(facts.cardBackMode && spec.cardBackMode && facts.cardBackMode !== spec.cardBackMode
      ? [`背面模式不同（历史${CARD_BACK_MODE_LABELS[facts.cardBackMode]}，当前${CARD_BACK_MODE_LABELS[spec.cardBackMode]}）`]
      : []),
  ]
  return {
    id: `history:${h.id}`,
    label:
      tier === 1
        ? `同一游戏名历史工单 ${h.code}${h.sameCustomer === false ? '（跨客户）' : ''}${differences.length ? '（有差异，已按当前规格重算）' : ''}`
        : `相同尺寸数量共用历史工单 ${h.code}`,
    source: 'history',
    historyPaperOrderId: h.id,
    historyCode: h.code,
    matchPriority: tier,
    matchPriorityLabel: PAPER_MATCH_PRIORITY_LABELS[tier],
    historyMatchTier: tier,
    referenceOnly: false,
    matchBasis: h.matchBasis ?? [],
    matchDifferences: differences,
    plateName: spec.productName
      ? `${spec.productName}${spec.alias ? `-${spec.alias}` : ''}`
      : spec.alias,
    frontPlates,
    backPlates,
    cardBackMode: spec.cardBackMode,
    makereadyFaces,
    backImpressions,
    paperName,
    paperWeightGsm,
    sheetSize: stockSizeLabel,
    cutSize: cutSizeLabel,
    // 开数 = 备纸尺寸与裁切尺寸之比（可裁张数），拼版容量另存实卡/行列
    imposition: paperOpenCountValue(stockSizeLabel, cutSizeLabel),
    impositionCols: cols,
    impositionRows: rows,
    actualCardsPerImpression,
    blankCardsPerImpression,
    reelWidthMm,
    cutLengthMm,
    grainDirection: reelWidthMm ? 'along_cut_length' : null,
    rotate90,
    goodSheets,
    productionWasteSheets,
    debugSheets,
    spoilage,
    ...qty,
    colorCount: spec.colorMode?.startsWith('1c') ? 1 : 4,
    surfaceTreatment,
    supplierId: spec.supplierId,
    estimatedCostCents,
    paperCostCents,
    basis: `${PAPER_MATCH_PRIORITY_LABELS[tier]}：历史订纸工单 ${h.code} 只带入备纸尺寸 ${stockSizeLabel ?? '待确认'}${cutSizeLabel ? `、裁切尺寸 ${cutSizeLabel}` : ''}，其余按当前订单 ${spec.sets} 套 × ${spec.cardsPerSet} 张/套、卡牌 ${spec.cardWidthMm ?? '?'}×${spec.cardHeightMm ?? '?'}mm 重算：拼版 ${cols && rows ? `${cols}×${rows}=${capacity} 张/印` : '待确认'}、正面 ${frontPlates ?? '待确认'} 版、背面 ${backPlates ?? '待确认'} 版（${spec.cardBackMode ? CARD_BACK_MODE_LABELS[spec.cardBackMode] : '背面待确认'}）；克重 ${paperWeightGsm ?? '待确认'}g（${sources.paperWeightGsm}）、纸名 ${paperName ?? '待确认'}（${sources.paperName}）、表面处理 ${surfaceTreatment ?? '待确认'}（${sources.surfaceTreatment}）${differences.length ? `；差异：${differences.join('、')}` : ''}；匹配依据：${(h.matchBasis ?? []).join('、')}；${spoilage ? summarizeProductionSpoilage(spoilage) : `调机数量 ${debugSheets ?? '待确认'} 张`}（${summarizeMakereadyFaces(makereadyFaces)}）`,
    warnings: [...new Set([...differences, ...warnings])],
    params: {
      historyPaperOrderId: h.id,
      match: {
        priority: tier,
        priorityLabel: PAPER_MATCH_PRIORITY_LABELS[tier],
        tier,
        sameGame: tier === 1,
        sameCustomer: h.sameCustomer ?? null,
        gameMatchBasis: h.gameMatchBasis ?? null,
        quantityMatch: h.quantityMatch ?? null,
        sizeMatch: h.sizeMatch ?? null,
        differences,
        basis: h.matchBasis ?? [],
        sourceOrderCode: h.orderCode ?? null,
        sourceProductName: h.productName ?? h.plateName,
      },
      pricePendingConfirmation: tier === 2 || h.sameCustomer === false,
      carried: { stockSize: stockSizeLabel, cutSize: cutSizeLabel, reelWidthMm, cutLengthMm },
      sources,
      recalculated: { capacity, frontPlates, backPlates, backImpressions },
      spoilage,
      recalculatedFor: { sets: spec.sets, cardsPerSet: spec.cardsPerSet, cardWidthMm: spec.cardWidthMm, cardHeightMm: spec.cardHeightMm },
      defaultsUsed: { ...CARD_COST_DEFAULTS },
    },
  }
}

/**
 * 成本计算候选（第三优先·成本计算推荐）：复用 calcCardCost 的全部
 * 拼版 schemes，逐方案算总成本，按总成本升序（同价按总用纸升序）
 * 取前 N 条。参数为计算器现行默认值，快照标注待确认；卡牌尺寸/
 * 张数/套数缺失时返回空 + 缺项说明。无历史时即为默认选中来源。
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
    paperName: spec.paperName,
    specValues: spec.values,
    colorMode: spec.colorMode,
    shape: spec.shape,
    printSetupFee: CARD_COST_DEFAULTS.printSetupFee,
    printPriceMid: CARD_COST_DEFAULTS.printPriceMid,
    printPriceHigh: CARD_COST_DEFAULTS.printPriceHigh,
    surfacePricePerSqm: CARD_COST_DEFAULTS.surfacePricePerSqm,
    // 订纸自动生成暂按单面表面处理口径；双面需在计算器勾选核对后手工调整
    surfaceBothSides: false,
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
      matchPriority: 3,
      matchPriorityLabel: PAPER_MATCH_PRIORITY_LABELS[3],
      matchBasis: [`${PAPER_MATCH_PRIORITY_LABELS[3]}（按总成本排序）`],
      matchDifferences: [],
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
      imposition: paperOpenCountValue(`${s.reelWidthMm}×${s.cutLengthMm}`, `${s.reelWidthMm}×${s.cutLengthMm}`),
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
      spoilage: r.spoilage ?? null,
      ...qty,
      colorCount: spec.colorMode?.startsWith('1c') ? 1 : 4,
      surfaceTreatment: spec.finish,
      supplierId: spec.supplierId,
      estimatedCostCents: Math.round(r.totalCost * 100),
      paperCostCents: Math.round(r.paperCost * 100),
      basis: `${PAPER_MATCH_PRIORITY_LABELS[3]}：成本计算拼版方案「${s.label}」（${spec.cardBackMode ? CARD_BACK_MODE_LABELS[spec.cardBackMode] : '背面待确认'}，正面 ${r.frontPlates} 版/背面 ${r.backPlates} 版/背面印数 ${r.backImpressions}，纸规与正面一致，${r.spoilage ? summarizeProductionSpoilage(r.spoilage) : `调机数量 ${r.debugSheets} 张`}（${summarizeMakereadyFaces(r.makereadyFaces)}）：门幅 ${s.reelWidthMm}×裁切长 ${s.cutLengthMm}mm、${s.cols}×${s.rows}、实卡 ${actualCardsPerImpression}/印、白牌 ${s.blankCardsPerImpression}/印、${s.numPlates} 版、利用率 ${(s.paperUtilization * 100).toFixed(1)}%${s.tunedPreferred ? '、调优纸规' : ''}`,
      warnings: [
        '吨价/上机费/上油/分切为成本计算器现行默认值，无主数据维护，确认前请核对实价',
        ...r.warnings,
        ...(spec.paperWeightGsm ? [] : ['卡牌未填克重，按默认 300g 铜版纸口径计算']),
        ...(spec.paperName ? [] : ['卡牌未填纸张类型，纸名待确认']),
        ...(spec.spotColors.pending ? [`专色数量待确认（${spec.spotColors.basis}），调机暂按 0 个专色估算，请在卡牌配件填专色数`] : []),
        ...(spec.cardBackMode ? [] : ['卡牌背面未补选（同一背面/不同背面待确认），候选暂按不同背面逐版估算，请在订单卡牌配件补选后重新生成']),
      ],
      params: {
        match: { priority: 3, priorityLabel: PAPER_MATCH_PRIORITY_LABELS[3] },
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
          makereadyFaces: r.makereadyFaces, spoilage: r.spoilage ?? null, cardBackMode: spec.cardBackMode,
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

export type BuiltPaperCandidates = {
  candidates: PaperCandidate[]
  /** 默认选中：最高层级第一条；无候选为 null（待手工输入） */
  selected: PaperCandidate | null
  sameGameCount: number
  sharedSizeQuantityCount: number
  costCandidateCount: number
  missing: string[]
}

/**
 * 候选组装（唯一排序口径）：①同一游戏名历史 ②相同尺寸及数量共用
 * 历史 ③成本计算推荐（层内按总成本升序）。默认选中第一条，差异
 * 靠候选 warnings/matchDifferences 醒目标注，不静默；无历史时成本
 * 推荐第一条即默认。
 */
export function buildPaperCandidates(
  spec: CardComponentSpec,
  customerId: string,
  history: HistoryPaperOrderLike[],
  aliases: ProductAliasLike[] = [],
): BuiltPaperCandidates {
  const matched = matchHistoryPaperOrders(spec, customerId, history, aliases)
  const sameGame = matched.filter((h) => h.matchTier === 1).slice(0, 3)
  const shared = matched.filter((h) => h.matchTier === 2).slice(0, 2)
  const cost = costCalcCandidates(spec, { limit: 5 })
  const candidates = [
    ...sameGame.map((h) => historyCandidate(spec, h)),
    ...shared.map((h) => historyCandidate(spec, h)),
    ...cost.candidates,
  ].slice(0, 8)
  return {
    candidates,
    selected: candidates[0] ?? null,
    sameGameCount: sameGame.length,
    sharedSizeQuantityCount: shared.length,
    costCandidateCount: cost.candidates.length,
    missing: cost.missing,
  }
}

/** 候选层级标签（含旧存量候选兜底），UI 徽标用。 */
export function paperCandidatePriorityLabel(c: PaperCandidate): string {
  if (c.matchPriorityLabel) return c.matchPriorityLabel
  if (c.matchPriority) return PAPER_MATCH_PRIORITY_LABELS[c.matchPriority]
  if (c.source === 'cost_calc') return PAPER_MATCH_PRIORITY_LABELS[3]
  if (c.historyMatchTier === 2) return PAPER_MATCH_PRIORITY_LABELS[2]
  return PAPER_MATCH_PRIORITY_LABELS[1]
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
