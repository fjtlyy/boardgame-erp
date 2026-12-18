import {
  assertRange,
  pt2,
  rectPolygon,
  round2,
  seg2,
  type DielineDocument,
  type DielineSheet,
  type Segment2D,
  type V2TemplateId,
} from './types'

type PublishingShape =
  | 'perfect_bound'
  | 'hardcover_case'
  | 'dust_jacket'
  | 'spiral_book'
  | 'accordion_manual'
  | 'single_sheet_manual'
  | 'booklet_cover'

function sheet(partial: Partial<DielineSheet> & Pick<DielineSheet, 'partCode' | 'partName' | 'widthMm' | 'heightMm'>): DielineSheet {
  return {
    bleedPolygons: [], cutPolygons: [], roundedRects: [], circles: [], creases: [],
    perforations: [], glueAreas: [], nicks: [], dimensions: [], labels: [], paths: [], guides: [],
    ...partial,
  }
}

function doc(input: {
  id: V2TemplateId
  zh: string
  en: string
  fileBase: string
  finished: string
  sheets: DielineSheet[]
  warnings: string[]
  meta: Array<{ label: string; value: string }>
  shape: PublishingShape
  widthMm: number
  heightMm: number
  spineMm?: number
  panels?: number
}): DielineDocument {
  const area = input.sheets.reduce((sum, item) => sum + (item.widthMm * item.heightMm) / 1_000_000, 0)
  return {
    templateId: input.id,
    titleZh: input.zh,
    titleEn: input.en,
    fileBase: input.fileBase,
    finishedSizeLabel: input.finished,
    flatSizeLabel: input.sheets.map((item) => `${item.partCode} ${round2(item.widthMm)}×${round2(item.heightMm)}`).join(' / ') + ' mm',
    netAreaM2: Math.round(area * 10000) / 10000,
    sheets: input.sheets,
    warnings: input.warnings,
    meta: input.meta,
    preview3d: {
      kind: 'publishing_extra',
      shape: input.shape,
      widthMm: input.widthMm,
      heightMm: input.heightMm,
      spineMm: input.spineMm ?? 8,
      panels: input.panels ?? 2,
    },
  }
}

function dims(w: number, h: number, x = 0, y = 0): DielineSheet['dimensions'] {
  return [
    { from: pt2(x, y - 10), to: pt2(x + w, y - 10), label: `${round2(w)} flat W`, orientation: 'horizontal' },
    { from: pt2(x + w + 10, y), to: pt2(x + w + 10, y + h), label: `${round2(h)} H`, orientation: 'vertical' },
  ]
}

function spreadSheet(input: {
  code: string
  name: string
  panels: Array<{ widthMm: number; label: string }>
  heightMm: number
  bleedMm: number
  safeMm: number
  creaseIndexes?: number[]
  gluePanelIndex?: number
  guides?: Segment2D[]
}): DielineSheet {
  const bleed = input.bleedMm
  const flatW = round2(input.panels.reduce((sum, panel) => sum + panel.widthMm, 0))
  const flatH = input.heightMm
  const starts: number[] = []
  let acc = bleed
  for (const panel of input.panels) {
    starts.push(round2(acc))
    acc = round2(acc + panel.widthMm)
  }
  const creaseIndexes = input.creaseIndexes ?? input.panels.slice(0, -1).map((_, index) => index)
  return sheet({
    partCode: input.code,
    partName: input.name,
    widthMm: round2(flatW + 2 * bleed),
    heightMm: round2(flatH + 2 * bleed),
    bleedPolygons: bleed > 0 ? [rectPolygon(0, 0, flatW + 2 * bleed, flatH + 2 * bleed)] : [],
    cutPolygons: [rectPolygon(bleed, bleed, flatW, flatH)],
    roundedRects: input.panels.flatMap((panel, index) => panel.widthMm <= 2 * input.safeMm + 2 ? [] : [({
      x: round2(starts[index] + input.safeMm),
      y: round2(bleed + input.safeMm),
      width: Math.max(1, round2(panel.widthMm - 2 * input.safeMm)),
      height: Math.max(1, round2(flatH - 2 * input.safeMm)),
      radius: 0,
      layer: 'SAFE' as const,
    })]),
    creases: creaseIndexes.map((index) => seg2(starts[index] + input.panels[index].widthMm, bleed, starts[index] + input.panels[index].widthMm, bleed + flatH)),
    glueAreas: input.gluePanelIndex === undefined ? [] : [{
      x: starts[input.gluePanelIndex], y: bleed,
      width: input.panels[input.gluePanelIndex].widthMm, height: flatH,
    }],
    guides: input.guides ?? [],
    dimensions: dims(flatW, flatH, bleed, bleed),
    labels: input.panels.map((panel, index) => ({
      x: round2(starts[index] + panel.widthMm / 2),
      y: round2(bleed + flatH / 2),
      text: panel.label,
    })),
  })
}

