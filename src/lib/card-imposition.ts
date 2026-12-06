import {
  BITE_MARGIN_MM,
  DEBUG_SHEETS_PER_RUN,
  FLAT_SHEETS_MM,
  HALF_SHEET_AREA_MM2,
  IMPOSITION_FOOTPRINT_MAX_H,
  IMPOSITION_FOOTPRINT_MAX_W,
  LARGE_SET_MIN_CARDS,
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
  SMALL_SET_MAX_CARDS,
  WASTE_BASE_SHEETS,
  WASTE_STEP_ORDER_SETS,
} from '@/config/card-cost-machine'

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

const MAX_SCHEMES = 8

export function calcWasteSheets(orderSets: number): number {
  if (orderSets <= 0) return 0
  return WASTE_BASE_SHEETS + Math.floor((orderSets - 1) / WASTE_STEP_ORDER_SETS) * 100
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

function setTotalAreaMm2(cardW: number, cardH: number, cardsPerSet: number): number {
  return cardsPerSet * cardW * cardH
}

function isRule1(cardsPerSet: number, setArea: number): boolean {
  return cardsPerSet < SMALL_SET_MAX_CARDS && setArea < HALF_SHEET_AREA_MM2
}

function isRule2(cardsPerSet: number, setArea: number): boolean {
  return cardsPerSet > LARGE_SET_MIN_CARDS || setArea > HALF_SHEET_AREA_MM2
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

function reelPreference(wLayout: number, paperW: number): number {
  if (wLayout <= 63) return paperW === 630 ? 0 : 1
  return paperW === 680 ? 0 : 1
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
  const wasteSheets = calcWasteSheets(orderSets)
  const impressionsPerPlate = Math.ceil((orderSets + wasteSheets) / setsPerImpression)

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

function paperUtilization(
  cardW: number,
  cardH: number,
  cardsPerSet: number,
  paperW: number,
  paperL: number,
  sheetsPerSet: number,
): number {
  const cardArea = cardsPerSet * cardW * cardH
  const paperArea = paperW * paperL * sheetsPerSet
  if (paperArea <= 0) return 0
  return cardArea / paperArea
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
  partial: Omit<ImpositionScheme, 'printRuns' | 'orderSheets' | 'debugSheets' | 'totalSheets'> & {
    commonBack: boolean
    orderSets: number
  },
): ImpositionScheme {
  const orderSheets = partial.steps.reduce((s, st) => s + st.impressions, 0)
  const printRuns = calcPrintRuns(
    partial.numPlates,
    partial.commonBack,
    partial.commonBackMode,
  )
  const debugSheets = printRuns * DEBUG_SHEETS_PER_RUN
  return {
    ...partial,
    orderSheets,
    printRuns,
    debugSheets,
    totalSheets: orderSheets + debugSheets,
  }
}

function schemeSignature(s: ImpositionScheme): string {
  const steps = s.steps
    .map(
      (st) =>
        `${st.cols}x${st.rows}:${st.cardsOnPlate}+${st.blankCards}@${st.setsPerImpression}`,
    )
    .join('|')
  return `${s.paperWidthMm}x${s.paperLengthMm}:${steps}`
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
    paperUtilization: paperUtilization(
      cardW,
      cardH,
      cardsPerSet,
      paper.paperWidthMm,
      paper.paperLengthMm,
      steps.length,
    ),
    commonBackMode,
    cols: paper.cols,
    rows: paper.rows,
    capacity: paper.capacity,
    commonBack,
    orderSets,
  }
  return finalizeScheme(base)
}

function pickBestPaper(
  papers: ReturnType<typeof enumeratePaperSizes>,
  cardsPerSet: number,
  wLayout: number,
): (typeof papers)[0] | null {
  if (papers.length === 0) return null

  const scored = papers.map((p) => {
    const numPlates = Math.ceil(cardsPerSet / p.capacity)
    return { ...p, numPlates }
  })

  const minPlates = Math.min(...scored.map((s) => s.numPlates))
  let pool = scored.filter((s) => s.numPlates === minPlates)
  const tunedPool = pool.filter(
    (s) => tunedRank(s.paperWidthMm, s.paperLengthMm) < TUNED_SHEETS.length,
  )
  if (tunedPool.length > 0) pool = tunedPool

  pool.sort((a, b) => {
    const ra = reelPreference(wLayout, a.paperWidthMm)
    const rb = reelPreference(wLayout, b.paperWidthMm)
    if (ra !== rb) return ra - rb
    const areaA = a.paperWidthMm * a.paperLengthMm * a.numPlates
    const areaB = b.paperWidthMm * b.paperLengthMm * b.numPlates
    if (areaA !== areaB) return areaA - areaB
    const ta = tunedRank(a.paperWidthMm, a.paperLengthMm)
    const tb = tunedRank(b.paperWidthMm, b.paperLengthMm)
    if (ta !== tb) return ta - tb
    return a.paperWidthMm * a.paperLengthMm - b.paperWidthMm * b.paperLengthMm
  })

  return pool[0] ?? null
}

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

  const best = pickBestPaper(papers, ctx.cardsPerSet, ctx.wLayout)
  if (best) {
    const mode: CommonBackMode = ctx.commonBack ? 'firstPlateOnly' : 'none'
    const label = `推荐 ${best.cols}×${best.rows}，${Math.ceil(ctx.cardsPerSet / best.capacity)}版${ctx.rotate90 ? ' 旋转90°' : ''}`
    const s = buildSchemeFromPaper(
      best,
      ctx.cardsPerSet,
      ctx.orderSets,
      ctx.commonBack,
      'multi_even',
      label,
      `multi-best-${best.paperWidthMm}x${best.paperLengthMm}`,
      ctx.cardW,
      ctx.cardH,
      1,
      mode,
    )
    if (s) schemes.push(s)
  }

  // 少量备选（同版数、标规纸）
  const minPlates = best ? Math.ceil(ctx.cardsPerSet / best.capacity) : 0
  for (const p of papers) {
    if (best && p.paperWidthMm === best.paperWidthMm && p.paperLengthMm === best.paperLengthMm) continue
    if (Math.ceil(ctx.cardsPerSet / p.capacity) !== minPlates) continue
    if (tunedRank(p.paperWidthMm, p.paperLengthMm) >= TUNED_SHEETS.length) continue
    const mode: CommonBackMode = ctx.commonBack ? 'firstPlateOnly' : 'none'
    const alt = buildSchemeFromPaper(
      p,
      ctx.cardsPerSet,
      ctx.orderSets,
      ctx.commonBack,
      'multi_even',
      `备选 ${p.cols}×${p.rows} ×${minPlates}版`,
      `multi-alt-${p.paperWidthMm}x${p.paperLengthMm}`,
      ctx.cardW,
      ctx.cardH,
      1,
      mode,
    )
    if (alt && schemes.length < 4) schemes.push(alt)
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

      const wasteSheets = calcWasteSheets(ctx.orderSets)
      const impressions = Math.ceil((ctx.orderSets + wasteSheets) / n)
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
        id: `small-1out${n}-${p.paperWidthMm}x${p.paperLengthMm}`,
        label: `1出${n}，${p.cols}×${p.rows}${ctx.rotate90 ? ' 旋转90°' : ''}`,
        ruleTag: 'small_1outN',
        steps,
        paperWidthMm: p.paperWidthMm,
        paperLengthMm: p.paperLengthMm,
        numPlates: 1,
        sheetsPerSet: 1,
        blankCardsPerSet: steps[0].blankCards,
        paperUtilization: paperUtilization(
          ctx.cardW,
          ctx.cardH,
          ctx.cardsPerSet,
          p.paperWidthMm,
          p.paperLengthMm,
          1,
        ),
        commonBackMode: mode,
        cols: p.cols,
        rows: p.rows,
        capacity: p.capacity,
        commonBack: ctx.commonBack,
        orderSets: ctx.orderSets,
      })
      schemes.push(scheme)
    }
  }

  schemes.sort((a, b) => {
    const na = a.steps[0]?.setsPerImpression ?? 1
    const nb = b.steps[0]?.setsPerImpression ?? 1
    if (nb !== na) return nb - na
    return b.paperUtilization - a.paperUtilization
  })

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
  const wasteSheets = calcWasteSheets(ctx.orderSets)
  const orderImpressions = ctx.orderSets + wasteSheets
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
          id: `r22-150-${p.paperWidthMm}x${p.paperLengthMm}`,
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
          id: `r22-120-${p.paperWidthMm}x${p.paperLengthMm}`,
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
          id: `r22-${total}-9x9-${p.paperWidthMm}x${p.paperLengthMm}`,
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
        }),
      )
    }
  }

  return schemes
}

