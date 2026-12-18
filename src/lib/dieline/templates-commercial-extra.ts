import {
  assertRange,
  pt2,
  rectPolygon,
  round2,
  seg2,
  type DielineDocument,
  type DielinePath,
  type DielineSheet,
  type Point2D,
  type Segment2D,
  type V2TemplateId,
} from './types'

type CommercialShape =
  | 'label'
  | 'sticker_sheet'
  | 'envelope'
  | 'business_card'
  | 'flyer'
  | 'postcard'
  | 'wrapping_paper'

export type StickerShape = 'circle' | 'square' | 'rounded' | 'hex'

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
  shape: CommercialShape
  widthMm: number
  heightMm: number
  columns?: number
  rows?: number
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
      kind: 'commercial_extra',
      shape: input.shape,
      widthMm: input.widthMm,
      heightMm: input.heightMm,
      columns: input.columns ?? 1,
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

function roundedRectPath(x: number, y: number, w: number, h: number, r: number, layer: 'CUT' | 'BLEED'): DielinePath {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2))
  return {
    layer,
    commands: [
      { type: 'move', point: pt2(x + rr, y) },
      { type: 'line', point: pt2(x + w - rr, y) },
      { type: 'arc', center: pt2(x + w - rr, y + rr), radius: round2(rr), startAngleDeg: -90, endAngleDeg: 0, sweep: 'clockwise' },
      { type: 'line', point: pt2(x + w, y + h - rr) },
      { type: 'arc', center: pt2(x + w - rr, y + h - rr), radius: round2(rr), startAngleDeg: 0, endAngleDeg: 90, sweep: 'clockwise' },
      { type: 'line', point: pt2(x + rr, y + h) },
      { type: 'arc', center: pt2(x + rr, y + h - rr), radius: round2(rr), startAngleDeg: 90, endAngleDeg: 180, sweep: 'clockwise' },
      { type: 'line', point: pt2(x, y + rr) },
      { type: 'arc', center: pt2(x + rr, y + rr), radius: round2(rr), startAngleDeg: 180, endAngleDeg: 270, sweep: 'clockwise' },
      { type: 'close' },
    ],
  }
}

function flatSheet(input: {
  code: string
  name: string
  widthMm: number
  heightMm: number
  radiusMm?: number
  bleedMm: number
  safeMm: number
  label: string
  guides?: Segment2D[]
  extraLabels?: DielineSheet['labels']
}): DielineSheet {
  const { widthMm: W, heightMm: H, bleedMm: bleed, safeMm: safe } = input
  const radius = input.radiusMm ?? 0
  return sheet({
    partCode: input.code,
    partName: input.name,
    widthMm: round2(W + 2 * bleed),
    heightMm: round2(H + 2 * bleed),
    paths: [
      ...(bleed > 0 ? [roundedRectPath(0, 0, W + 2 * bleed, H + 2 * bleed, radius + bleed, 'BLEED')] : []),
      roundedRectPath(bleed, bleed, W, H, radius, 'CUT'),
    ],
    roundedRects: [{
      x: bleed + safe, y: bleed + safe, width: W - 2 * safe, height: H - 2 * safe,
      radius: Math.max(0, radius - safe), layer: 'SAFE',
    }],
    guides: input.guides ?? [],
    dimensions: dims(W, H, bleed, bleed),
    labels: [{ x: bleed + W / 2, y: bleed + H / 2, text: input.label }, ...(input.extraLabels ?? [])],
  })
}

