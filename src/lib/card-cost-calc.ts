import {
  DEFAULT_BLEED_PER_SIDE_MM,
  DEFAULT_PRINT_PRICE_HIGH,
  DEFAULT_PRINT_PRICE_MID,
  PRINT_TIER_HIGH,
  PRINT_TIER_LOW,
} from '@/config/card-cost-machine'

import { calcWasteSheets, enumerateImpositionSchemes, validateImpositionInput } from './card-imposition'
import type { ImpositionPlan, ImpositionScheme } from './card-imposition.types'

export function round2(n: number): number {
  return Math.round(n * 100) / 100
}

export type PrintFace = {
  label: string
  impressions: number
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
  printSetupFee: number
  printPriceMid?: number
  printPriceHigh?: number
  surfacePricePerSqm: number
  /** true 表示 surfacePricePerSqm 为单面单价，双面自动 ×2；默认 false（按双面合价计） */
  surfaceBothSides?: boolean
  slitPricePerSheet: number
  dieCost: number
  laborCost: number
  transportCost: number
  rotate90?: boolean
  rotationMode?: 'auto' | 'normal' | 'rotated'
  finish?: string | null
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
    commonBack: input.commonBack ?? false,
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
  const knownFinish = /^(|无|不覆膜|不上油|哑膜|光膜|哑油|光油|上油|覆膜|matte|gloss|varnish|lamination)$/i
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
  return warnings
}

/** 单面印数分段计价（保留既有 3000 / 10000 印分段口径） */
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
  if (impressions < PRINT_TIER_LOW) {
    return round2(setupFee)
  }
  if (impressions < PRINT_TIER_HIGH) {
    return round2(setupFee + (impressions - PRINT_TIER_LOW) * priceMid)
  }
  return round2(impressions * priceHigh)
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
    const totalOrderImpressions = scheme.steps.reduce((sum, st) => sum + st.impressions, 0)
    return [
      ...scheme.steps.map((st) => ({
        label: `版${st.plateIndex}正面`,
        impressions: st.impressions,
      })),
      {
        label: '背面',
        impressions: totalOrderImpressions,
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
        sum + calcPrintCostForFace(f.impressions, setupFee, priceMid, priceHigh),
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
  const wasteSheets = calcWasteSheets(input.orderSets)
  const printFaces: PrintFace[] = buildPrintFaces(
    scheme,
    input.orderSets,
    wasteSheets,
    input.commonBack ?? false,
  ).map((f) => ({
    ...f,
    cost: calcPrintCostForFace(f.impressions, setupFee, priceMid, priceHigh),
  }))
  const paperCost = round2(scheme.totalSheets * sheetPrice)
  const printCost = round2(printFaces.reduce((sum, f) => sum + (f.cost ?? 0), 0))
  const noFinish = /^(无|不覆膜|不上油|none)$/i.test((input.finish ?? '').trim())
  const surfaceMultiplier = input.surfaceBothSides ? 2 : 1
  const finishCost = noFinish
    ? 0
    : round2(scheme.orderSheets * sheetAreaSqm * input.surfacePricePerSqm * surfaceMultiplier)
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
    wasteSheets,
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
    commonBack: input.commonBack ?? false,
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
