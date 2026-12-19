import {
  BITE_MARGIN_MM,
  FLAT_SHEETS_MM,
  IMPOSITION_FOOTPRINT_MAX_H,
  IMPOSITION_FOOTPRINT_MAX_W,
  MAX_COLS_ALONG_LENGTH,
  MAX_ROWS_ACROSS_WIDTH,
  MAX_SHEET_HEIGHT_MM,
  MAX_SHEET_WIDTH_MM,
  MIN_SHEET_HEIGHT_MM,
  MIN_SHEET_WIDTH_MM,
  PULL_MARGIN_MM,
  REEL_WIDTHS_MM,
  RULE22_DIVISORS,
  RULE22_MIN_ORDER_SETS,
} from '@/config/card-cost-machine'

import { calcMakereadySheets, type MakereadyFace } from './print-makeready'
import {
  calcProductionSpoilage,
  detectSpoilageDifficulty,
  detectSpoilageProcesses,
} from './production-spoilage'
import type {
  CommonBackMode,
  ImpositionInput,
  ImpositionPlan,
  ImpositionRuleTag,
  ImpositionScheme,
  ImpositionStep,
} from './card-imposition.types'

const LENGTH_LEAD_MM = BITE_MARGIN_MM - 1
const WIDTH_MARGIN_MM = PULL_MARGIN_MM * 2

const TUNED_SHEETS: ReadonlyArray<readonly [number, number]> = [
  [680, 839],
  [680, 737],
  [680, 920],
  [630, 828],
]

const MAX_SCHEMES = 12

/**
 * @deprecated 旧按套数生产放数口径，已被生产放数新公式
 * （lib/production-spoilage）替代；保留仅供旧调用兼容，恒返回 0，
 * 不再叠加进印刷数量。
 */
export function calcWasteSheets(orderSets: number): number {
  void orderSets
  return 0
}

export function calcPrintRuns(
  numPlates: number,
  commonBack: boolean,
  mode: CommonBackMode = commonBack ? 'full' : 'none',
): number {
  if (numPlates <= 0) return 0
  if (mode === 'none') return numPlates * 2
  if (mode === 'full' || mode === 'firstPlateOnly') {
    return numPlates === 1 ? 2 : numPlates + 1
  }
  return numPlates * 2
}

function layoutDims(cardW: number, cardH: number, bleed: number, rotate90: boolean) {
  const wLayout = cardW + 2 * bleed
  const lLayout = cardH + 2 * bleed
  if (rotate90) {
    return { wLayout: lLayout, lLayout: wLayout }
  }
  return { wLayout, lLayout }
}

function sheetFits(paperW: number, paperL: number): boolean {
  return (
    paperW >= MIN_SHEET_HEIGHT_MM &&
    paperW <= MAX_SHEET_HEIGHT_MM &&
    paperL >= MIN_SHEET_WIDTH_MM &&
    paperL <= MAX_SHEET_WIDTH_MM
  )
}

function computeGrid(
  paperW: number,
  paperL: number,
  wLayout: number,
  lLayout: number,
): { cols: number; rows: number; capacity: number } {
  const cols = Math.min(
    MAX_COLS_ALONG_LENGTH,
    Math.floor((paperL - LENGTH_LEAD_MM) / lLayout),
  )
  const rows = Math.min(
    MAX_ROWS_ACROSS_WIDTH,
    Math.floor((paperW - WIDTH_MARGIN_MM) / wLayout),
  )
  return { cols, rows, capacity: cols * rows }
}

function footprintFits(cols: number, rows: number, wLayout: number, lLayout: number): boolean {
  return cols * lLayout <= IMPOSITION_FOOTPRINT_MAX_W && rows * wLayout <= IMPOSITION_FOOTPRINT_MAX_H
}

function tunedRank(paperW: number, paperL: number): number {
  const idx = TUNED_SHEETS.findIndex(([w, l]) => w === paperW && l === paperL)
  return idx >= 0 ? idx : TUNED_SHEETS.length
}

