import {
  assertRange,
  polygonAreaM2,
  pt2,
  rectPolygon,
  round2,
  seg2,
  type DielineDocument,
  type DielineSheet,
  type Point2D,
  type Segment2D,
  type V2TemplateId,
} from './types'

type AccessoryShape =
  | 'player_board'
  | 'standee'
  | 'standee_base'
  | 'game_tiles'
  | 'token_sheet'
  | 'paper_insert'
  | 'game_map'
  | 'score_pad'

function sheet(partial: Partial<DielineSheet> & Pick<DielineSheet, 'partCode' | 'partName' | 'widthMm' | 'heightMm'>): DielineSheet {
  return {
    bleedPolygons: [],
    cutPolygons: [],
    roundedRects: [],
    circles: [],
    creases: [],
    perforations: [],
    glueAreas: [],
    nicks: [],
    dimensions: [],
    labels: [],
    paths: [],
    guides: [],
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
  shape: AccessoryShape
  widthMm: number
  heightMm: number
  depthMm?: number
  cols?: number
  rows?: number
}): DielineDocument {
  const area = input.sheets.reduce(
    (sum, item) => sum + item.cutPolygons.reduce((part, polygon) => part + polygonAreaM2(polygon), 0),
    0,
  )
  return {
    templateId: input.id,
    titleZh: input.zh,
    titleEn: input.en,
    fileBase: input.fileBase,
    finishedSizeLabel: input.finished,
    flatSizeLabel: input.sheets.map((item) => `${item.partCode} ${round2(item.widthMm)}×${round2(item.heightMm)}`).join(' / ') + ' mm',
    netAreaM2: Math.round((area || (input.widthMm * input.heightMm) / 1_000_000) * 10000) / 10000,
    sheets: input.sheets,
    warnings: input.warnings,
    meta: input.meta,
    preview3d: {
      kind: 'boardgame_accessory',
      shape: input.shape,
      widthMm: input.widthMm,
      heightMm: input.heightMm,
      depthMm: input.depthMm ?? 3,
      cols: input.cols ?? 1,
      rows: input.rows ?? 1,
    },
  }
}

function dims(w: number, h: number, x = 0, y = 0): DielineSheet['dimensions'] {
  return [
    { from: pt2(x, y - 10), to: pt2(x + w, y - 10), label: `${round2(w)} W`, orientation: 'horizontal' },
    { from: pt2(x + w + 10, y), to: pt2(x + w + 10, y + h), label: `${round2(h)} H`, orientation: 'vertical' },
  ]
}

function flatSheet(input: {
  code: string
  name: string
  widthMm: number
  heightMm: number
  bleedMm: number
  safeMm?: number
  radiusMm?: number
  label: string
  guides?: Segment2D[]
  creases?: Segment2D[]
  perforations?: Segment2D[]
  glueAreas?: DielineSheet['glueAreas']
}): DielineSheet {
  const bleed = input.bleedMm
  const safe = input.safeMm ?? 3
  const flatW = round2(input.widthMm + 2 * bleed)
  const flatH = round2(input.heightMm + 2 * bleed)
  const radius = input.radiusMm ?? 0
  return sheet({
    partCode: input.code,
    partName: input.name,
    widthMm: flatW,
    heightMm: flatH,
    bleedPolygons: bleed > 0 ? [rectPolygon(0, 0, flatW, flatH)] : [],
    cutPolygons: radius > 0 ? [] : [rectPolygon(bleed, bleed, input.widthMm, input.heightMm)],
    roundedRects: [
      ...(radius > 0
        ? [{ x: bleed, y: bleed, width: input.widthMm, height: input.heightMm, radius, layer: 'CUT' as const }]
        : []),
      {
        x: bleed + safe,
        y: bleed + safe,
        width: Math.max(1, input.widthMm - 2 * safe),
        height: Math.max(1, input.heightMm - 2 * safe),
        radius: Math.max(0, radius - safe),
        layer: 'SAFE',
      },
    ],
    guides: input.guides ?? [],
    creases: input.creases ?? [],
    perforations: input.perforations ?? [],
    glueAreas: input.glueAreas ?? [],
    dimensions: dims(input.widthMm, input.heightMm, bleed, bleed),
    labels: [{ x: flatW / 2, y: flatH / 2, text: input.label }],
  })
}