function generateManualScheme(ctx: {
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
}): ImpositionScheme | null {
  const cols = Math.min(MAX_COLS_ALONG_LENGTH, ctx.manualCols)
  const rows = Math.min(MAX_ROWS_ACROSS_WIDTH, ctx.manualRows)
  if (cols < 1 || rows < 1) return null

  const papers = enumeratePaperSizes(ctx.wLayout, ctx.lLayout).filter(
    (p) => p.cols >= cols && p.rows >= rows,
  )
  const paper = pickBestPaper(
    papers.map((p) => ({ ...p, cols, rows, capacity: cols * rows })),
    ctx.cardsPerSet,
    ctx.wLayout,
  ) ?? papers[0]

  if (!paper) {
    const paperL = LENGTH_LEAD_MM + cols * ctx.lLayout
    const paperW = WIDTH_MARGIN_MM + rows * ctx.wLayout
    if (!sheetFits(paperW, paperL)) return null
    return buildSchemeFromPaper(
      { paperWidthMm: paperW, paperLengthMm: paperL, cols, rows, capacity: cols * rows },
      ctx.cardsPerSet,
      ctx.orderSets,
      ctx.commonBack,
      'manual',
      `手动 ${cols}×${rows}${ctx.rotate90 ? ' 旋转90°' : ''}`,
      `manual-${cols}x${rows}`,
      ctx.cardW,
      ctx.cardH,
      1,
      ctx.commonBack ? 'full' : 'none',
    )
  }

  return buildSchemeFromPaper(
    { ...paper, cols, rows, capacity: cols * rows },
    ctx.cardsPerSet,
    ctx.orderSets,
    ctx.commonBack,
    'manual',
    `手动 ${cols}×${rows}${ctx.rotate90 ? ' 旋转90°' : ''}`,
    `manual-${cols}x${rows}-${paper.paperWidthMm}`,
    ctx.cardW,
    ctx.cardH,
    1,
    ctx.commonBack ? 'full' : 'none',
  )
}