function enumeratePaperSizes(
  wLayout: number,
  lLayout: number,
): Array<{ paperWidthMm: number; paperLengthMm: number; cols: number; rows: number; capacity: number }> {
  const out: Array<{
    paperWidthMm: number
    paperLengthMm: number
    cols: number
    rows: number
    capacity: number
  }> = []
  const seen = new Set<string>()

  const push = (w: number, l: number) => {
    const key = `${w}x${l}`
    if (seen.has(key)) return
    if (!sheetFits(w, l)) return
    const { cols, rows, capacity } = computeGrid(w, l, wLayout, lLayout)
    if (capacity < 1) return
    seen.add(key)
    out.push({ paperWidthMm: w, paperLengthMm: l, cols, rows, capacity })
  }

  for (const reelW of REEL_WIDTHS_MM) {
    for (let cols = 1; cols <= MAX_COLS_ALONG_LENGTH; cols++) {
      const paperL = LENGTH_LEAD_MM + cols * lLayout
      if (paperL > MAX_SHEET_WIDTH_MM) continue
      push(reelW, paperL)
    }
  }

  for (const [fw, fh] of FLAT_SHEETS_MM) {
    push(Math.min(fw, fh), Math.max(fw, fh))
  }

  for (const [w, l] of TUNED_SHEETS) push(w, l)

  return out
}

function distributeCardsAcrossPlates(
  cardsPerSet: number,
  capacity: number,
  numPlates: number,
): { cardsOnPlate: number; blankCards: number }[] {
  const base = Math.floor(cardsPerSet / numPlates)
  const extra = cardsPerSet % numPlates
  const result: { cardsOnPlate: number; blankCards: number }[] = []
  for (let i = 0; i < numPlates; i++) {
    const cardsOnPlate = base + (i < extra ? 1 : 0)
    result.push({
      cardsOnPlate,
      blankCards: capacity - cardsOnPlate,
    })
  }
  return result
}

function buildStepsMultiPlate(
  cardsPerSet: number,
  cols: number,
  rows: number,
  orderSets: number,
  setsPerImpression: number,
): ImpositionStep[] {
  const capacity = cols * rows
  const numPlates = Math.ceil(cardsPerSet / capacity)
  const dist = distributeCardsAcrossPlates(cardsPerSet, capacity, numPlates)
  const impressionsPerPlate = Math.ceil(orderSets / setsPerImpression)

  return dist.map((d, i) => ({
    plateIndex: i + 1,
    cols,
    rows,
    cardsOnPlate: d.cardsOnPlate,
    blankCards: d.blankCards,
    setsPerImpression,
    impressions: impressionsPerPlate,
  }))
}

function blankCardsOnPlate(
  capacity: number,
  cardsOnPlate: number,
  setsPerImpression: number,
): number {
  if (setsPerImpression > 1) return 0
  return Math.max(0, capacity - cardsOnPlate)
}

function paperUtilizationByOrder(
  cardW: number,
  cardH: number,
  cardsPerSet: number,
  paperW: number,
  paperL: number,
  orderSets: number,
  steps: ImpositionStep[],
): number {
  const totalImpressions = steps.reduce((s, st) => s + st.impressions, 0)
  if (totalImpressions <= 0 || paperW * paperL <= 0) return 0
  return (cardsPerSet * cardW * cardH * orderSets) / (totalImpressions * paperW * paperL)
}

function finalizeScheme(
  partial: Omit<
    ImpositionScheme,
    | 'printRuns' | 'orderSheets' | 'debugSheets' | 'makereadyFaces' | 'makereadyPending' | 'totalSheets'
    | 'reelWidthMm' | 'cutLengthMm' | 'grainDirection' | 'rotate90'
    | 'tunedPreferred' | 'goodSheets' | 'productionWasteSheets'
    | 'blankCardsPerImpression'
  > & {
    commonBack: boolean
    orderSets: number
    rotate90?: boolean
  },
): ImpositionScheme {
  const goodSheets = partial.steps.reduce((s, st) => s + st.impressions, 0)
  const printRuns = calcPrintRuns(
    partial.numPlates,
    partial.commonBack,
    partial.commonBackMode,
  )
  const { rotate90, ...rest } = partial
  delete (rest as Record<string, unknown>).commonBack
  delete (rest as Record<string, unknown>).orderSets
  return {
    ...rest,
    reelWidthMm: partial.paperWidthMm,
    cutLengthMm: partial.paperLengthMm,
    grainDirection: 'along_cut_length',
    rotate90: rotate90 ?? false,
    tunedPreferred: tunedRank(partial.paperWidthMm, partial.paperLengthMm) < TUNED_SHEETS.length,
    blankCardsPerImpression: Math.max(
      0,
      ...partial.steps.map((st) => st.blankCards),
    ),
    goodSheets,
    // enumerate 出口按生产放数新公式重算覆盖（见 applyMakereadyRule）
    productionWasteSheets: 0,
    orderSheets: goodSheets,
    printRuns,
    debugSheets: 0,
    makereadyFaces: [],
    makereadyPending: false,
    totalSheets: goodSheets,
  }
}

