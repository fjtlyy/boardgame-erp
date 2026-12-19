import {
  DEFAULT_BLEED_PER_SIDE_MM,
  DEFAULT_PRINT_PRICE_HIGH,
  DEFAULT_PRINT_PRICE_MID,
  PRINT_TIER_HIGH,
  PRINT_TIER_LOW,
} from '@/config/card-cost-machine'

import { enumerateImpositionSchemes, validateImpositionInput } from './card-imposition'
import type { ImpositionPlan, ImpositionScheme } from './card-imposition.types'
import type { CardBackMode } from './card-back-mode'
import type { MakereadyFace } from './print-makeready'
import type {
  ProductionSpoilageResult,
  SpoilageDifficultyKey,
  SpoilageProcessKey,
} from './production-spoilage'

export function round2(n: number): number {
  return Math.round(n * 100) / 100
}

export type PrintFace = {
  label: string
  impressions: number
  /** 该面印刷费（元）；calcCardCost 结果中逐面填充，分面之和等于 printCost */
  cost?: number
}

export type CardCostInput = {
  cardWidthMm: number
  cardHeightMm: number
  cardsPerSet: number
  paperGsm: number
  paperTonPrice: number
  /** 单边出血 mm，默认 1.5 */
  bleedPerSideMm?: number
  orderSets: number
  commonBack?: boolean
  /** 卡牌背面模式：same=同一背面只出一个背面版；different=逐版背面。优先于 commonBack */
  cardBackMode?: CardBackMode | null
  /** 每面专色数（手工）；null=待确认暂按 0 */
  spotColorCount?: number | null
  spotColorCountFront?: number | null
  spotColorCountBack?: number | null
  printSetupFee: number
  printPriceMid?: number
  printPriceHigh?: number
  surfacePricePerSqm: number
  /** 表面处理是否双面：true 时表面处理费按单面价×2；默认 false 单面口径 */
  surfaceBothSides?: boolean
  slitPricePerSheet: number
  dieCost: number
  laborCost: number
  transportCost: number
  rotate90?: boolean
  rotationMode?: 'auto' | 'normal' | 'rotated'
  finish?: string | null
  /** 纸张名称（识别黑芯/特种纸难度） */
  paperName?: string | null
  /** 部件规格 values（识别后道工序/难度） */
  specValues?: Record<string, unknown> | null
  /** 后道工序勾选（优先于文字识别；模切理牌默认启用） */
  processes?: SpoilageProcessKey[]
  /** 难度标签勾选 */
  difficultyFlags?: SpoilageDifficultyKey[]
  colorMode?: string | null
  shape?: string | null
  manualLayout?: boolean
  manualCols?: number
  manualRows?: number
  schemeId?: string
}

export type CardCostResult = {
  plan: ImpositionPlan
  scheme: ImpositionScheme
  schemes: ImpositionScheme[]
  orderSheets: number
  printImpressions: number
  printFaces: PrintFace[]
  cardBackMode: CardBackMode
  frontPlates: number
  backPlates: number
  backImpressions: number
  /** 背面纸规与正面一致（同一方案同一纸张尺寸） */
  backSheetSize: string
  makereadyFaces: MakereadyFace[]
  makereadyPending: boolean
  /** 生产放数新公式明细 */
  spoilage?: ProductionSpoilageResult
  /** 调机数量（仅印刷机上机调机） */
  debugSheets: number
  totalSheets: number
  paperCost: number
  printCost: number
  finishCost: number
  slitCost: number
  dieCost: number
  laborCost: number
  transportCost: number
  totalCost: number
  costPerSet: number
  sheetPrice: number
  sheetAreaSqm: number
  goodSheets: number
  productionWasteSheets: number
  warnings: string[]
}

export function resolveCommonBack(input: {
  cardBackMode?: CardBackMode | null
  commonBack?: boolean
}): boolean {
  if (input.cardBackMode === 'same') return true
  if (input.cardBackMode === 'different') return false
  return input.commonBack ?? false
}

function sheetMetrics(
  paperWidthMm: number,
  paperLengthMm: number,
  gsm: number,
  tonPrice: number,
) {
  const sheetAreaSqm = (paperWidthMm / 1000) * (paperLengthMm / 1000)
  const sheetWeightKg = (sheetAreaSqm * gsm) / 1000
  const sheetPrice = sheetWeightKg * (tonPrice / 1000)
  return { sheetAreaSqm, sheetPrice }
}