export function buildLabelDieline(input: {
  widthMm: number
  heightMm: number
  radiusMm?: number
  bleedMm?: number
  safeMm?: number
  peelTabMm?: number
}): DielineDocument {
  const W = input.widthMm
  const H = input.heightMm
  const radius = input.radiusMm ?? 3
  const bleed = input.bleedMm ?? 2
  const safe = input.safeMm ?? 3
  const peel = input.peelTabMm ?? 8
  assertRange('标签宽', W, 15, 300)
  assertRange('标签高', H, 10, 300)
  assertRange('圆角', radius, 0, 30)
  assertRange('出血', bleed, 0, 6)
  assertRange('安全区', safe, 1.5, 12)
  assertRange('易撕边', peel, 0, 20)
  const item = flatSheet({
    code: 'LABEL', name: '不干胶标签', widthMm: W, heightMm: H, radiusMm: radius,
    bleedMm: bleed, safeMm: safe, label: `LABEL ${W}x${H}`,
    guides: peel > 0 ? [seg2(bleed + peel, bleed, bleed + peel, bleed + H)] : [],
    extraLabels: peel > 0 ? [{ x: bleed + peel / 2, y: bleed + H / 2, text: 'PEEL' }] : [],
  })
  return doc({
    id: 'label', zh: '标签', en: 'Adhesive Label', fileBase: `label-${W}x${H}`,
    finished: `${W}×${H} mm，圆角 R${radius}`, sheets: [item],
    warnings: ['半切深度、底纸易撕线与卷筒排版方向待印厂工艺确认。'],
    meta: [
      { label: '成品尺寸', value: `${W}×${H} mm` },
      { label: '圆角/易撕边', value: `R${radius} mm / ${peel} mm` },
      { label: '出血/安全区', value: `${bleed} mm / ${safe} mm` },
    ],
    shape: 'label', widthMm: W, heightMm: H,
  })
}

export function buildStickerSheetDieline(input: {
  sheetWidthMm: number
  sheetHeightMm: number
  stickerWidthMm?: number
  stickerHeightMm?: number
  shape?: StickerShape
  marginMm?: number
  gapMm?: number
  radiusMm?: number
  bleedMm?: number
  safeMm?: number
}): DielineDocument {
  const sheetW = input.sheetWidthMm
  const sheetH = input.sheetHeightMm
  const W = input.stickerWidthMm ?? 45
  const H = input.stickerHeightMm ?? 45
  const shape = input.shape ?? 'circle'
  const margin = input.marginMm ?? 10
  const gap = input.gapMm ?? 5
  const radius = input.radiusMm ?? 4
  const bleed = input.bleedMm ?? 2
  const safe = input.safeMm ?? 3
  assertRange('贴纸版宽', sheetW, 80, 700)
  assertRange('贴纸版高', sheetH, 80, 1000)
  assertRange('单枚宽', W, 12, 250)
  assertRange('单枚高', H, 12, 250)
  assertRange('边距', margin, 4, 40)
  assertRange('间距', gap, 2, 30)
  assertRange('圆角', radius, 0, 30)
  assertRange('出血', bleed, 0, 6)
  assertRange('安全区', safe, 1.5, 12)
  const cols = Math.floor((sheetW - 2 * margin + gap) / (W + gap))
  const rows = Math.floor((sheetH - 2 * margin + gap) / (H + gap))
  if (cols < 1 || rows < 1) throw new Error('贴纸尺寸与边距超过版面，无法排版')
  const usedW = cols * W + (cols - 1) * gap
  const usedH = rows * H + (rows - 1) * gap
  const startX = bleed + (sheetW - usedW) / 2
  const startY = bleed + (sheetH - usedH) / 2
  const paths: DielinePath[] = []
  const safeRects: DielineSheet['roundedRects'] = []
  const labels: DielineSheet['labels'] = []
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const x = round2(startX + col * (W + gap))
      const y = round2(startY + row * (H + gap))
      if (shape === 'circle') {
        paths.push({
          layer: 'CUT',
          commands: [
            { type: 'move', point: pt2(x + W / 2, y) },
            { type: 'arc', center: pt2(x + W / 2, y + H / 2), radius: round2(Math.min(W, H) / 2), startAngleDeg: -90, endAngleDeg: 90, sweep: 'clockwise' },
            { type: 'arc', center: pt2(x + W / 2, y + H / 2), radius: round2(Math.min(W, H) / 2), startAngleDeg: 90, endAngleDeg: 270, sweep: 'clockwise' },
            { type: 'close' },
          ],
        })
      } else if (shape === 'hex') {
        const points: Point2D[] = [
          pt2(x + W * 0.25, y), pt2(x + W * 0.75, y), pt2(x + W, y + H / 2),
          pt2(x + W * 0.75, y + H), pt2(x + W * 0.25, y + H), pt2(x, y + H / 2),
        ]
        paths.push({
          layer: 'CUT',
          commands: [
            { type: 'move', point: points[0] },
            ...points.slice(1).map((point) => ({ type: 'line' as const, point })),
            { type: 'close' },
          ],
        })
      } else {
        paths.push(roundedRectPath(x, y, W, H, shape === 'rounded' ? radius : 0, 'CUT'))
      }
      safeRects.push({
        x: x + safe, y: y + safe, width: Math.max(1, W - 2 * safe), height: Math.max(1, H - 2 * safe),
        radius: shape === 'circle' ? Math.max(0, Math.min(W, H) / 2 - safe) : Math.max(0, radius - safe),
        layer: 'SAFE',
      })
      labels.push({ x: x + W / 2, y: y + H / 2, text: `${row * cols + col + 1}` })
    }
  }
  const item = sheet({
    partCode: 'STICKER_SHEET', partName: '贴纸排版',
    widthMm: round2(sheetW + 2 * bleed), heightMm: round2(sheetH + 2 * bleed),
    bleedPolygons: bleed > 0 ? [rectPolygon(0, 0, sheetW + 2 * bleed, sheetH + 2 * bleed)] : [],
    cutPolygons: [rectPolygon(bleed, bleed, sheetW, sheetH)],
    paths, roundedRects: safeRects, labels,
    dimensions: dims(sheetW, sheetH, bleed, bleed),
  })
  return doc({
    id: 'sticker_sheet', zh: '贴纸排版', en: 'Sticker Sheet', fileBase: `sticker-sheet-${sheetW}x${sheetH}-${shape}`,
    finished: `${sheetW}×${sheetH} mm，${cols}×${rows}=${cols * rows} 枚`, sheets: [item],
    warnings: ['半切刀线、排废边与底纸强度待印厂工艺确认。'],
    meta: [
      { label: '版面尺寸', value: `${sheetW}×${sheetH} mm` },
      { label: '单枚/形状', value: `${W}×${H} mm / ${shape}` },
      { label: '排版', value: `${cols} 列 × ${rows} 行 = ${cols * rows} 枚` },
    ],
    shape: 'sticker_sheet', widthMm: sheetW, heightMm: sheetH, columns: cols, rows,
  })
}