function schemeSignature(s: ImpositionScheme): string {
  const steps = s.steps
    .map(
      (st) =>
        `${st.cols}x${st.rows}:${st.cardsOnPlate}+${st.blankCards}@${st.setsPerImpression}`,
    )
    .join('|')
  return `${s.reelWidthMm}x${s.cutLengthMm}:${s.rotate90 ? 'rot' : 'norm'}:${steps}`
}

function buildSchemeFromPaper(
  paper: { paperWidthMm: number; paperLengthMm: number; cols: number; rows: number; capacity: number },
  cardsPerSet: number,
  orderSets: number,
  commonBack: boolean,
  ruleTag: ImpositionRuleTag,
  label: string,
  id: string,
  cardW: number,
  cardH: number,
  setsPerImpression: number,
  commonBackMode: CommonBackMode,
  rotate90 = false,
): ImpositionScheme | null {
  const steps = buildStepsMultiPlate(
    cardsPerSet,
    paper.cols,
    paper.rows,
    orderSets,
    setsPerImpression,
  )
  const blankCardsPerSet = steps.reduce((s, st) => s + st.blankCards, 0)
  const base = {
    id,
    label,
    ruleTag,
    steps,
    paperWidthMm: paper.paperWidthMm,
    paperLengthMm: paper.paperLengthMm,
    numPlates: steps.length,
    sheetsPerSet: steps.length,
    blankCardsPerSet,
    paperUtilization: paperUtilizationByOrder(
      cardW,
      cardH,
      cardsPerSet,
      paper.paperWidthMm,
      paper.paperLengthMm,
      orderSets,
      steps,
    ),
    commonBackMode,
    cols: paper.cols,
    rows: paper.rows,
    capacity: paper.capacity,
    commonBack,
    orderSets,
    rotate90,
  }
  return finalizeScheme(base)
}

/**
 * 多版均分候选：枚举全部可用纸规，不再按版数最少或调优纸规硬过滤。
 * 调优纸规只保留 tunedPreferred 标注，成本层同价时才作偏好。
 * 支配剪枝在 pruneDominatedSchemes 做（同印次结构只留小面积与调优纸）。
 */
function generateRule21Schemes(ctx: {
  cardW: number
  cardH: number
  cardsPerSet: number
  orderSets: number
  commonBack: boolean
  wLayout: number
  lLayout: number
  rotate90: boolean
}): ImpositionScheme[] {
  const papers = enumeratePaperSizes(ctx.wLayout, ctx.lLayout)
  const schemes: ImpositionScheme[] = []
  for (const paper of papers) {
    const plates = Math.ceil(ctx.cardsPerSet / paper.capacity)
    const mode: CommonBackMode = ctx.commonBack ? 'firstPlateOnly' : 'none'
    const scheme = buildSchemeFromPaper(
      paper,
      ctx.cardsPerSet,
      ctx.orderSets,
      ctx.commonBack,
      'multi_even',
      `${paper.cols}×${paper.rows}，${plates}版${ctx.rotate90 ? ' 旋转90°' : ''}`,
      `multi-${ctx.rotate90 ? 'rot-' : ''}${paper.paperWidthMm}x${paper.paperLengthMm}-${paper.cols}x${paper.rows}`,
      ctx.cardW,
      ctx.cardH,
      1,
      mode,
      ctx.rotate90,
    )
    if (scheme) schemes.push(scheme)
  }
  return schemes
}