function assertNonNegativeFinite(v: number, label: string): void {
  if (!Number.isFinite(v) || v < 0) throw new Error(`${label}不能为负数`)
}

export function validateCardCostInput(input: CardCostInput): string[] {
  validateImpositionInput({
    cardWidthMm: input.cardWidthMm,
    cardHeightMm: input.cardHeightMm,
    cardsPerSet: input.cardsPerSet,
    bleedPerSideMm: input.bleedPerSideMm ?? DEFAULT_BLEED_PER_SIDE_MM,
    orderSets: input.orderSets,
    commonBack: resolveCommonBack(input),
    spotColorCountFront: input.spotColorCountFront ?? input.spotColorCount,
    spotColorCountBack: input.spotColorCountBack ?? input.spotColorCount,
    finish: input.finish,
    paperName: input.paperName,
    paperWeightGsm: input.paperGsm,
    specValues: input.specValues,
    processes: input.processes,
    difficultyFlags: input.difficultyFlags,
    rotate90: input.rotate90,
    rotationMode: input.rotationMode,
    manualLayout: input.manualLayout,
    manualCols: input.manualCols,
    manualRows: input.manualRows,
    schemeId: input.schemeId,
  })
  if (!Number.isFinite(input.paperGsm) || input.paperGsm <= 0 || input.paperGsm > 2000) {
    throw new Error('纸张克重必须在 1–2000gsm 之间')
  }
  assertNonNegativeFinite(input.paperTonPrice, '纸张吨价')
  assertNonNegativeFinite(input.printSetupFee, '印刷上机费')
  assertNonNegativeFinite(input.printPriceMid ?? DEFAULT_PRINT_PRICE_MID, '印刷续印价（中档）')
  assertNonNegativeFinite(input.printPriceHigh ?? DEFAULT_PRINT_PRICE_HIGH, '印刷续印价（大档）')
  assertNonNegativeFinite(input.surfacePricePerSqm, '表面处理单价')
  assertNonNegativeFinite(input.slitPricePerSheet, '分切单价')
  assertNonNegativeFinite(input.dieCost, '刀模成本')
  assertNonNegativeFinite(input.laborCost, '人工成本')
  assertNonNegativeFinite(input.transportCost, '运输成本')

  const warnings: string[] = []
  const finish = (input.finish ?? '').trim()
  const knownFinish = /^(|无|不覆膜|不上油|哑膜|光膜|亮膜|哑油|光油|上油|过油|覆膜|卡牌专用油|烫金|烫银|局\s*uv|局部\s*uv|压纹|镭射|matte|gloss|varnish|lamination)$/i
  if (finish && !knownFinish.test(finish)) {
    warnings.push(`表面处理「${finish}」不在已知口径内，暂按默认表面处理单价估算，确认前请核对`)
  }
  if (!finish && input.surfacePricePerSqm > 0) {
    warnings.push('未填写表面处理，估算仍包含默认表面处理费；如不上油/不覆膜请明确填写“无”')
  }
  const colorMode = (input.colorMode ?? '').trim().toLowerCase()
  if (colorMode && !['4c-4c', '4c-1c', '1c-1c', '4c', '1c'].includes(colorMode)) {
    warnings.push(`颜色模式「${input.colorMode}」不在已知口径内，印刷费未按色数区分，确认前请核对`)
  } else if (colorMode.startsWith('1c')) {
    warnings.push('当前印刷费不按色数区分，单色印刷估算可能偏高，确认前请核对')
  }
  const shape = (input.shape ?? '').trim().toLowerCase()
  if (shape && !['rect', 'rectangle', '矩形', '方形', '圆角矩形'].includes(shape)) {
    warnings.push(`卡牌形状「${input.shape}」仍按矩形占位拼版，异形利用率待人工核对`)
  }
  if (
    (input.spotColorCountFront ?? input.spotColorCount) === null ||
    (input.spotColorCountBack ?? input.spotColorCount) === null
  ) {
    warnings.push('专色数量待确认，调机暂按 0 个专色估算，请补填专色数后重新计算')
  }
  return warnings
}

/**
 * 单面印刷费：上机费含首 PRINT_TIER_LOW 印，超出部分按边际单价续印。
 * 沿用现行数值（450 / 0.08 / 0.09，默认值待确认），但公式改为单调阶梯，
 * 消除旧公式 9,999 印 1009.92 元、10,000 印反而 900 元的倒挂。
 */