export function buildEnvelopeDieline(input: {
  widthMm: number
  heightMm: number
  flapHeightMm?: number
  sideFlapMm?: number
  bottomFlapMm?: number
  windowWidthMm?: number
  windowHeightMm?: number
  bleedMm?: number
  safeMm?: number
}): DielineDocument {
  const W = input.widthMm
  const H = input.heightMm
  const flapH = input.flapHeightMm ?? 45
  const side = input.sideFlapMm ?? 18
  const bottom = input.bottomFlapMm ?? 35
  const windowW = input.windowWidthMm ?? 0
  const windowH = input.windowHeightMm ?? 0
  const bleed = input.bleedMm ?? 3
  const safe = input.safeMm ?? 5
  assertRange('信封宽', W, 90, 450)
  assertRange('信封高', H, 60, 350)
  assertRange('封舌高', flapH, 25, 100)
  assertRange('侧舌宽', side, 10, 45)
  assertRange('底舌高', bottom, 20, 90)
  assertRange('窗宽', windowW, 0, W - 30)
  assertRange('窗高', windowH, 0, H - 30)
  assertRange('出血', bleed, 0, 10)
  assertRange('安全区', safe, 3, 20)
  const flatW = round2(W + 2 * side)
  const flatH = round2(flapH + H + bottom)
  const x0 = bleed + side
  const y0 = bleed + flapH
  const outline: Point2D[] = [
    pt2(x0 + 12, bleed), pt2(x0 + W - 12, bleed), pt2(x0 + W, y0),
    pt2(bleed + flatW, y0 + 10), pt2(bleed + flatW, y0 + H - 10), pt2(x0 + W, y0 + H),
    pt2(x0 + W - 10, bleed + flatH), pt2(x0 + 10, bleed + flatH), pt2(x0, y0 + H),
    pt2(bleed, y0 + H - 10), pt2(bleed, y0 + 10), pt2(x0, y0),
  ]
  const item = sheet({
    partCode: 'ENVELOPE', partName: '信封展开',
    widthMm: round2(flatW + 2 * bleed), heightMm: round2(flatH + 2 * bleed),
    bleedPolygons: bleed > 0 ? [rectPolygon(0, 0, flatW + 2 * bleed, flatH + 2 * bleed)] : [],
    cutPolygons: [outline],
    roundedRects: [
      { x: x0 + safe, y: y0 + safe, width: W - 2 * safe, height: H - 2 * safe, radius: 0, layer: 'SAFE' },
      ...(windowW > 0 && windowH > 0 ? [{
        x: round2(x0 + (W - windowW) / 2), y: round2(y0 + (H - windowH) / 2),
        width: windowW, height: windowH, radius: 3, layer: 'CUT' as const,
      }] : []),
    ],
    creases: [
      seg2(x0, y0, x0 + W, y0),
      seg2(x0, y0, x0, y0 + H),
      seg2(x0 + W, y0, x0 + W, y0 + H),
      seg2(x0, y0 + H, x0 + W, y0 + H),
    ],
    glueAreas: [
      { x: bleed, y: y0 + 10, width: side, height: H - 20 },
      { x: x0 + W, y: y0 + 10, width: side, height: H - 20 },
      { x: x0 + 10, y: y0 + H, width: W - 20, height: bottom },
      { x: x0 + 12, y: bleed, width: W - 24, height: Math.min(15, flapH - 8) },
    ],
    dimensions: dims(flatW, flatH, bleed, bleed),
    labels: [
      { x: x0 + W / 2, y: bleed + flapH / 2, text: `FLAP ${flapH}` },
      { x: bleed + side / 2, y: y0 + H / 2, text: 'GLUE' },
      { x: x0 + W / 2, y: y0 + H / 2, text: windowW > 0 ? `WINDOW ${windowW}x${windowH}` : `ENVELOPE ${W}x${H}` },
      { x: x0 + W + side / 2, y: y0 + H / 2, text: 'GLUE' },
      { x: x0 + W / 2, y: y0 + H + bottom / 2, text: `BOTTOM ${bottom}` },
    ],
  })
  return doc({
    id: 'envelope', zh: '信封', en: 'Envelope', fileBase: `envelope-${W}x${H}`,
    finished: `${W}×${H} mm${windowW > 0 ? `，开窗 ${windowW}×${windowH} mm` : ''}`, sheets: [item],
    warnings: ['封舌胶型、开窗贴膜与糊盒搭接量待印厂工艺确认。'],
    meta: [
      { label: '成品尺寸', value: `${W}×${H} mm` },
      { label: '封舌/侧舌/底舌', value: `${flapH} / ${side} / ${bottom} mm` },
      { label: '展开尺寸', value: `${flatW}×${flatH} mm` },
    ],
    shape: 'envelope', widthMm: W, heightMm: H,
  })
}