function generateRule1Schemes(ctx: {
  cardW: number
  cardH: number
  cardsPerSet: number
  orderSets: number
  commonBack: boolean
  wLayout: number
  lLayout: number
  rotate90: boolean
}): ImpositionScheme[] {
  const schemes: ImpositionScheme[] = []
  const papers = enumeratePaperSizes(ctx.wLayout, ctx.lLayout)
  const maxN = Math.min(ctx.orderSets, 20)

  for (let n = 2; n <= maxN; n++) {
    const cardsNeeded = ctx.cardsPerSet * n
    for (const p of papers) {
      if (cardsNeeded > p.capacity) continue
      if (!footprintFits(p.cols, p.rows, ctx.wLayout, ctx.lLayout)) continue

      const impressions = Math.ceil(ctx.orderSets / n)
      const steps: ImpositionStep[] = [
        {
          plateIndex: 1,
          cols: p.cols,
          rows: p.rows,
          cardsOnPlate: ctx.cardsPerSet,
          blankCards: p.capacity - ctx.cardsPerSet * n + (p.capacity - cardsNeeded),
          setsPerImpression: n,
          impressions,
        },
      ]
      // blank: total slots = capacity, used = cardsPerSet * n per impression
      steps[0].blankCards = p.capacity - cardsNeeded

      const mode: CommonBackMode = ctx.commonBack ? 'full' : 'none'
      const scheme = finalizeScheme({
        id: `small-1out${n}-${ctx.rotate90 ? 'rot-' : ''}${p.paperWidthMm}x${p.paperLengthMm}-${p.cols}x${p.rows}`,
        label: `1出${n}，${p.cols}×${p.rows}${ctx.rotate90 ? ' 旋转90°' : ''}`,
        ruleTag: 'small_1outN',
        steps,
        paperWidthMm: p.paperWidthMm,
        paperLengthMm: p.paperLengthMm,
        numPlates: 1,
        sheetsPerSet: 1,
        blankCardsPerSet: steps[0].blankCards / n,
        paperUtilization: paperUtilizationByOrder(
          ctx.cardW,
          ctx.cardH,
          ctx.cardsPerSet,
          p.paperWidthMm,
          p.paperLengthMm,
          ctx.orderSets,
          steps,
        ),
        commonBackMode: mode,
        cols: p.cols,
        rows: p.rows,
        capacity: p.capacity,
        commonBack: ctx.commonBack,
        orderSets: ctx.orderSets,
        rotate90: ctx.rotate90,
      })
      schemes.push(scheme)
    }
  }

  return schemes
}