export function buildPlayerBoardDieline(input: {
  widthMm: number
  heightMm: number
  boardThicknessMm?: number
  wrapMm?: number
  radiusMm?: number
  bleedMm?: number
  safeMm?: number
}): DielineDocument {
  const W = input.widthMm
  const H = input.heightMm
  const t = input.boardThicknessMm ?? 2
  const wrap = input.wrapMm ?? 15
  const radius = input.radiusMm ?? 5
  const bleed = input.bleedMm ?? 3
  const safe = input.safeMm ?? 5
  assertRange('玩家面板宽', W, 80, 500)
  assertRange('玩家面板高', H, 60, 400)
  assertRange('灰板厚度', t, 1, 3.5)
  assertRange('包边', wrap, 8, 25)
  assertRange('圆角', radius, 0, 20)
  assertRange('出血', bleed, 0, 10)
  assertRange('安全区', safe, 2, 15)
  const faceW = round2(W + 2 * wrap)
  const faceH = round2(H + 2 * wrap)
  const guides = [
    seg2(bleed + wrap, bleed + wrap, bleed + wrap + W, bleed + wrap),
    seg2(bleed + wrap, bleed + wrap + H, bleed + wrap + W, bleed + wrap + H),
    seg2(bleed + wrap, bleed + wrap, bleed + wrap, bleed + wrap + H),
    seg2(bleed + wrap + W, bleed + wrap, bleed + wrap + W, bleed + wrap + H),
  ]
  const face = flatSheet({
    code: 'PLAYER_BOARD_FACE', name: '玩家面板面纸', widthMm: faceW, heightMm: faceH,
    bleedMm: bleed, safeMm: safe, radiusMm: radius, label: `PLAYER BOARD ${W}x${H}`, guides,
  })
  const core = flatSheet({
    code: 'PLAYER_BOARD_CORE', name: '玩家面板灰板芯', widthMm: W, heightMm: H,
    bleedMm: 0, safeMm: safe, radiusMm: radius, label: `CORE ${W}x${H} T${t}`,
  })
  const backing = flatSheet({
    code: 'PLAYER_BOARD_BACKING', name: '玩家面板背纸', widthMm: W, heightMm: H,
    bleedMm: bleed, safeMm: safe, radiusMm: radius, label: `BACKING ${W}x${H}`,
  })
  return doc({
    id: 'player_board', zh: '玩家面板', en: 'Player Board', fileBase: `player-board-${W}x${H}`,
    finished: `${W}×${H} mm，灰板 ${t} mm`, sheets: [face, core, backing],
    warnings: ['面纸包边、灰板圆角与背纸贴合公差待工厂工艺确认。'],
    meta: [
      { label: '成品尺寸', value: `${W}×${H} mm` },
      { label: '材料', value: `灰板 ${t} mm，包边 ${wrap} mm` },
      { label: '部件', value: '面纸、灰板芯、背纸' },
    ],
    shape: 'player_board', widthMm: W, heightMm: H, depthMm: t,
  })
}