export function calcPrintCostForFace(
  impressions: number,
  setupFee: number,
  priceMid: number,
  priceHigh: number,
): number {
  if (!Number.isInteger(impressions) || impressions < 0) {
    throw new Error('印刷印数必须为非负整数')
  }
  assertNonNegativeFinite(setupFee, '印刷上机费')
  assertNonNegativeFinite(priceMid, '印刷续印价（中档）')
  assertNonNegativeFinite(priceHigh, '印刷续印价（大档）')
  if (impressions === 0) return 0
  const midImpressions = Math.min(
    Math.max(impressions - PRINT_TIER_LOW, 0),
    PRINT_TIER_HIGH - PRINT_TIER_LOW,
  )
  const highImpressions = Math.max(impressions - PRINT_TIER_HIGH, 0)
  return round2(setupFee + midImpressions * priceMid + highImpressions * priceHigh)
}

export function buildPrintFaces(
  scheme: ImpositionScheme,
  orderSets: number,
  wasteSheets: number,
  commonBack: boolean,
): PrintFace[] {
  void orderSets
  void wasteSheets
  const sharedBack =
    commonBack &&
    scheme.commonBackMode !== 'none'

  if (sharedBack) {
    // 同一背面只出一个背面版：背面印数 = 各正面印数之和
    // （1出N 时正面印数已按每印套数折算，不能再用套数×版数多算）。
    return [
      ...scheme.steps.map((st) => ({
        label: `版${st.plateIndex}正面`,
        impressions: st.impressions,
      })),
      {
        label: '背面',
        impressions: scheme.steps.reduce((sum, st) => sum + st.impressions, 0),
      },
    ]
  }

  return scheme.steps.flatMap((st) => [
    { label: `版${st.plateIndex}正面`, impressions: st.impressions },
    { label: `版${st.plateIndex}背面`, impressions: st.impressions },
  ])
}

export function calcPrintCostTotal(
  faces: PrintFace[],
  setupFee: number,
  priceMid: number,
  priceHigh: number,
): number {
  return round2(
    faces.reduce(
      (sum, f) =>
        sum +
        (f.cost ??
          calcPrintCostForFace(f.impressions, setupFee, priceMid, priceHigh)),
      0,
    ),
  )
}

/** @deprecated 单面口径；请用 buildPrintFaces + calcPrintCostTotal */
export function calcPrintCost(
  orderSheets: number,
  printRuns: number,
  setupFee: number,
  priceMid: number,
  priceHigh: number,
): number {
  if (orderSheets < PRINT_TIER_LOW) {
    return round2(printRuns * setupFee)
  }
  return calcPrintCostForFace(orderSheets, setupFee, priceMid, priceHigh)
}