function generateRule22Schemes(ctx: {
  cardW: number
  cardH: number
  cardsPerSet: number
  orderSets: number
  commonBack: boolean
  wLayout: number
  lLayout: number
  rotate90: boolean
}): ImpositionScheme[] {
  if (ctx.orderSets < RULE22_MIN_ORDER_SETS) return []

  const divisible = RULE22_DIVISORS.some((d) => ctx.cardsPerSet % d === 0)
  if (!divisible) return []

  const schemes: ImpositionScheme[] = []
  const orderImpressions = ctx.orderSets
  const papers = enumeratePaperSizes(ctx.wLayout, ctx.lLayout)

  // 150 = 100 + 50×2
  if (ctx.cardsPerSet === 150) {
    for (const p of papers) {
      if (p.capacity < 100) continue
      const steps: ImpositionStep[] = [
        {
          plateIndex: 1,
          cols: p.cols,
          rows: p.rows,
          cardsOnPlate: 100,
          blankCards: blankCardsOnPlate(p.capacity, 100, 1),
          setsPerImpression: 1,
          impressions: orderImpressions,
        },
        {
          plateIndex: 2,
          cols: p.cols,
          rows: p.rows,
          cardsOnPlate: 50,
          blankCards: blankCardsOnPlate(p.capacity, 50, 2),
          setsPerImpression: 2,
          impressions: Math.ceil(orderImpressions / 2),
        },
      ]
      schemes.push(
        finalizeScheme({
          id: `r22-150-${ctx.rotate90 ? 'rot-' : ''}${p.paperWidthMm}x${p.paperLengthMm}-${p.cols}x${p.rows}`,
          label: `大货 100+50×2（1出2）${p.cols}×${p.rows}`,
          ruleTag: 'multi_rule22',
          steps,
          paperWidthMm: p.paperWidthMm,
          paperLengthMm: p.paperLengthMm,
          numPlates: 2,
          sheetsPerSet: 2,
          blankCardsPerSet: steps.reduce((s, st) => s + st.blankCards, 0),
          paperUtilization: paperUtilizationByOrder(
            ctx.cardW,
            ctx.cardH,
            ctx.cardsPerSet,
            p.paperWidthMm,
            p.paperLengthMm,
            ctx.orderSets,
            steps,
          ),
          commonBackMode: 'full',
          cols: p.cols,
          rows: p.rows,
          capacity: p.capacity,
          commonBack: ctx.commonBack,
          orderSets: ctx.orderSets,
          rotate90: ctx.rotate90,
        }),
      )
    }
  }

  // 120 = 90 + 30×3
  if (ctx.cardsPerSet === 120) {
    for (const p of papers) {
      if (p.capacity < 90) continue
      const steps: ImpositionStep[] = [
        {
          plateIndex: 1,
          cols: p.cols,
          rows: p.rows,
          cardsOnPlate: 90,
          blankCards: blankCardsOnPlate(p.capacity, 90, 1),
          setsPerImpression: 1,
          impressions: orderImpressions,
        },
        {
          plateIndex: 2,
          cols: p.cols,
          rows: p.rows,
          cardsOnPlate: 30,
          blankCards: blankCardsOnPlate(p.capacity, 30, 3),
          setsPerImpression: 3,
          impressions: Math.ceil(orderImpressions / 3),
        },
      ]
      schemes.push(
        finalizeScheme({
          id: `r22-120-${ctx.rotate90 ? 'rot-' : ''}${p.paperWidthMm}x${p.paperLengthMm}-${p.cols}x${p.rows}`,
          label: `大货 90+30×3（1出3）${p.cols}×${p.rows}`,
          ruleTag: 'multi_rule22',
          steps,
          paperWidthMm: p.paperWidthMm,
          paperLengthMm: p.paperLengthMm,
          numPlates: 2,
          sheetsPerSet: 2,
          blankCardsPerSet: steps.reduce((s, st) => s + st.blankCards, 0),
          paperUtilization: paperUtilizationByOrder(
            ctx.cardW,
            ctx.cardH,
            ctx.cardsPerSet,
            p.paperWidthMm,
            p.paperLengthMm,
            ctx.orderSets,
            steps,
          ),
          commonBackMode: 'full',
          cols: p.cols,
          rows: p.rows,
          capacity: p.capacity,
          commonBack: ctx.commonBack,
          orderSets: ctx.orderSets,
          rotate90: ctx.rotate90,
        }),
      )
    }
  }

  // 160 / 240 = 9×9=81 多版
  for (const total of [160, 240]) {
    if (ctx.cardsPerSet !== total) continue
    for (const p of papers) {
      if (p.cols < 9 || p.rows < 9) continue
      const cap = 81
      const numPlates = Math.ceil(total / cap)
      const dist = distributeCardsAcrossPlates(total, cap, numPlates)
      const steps: ImpositionStep[] = dist.map((d, i) => ({
        plateIndex: i + 1,
        cols: 9,
        rows: 9,
        cardsOnPlate: d.cardsOnPlate,
        blankCards: d.blankCards,
        setsPerImpression: 1,
        impressions: orderImpressions,
      }))
      schemes.push(
        finalizeScheme({
          id: `r22-${total}-9x9-${ctx.rotate90 ? 'rot-' : ''}${p.paperWidthMm}x${p.paperLengthMm}`,
          label: `大货 9×9×${numPlates}版（${total}张）`,
          ruleTag: 'multi_rule22',
          steps,
          paperWidthMm: p.paperWidthMm,
          paperLengthMm: p.paperLengthMm,
          numPlates,
          sheetsPerSet: numPlates,
          blankCardsPerSet: steps.reduce((s, st) => s + st.blankCards, 0),
          paperUtilization: paperUtilizationByOrder(
            ctx.cardW,
            ctx.cardH,
            ctx.cardsPerSet,
            p.paperWidthMm,
            p.paperLengthMm,
            ctx.orderSets,
            steps,
          ),
          commonBackMode: 'full',
          cols: 9,
          rows: 9,
          capacity: cap,
          commonBack: ctx.commonBack,
          orderSets: ctx.orderSets,
          rotate90: ctx.rotate90,
        }),
      )
    }
  }

  return schemes
}