export function buildStandeeDieline(input: {
  widthMm: number
  heightMm: number
  tabWidthMm?: number
  tabHeightMm?: number
  thicknessMm?: number
  bleedMm?: number
  safeMm?: number
}): DielineDocument {
  const W = input.widthMm
  const H = input.heightMm
  const tabW = input.tabWidthMm ?? Math.min(28, W * 0.55)
  const tabH = input.tabHeightMm ?? 10
  const t = input.thicknessMm ?? 2
  const bleed = input.bleedMm ?? 3
  const safe = input.safeMm ?? 3
  assertRange('立牌宽', W, 25, 180)
  assertRange('立牌高', H, 35, 260)
  assertRange('插脚宽', tabW, 12, 120)
  assertRange('插脚高', tabH, 5, 25)
  assertRange('板厚', t, 1, 3.5)
  assertRange('出血', bleed, 0, 10)
  if (tabW >= W) throw new Error('插脚宽度须小于立牌宽度')
  const flatW = round2(W + 2 * bleed)
  const flatH = round2(H + tabH + 2 * bleed)
  const x0 = bleed
  const y0 = bleed
  const shoulder = Math.min(14, H * 0.18)
  const tabX = bleed + (W - tabW) / 2
  const outline: Point2D[] = [
    pt2(x0 + W * 0.18, y0),
    pt2(x0 + W * 0.82, y0),
    pt2(x0 + W, y0 + shoulder),
    pt2(x0 + W, y0 + H),
    pt2(tabX + tabW, y0 + H),
    pt2(tabX + tabW, y0 + H + tabH),
    pt2(tabX, y0 + H + tabH),
    pt2(tabX, y0 + H),
    pt2(x0, y0 + H),
    pt2(x0, y0 + shoulder),
  ]
  const item = sheet({
    partCode: 'STANDEE', partName: '桌游立牌', widthMm: flatW, heightMm: flatH,
    bleedPolygons: bleed > 0 ? [rectPolygon(0, 0, flatW, flatH)] : [],
    cutPolygons: [outline],
    roundedRects: [{ x: x0 + safe, y: y0 + safe, width: W - 2 * safe, height: H - 2 * safe, radius: 4, layer: 'SAFE' }],
    guides: [seg2(tabX, y0 + H, tabX + tabW, y0 + H)],
    dimensions: dims(W, H + tabH, x0, y0),
    labels: [
      { x: flatW / 2, y: y0 + H / 2, text: `STANDEE ${W}x${H}` },
      { x: flatW / 2, y: y0 + H + tabH / 2, text: `TAB ${tabW}x${tabH}` },
    ],
  })
  return doc({
    id: 'standee', zh: '桌游立牌', en: 'Game Standee', fileBase: `standee-${W}x${H}`,
    finished: `${W}×${H} mm + 插脚 ${tabW}×${tabH} mm`, sheets: [item],
    warnings: ['异形轮廓为参数化预览，角色剪影、插脚倒角与底座配合待工厂工艺确认。'],
    meta: [
      { label: '立牌尺寸', value: `${W}×${H} mm` },
      { label: '插脚', value: `${tabW}×${tabH} mm` },
      { label: '板厚', value: `${t} mm` },
    ],
    shape: 'standee', widthMm: W, heightMm: H + tabH, depthMm: t,
  })
}