export function buildPerfectBoundDieline(input: {
  pageWidthMm: number
  pageHeightMm: number
  pages?: number
  paperThicknessMm?: number
  spineWidthMm?: number
  hingeMm?: number
  bleedMm?: number
  safeMm?: number
}): DielineDocument {
  const W = input.pageWidthMm
  const H = input.pageHeightMm
  const pages = Math.floor(input.pages ?? 96)
  const paperT = input.paperThicknessMm ?? 0.12
  const spine = round2(input.spineWidthMm && input.spineWidthMm > 0 ? input.spineWidthMm : Math.ceil(pages / 2) * paperT + 1)
  const hinge = input.hingeMm ?? 7
  const bleed = input.bleedMm ?? 3
  const safe = input.safeMm ?? 5
  assertRange('页面宽', W, 80, 350)
  assertRange('页面高', H, 100, 450)
  assertRange('页数', pages, 24, 800)
  assertRange('内页纸厚', paperT, 0.06, 0.35)
  assertRange('书脊宽', spine, 3, 80)
  assertRange('铰链压痕距', hinge, 3, 15)
  assertRange('出血', bleed, 0, 10)
  assertRange('安全区', safe, 3, 20)
  const cover = spreadSheet({
    code: 'PERFECT_COVER', name: '胶装书封面展开',
    panels: [
      { widthMm: W, label: `BACK ${W}x${H}` },
      { widthMm: spine, label: `SPINE ${spine}` },
      { widthMm: W, label: `FRONT ${W}x${H}` },
    ],
    heightMm: H, bleedMm: bleed, safeMm: safe, gluePanelIndex: 1,
    guides: [
      seg2(bleed + W - hinge, bleed, bleed + W - hinge, bleed + H),
      seg2(bleed + W + spine + hinge, bleed, bleed + W + spine + hinge, bleed + H),
    ],
  })
  const signatures = Math.ceil(pages / 16)
  const text = spreadSheet({
    code: 'TEXT_BLOCK_PLAN', name: '胶装内页帖序示意',
    panels: [
      { widthMm: W, label: `TEXT LEFT ${pages}P` },
      { widthMm: spine, label: 'GLUE' },
      { widthMm: W, label: `${signatures} SIGNATURES` },
    ],
    heightMm: H, bleedMm: 0, safeMm: safe, gluePanelIndex: 1,
  })
  return doc({
    id: 'perfect_bound', zh: '胶装书', en: 'Perfect Bound Book', fileBase: `perfect-bound-${W}x${H}-${pages}p`,
    finished: `${W}×${H} mm，${pages} 页，书脊 ${spine} mm`, sheets: [cover, text],
    warnings: ['书脊宽为纸厚估算，铰链压痕、侧胶宽与铣背量待印厂工艺确认。'],
    meta: [
      { label: '成品尺寸', value: `${W}×${H} mm` },
      { label: '页数/纸厚', value: `${pages} 页 / ${paperT} mm` },
      { label: '书脊/铰链', value: `${spine} mm / ${hinge} mm` },
    ],
    shape: 'perfect_bound', widthMm: W, heightMm: H, spineMm: spine,
  })
}