export function buildBusinessCardDieline(input: {
  widthMm: number
  heightMm: number
  radiusMm?: number
  bleedMm?: number
  safeMm?: number
}): DielineDocument {
  const W = input.widthMm
  const H = input.heightMm
  const radius = input.radiusMm ?? 2
  const bleed = input.bleedMm ?? 3
  const safe = input.safeMm ?? 4
  assertRange('名片宽', W, 50, 120)
  assertRange('名片高', H, 30, 100)
  assertRange('圆角', radius, 0, 12)
  assertRange('出血', bleed, 0, 6)
  assertRange('安全区', safe, 2, 10)
  const sheets = [
    flatSheet({ code: 'CARD_FRONT', name: '名片正面', widthMm: W, heightMm: H, radiusMm: radius, bleedMm: bleed, safeMm: safe, label: `FRONT ${W}x${H}` }),
    flatSheet({ code: 'CARD_BACK', name: '名片背面', widthMm: W, heightMm: H, radiusMm: radius, bleedMm: bleed, safeMm: safe, label: `BACK ${W}x${H}` }),
  ]
  return doc({
    id: 'business_card', zh: '名片', en: 'Business Card', fileBase: `business-card-${W}x${H}`,
    finished: `${W}×${H} mm，圆角 R${radius}`, sheets,
    warnings: ['正反面套准与圆角模切公差待印厂工艺确认。'],
    meta: [
      { label: '成品尺寸', value: `${W}×${H} mm` },
      { label: '圆角', value: `R${radius} mm` },
      { label: '出血/安全区', value: `${bleed} mm / ${safe} mm` },
    ],
    shape: 'business_card', widthMm: W, heightMm: H,
  })
}