export function buildStandeeBaseDieline(input: {
  lengthMm: number
  widthMm: number
  slotLengthMm?: number
  boardThicknessMm?: number
  clearanceMm?: number
  radiusMm?: number
  bleedMm?: number
}): DielineDocument {
  const L = input.lengthMm
  const W = input.widthMm
  const slotL = input.slotLengthMm ?? 28
  const t = input.boardThicknessMm ?? 2
  const clearance = input.clearanceMm ?? 0.4
  const radius = input.radiusMm ?? 6
  const bleed = input.bleedMm ?? 3
  assertRange('底座长', L, 30, 180)
  assertRange('底座宽', W, 18, 100)
  assertRange('插槽长', slotL, 12, 140)
  assertRange('立牌板厚', t, 1, 3.5)
  assertRange('插槽间隙', clearance, 0, 1.5)
  assertRange('圆角', radius, 0, 20)
  assertRange('出血', bleed, 0, 10)
  const slotW = round2(t + clearance)
  if (slotL + 8 > L || slotW + 8 > W) throw new Error('插槽过大，底座四周至少保留 4mm 材料')
  const flatW = round2(L + 2 * bleed)
  const flatH = round2(W + 2 * bleed)
  const item = sheet({
    partCode: 'STANDEE_BASE', partName: '立牌底座', widthMm: flatW, heightMm: flatH,
    bleedPolygons: bleed > 0 ? [rectPolygon(0, 0, flatW, flatH)] : [],
    roundedRects: [
      { x: bleed, y: bleed, width: L, height: W, radius, layer: 'CUT' },
      { x: bleed + (L - slotL) / 2, y: bleed + (W - slotW) / 2, width: slotL, height: slotW, radius: slotW / 2, layer: 'CUT' },
      { x: bleed + 3, y: bleed + 3, width: L - 6, height: W - 6, radius: Math.max(0, radius - 3), layer: 'SAFE' },
    ],
    guides: [seg2(bleed, flatH / 2, bleed + L, flatH / 2), seg2(flatW / 2, bleed, flatW / 2, bleed + W)],
    dimensions: dims(L, W, bleed, bleed),
    labels: [{ x: flatW / 2, y: bleed + Math.max(5, W * 0.22), text: `SLOT ${slotL}x${slotW}` }],
  })
  return doc({
    id: 'standee_base', zh: '立牌底座', en: 'Standee Base', fileBase: `standee-base-${L}x${W}`,
    finished: `${L}×${W} mm，插槽 ${slotL}×${slotW} mm`, sheets: [item],
    warnings: [`插槽宽按板厚 ${t} mm + 间隙 ${clearance} mm 计算，松紧与底座材料待工厂工艺确认。`],
    meta: [
      { label: '底座尺寸', value: `${L}×${W} mm` },
      { label: '插槽', value: `${slotL}×${slotW} mm` },
      { label: '配合板厚/间隙', value: `${t} mm / ${clearance} mm` },
    ],
    shape: 'standee_base', widthMm: L, heightMm: W, depthMm: t,
  })
}

function layoutCount(sheetSize: number, margin: number, itemSize: number, gap: number): number {
  return Math.max(0, Math.floor((sheetSize - 2 * margin + gap) / (itemSize + gap)))
}

export function buildGameTilesDieline(input: {
  sheetWidthMm: number
  sheetHeightMm: number
  tileWidthMm?: number
  tileHeightMm?: number
  marginMm?: number
  gapMm?: number
  radiusMm?: number
  bleedMm?: number
  boardThicknessMm?: number
}): DielineDocument {
  const sw = input.sheetWidthMm
  const sh = input.sheetHeightMm
  const tw = input.tileWidthMm ?? 60
  const th = input.tileHeightMm ?? 60
  const margin = input.marginMm ?? 10
  const gap = input.gapMm ?? 4
  const radius = input.radiusMm ?? 4
  const bleed = input.bleedMm ?? 3
  const t = input.boardThicknessMm ?? 2
  assertRange('拼块板宽', sw, 100, 700)
  assertRange('拼块板高', sh, 100, 700)
  assertRange('拼块宽', tw, 25, 250)
  assertRange('拼块高', th, 25, 250)
  assertRange('边距', margin, 5, 30)
  assertRange('拼块间距', gap, 0, 20)
  assertRange('圆角', radius, 0, 20)
  assertRange('出血', bleed, 0, 10)
  const cols = layoutCount(sw, margin, tw, gap)
  const rows = layoutCount(sh, margin, th, gap)
  if (cols < 1 || rows < 1) throw new Error('当前板材尺寸无法排入拼块，请减小拼块或边距')
  const usedW = cols * tw + (cols - 1) * gap
  const usedH = rows * th + (rows - 1) * gap
  const startX = (sw - usedW) / 2
  const startY = (sh - usedH) / 2
  const roundedRects: DielineSheet['roundedRects'] = []
  const labels: DielineSheet['labels'] = []
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const x = startX + col * (tw + gap)
      const y = startY + row * (th + gap)
      roundedRects.push({ x: round2(x), y: round2(y), width: tw, height: th, radius, layer: 'CUT' })
      roundedRects.push({ x: round2(x + 3), y: round2(y + 3), width: tw - 6, height: th - 6, radius: Math.max(0, radius - 3), layer: 'SAFE' })
      labels.push({ x: round2(x + tw / 2), y: round2(y + th / 2), text: `TILE ${row * cols + col + 1}` })
    }
  }
  const item = sheet({
    partCode: 'GAME_TILES', partName: '桌游拼块排版', widthMm: sw, heightMm: sh,
    bleedPolygons: bleed > 0 ? [rectPolygon(0, 0, sw, sh)] : [],
    cutPolygons: [rectPolygon(0, 0, sw, sh)],
    roundedRects,
    guides: [rectPolygon(margin, margin, sw - 2 * margin, sh - 2 * margin)].flatMap((polygon) =>
      polygon.map((point, index) => ({ from: point, to: polygon[(index + 1) % polygon.length] })),
    ),
    dimensions: dims(sw, sh),
    labels,
  })
  return doc({
    id: 'game_tiles', zh: '桌游拼块', en: 'Game Tiles', fileBase: `game-tiles-${tw}x${th}-${cols}x${rows}`,
    finished: `${tw}×${th} mm × ${cols * rows} 块（${cols}×${rows}）`, sheets: [item],
    warnings: ['拼块间距、圆角和桥位需按灰板厚度与模切设备待工厂工艺确认。'],
    meta: [
      { label: '板材尺寸', value: `${sw}×${sh} mm` },
      { label: '单块/数量', value: `${tw}×${th} mm / ${cols * rows} 块` },
      { label: '排版', value: `${cols} 列 × ${rows} 行，间距 ${gap} mm，边距 ${margin} mm` },
    ],
    shape: 'game_tiles', widthMm: sw, heightMm: sh, depthMm: t, cols, rows,
  })
}