function costForScheme(
  input: CardCostInput,
  scheme: ImpositionScheme,
  warnings: string[],
): CardCostResult {
  const bleed = input.bleedPerSideMm ?? DEFAULT_BLEED_PER_SIDE_MM
  const setupFee = input.printSetupFee
  const priceMid = input.printPriceMid ?? DEFAULT_PRINT_PRICE_MID
  const priceHigh = input.printPriceHigh ?? DEFAULT_PRINT_PRICE_HIGH
  const { sheetAreaSqm, sheetPrice } = sheetMetrics(
    scheme.reelWidthMm,
    scheme.cutLengthMm,
    input.paperGsm,
    input.paperTonPrice,
  )
  const commonBack = resolveCommonBack(input)
  const printFaces = buildPrintFaces(
    scheme,
    input.orderSets,
    scheme.productionWasteSheets,
    commonBack,
  ).map((f) => ({
    ...f,
    cost: calcPrintCostForFace(f.impressions, setupFee, priceMid, priceHigh),
  }))
  const paperCost = round2(scheme.totalSheets * sheetPrice)
  const printCost = calcPrintCostTotal(printFaces, setupFee, priceMid, priceHigh)
  const noFinish = /^(无|不覆膜|不上油|none)$/i.test((input.finish ?? '').trim())
  const finishCost = noFinish
    ? 0
    : round2(
        scheme.orderSheets *
          sheetAreaSqm *
          input.surfacePricePerSqm *
          (input.surfaceBothSides ? 2 : 1),
      )
  const slitCost = round2(scheme.orderSheets * input.slitPricePerSheet)
  const dieCost = round2(input.dieCost)
  const laborCost = round2(input.laborCost)
  const transportCost = round2(input.transportCost)
  const totalCost = round2(
    paperCost + printCost + finishCost + slitCost + dieCost + laborCost + transportCost,
  )
  const schemeWithCost: ImpositionScheme = { ...scheme, estimatedTotalCost: totalCost }
  const plan: ImpositionPlan = {
    ...schemeWithCost,
    cardWidthMm: input.cardWidthMm,
    cardHeightMm: input.cardHeightMm,
    wLayoutMm: (scheme.rotate90 ? input.cardHeightMm : input.cardWidthMm) + 2 * bleed,
    lLayoutMm: (scheme.rotate90 ? input.cardWidthMm : input.cardHeightMm) + 2 * bleed,
    wasteSheets: scheme.productionWasteSheets,
    schemes: [schemeWithCost],
    defaultSchemeId: scheme.id,
  }
  return {
    plan,
    scheme: schemeWithCost,
    schemes: [schemeWithCost],
    orderSheets: scheme.orderSheets,
    printImpressions: scheme.orderSheets,
    printFaces,
    cardBackMode: commonBack ? 'same' : 'different',
    frontPlates: scheme.numPlates,
    backPlates: commonBack ? 1 : scheme.numPlates,
    backImpressions: printFaces
      .filter((f) => f.label.includes('背面'))
      .reduce((sum, f) => sum + f.impressions, 0),
    backSheetSize: `${scheme.reelWidthMm}×${scheme.cutLengthMm}`,
    makereadyFaces: scheme.makereadyFaces,
    makereadyPending: scheme.makereadyPending,
    spoilage: scheme.spoilage,
    debugSheets: scheme.debugSheets,
    totalSheets: scheme.totalSheets,
    paperCost,
    printCost,
    finishCost,
    slitCost,
    dieCost,
    laborCost,
    transportCost,
    totalCost,
    costPerSet: round2(totalCost / input.orderSets),
    sheetPrice: round2(sheetPrice),
    sheetAreaSqm: round2(sheetAreaSqm * 10000) / 10000,
    goodSheets: scheme.goodSheets,
    productionWasteSheets: scheme.productionWasteSheets,
    warnings,
  }
}

export function calcCardCost(input: CardCostInput): CardCostResult {
  const warnings = validateCardCostInput(input)
  const schemes = enumerateImpositionSchemes({
    cardWidthMm: input.cardWidthMm,
    cardHeightMm: input.cardHeightMm,
    cardsPerSet: input.cardsPerSet,
    bleedPerSideMm: input.bleedPerSideMm ?? DEFAULT_BLEED_PER_SIDE_MM,
    orderSets: input.orderSets,
    commonBack: resolveCommonBack(input),
    spotColorCountFront: input.spotColorCountFront ?? input.spotColorCount,
    spotColorCountBack: input.spotColorCountBack ?? input.spotColorCount,
    finish: input.finish,
    paperName: input.paperName,
    paperWeightGsm: input.paperGsm,
    specValues: input.specValues,
    processes: input.processes,
    difficultyFlags: input.difficultyFlags,
    rotate90: input.rotate90,
    rotationMode: input.rotationMode,
    manualLayout: input.manualLayout,
    manualCols: input.manualCols,
    manualRows: input.manualRows,
    schemeId: input.schemeId,
  })
  if (schemes.length === 0) throw new Error('无法在给定尺寸与机器限制下拼版')

  // 全部候选统一算完整总成本后排序；调优纸规仅同价偏好，不截断候选池。
  const evaluated = schemes
    .map((scheme) => costForScheme(input, scheme, warnings))
    .sort(
      (a, b) =>
        a.totalCost - b.totalCost ||
        a.totalSheets - b.totalSheets ||
        Number(b.scheme.tunedPreferred) - Number(a.scheme.tunedPreferred) ||
        b.scheme.paperUtilization - a.scheme.paperUtilization ||
        a.scheme.id.localeCompare(b.scheme.id),
    )

  const selected = input.schemeId
    ? evaluated.find((r) => r.scheme.id === input.schemeId)
    : evaluated[0]
  if (!selected) throw new Error('所选拼版方案不存在或已被支配剪枝，请重新选择')

  const display = evaluated.slice(0, 12)
  if (!display.some((r) => r.scheme.id === selected.scheme.id)) display.push(selected)
  const displaySchemes = display.map((r) => r.scheme)
  return {
    ...selected,
    schemes: displaySchemes,
    plan: {
      ...selected.plan,
      schemes: displaySchemes,
      defaultSchemeId: evaluated[0].scheme.id,
    },
  }
}