export function buildFlyerDieline(input: {
  widthMm: number
  heightMm: number
  columns?: number
  bleedMm?: number
  safeMm?: number
  paperThicknessMm?: number
}): DielineDocument {
  const W = input.widthMm
  const H = input.heightMm
  const cols = Math.floor(input.columns ?? 2)
  const bleed = input.bleedMm ?? 3
  const safe = input.safeMm ?? 6
  const paperT = input.paperThicknessMm ?? 0.15
  assertRange('宣传单宽', W, 80, 600)
  assertRange('宣传单高', H, 100, 900)
  assertRange('版面列数', cols, 1, 6)
  assertRange('出血', bleed, 0, 10)
  assertRange('安全区', safe, 3, 25)
  assertRange('纸厚', paperT, 0.08, 0.5)
  const guides = Array.from({ length: cols - 1 }, (_, index) =>
    seg2(bleed + (W * (index + 1)) / cols, bleed, bleed + (W * (index + 1)) / cols, bleed + H),
  )
  const sheets = [
    flatSheet({ code: 'FLYER_FRONT', name: '宣传单正面', widthMm: W, heightMm: H, bleedMm: bleed, safeMm: safe, label: `FLYER FRONT ${W}x${H}`, guides }),
    flatSheet({ code: 'FLYER_BACK', name: '宣传单背面', widthMm: W, heightMm: H, bleedMm: bleed, safeMm: safe, label: `FLYER BACK ${W}x${H}`, guides }),
  ]
  return doc({
    id: 'flyer', zh: '宣传单', en: 'Flyer', fileBase: `flyer-${W}x${H}`,
    finished: `${W}×${H} mm，正反面`, sheets,
    warnings: ['正反面套准、咬口与裁切公差待印厂工艺确认。'],
    meta: [
      { label: '成品尺寸', value: `${W}×${H} mm` },
      { label: '版面列数', value: `${cols} 列` },
      { label: '纸厚', value: `${paperT} mm` },
    ],
    shape: 'flyer', widthMm: W, heightMm: H, columns: cols,
  })
}

