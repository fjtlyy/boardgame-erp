import {
  DEFAULT_BLEED_PER_SIDE_MM,
  DEFAULT_PRINT_PRICE_HIGH,
  DEFAULT_PRINT_PRICE_MID,
  PRINT_TIER_HIGH,
  PRINT_TIER_LOW,
} from '@/config/card-cost-machine'

import { planImposition } from './card-imposition'
import type { ImpositionPlan, ImpositionScheme } from './card-imposition.types'

export function round2(n: number): number {
  return Math.round(n * 100) / 100
}

export type PrintFace = {
  label: string
  impressions: number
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
  slitPricePerSheet: number
  dieCost: number
  laborCost: number
  transportCost: number
  rotate90?: boolean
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

/** 单面印数分段计价 */
export function calcPrintCostForFace(
  impressions: number,
  setupFee: number,
  priceMid: number,
  priceHigh: number,
): number {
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
  const qtyWithWaste = orderSets + wasteSheets
  const sharedBack =
    commonBack &&
    scheme.commonBackMode !== 'none'

  if (sharedBack) {
    return [
      ...scheme.steps.map((st) => ({
        label: `版${st.plateIndex}正面`,
        impressions: st.impressions,
      })),
      {
        label: '背面',
        impressions: qtyWithWaste * scheme.numPlates,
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

export function calcCardCost(input: CardCostInput): CardCostResult {
  const bleed = input.bleedPerSideMm ?? DEFAULT_BLEED_PER_SIDE_MM
  const setupFee = input.printSetupFee
  const priceMid = input.printPriceMid ?? DEFAULT_PRINT_PRICE_MID
  const priceHigh = input.printPriceHigh ?? DEFAULT_PRINT_PRICE_HIGH

  const plan = planImposition({
    cardWidthMm: input.cardWidthMm,
    cardHeightMm: input.cardHeightMm,
    cardsPerSet: input.cardsPerSet,
    bleedPerSideMm: bleed,
    orderSets: input.orderSets,
    commonBack: input.commonBack ?? false,
    rotate90: input.rotate90,
    manualLayout: input.manualLayout,
    manualCols: input.manualCols,
    manualRows: input.manualRows,
    schemeId: input.schemeId,
  })
  const scheme = plan

  const { sheetAreaSqm, sheetPrice } = sheetMetrics(
    plan.paperWidthMm,
    plan.paperLengthMm,
    input.paperGsm,
    input.paperTonPrice,
  )

  const printFaces = buildPrintFaces(
    scheme,
    input.orderSets,
    plan.wasteSheets,
    input.commonBack ?? false,
  )

  const paperCost = round2(plan.totalSheets * sheetPrice)
  const printCost = calcPrintCostTotal(printFaces, setupFee, priceMid, priceHigh)
  const finishCost = round2(
    plan.orderSheets * sheetAreaSqm * input.surfacePricePerSqm,
  )
  const slitCost = round2(plan.orderSheets * input.slitPricePerSheet)

  const dieCost = round2(input.dieCost)
  const laborCost = round2(input.laborCost)
  const transportCost = round2(input.transportCost)

  const totalCost = round2(
    paperCost +
      printCost +
      finishCost +
      slitCost +
      dieCost +
      laborCost +
      transportCost,
  )
  const costPerSet = input.orderSets > 0 ? round2(totalCost / input.orderSets) : 0

  return {
    plan,
    scheme,
    schemes: plan.schemes,
    orderSheets: plan.orderSheets,
    printImpressions: plan.orderSheets,
    printFaces,
    debugSheets: plan.debugSheets,
    totalSheets: plan.totalSheets,
    paperCost,
    printCost,
    finishCost,
    slitCost,
    dieCost,
    laborCost,
    transportCost,
    totalCost,
    costPerSet,
    sheetPrice: round2(sheetPrice),
    sheetAreaSqm: round2(sheetAreaSqm * 10000) / 10000,
  }
}