function generateManualSchemes(ctx: {
  cardW: number
  cardH: number
  cardsPerSet: number
  orderSets: number
  commonBack: boolean
  wLayout: number
  lLayout: number
  manualCols: number
  manualRows: number
  rotate90: boolean
}): ImpositionScheme[] {
  const cols = ctx.manualCols
  const rows = ctx.manualRows
  const papers = enumeratePaperSizes(ctx.wLayout, ctx.lLayout).filter(
    (p) => p.cols >= cols && p.rows >= rows,
  )
  const schemes: ImpositionScheme[] = []
  for (const paper of papers) {
    const scheme = buildSchemeFromPaper(
      { ...paper, cols, rows, capacity: cols * rows },
      ctx.cardsPerSet,
      ctx.orderSets,
      ctx.commonBack,
      'manual',
      `手动 ${cols}×${rows}${ctx.rotate90 ? ' 旋转90°' : ''}`,
      `manual-${ctx.rotate90 ? 'rot-' : ''}${cols}x${rows}-${paper.paperWidthMm}x${paper.paperLengthMm}`,
      ctx.cardW,
      ctx.cardH,
      1,
      ctx.commonBack ? 'full' : 'none',
      ctx.rotate90,
    )
    if (scheme) schemes.push(scheme)
  }
  if (schemes.length === 0) {
    const paperL = LENGTH_LEAD_MM + cols * ctx.lLayout
    const paperW = WIDTH_MARGIN_MM + rows * ctx.wLayout
    if (sheetFits(paperW, paperL)) {
      const scheme = buildSchemeFromPaper(
        { paperWidthMm: paperW, paperLengthMm: paperL, cols, rows, capacity: cols * rows },
        ctx.cardsPerSet,
        ctx.orderSets,
        ctx.commonBack,
        'manual',
        `手动 ${cols}×${rows}${ctx.rotate90 ? ' 旋转90°' : ''}`,
        `manual-${ctx.rotate90 ? 'rot-' : ''}${cols}x${rows}-exact`,
        ctx.cardW,
        ctx.cardH,
        1,
        ctx.commonBack ? 'full' : 'none',
        ctx.rotate90,
      )
      if (scheme) schemes.push(scheme)
    }
  }
  return schemes
}

/**
 * 纯拼版层的确定性排序（无价格信息时）：总用纸、总纸面积优先，
 * 调优纸规仅同等条件下偏好。完整总成本排序在 calcCardCost 做。
 */
function sortSchemes(schemes: ImpositionScheme[]): ImpositionScheme[] {
  return [...schemes].sort((a, b) => {
    if (a.totalSheets !== b.totalSheets) return a.totalSheets - b.totalSheets
    const areaA = a.reelWidthMm * a.cutLengthMm * a.totalSheets
    const areaB = b.reelWidthMm * b.cutLengthMm * b.totalSheets
    if (areaA !== areaB) return areaA - areaB
    if (a.tunedPreferred !== b.tunedPreferred) return a.tunedPreferred ? -1 : 1
    if (b.paperUtilization !== a.paperUtilization) return b.paperUtilization - a.paperUtilization
    return a.id.localeCompare(b.id)
  })
}

function dedupeSchemes(schemes: ImpositionScheme[]): ImpositionScheme[] {
  const seen = new Set<string>()
  const out: ImpositionScheme[] = []
  for (const s of schemes) {
    const sig = schemeSignature(s)
    if (seen.has(sig)) continue
    seen.add(sig)
    out.push(s)
  }
  return out
}

/**
 * 生产放数新公式（lib/production-spoilage）：
 * 印刷数量（净印张）+ 生产放数（后道固定+变动损耗）+ 调机数量
 * （仅印刷机上机调机）= 订纸总数量。调机胶印逐印刷面计：正面
 * 每版一面，同一背面只一个背面面，不同背面逐版各一面；后道
 * 固定计入生产放数，变动率按工序/难度
 * 识别。专色待确认（null）暂按 0 并标记 pending。
 */