export type AccessoryTokenShape = 'circle' | 'square' | 'hex'

export function buildTokenSheetDieline(input: {
  sheetWidthMm: number
  sheetHeightMm: number
  tokenShape?: AccessoryTokenShape
  tokenSizeMm?: number
  targetQuantity?: number
  marginMm?: number
  gapMm?: number
  bleedMm?: number
  thicknessMm?: number
}): DielineDocument {
  const sw = input.sheetWidthMm
  const sh = input.sheetHeightMm
  const shape = input.tokenShape ?? 'circle'
  const size = input.tokenSizeMm ?? 25
  const target = Math.floor(input.targetQuantity ?? 40)
  const margin = input.marginMm ?? 10
  const gap = input.gapMm ?? 4
  const bleed = input.bleedMm ?? 3
  const t = input.thicknessMm ?? 0.8
  assertRange('筹码纸宽', sw, 100, 700)
  assertRange('筹码纸高', sh, 100, 700)
  assertRange('筹码尺寸', size, 10, 120)
  assertRange('目标数量', target, 1, 500)
  assertRange('边距', margin, 5, 30)
  assertRange('筹码间距', gap, 0, 20)
  assertRange('出血', bleed, 0, 10)
  const cols = layoutCount(sw, margin, size, gap)
  const rows = layoutCount(sh, margin, size, gap)
  const capacity = cols * rows
  if (capacity < 1) throw new Error('当前纸张尺寸无法排入筹码')
  if (target > capacity) throw new Error(`目标数量 ${target} 超过单张容量 ${capacity}，请增大纸张或减小筹码/间距`)
  const usedW = cols * size + (cols - 1) * gap
  const usedH = rows * size + (rows - 1) * gap
  const startX = (sw - usedW) / 2
  const startY = (sh - usedH) / 2
  const cutPolygons: Point2D[][] = [rectPolygon(0, 0, sw, sh)]
  const circles: DielineSheet['circles'] = []
  const labels: DielineSheet['labels'] = []
  for (let index = 0; index < target; index++) {
    const col = index % cols
    const row = Math.floor(index / cols)
    const x = startX + col * (size + gap)
    const y = startY + row * (size + gap)
    if (shape === 'circle') {
      circles.push({ cx: round2(x + size / 2), cy: round2(y + size / 2), r: round2(size / 2), layer: 'CUT' })
    } else if (shape === 'square') {
      cutPolygons.push(rectPolygon(x, y, size, size))
    } else {
      const r = size / Math.sqrt(3)
      const points: Point2D[] = []
      for (let i = 0; i < 6; i++) {
        const angle = ((30 + i * 60) * Math.PI) / 180
        points.push(pt2(x + size / 2 + r * Math.cos(angle), y + size / 2 + r * Math.sin(angle)))
      }
      cutPolygons.push(points)
    }
    labels.push({ x: round2(x + size / 2), y: round2(y + size / 2), text: `${index + 1}` })
  }
  const item = sheet({
    partCode: 'TOKEN_SHEET', partName: '纸质筹码排版', widthMm: sw, heightMm: sh,
    bleedPolygons: bleed > 0 ? [rectPolygon(0, 0, sw, sh)] : [],
    cutPolygons, circles, dimensions: dims(sw, sh), labels,
  })
  return doc({
    id: 'token_sheet', zh: '筹码排版', en: 'Token Sheet Layout', fileBase: `token-sheet-${shape}-${size}-${target}`,
    finished: `${size} mm ${shape} × ${target} 枚，单张容量 ${capacity}`, sheets: [item],
    warnings: ['纸质筹码与灰板模切筹码板不同；刀距、桥位和脱模方式待工厂工艺确认。'],
    meta: [
      { label: '纸张尺寸', value: `${sw}×${sh} mm` },
      { label: '筹码', value: `${shape} ${size} mm × ${target}` },
      { label: '排版容量', value: `${cols} 列 × ${rows} 行 = ${capacity}` },
    ],
    shape: 'token_sheet', widthMm: sw, heightMm: sh, depthMm: t, cols, rows,
  })
}