function sortSchemes(schemes: ImpositionScheme[]): ImpositionScheme[] {
  const order: Record<ImpositionRuleTag, number> = {
    multi_even: 0,
    small_1outN: 1,
    multi_rule22: 2,
    manual: 3,
  }
  return [...schemes].sort((a, b) => {
    const ta = order[a.ruleTag]
    const tb = order[b.ruleTag]
    if (ta !== tb) return ta - tb
    if (a.numPlates !== b.numPlates) return a.numPlates - b.numPlates
    if (b.paperUtilization !== a.paperUtilization) return b.paperUtilization - a.paperUtilization
    return b.blankCardsPerSet - a.blankCardsPerSet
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

export function enumerateImpositionSchemes(input: ImpositionInput): ImpositionScheme[] {
  const cardW = input.cardWidthMm
  const cardH = input.cardHeightMm
  const bleed = Math.max(0, input.bleedPerSideMm)
  const rotate90 = input.rotate90 ?? false
  const { wLayout, lLayout } = layoutDims(cardW, cardH, bleed, rotate90)
  const setArea = setTotalAreaMm2(cardW, cardH, input.cardsPerSet)

  const ctx = {
    cardW,
    cardH,
    cardsPerSet: input.cardsPerSet,
    orderSets: input.orderSets,
    commonBack: input.commonBack,
    wLayout,
    lLayout,
    rotate90,
  }

  if (input.manualLayout && input.manualCols && input.manualRows) {
    const manual = generateManualScheme({
      ...ctx,
      manualCols: input.manualCols,
      manualRows: input.manualRows,
    })
    return manual ? [manual] : []
  }

  const rule1Schemes = isRule1(input.cardsPerSet, setArea)
    ? generateRule1Schemes(ctx)
    : []
  const rule21And22 =
    isRule2(input.cardsPerSet, setArea) ||
    (!isRule1(input.cardsPerSet, setArea) && rule1Schemes.length === 0)
      ? [...generateRule21Schemes(ctx), ...generateRule22Schemes(ctx)]
      : []
  const schemes =
    rule1Schemes.length > 0 || rule21And22.length > 0
      ? [...rule1Schemes, ...rule21And22]
      : generateRule21Schemes(ctx)

  return sortSchemes(dedupeSchemes(schemes)).slice(0, MAX_SCHEMES)
}

function schemeToPlan(
  scheme: ImpositionScheme,
  cardW: number,
  cardH: number,
  wLayout: number,
  lLayout: number,
  orderSets: number,
  schemes: ImpositionScheme[],
  defaultSchemeId: string,
): ImpositionPlan {
  return {
    ...scheme,
    cardWidthMm: cardW,
    cardHeightMm: cardH,
    wLayoutMm: wLayout,
    lLayoutMm: lLayout,
    wasteSheets: calcWasteSheets(orderSets),
    schemes,
    defaultSchemeId,
  }
}

export function planImposition(input: ImpositionInput): ImpositionPlan {
  const schemes = enumerateImpositionSchemes(input)
  if (schemes.length === 0) {
    throw new Error('无法在给定尺寸与机器限制下拼版')
  }

  const selected =
    (input.schemeId && schemes.find((s) => s.id === input.schemeId)) ||
    schemes.find((s) => s.id.startsWith('multi-best')) ||
    schemes.find((s) => s.ruleTag === 'multi_even') ||
    schemes[0]

  const bleed = Math.max(0, input.bleedPerSideMm)
  const rotate90 = input.rotate90 ?? false
  const { wLayout, lLayout } = layoutDims(
    input.cardWidthMm,
    input.cardHeightMm,
    bleed,
    rotate90,
  )

  return schemeToPlan(
    selected,
    input.cardWidthMm,
    input.cardHeightMm,
    wLayout,
    lLayout,
    input.orderSets,
    schemes,
    selected.id,
  )
}

export function getSchemeById(
  input: ImpositionInput,
  schemeId: string,
): ImpositionScheme | undefined {
  return enumerateImpositionSchemes(input).find((s) => s.id === schemeId)
}