export function buildHardcoverCaseDieline(input: {
  trimWidthMm: number
  trimHeightMm: number
  spineWidthMm?: number
  boardThicknessMm?: number
  squareMm?: number
  hingeGapMm?: number
  turnInMm?: number
  bleedMm?: number
}): DielineDocument {
  const W = input.trimWidthMm
  const H = input.trimHeightMm
  const spine = input.spineWidthMm ?? 18
  const boardT = input.boardThicknessMm ?? 2.5
  const square = input.squareMm ?? 3
  const hingeGap = input.hingeGapMm ?? 7
  const turnIn = input.turnInMm ?? 15
  const bleed = input.bleedMm ?? 3
  assertRange('书芯宽', W, 80, 350)
  assertRange('书芯高', H, 100, 450)
  assertRange('书脊宽', spine, 6, 90)
  assertRange('封面灰板厚', boardT, 1.5, 4)
  assertRange('飘口', square, 0, 8)
  assertRange('铰链槽宽', hingeGap, 4, 14)
  assertRange('包边', turnIn, 10, 25)
  assertRange('出血', bleed, 0, 10)
  const boardW = round2(W + square)
  const boardH = round2(H + 2 * square)
  const spineBoardW = round2(spine + 2 * boardT)
  const caseW = round2(2 * turnIn + 2 * boardW + 2 * hingeGap + spineBoardW)
  const caseH = round2(boardH + 2 * turnIn)
  const boardX = bleed + turnIn
  const spineX = round2(boardX + boardW + hingeGap)
  const frontX = round2(spineX + spineBoardW + hingeGap)
  const guides = [
    ...[boardX, boardX + boardW, spineX, spineX + spineBoardW, frontX, frontX + boardW].map((x) => seg2(x, bleed + turnIn, x, bleed + turnIn + boardH)),
    seg2(bleed + turnIn, bleed + turnIn, bleed + turnIn + caseW - 2 * turnIn, bleed + turnIn),
    seg2(bleed + turnIn, bleed + turnIn + boardH, bleed + turnIn + caseW - 2 * turnIn, bleed + turnIn + boardH),
  ]
  const wrap = sheet({
    partCode: 'HARDCOVER_WRAP', partName: '精装书壳面料/面纸',
    widthMm: round2(caseW + 2 * bleed), heightMm: round2(caseH + 2 * bleed),
    bleedPolygons: bleed > 0 ? [rectPolygon(0, 0, caseW + 2 * bleed, caseH + 2 * bleed)] : [],
    cutPolygons: [rectPolygon(bleed, bleed, caseW, caseH)],
    guides,
    glueAreas: [
      { x: boardX, y: bleed + turnIn, width: boardW, height: boardH },
      { x: spineX, y: bleed + turnIn, width: spineBoardW, height: boardH },
      { x: frontX, y: bleed + turnIn, width: boardW, height: boardH },
    ],
    dimensions: dims(caseW, caseH, bleed, bleed),
    labels: [
      { x: boardX + boardW / 2, y: bleed + caseH / 2, text: `BACK BOARD ${boardW}x${boardH}` },
      { x: spineX + spineBoardW / 2, y: bleed + caseH / 2, text: `SPINE ${spineBoardW}` },
      { x: frontX + boardW / 2, y: bleed + caseH / 2, text: `FRONT BOARD ${boardW}x${boardH}` },
    ],
  })
  const coreW = round2(2 * boardW + spineBoardW + 12)
  const cores = sheet({
    partCode: 'HARDCOVER_BOARDS', partName: '精装书壳灰板',
    widthMm: coreW, heightMm: boardH,
    cutPolygons: [
      rectPolygon(0, 0, boardW, boardH),
      rectPolygon(boardW + 6, 0, spineBoardW, boardH),
      rectPolygon(boardW + spineBoardW + 12, 0, boardW, boardH),
    ],
    dimensions: dims(coreW, boardH),
    labels: [
      { x: boardW / 2, y: boardH / 2, text: `BOARD ${boardW}x${boardH} T${boardT}` },
      { x: boardW + 6 + spineBoardW / 2, y: boardH / 2, text: 'SPINE BOARD' },
      { x: boardW + spineBoardW + 12 + boardW / 2, y: boardH / 2, text: `BOARD ${boardW}x${boardH} T${boardT}` },
    ],
  })
  const endpaper = spreadSheet({
    code: 'ENDPAPER', name: '精装环衬展开',
    panels: [{ widthMm: W, label: 'ENDPAPER BACK' }, { widthMm: W, label: 'ENDPAPER FRONT' }],
    heightMm: H, bleedMm: bleed, safeMm: 5,
  })
  return doc({
    id: 'hardcover_case', zh: '精装书壳', en: 'Hardcover Case', fileBase: `hardcover-${W}x${H}-spine${spine}`,
    finished: `书芯 ${W}×${H} mm，书脊 ${spine} mm`, sheets: [wrap, cores, endpaper],
    warnings: ['飘口、铰链槽、书脊板宽与包边转角待装订厂工艺确认。'],
    meta: [
      { label: '书芯尺寸', value: `${W}×${H} mm` },
      { label: '书脊/灰板', value: `${spine} mm / ${boardT} mm` },
      { label: '飘口/铰链槽/包边', value: `${square} / ${hingeGap} / ${turnIn} mm` },
    ],
    shape: 'hardcover_case', widthMm: W, heightMm: H, spineMm: spine,
  })
}