export function applyMakereadyRule(
  scheme: ImpositionScheme,
  input: Pick<
    ImpositionInput,
    | 'commonBack' | 'spotColorCountFront' | 'spotColorCountBack'
    | 'finish' | 'paperName' | 'paperWeightGsm' | 'specValues'
    | 'processes' | 'difficultyFlags'
  >,
): ImpositionScheme {
  const frontSpot = input.spotColorCountFront ?? 0
  const backSpot = input.spotColorCountBack ?? 0
  const faces: MakereadyFace[] = scheme.steps.map((st) => ({
    label: `版${st.plateIndex}正面`,
    impressions: st.impressions,
    spotColorCount: frontSpot,
    sheets: calcMakereadySheets(st.impressions, frontSpot),
  }))
  const sharedBack = input.commonBack && scheme.commonBackMode !== 'none'
  if (sharedBack) {
    const impressions = scheme.steps.reduce((sum, st) => sum + st.impressions, 0)
    faces.push({
      label: '背面',
      impressions,
      spotColorCount: backSpot,
      sheets: calcMakereadySheets(impressions, backSpot),
    })
  } else {
    for (const st of scheme.steps) {
      faces.push({
        label: `版${st.plateIndex}背面`,
        impressions: st.impressions,
        spotColorCount: backSpot,
        sheets: calcMakereadySheets(st.impressions, backSpot),
      })
    }
  }
  const processes = input.processes
    ? detectSpoilageProcesses({ values: { processes: input.processes } })
    : detectSpoilageProcesses({ finish: input.finish, values: input.specValues })
  const difficultyFlags = detectSpoilageDifficulty({
    paperName: input.paperName,
    paperWeightGsm: input.paperWeightGsm,
    values: input.difficultyFlags
      ? { ...(input.specValues ?? {}), difficultyFlags: input.difficultyFlags }
      : input.specValues,
  })
  const spoilage = calcProductionSpoilage({
    netSheets: scheme.goodSheets,
    faces: faces.map((f) => ({ label: f.label, spotColorCount: f.spotColorCount })),
    processes,
    difficultyFlags,
  })
  return {
    ...scheme,
    spoilage,
    makereadyFaces: faces,
    makereadyPending:
      input.spotColorCountFront === null || input.spotColorCountBack === null,
    productionWasteSheets: spoilage.productionSpoilage,
    // orderSheets 是表面处理/分切的内部计价基数（净印张+变动损耗），
    // 分类调整不改变计价口径，故不随后道固定并入生产放数而变化。
    orderSheets: scheme.goodSheets + spoilage.varSpoilage,
    debugSheets: spoilage.fixedSpoilage,
    totalSheets: spoilage.totalSheets,
  }
}

/**
 * 支配剪枝：印次结构（版数/成品/放数/调机/上机面）相同时，纸费与
 * 表面处理只随纸面积增长，保留最小面积方案不会丢最低成本；
 * 另保留同组最小面积的调优纸规作供应偏好候选。不同印次结构
 * （含多版、旋转、1出N、大货拆版）全部保留交成本层比价。
 */
function pruneDominatedSchemes(schemes: ImpositionScheme[]): ImpositionScheme[] {
  const groups = new Map<string, ImpositionScheme[]>()
  for (const s of schemes) {
    const stepKey = s.steps
      .map((st) => `${st.cardsOnPlate}@${st.setsPerImpression}:${st.impressions}`)
      .join('|')
    const key = [
      s.ruleTag, s.rotate90 ? 'rot' : 'norm', s.numPlates, s.printRuns,
      s.goodSheets, s.productionWasteSheets, s.debugSheets, stepKey,
    ].join(':')
    const group = groups.get(key) ?? []
    group.push(s)
    groups.set(key, group)
  }
  const out: ImpositionScheme[] = []
  for (const group of groups.values()) {
    const byArea = [...group].sort(
      (a, b) =>
        a.reelWidthMm * a.cutLengthMm - b.reelWidthMm * b.cutLengthMm ||
        a.id.localeCompare(b.id),
    )
    out.push(byArea[0])
    const tuned = byArea.find((s) => s.tunedPreferred && s.id !== byArea[0].id)
    if (tuned) out.push(tuned)
  }
  return out
}