export function buildPaperInsertDieline(input: {
  lengthMm: number
  widthMm: number
  heightMm: number
  dividerCols?: number
  dividerRows?: number
  glueFlapMm?: number
  thicknessMm?: number
  bleedMm?: number
}): DielineDocument {
  const L = input.lengthMm
  const W = input.widthMm
  const H = input.heightMm
  const cols = Math.floor(input.dividerCols ?? 2)
  const rows = Math.floor(input.dividerRows ?? 2)
  const glue = input.glueFlapMm ?? 12
  const t = input.thicknessMm ?? 0.6
  const bleed = input.bleedMm ?? 3
  assertRange('内托长', L, 60, 600)
  assertRange('内托宽', W, 50, 500)
  assertRange('内托高', H, 15, 180)
  assertRange('分隔列数', cols, 1, 8)
  assertRange('分隔行数', rows, 1, 8)
  assertRange('粘口', glue, 8, 30)
  assertRange('纸厚', t, 0.25, 2)
  assertRange('出血', bleed, 0, 10)
  const flatW = round2(L + 2 * H + 2 * bleed)
  const flatH = round2(W + 2 * H + 2 * bleed)
  const x0 = bleed + H
  const y0 = bleed + H
  const outline: Point2D[] = [
    pt2(x0, bleed), pt2(x0 + L, bleed), pt2(x0 + L, y0), pt2(flatW - bleed, y0),
    pt2(flatW - bleed, y0 + W), pt2(x0 + L, y0 + W), pt2(x0 + L, flatH - bleed),
    pt2(x0, flatH - bleed), pt2(x0, y0 + W), pt2(bleed, y0 + W), pt2(bleed, y0), pt2(x0, y0),
  ]
  const creases: Segment2D[] = [
    seg2(x0, y0, x0 + L, y0), seg2(x0, y0 + W, x0 + L, y0 + W),
    seg2(x0, y0, x0, y0 + W), seg2(x0 + L, y0, x0 + L, y0 + W),
  ]
  const guides: Segment2D[] = []
  for (let col = 1; col < cols; col++) guides.push(seg2(x0 + (L * col) / cols, y0, x0 + (L * col) / cols, y0 + W))
  for (let row = 1; row < rows; row++) guides.push(seg2(x0, y0 + (W * row) / rows, x0 + L, y0 + (W * row) / rows))
  const glueAreas = [
    { x: x0, y: bleed, width: glue, height: H },
    { x: x0 + L - glue, y: bleed, width: glue, height: H },
    { x: x0, y: y0 + W, width: glue, height: H },
    { x: x0 + L - glue, y: y0 + W, width: glue, height: H },
  ]
  const labels: DielineSheet['labels'] = []
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      labels.push({
        x: round2(x0 + (L * (col + 0.5)) / cols),
        y: round2(y0 + (W * (row + 0.5)) / rows),
        text: `${col + 1}-${row + 1}`,
      })
    }
  }
  const item = sheet({
    partCode: 'PAPER_INSERT', partName: '纸质内托', widthMm: flatW, heightMm: flatH,
    bleedPolygons: bleed > 0 ? [rectPolygon(0, 0, flatW, flatH)] : [],
    cutPolygons: [outline], creases, guides, glueAreas,
    dimensions: dims(L, W, x0, y0), labels,
  })
  return doc({
    id: 'paper_insert', zh: '纸质内托', en: 'Paper Insert Tray', fileBase: `paper-insert-${L}x${W}x${H}`,
    finished: `${L}×${W}×${H} mm，${cols}×${rows} 格`, sheets: [item],
    warnings: ['分隔片为定位辅助线，独立隔片插槽、转角粘合与承重待工厂工艺确认。'],
    meta: [
      { label: '内托尺寸', value: `${L}×${W}×${H} mm` },
      { label: '分隔', value: `${cols} 列 × ${rows} 行` },
      { label: '展开尺寸', value: `${flatW}×${flatH} mm` },
    ],
    shape: 'paper_insert', widthMm: L, heightMm: W, depthMm: H, cols, rows,
  })
}