export function buildDustJacketDieline(input: {
  bookWidthMm: number
  bookHeightMm: number
  spineWidthMm?: number
  flapWidthMm?: number
  bleedMm?: number
  safeMm?: number
}): DielineDocument {
  const W = input.bookWidthMm
  const H = input.bookHeightMm
  const spine = input.spineWidthMm ?? 20
  const flap = input.flapWidthMm ?? 80
  const bleed = input.bleedMm ?? 3
  const safe = input.safeMm ?? 5
  assertRange('书宽', W, 80, 350)
  assertRange('书高', H, 100, 450)
  assertRange('书脊宽', spine, 6, 90)
  assertRange('勒口宽', flap, 30, 160)
  assertRange('出血', bleed, 0, 10)
  assertRange('安全区', safe, 3, 20)
  if (flap >= W) throw new Error('勒口宽度须小于书宽')
  const item = spreadSheet({
    code: 'DUST_JACKET', name: '书封/护封展开',
    panels: [
      { widthMm: flap, label: `BACK FLAP ${flap}` },
      { widthMm: W, label: `BACK ${W}x${H}` },
      { widthMm: spine, label: `SPINE ${spine}` },
      { widthMm: W, label: `FRONT ${W}x${H}` },
      { widthMm: flap, label: `FRONT FLAP ${flap}` },
    ],
    heightMm: H, bleedMm: bleed, safeMm: safe,
  })
  return doc({
    id: 'dust_jacket', zh: '书封 / 护封', en: 'Book Dust Jacket', fileBase: `dust-jacket-${W}x${H}-spine${spine}`,
    finished: `${W}×${H} mm，书脊 ${spine} mm，勒口 ${flap} mm`, sheets: [item],
    warnings: ['护封松紧余量、勒口折线与书脊文字安全区待印厂工艺确认。'],
    meta: [
      { label: '书尺寸', value: `${W}×${H} mm` },
      { label: '书脊/勒口', value: `${spine} mm / ${flap} mm` },
      { label: '展开宽', value: `${round2(2 * flap + 2 * W + spine)} mm` },
    ],
    shape: 'dust_jacket', widthMm: W, heightMm: H, spineMm: spine, panels: 5,
  })
}

export function buildSpiralBookDieline(input: {
  pageWidthMm: number
  pageHeightMm: number
  pages?: number
  holePitchMm?: number
  holeDiameterMm?: number
  holeMarginMm?: number
  bleedMm?: number
  safeMm?: number
}): DielineDocument {
  const W = input.pageWidthMm
  const H = input.pageHeightMm
  const pages = Math.floor(input.pages ?? 64)
  const pitch = input.holePitchMm ?? 12.7
  const holeD = input.holeDiameterMm ?? 5
  const margin = input.holeMarginMm ?? 10
  const bleed = input.bleedMm ?? 3
  const safe = input.safeMm ?? 8
  assertRange('页面宽', W, 80, 400)
  assertRange('页面高', H, 100, 500)
  assertRange('页数', pages, 8, 500)
  assertRange('孔距', pitch, 6, 30)
  assertRange('孔径', holeD, 3, 10)
  assertRange('孔边距', margin, 6, 25)
  assertRange('出血', bleed, 0, 10)
  assertRange('安全区', safe, 5, 25)
  const holeCount = Math.max(2, Math.floor((H - 24) / pitch) + 1)
  const firstY = bleed + (H - (holeCount - 1) * pitch) / 2
  const make = (code: string, name: string, label: string) => sheet({
    partCode: code, partName: name,
    widthMm: round2(W + 2 * bleed), heightMm: round2(H + 2 * bleed),
    bleedPolygons: bleed > 0 ? [rectPolygon(0, 0, W + 2 * bleed, H + 2 * bleed)] : [],
    cutPolygons: [rectPolygon(bleed, bleed, W, H)],
    roundedRects: [{ x: bleed + safe, y: bleed + safe, width: W - 2 * safe, height: H - 2 * safe, radius: 0, layer: 'SAFE' }],
    circles: Array.from({ length: holeCount }, (_, index) => ({
      cx: round2(bleed + margin), cy: round2(firstY + index * pitch), r: round2(holeD / 2), layer: 'HOLE' as const,
    })),
    guides: [seg2(bleed + margin, bleed, bleed + margin, bleed + H)],
    dimensions: dims(W, H, bleed, bleed),
    labels: [{ x: bleed + W / 2 + margin / 2, y: bleed + H / 2, text: label }],
  })
  return doc({
    id: 'spiral_book', zh: '线圈装订本', en: 'Spiral / Wire-O Book', fileBase: `spiral-book-${W}x${H}-${pages}p`,
    finished: `${W}×${H} mm，${pages} 页，${holeCount} 孔`, sheets: [make('SPIRAL_COVER', '线圈本封面', `COVER ${W}x${H}`), make('SPIRAL_PAGE', '线圈本内页', `PAGE ${pages}P`)],
    warnings: ['孔距制式、线圈直径与封面加放待装订厂工艺确认。'],
    meta: [
      { label: '页面尺寸', value: `${W}×${H} mm` },
      { label: '页数', value: `${pages} 页` },
      { label: '打孔', value: `${holeCount} 孔，孔距 ${pitch} mm，孔径 ${holeD} mm` },
    ],
    shape: 'spiral_book', widthMm: W, heightMm: H, spineMm: Math.max(8, pages * 0.12), panels: holeCount,
  })
}