export function validateImpositionInput(input: ImpositionInput): void {
  const positive = (v: number, label: string) => {
    if (!Number.isFinite(v) || v <= 0) throw new Error(`${label}必须为正数`)
  }
  const positiveInt = (v: number, label: string) => {
    if (!Number.isInteger(v) || v <= 0) throw new Error(`${label}必须为正整数`)
  }
  positive(input.cardWidthMm, '卡牌宽度')
  positive(input.cardHeightMm, '卡牌长度')
  if (input.cardWidthMm > 1000 || input.cardHeightMm > 1000) {
    throw new Error('卡牌尺寸超出机器可拼版范围')
  }
  positiveInt(input.cardsPerSet, '每套卡牌张数')
  positiveInt(input.orderSets, '订单套数')
  if (!Number.isFinite(input.bleedPerSideMm) || input.bleedPerSideMm < 0 || input.bleedPerSideMm > 10) {
    throw new Error('单边出血必须在 0–10mm 之间')
  }
  for (const [v, label] of [
    [input.spotColorCountFront, '正面专色数'],
    [input.spotColorCountBack, '背面专色数'],
  ] as const) {
    if (v !== undefined && v !== null && (!Number.isInteger(v) || v < 0 || v > 20)) {
      throw new Error(`${label}必须为 0–20 的整数`)
    }
  }
  if (input.manualLayout) {
    positiveInt(input.manualCols ?? 0, '手动拼版列数')
    positiveInt(input.manualRows ?? 0, '手动拼版行数')
    if ((input.manualCols ?? 0) > MAX_COLS_ALONG_LENGTH) {
      throw new Error(`手动拼版列数不能超过 ${MAX_COLS_ALONG_LENGTH}`)
    }
    if ((input.manualRows ?? 0) > MAX_ROWS_ACROSS_WIDTH) {
      throw new Error(`手动拼版行数不能超过 ${MAX_ROWS_ACROSS_WIDTH}`)
    }
  }
}

export function enumerateImpositionSchemes(input: ImpositionInput): ImpositionScheme[] {
  validateImpositionInput(input)
  const mode = input.rotationMode ?? (input.rotate90 ? 'rotated' : 'auto')
  const orientations = mode === 'auto' ? [false, true] : [mode === 'rotated']
  const all: ImpositionScheme[] = []

  for (const rotate90 of orientations) {
    const { wLayout, lLayout } = layoutDims(
      input.cardWidthMm,
      input.cardHeightMm,
      input.bleedPerSideMm,
      rotate90,
    )
    const ctx = {
      cardW: input.cardWidthMm,
      cardH: input.cardHeightMm,
      cardsPerSet: input.cardsPerSet,
      orderSets: input.orderSets,
      commonBack: input.commonBack,
      wLayout,
      lLayout,
      rotate90,
    }
    if (input.manualLayout && input.manualCols && input.manualRows) {
      all.push(
        ...generateManualSchemes({
          ...ctx,
          manualCols: input.manualCols,
          manualRows: input.manualRows,
        }),
      )
      continue
    }
    // 不再按规则分类互斥：小套同时比较 1出N 与多版，大套同时比较
    // 多版均分与大货拆版，全部交完整总成本排序。
    all.push(
      ...generateRule1Schemes(ctx),
      ...generateRule21Schemes(ctx),
      ...generateRule22Schemes(ctx),
    )
  }

  const withMakeready = dedupeSchemes(all).map((s) => applyMakereadyRule(s, input))
  return sortSchemes(pruneDominatedSchemes(withMakeready))
}

function schemeToPlan(
  scheme: ImpositionScheme,
  input: ImpositionInput,
  schemes: ImpositionScheme[],
): ImpositionPlan {
  const { wLayout, lLayout } = layoutDims(
    input.cardWidthMm,
    input.cardHeightMm,
    input.bleedPerSideMm,
    scheme.rotate90,
  )
  return {
    ...scheme,
    cardWidthMm: input.cardWidthMm,
    cardHeightMm: input.cardHeightMm,
    wLayoutMm: wLayout,
    lLayoutMm: lLayout,
    wasteSheets: scheme.productionWasteSheets,
    schemes,
    defaultSchemeId: scheme.id,
  }
}

export function planImposition(input: ImpositionInput): ImpositionPlan {
  const schemes = enumerateImpositionSchemes(input)
  if (schemes.length === 0) {
    throw new Error('无法在给定尺寸与机器限制下拼版')
  }
  const selected =
    (input.schemeId && schemes.find((s) => s.id === input.schemeId)) || schemes[0]
  if (input.schemeId && selected.id !== input.schemeId) {
    throw new Error('所选拼版方案不存在或已被支配剪枝，请重新选择')
  }
  return schemeToPlan(selected, input, schemes.slice(0, MAX_SCHEMES))
}

export function getSchemeById(
  input: ImpositionInput,
  schemeId: string,
): ImpositionScheme | undefined {
  return enumerateImpositionSchemes(input).find((s) => s.id === schemeId)
}