export type GameMapFoldType = 'flat' | 'bi_fold' | 'quad_fold' | 'six_fold' | 'accordion'

export function buildGameMapDieline(input: {
  widthMm: number
  heightMm: number
  foldType?: GameMapFoldType
  bleedMm?: number
  safeMm?: number
  paperThicknessMm?: number
}): DielineDocument {
  const W = input.widthMm
  const H = input.heightMm
  const foldType = input.foldType ?? 'quad_fold'
  const bleed = input.bleedMm ?? 3
  const safe = input.safeMm ?? 5
  const t = input.paperThicknessMm ?? 0.25
  assertRange('地图展开宽', W, 120, 1200)
  assertRange('地图展开高', H, 100, 900)
  assertRange('出血', bleed, 0, 10)
  assertRange('安全区', safe, 2, 20)
  assertRange('纸厚', t, 0.08, 0.8)
  const cols = foldType === 'flat' ? 1 : foldType === 'six_fold' || foldType === 'accordion' ? 3 : 2
  const rows = foldType === 'quad_fold' || foldType === 'six_fold' ? 2 : 1
  const creases: Segment2D[] = []
  for (let col = 1; col < cols; col++) creases.push(seg2(bleed + (W * col) / cols, bleed, bleed + (W * col) / cols, bleed + H))
  for (let row = 1; row < rows; row++) creases.push(seg2(bleed, bleed + (H * row) / rows, bleed + W, bleed + (H * row) / rows))
  const guides = creases.map((crease) => ({ from: pt2(crease.from.x, crease.from.y), to: pt2(crease.to.x, crease.to.y) }))
  const item = flatSheet({
    code: 'GAME_MAP', name: '桌游地图', widthMm: W, heightMm: H, bleedMm: bleed, safeMm: safe,
    label: `GAME MAP ${W}x${H}`, creases, guides,
  })
  item.labels = []
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      item.labels.push({
        x: round2(bleed + (W * (col + 0.5)) / cols),
        y: round2(bleed + (H * (row + 0.5)) / rows),
        text: `PANEL ${row * cols + col + 1}`,
      })
    }
  }
  return doc({
    id: 'game_map', zh: '桌游地图', en: 'Game Map', fileBase: `game-map-${foldType}-${W}x${H}`,
    finished: `展开 ${W}×${H} mm，折后约 ${round2(W / cols)}×${round2(H / rows)} mm`, sheets: [item],
    warnings: ['折页顺序、折线补偿与双面套准待印厂工艺确认。'],
    meta: [
      { label: '展开尺寸', value: `${W}×${H} mm` },
      { label: '折法', value: `${foldType}（${cols}×${rows} 面）` },
      { label: '纸厚', value: `${t} mm` },
    ],
    shape: 'game_map', widthMm: W, heightMm: H, depthMm: t, cols, rows,
  })
}