export function buildAccordionManualDieline(input: {
  panelWidthMm: number
  panelHeightMm: number
  panels?: number
  bleedMm?: number
  safeMm?: number
  paperThicknessMm?: number
}): DielineDocument {
  const W = input.panelWidthMm
  const H = input.panelHeightMm
  const panels = Math.floor(input.panels ?? 6)
  const bleed = input.bleedMm ?? 3
  const safe = input.safeMm ?? 4
  const paperT = input.paperThicknessMm ?? 0.18
  assertRange('单面宽', W, 50, 300)
  assertRange('单面高', H, 70, 450)
  assertRange('面数', panels, 3, 16)
  assertRange('出血', bleed, 0, 10)
  assertRange('安全区', safe, 2, 15)
  assertRange('纸厚', paperT, 0.08, 0.5)
  const item = spreadSheet({
    code: 'ACCORDION_MANUAL', name: '风琴折说明书',
    panels: Array.from({ length: panels }, (_, index) => ({ widthMm: W, label: `P${index + 1}` })),
    heightMm: H, bleedMm: bleed, safeMm: safe,
  })
  return doc({
    id: 'accordion_manual', zh: '风琴折说明书', en: 'Accordion Manual', fileBase: `accordion-manual-${W}x${H}-${panels}p`,
    finished: `单面 ${W}×${H} mm × ${panels} 面`, sheets: [item],
    warnings: ['正反面页序、折向与折叠厚度补偿待印厂工艺确认。'],
    meta: [
      { label: '单面尺寸', value: `${W}×${H} mm` },
      { label: '面数/展开宽', value: `${panels} 面 / ${round2(W * panels)} mm` },
      { label: '纸厚', value: `${paperT} mm` },
    ],
    shape: 'accordion_manual', widthMm: W, heightMm: H, panels,
  })
}