export function buildPostcardDieline(input: {
  widthMm: number
  heightMm: number
  radiusMm?: number
  bleedMm?: number
  safeMm?: number
}): DielineDocument {
  const W = input.widthMm
  const H = input.heightMm
  const radius = input.radiusMm ?? 3
  const bleed = input.bleedMm ?? 3
  const safe = input.safeMm ?? 5
  assertRange('明信片宽', W, 90, 250)
  assertRange('明信片高', H, 60, 200)
  assertRange('圆角', radius, 0, 15)
  assertRange('出血', bleed, 0, 8)
  assertRange('安全区', safe, 3, 15)
  const backGuides = [
    seg2(bleed + W / 2, bleed + safe, bleed + W / 2, bleed + H - safe),
    seg2(bleed + W / 2 + safe, bleed + H * 0.42, bleed + W - safe, bleed + H * 0.42),
    seg2(bleed + W / 2 + safe, bleed + H * 0.58, bleed + W - safe, bleed + H * 0.58),
    seg2(bleed + W / 2 + safe, bleed + H * 0.74, bleed + W - safe, bleed + H * 0.74),
  ]
  const sheets = [
    flatSheet({ code: 'POSTCARD_FRONT', name: '明信片正面', widthMm: W, heightMm: H, radiusMm: radius, bleedMm: bleed, safeMm: safe, label: `POSTCARD FRONT ${W}x${H}` }),
    flatSheet({
      code: 'POSTCARD_BACK', name: '明信片背面', widthMm: W, heightMm: H, radiusMm: radius,
      bleedMm: bleed, safeMm: safe, label: 'MESSAGE', guides: backGuides,
      extraLabels: [
        { x: bleed + W * 0.75, y: bleed + H * 0.22, text: 'STAMP / ADDRESS' },
        { x: bleed + W * 0.75, y: bleed + H * 0.88, text: 'ADDRESS' },
      ],
    }),
  ]
  return doc({
    id: 'postcard', zh: '明信片', en: 'Postcard', fileBase: `postcard-${W}x${H}`,
    finished: `${W}×${H} mm，圆角 R${radius}`, sheets,
    warnings: ['邮政版式、条码区与圆角模切公差待印厂工艺确认。'],
    meta: [
      { label: '成品尺寸', value: `${W}×${H} mm` },
      { label: '圆角', value: `R${radius} mm` },
      { label: '出血/安全区', value: `${bleed} mm / ${safe} mm` },
    ],
    shape: 'postcard', widthMm: W, heightMm: H,
  })
}

export function buildWrappingPaperDieline(input: {
  widthMm: number
  heightMm: number
  repeatWidthMm?: number
  repeatHeightMm?: number
  bleedMm?: number
  safeMm?: number
  paperThicknessMm?: number
}): DielineDocument {
  const W = input.widthMm
  const H = input.heightMm
  const repeatW = input.repeatWidthMm ?? 100
  const repeatH = input.repeatHeightMm ?? 100
  const bleed = input.bleedMm ?? 3
  const safe = input.safeMm ?? 6
  const paperT = input.paperThicknessMm ?? 0.1
  assertRange('包装纸宽', W, 200, 1200)
  assertRange('包装纸高', H, 200, 1500)
  assertRange('图案循环宽', repeatW, 25, W)
  assertRange('图案循环高', repeatH, 25, H)
  assertRange('出血', bleed, 0, 10)
  assertRange('安全区', safe, 3, 30)
  assertRange('纸厚', paperT, 0.05, 0.3)
  const cols = Math.floor(W / repeatW)
  const rows = Math.floor(H / repeatH)
  const guides: Segment2D[] = []
  for (let col = 1; col < cols; col++) guides.push(seg2(bleed + col * repeatW, bleed, bleed + col * repeatW, bleed + H))
  for (let row = 1; row < rows; row++) guides.push(seg2(bleed, bleed + row * repeatH, bleed + W, bleed + row * repeatH))
  const labels: DielineSheet['labels'] = []
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      labels.push({
        x: bleed + col * repeatW + repeatW / 2,
        y: bleed + row * repeatH + repeatH / 2,
        text: `REPEAT ${col + 1}-${row + 1}`,
      })
    }
  }
  const item = flatSheet({
    code: 'WRAPPING_PAPER', name: '包装纸', widthMm: W, heightMm: H,
    bleedMm: bleed, safeMm: safe, label: '', guides, extraLabels: labels,
  })
  item.labels = labels
  return doc({
    id: 'wrapping_paper', zh: '包装纸', en: 'Wrapping Paper', fileBase: `wrapping-paper-${W}x${H}`,
    finished: `${W}×${H} mm，循环 ${repeatW}×${repeatH} mm`, sheets: [item],
    warnings: ['图案接版、裁切方向与卷筒/单张供纸方式待印厂工艺确认。'],
    meta: [
      { label: '成品尺寸', value: `${W}×${H} mm` },
      { label: '图案循环', value: `${repeatW}×${repeatH} mm，完整 ${cols}×${rows} 个` },
      { label: '纸厚', value: `${paperT} mm` },
    ],
    shape: 'wrapping_paper', widthMm: W, heightMm: H, columns: cols, rows,
  })
}