export type ScorePadGlueEdge = 'top' | 'left'

export function buildScorePadDieline(input: {
  widthMm: number
  heightMm: number
  pages?: number
  glueEdge?: ScorePadGlueEdge
  glueWidthMm?: number
  tearOffsetMm?: number
  bleedMm?: number
  safeMm?: number
}): DielineDocument {
  const W = input.widthMm
  const H = input.heightMm
  const pages = Math.floor(input.pages ?? 50)
  const glueEdge = input.glueEdge ?? 'top'
  const glueWidth = input.glueWidthMm ?? 12
  const tearOffset = input.tearOffsetMm ?? 18
  const bleed = input.bleedMm ?? 3
  const safe = input.safeMm ?? 5
  assertRange('记分本宽', W, 60, 350)
  assertRange('记分本高', H, 80, 450)
  assertRange('页数', pages, 10, 300)
  assertRange('胶装边宽', glueWidth, 6, 30)
  assertRange('撕线位置', tearOffset, 8, 60)
  assertRange('出血', bleed, 0, 10)
  assertRange('安全区', safe, 2, 20)
  if ((glueEdge === 'top' && tearOffset >= H - safe) || (glueEdge === 'left' && tearOffset >= W - safe)) {
    throw new Error('撕线位置超出页面可用区域')
  }
  const glueAreas = glueEdge === 'top'
    ? [{ x: bleed, y: bleed, width: W, height: glueWidth }]
    : [{ x: bleed, y: bleed, width: glueWidth, height: H }]
  const perforations = glueEdge === 'top'
    ? [seg2(bleed, bleed + tearOffset, bleed + W, bleed + tearOffset)]
    : [seg2(bleed + tearOffset, bleed, bleed + tearOffset, bleed + H)]
  const page = flatSheet({
    code: 'SCORE_PAD_PAGE', name: '记分本内页', widthMm: W, heightMm: H, bleedMm: bleed, safeMm: safe,
    label: `SCORE PAGE ${W}x${H}`, perforations, glueAreas,
  })
  const cover = flatSheet({
    code: 'SCORE_PAD_COVER', name: '记分本封面/底卡', widthMm: W, heightMm: H, bleedMm: bleed, safeMm: safe,
    label: `SCORE PAD COVER ${pages} PAGES`, glueAreas,
  })
  return doc({
    id: 'score_pad', zh: '记分本', en: 'Score Pad', fileBase: `score-pad-${W}x${H}-${pages}p`,
    finished: `${W}×${H} mm，${pages} 页，${glueEdge === 'top' ? '顶部' : '左侧'}胶装`, sheets: [cover, page],
    warnings: ['胶装强度、撕线齿距与底卡厚度待印厂工艺确认。'],
    meta: [
      { label: '页面尺寸', value: `${W}×${H} mm` },
      { label: '页数', value: `${pages} 页` },
      { label: '胶装/撕线', value: `${glueEdge}，胶边 ${glueWidth} mm，撕线 ${tearOffset} mm` },
    ],
    shape: 'score_pad', widthMm: W, heightMm: H, depthMm: Math.max(3, pages * 0.08),
  })
}