export function buildSingleSheetManualDieline(input: {
  widthMm: number
  heightMm: number
  columns?: number
  rows?: number
  bleedMm?: number
  safeMm?: number
  paperThicknessMm?: number
}): DielineDocument {
  const W = input.widthMm
  const H = input.heightMm
  const cols = Math.floor(input.columns ?? 2)
  const rows = Math.floor(input.rows ?? 2)
  const bleed = input.bleedMm ?? 3
  const safe = input.safeMm ?? 5
  const paperT = input.paperThicknessMm ?? 0.15
  assertRange('单张宽', W, 100, 900)
  assertRange('单张高', H, 100, 700)
  assertRange('版面列数', cols, 1, 6)
  assertRange('版面行数', rows, 1, 6)
  assertRange('出血', bleed, 0, 10)
  assertRange('安全区', safe, 2, 20)
  assertRange('纸厚', paperT, 0.08, 0.5)
  const make = (code: string, name: string, prefix: string) => {
    const guides: Segment2D[] = []
    for (let col = 1; col < cols; col++) guides.push(seg2(bleed + (W * col) / cols, bleed, bleed + (W * col) / cols, bleed + H))
    for (let row = 1; row < rows; row++) guides.push(seg2(bleed, bleed + (H * row) / rows, bleed + W, bleed + (H * row) / rows))
    const labels: DielineSheet['labels'] = []
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        labels.push({
          x: round2(bleed + (W * (col + 0.5)) / cols),
          y: round2(bleed + (H * (row + 0.5)) / rows),
          text: `${prefix}${row * cols + col + 1}`,
        })
      }
    }
    return sheet({
      partCode: code, partName: name,
      widthMm: round2(W + 2 * bleed), heightMm: round2(H + 2 * bleed),
      bleedPolygons: bleed > 0 ? [rectPolygon(0, 0, W + 2 * bleed, H + 2 * bleed)] : [],
      cutPolygons: [rectPolygon(bleed, bleed, W, H)],
      roundedRects: [{ x: bleed + safe, y: bleed + safe, width: W - 2 * safe, height: H - 2 * safe, radius: 0, layer: 'SAFE' }],
      guides, dimensions: dims(W, H, bleed, bleed), labels,
    })
  }
  return doc({
    id: 'single_sheet_manual', zh: '单张说明书', en: 'Single-Sheet Manual', fileBase: `single-sheet-manual-${W}x${H}`,
    finished: `${W}×${H} mm，正反面 ${cols}×${rows} 版面`, sheets: [make('MANUAL_FRONT', '单张说明书正面', 'F'), make('MANUAL_BACK', '单张说明书背面', 'B')],
    warnings: ['正反面套准、咬口方向与版面页序待印厂工艺确认。'],
    meta: [
      { label: '单张尺寸', value: `${W}×${H} mm` },
      { label: '版面', value: `正反面各 ${cols}×${rows}` },
      { label: '纸厚', value: `${paperT} mm` },
    ],
    shape: 'single_sheet_manual', widthMm: W, heightMm: H, panels: cols * rows,
  })
}

export function buildBookletCoverDieline(input: {
  pageWidthMm: number
  pageHeightMm: number
  flapWidthMm?: number
  pages?: number
  paperThicknessMm?: number
  bleedMm?: number
  safeMm?: number
}): DielineDocument {
  const W = input.pageWidthMm
  const H = input.pageHeightMm
  const flap = input.flapWidthMm ?? 70
  const pages = Math.floor(input.pages ?? 32)
  const paperT = input.paperThicknessMm ?? 0.15
  const bleed = input.bleedMm ?? 3
  const safe = input.safeMm ?? 5
  assertRange('页面宽', W, 80, 350)
  assertRange('页面高', H, 100, 450)
  assertRange('勒口宽', flap, 30, 160)
  assertRange('页数', pages, 8, 128)
  assertRange('纸厚', paperT, 0.08, 0.4)
  assertRange('出血', bleed, 0, 10)
  assertRange('安全区', safe, 3, 20)
  if (flap >= W) throw new Error('勒口宽度须小于页面宽度')
  if (pages % 4 !== 0) throw new Error('骑马钉小册子页数须为 4 的倍数')
  const item = spreadSheet({
    code: 'BOOKLET_COVER_FLAPS', name: '带勒口骑马钉封面',
    panels: [
      { widthMm: flap, label: `BACK FLAP ${flap}` },
      { widthMm: W, label: `BACK COVER ${W}x${H}` },
      { widthMm: W, label: `FRONT COVER ${W}x${H}` },
      { widthMm: flap, label: `FRONT FLAP ${flap}` },
    ],
    heightMm: H, bleedMm: bleed, safeMm: safe,
  })
  return doc({
    id: 'booklet_cover', zh: '带勒口小册子封面', en: 'Booklet Cover with Flaps', fileBase: `booklet-cover-${W}x${H}-${pages}p`,
    finished: `${W}×${H} mm，${pages} 页，勒口 ${flap} mm`, sheets: [item],
    warnings: ['勒口折向、骑马钉爬移与封面纸厚补偿待印厂工艺确认。'],
    meta: [
      { label: '页面尺寸', value: `${W}×${H} mm` },
      { label: '页数/纸厚', value: `${pages} 页 / ${paperT} mm` },
      { label: '勒口/展开宽', value: `${flap} mm / ${round2(2 * W + 2 * flap)} mm` },
    ],
    shape: 'booklet_cover', widthMm: W, heightMm: H, spineMm: Math.max(3, pages * paperT / 2), panels: 4,
  })
}
