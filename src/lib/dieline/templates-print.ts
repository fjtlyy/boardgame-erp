import {
  assertRange,
  pt2,
  rectPolygon,
  round2,
  seg2,
  type DielineDocument,
  type DielinePath,
  type DielineSheet,
  type Segment2D,
} from './types'

export type LeafletFoldType = 'bi_fold' | 'tri_roll' | 'tri_z' | 'gate_fold' | 'cross_fold' | 'saddle_booklet'

export type LeafletInput = {
  panelWidthMm: number
  panelHeightMm: number
  foldType?: LeafletFoldType
  pages?: number
  paperThicknessMm?: number
  bleedMm?: number
  safeMm?: number
}

export function buildLeafletDieline(input: LeafletInput): DielineDocument {
  const pw = input.panelWidthMm
  const ph = input.panelHeightMm
  const foldType = input.foldType ?? 'tri_roll'
  const pages = input.pages ?? 12
  const paperT = input.paperThicknessMm ?? 0.12
  const bleed = input.bleedMm ?? 3
  const safe = input.safeMm ?? 4

  assertRange('单页宽', pw, 60, 300)
  assertRange('单页高', ph, 80, 420)
  assertRange('纸张厚度', paperT, 0.08, 0.35)
  assertRange('出血', bleed, 0, 6)
  assertRange('安全边距', safe, 2, 10)

  if (foldType === 'saddle_booklet') {
    if (!Number.isInteger(pages) || pages < 4 || pages > 64 || pages % 4 !== 0) {
      throw new Error('骑马钉书册页数须为 4–64 之间的 4 的倍数')
    }
  }

  let flatW = pw * 2
  let panels: number[] = [pw, pw]
  let label = '对折'
  const warnings: string[] = []

  if (foldType === 'tri_roll') {
    const innerShort = round2(pw - 2)
    panels = [pw, pw, innerShort]
    flatW = round2(pw + pw + innerShort)
    label = '荷包三折'
    warnings.push(`荷包三折内页已自动减短 2 mm（${innerShort} mm），防止折叠顶纸。`)
  } else if (foldType === 'tri_z') {
    panels = [pw, pw, pw]
    flatW = round2(pw * 3)
    label = '风琴三折'
  } else if (foldType === 'gate_fold') {
    const wing = round2(pw / 2 - 1)
    panels = [wing, pw, wing]
    flatW = round2(pw + 2 * wing)
    label = '对开门折'
  } else if (foldType === 'cross_fold') {
    panels = [pw, pw]
    flatW = round2(pw * 2)
    label = '十字折'
    warnings.push('十字折展开为 2×2 面板，折向与面板页序须在打样时确认。')
  } else if (foldType === 'saddle_booklet') {
    panels = [pw, pw]
    flatW = round2(pw * 2)
    label = `骑马钉书册 ${pages}P`
    const creepMm = round2((pages / 4 - 1) * paperT)
    warnings.push(
      `骑马钉 ${pages}P（纸厚 ${paperT} mm）理论爬移量约 ${creepMm} mm，印前拼版补偿须待印厂实测确认。`,
    )
  }

  const sheetHeight = foldType === 'cross_fold' ? round2(ph * 2) : ph
  const creases: Segment2D[] = []
  let accX = 0
  for (let i = 0; i < panels.length - 1; i++) {
    accX = round2(accX + panels[i])
    creases.push(seg2(accX, 0, accX, sheetHeight))
  }
  if (foldType === 'cross_fold') creases.push(seg2(0, ph, flatW, ph))

  const makeSheet = (
    partCode: string,
    partName: string,
    sheetCreases: Segment2D[],
    labels: DielineSheet['labels'],
  ): DielineSheet => ({
    partCode,
    partName,
    widthMm: flatW,
    heightMm: sheetHeight,
    bleedPolygons:
      bleed > 0 ? [rectPolygon(-bleed, -bleed, flatW + 2 * bleed, sheetHeight + 2 * bleed)] : [],
    cutPolygons: [rectPolygon(0, 0, flatW, sheetHeight)],
    roundedRects: panels.flatMap((panelW, idx) => {
      const startX = panels.slice(0, idx).reduce((sum, value) => sum + value, 0)
      const rows = foldType === 'cross_fold' ? [0, ph] : [0]
      return rows.map((startY) => ({
        x: round2(startX + safe),
        y: round2(startY + safe),
        width: round2(panelW - 2 * safe),
        height: round2(ph - 2 * safe),
        radius: 0,
        layer: 'SAFE' as const,
      }))
    }),
    circles: [],
    creases: sheetCreases,
    perforations: [],
    glueAreas: [],
    nicks: [],
    dimensions: [
      { from: pt2(0, -10), to: pt2(flatW, -10), label: `${flatW} flat W`, orientation: 'horizontal' },
      {
        from: pt2(flatW + 10, 0),
        to: pt2(flatW + 10, sheetHeight),
        label: `${sheetHeight} H`,
        orientation: 'vertical',
      },
    ],
    labels,
    paths: [],
    guides: [],
  })

  let sheets: DielineSheet[]
  if (foldType === 'saddle_booklet') {
    const sheetCount = pages / 4
    sheets = Array.from({ length: sheetCount }, (_, sheetIndex) => {
      const leftPage = pages - sheetIndex * 2
      const rightPage = sheetIndex * 2 + 1
      const creep = round2(sheetIndex * paperT)
      const foldX = round2(pw - creep)
      return makeSheet(
        `SPREAD_${String(sheetIndex + 1).padStart(2, '0')}`,
        `骑马钉第 ${sheetIndex + 1} 张（P${leftPage}/P${rightPage}，爬移 ${creep}mm）`,
        [seg2(foldX, 0, foldX, ph)],
        [
          { x: pw / 2, y: ph / 2, text: `P${leftPage}` },
          { x: pw + pw / 2, y: ph / 2, text: `P${rightPage}` },
          { x: foldX, y: 8, text: `CREEP ${creep}` },
        ],
      )
    })
  } else if (foldType === 'cross_fold') {
    sheets = [
      makeSheet('CROSS_FOLD', `说明书（${label}）`, creases, [
        { x: pw / 2, y: ph / 2, text: 'P1' },
        { x: pw + pw / 2, y: ph / 2, text: 'P2' },
        { x: pw / 2, y: ph + ph / 2, text: 'P3' },
        { x: pw + pw / 2, y: ph + ph / 2, text: 'P4' },
      ]),
    ]
  } else {
    sheets = [
      makeSheet(
        'LEAFLET',
        `说明书（${label}）`,
        creases,
        panels.map((w, idx) => {
          const start = panels.slice(0, idx).reduce((sum, value) => sum + value, 0)
          return { x: round2(start + w / 2), y: ph / 2, text: `P${idx + 1} (${w}mm)` }
        }),
      ),
    ]
  }

  return {
    templateId: 'leaflet',
    titleZh: '说明书 / 书册',
    titleEn: 'Leaflet & Booklet',
    fileBase: `leaflet-${foldType}-${pw}x${ph}`,
    finishedSizeLabel: `成品 ${pw}×${ph} mm（${label}）`,
    flatSizeLabel: `展开 ${flatW}×${sheetHeight} mm（含出血 ${round2(flatW + 2 * bleed)}×${round2(sheetHeight + 2 * bleed)}）`,
    netAreaM2: round2((flatW * sheetHeight * sheets.length) / 1_000_000),
    sheets,
    warnings,
    meta: [
      { label: '单页成品尺寸', value: `${pw} × ${ph} mm` },
      { label: '折法 / 页数', value: label },
      { label: '展开净尺寸', value: `${flatW} × ${sheetHeight} mm` },
      { label: '部件页数', value: `${sheets.length} 页` },
      { label: '安全边距 / 出血', value: `${safe} mm / ${bleed} mm` },
    ],
    preview3d: {
      kind: 'leaflet',
      panelWidthMm: pw,
      panelHeightMm: ph,
      foldType,
      pages,
      paperThicknessMm: paperT,
    },
  }
}

export type BellyBandInput = {
  boxLengthMm: number
  boxWidthMm: number
  boxHeightMm: number
  bandWidthMm?: number
  paperThicknessMm?: number
  overlapMm?: number
  bleedMm?: number
}

export function buildBellyBandDieline(input: BellyBandInput): DielineDocument {
  const L = input.boxLengthMm
  const W = input.boxWidthMm
  const H = input.boxHeightMm
  const bandW = input.bandWidthMm ?? 50
  const paperT = input.paperThicknessMm ?? 0.3
  const overlap = input.overlapMm ?? 20
  const bleed = input.bleedMm ?? 3

  assertRange('被套盒长 L', L, 40, 400)
  assertRange('被套盒宽 W', W, 40, 400)
  assertRange('被套盒高 H', H, 15, 200)
  assertRange('腰封宽度', bandW, 20, 180)
  assertRange('纸张厚度', paperT, 0.15, 1)
  assertRange('粘口搭接', overlap, 10, 35)
  assertRange('出血', bleed, 0, 6)
  if (bandW > L) throw new Error('腰封带宽不能大于被套盒长 L')

  const comp = round2(paperT * 2)
  const wSpan = round2(W + comp)
  const hSpan = round2(H + comp)
  const flatW = round2(2 * wSpan + 2 * hSpan + overlap)
  const x1 = wSpan
  const x2 = round2(x1 + hSpan)
  const x3 = round2(x2 + wSpan)
  const x4 = round2(x3 + hSpan)

  const sheet: DielineSheet = {
    partCode: 'BELLY_BAND',
    partName: '环绕腰封',
    widthMm: flatW,
    heightMm: bandW,
    bleedPolygons: bleed > 0 ? [rectPolygon(-bleed, -bleed, flatW + 2 * bleed, bandW + 2 * bleed)] : [],
    cutPolygons: [rectPolygon(0, 0, flatW, bandW)],
    roundedRects: [],
    circles: [],
    creases: [
      seg2(x1, 0, x1, bandW),
      seg2(x2, 0, x2, bandW),
      seg2(x3, 0, x3, bandW),
      seg2(x4, 0, x4, bandW),
    ],
    perforations: [],
    glueAreas: [{ x: x4, y: 0, width: overlap, height: bandW }],
    nicks: [],
    dimensions: [
      { from: pt2(0, -10), to: pt2(flatW, -10), label: `${flatW} flat W`, orientation: 'horizontal' },
      { from: pt2(flatW + 10, 0), to: pt2(flatW + 10, bandW), label: `${bandW} band`, orientation: 'vertical' },
    ],
    labels: [
      { x: x1 / 2, y: bandW / 2, text: `TOP ${wSpan}` },
      { x: (x1 + x2) / 2, y: bandW / 2, text: `SIDE ${hSpan}` },
      { x: (x2 + x3) / 2, y: bandW / 2, text: `BASE ${wSpan}` },
      { x: (x3 + x4) / 2, y: bandW / 2, text: `SIDE ${hSpan}` },
      { x: x4 + overlap / 2, y: bandW / 2, text: `GLUE ${overlap}` },
    ],
  }

  return {
    templateId: 'belly_band',
    titleZh: '腰封',
    titleEn: 'Belly Band',
    fileBase: `belly-band-${W}x${H}-band${bandW}`,
    finishedSizeLabel: `套环周长 ${round2(2 * wSpan + 2 * hSpan)} mm × 宽 ${bandW} mm`,
    flatSizeLabel: `展开 ${flatW}×${bandW} mm（含搭接 ${overlap} mm）`,
    netAreaM2: round2((flatW * bandW) / 1_000_000),
    sheets: [sheet],
    warnings: [
      `已按纸厚 ${paperT} mm 预留 ${comp} mm 折弯松紧余量，建议打样实测避免过紧起皱或滑脱。`,
    ],
    meta: [
      { label: '适配盒型截面', value: `${W} × ${H} mm（盒长 ${L} mm）` },
      { label: '腰封带宽 / 搭接', value: `${bandW} mm / ${overlap} mm` },
      { label: '展开总长 × 宽', value: `${flatW} × ${bandW} mm` },
    ],
    preview3d: {
      kind: 'belly_band',
      boxLengthMm: L,
      boxWidthMm: W,
      boxHeightMm: H,
      bandWidthMm: bandW,
    },
  }
}

export type HangTagInput = {
  widthMm: number
  heightMm: number
  radiusMm?: number
  holeDiameterMm?: number
  holeOffsetTopMm?: number
  folded?: boolean
  bleedMm?: number
  safeMm?: number
}

export function buildHangTagDieline(input: HangTagInput): DielineDocument {
  const W = input.widthMm
  const H = input.heightMm
  const r = input.radiusMm ?? 3
  const holeD = input.holeDiameterMm ?? 4
  const holeTop = input.holeOffsetTopMm ?? 10
  const folded = input.folded ?? false
  const bleed = input.bleedMm ?? 3
  const safe = input.safeMm ?? 3

  assertRange('吊牌宽 W', W, 25, 200)
  assertRange('吊牌高 H', H, 40, 260)
  assertRange('圆角', r, 0, 15)
  assertRange('挂孔直径', holeD, 2, 12)
  assertRange('孔距顶边', holeTop, holeD / 2 + 4, H / 2)
  assertRange('出血', bleed, 0, 6)
  assertRange('安全边距', safe, 2, 8)

  const flatW = folded ? round2(W * 2) : W
  const circles = folded
    ? [
        { cx: round2(W / 2), cy: holeTop, r: round2(holeD / 2), layer: 'HOLE' as const },
        { cx: round2(W + W / 2), cy: holeTop, r: round2(holeD / 2), layer: 'HOLE' as const },
      ]
    : [{ cx: round2(W / 2), cy: holeTop, r: round2(holeD / 2), layer: 'HOLE' as const }]

  const tagPath = (offset: number, radius: number, layer: 'CUT' | 'BLEED'): DielinePath => {
    const x0 = -offset
    const x1 = flatW + offset
    const y0 = -offset
    const y1 = H + offset
    const rr = Math.max(0, Math.min(radius, W / 2 + offset, H / 2 + offset))
    if (!folded) {
      return {
        layer,
        commands: [
          { type: 'move', point: pt2(x0 + rr, y0) },
          { type: 'line', point: pt2(x1 - rr, y0) },
          { type: 'arc', center: pt2(x1 - rr, y0 + rr), radius: round2(rr), startAngleDeg: -90, endAngleDeg: 0, sweep: 'clockwise' },
          { type: 'line', point: pt2(x1, y1 - rr) },
          { type: 'arc', center: pt2(x1 - rr, y1 - rr), radius: round2(rr), startAngleDeg: 0, endAngleDeg: 90, sweep: 'clockwise' },
          { type: 'line', point: pt2(x0 + rr, y1) },
          { type: 'arc', center: pt2(x0 + rr, y1 - rr), radius: round2(rr), startAngleDeg: 90, endAngleDeg: 180, sweep: 'clockwise' },
          { type: 'line', point: pt2(x0, y0 + rr) },
          { type: 'arc', center: pt2(x0 + rr, y0 + rr), radius: round2(rr), startAngleDeg: 180, endAngleDeg: 270, sweep: 'clockwise' },
          { type: 'close' },
        ],
      }
    }
    // Folded tag: only the two outer vertical edges are rounded; the fold edge stays square.
    return {
      layer,
      commands: [
        { type: 'move', point: pt2(x0 + rr, y0) },
        { type: 'line', point: pt2(x1 - rr, y0) },
        { type: 'arc', center: pt2(x1 - rr, y0 + rr), radius: round2(rr), startAngleDeg: -90, endAngleDeg: 0, sweep: 'clockwise' },
        { type: 'line', point: pt2(x1, y1 - rr) },
        { type: 'arc', center: pt2(x1 - rr, y1 - rr), radius: round2(rr), startAngleDeg: 0, endAngleDeg: 90, sweep: 'clockwise' },
        { type: 'line', point: pt2(x0 + rr, y1) },
        { type: 'arc', center: pt2(x0 + rr, y1 - rr), radius: round2(rr), startAngleDeg: 90, endAngleDeg: 180, sweep: 'clockwise' },
        { type: 'line', point: pt2(x0, y0 + rr) },
        { type: 'arc', center: pt2(x0 + rr, y0 + rr), radius: round2(rr), startAngleDeg: 180, endAngleDeg: 270, sweep: 'clockwise' },
        { type: 'close' },
      ],
    }
  }

  const sheet: DielineSheet = {
    partCode: 'HANG_TAG',
    partName: folded ? '对折吊牌' : '单片吊牌',
    widthMm: flatW,
    heightMm: H,
    bleedPolygons: [],
    cutPolygons: [],
    roundedRects: (folded ? [0, W] : [0]).map((panelX) => ({
      x: round2(panelX + safe),
      y: safe,
      width: round2(W - 2 * safe),
      height: round2(H - 2 * safe),
      radius: Math.max(0, round2(r - safe)),
      layer: 'SAFE' as const,
    })),
    circles,
    creases: folded ? [seg2(W, 0, W, H)] : [],
    perforations: [],
    glueAreas: [],
    nicks: [],
    dimensions: [
      { from: pt2(0, -10), to: pt2(flatW, -10), label: `${flatW} W`, orientation: 'horizontal' },
      { from: pt2(flatW + 10, 0), to: pt2(flatW + 10, H), label: `${H} H`, orientation: 'vertical' },
    ],
    labels: [{ x: flatW / 2, y: H / 2, text: `TAG ${W}x${H} DIA ${holeD}` }],
    paths: [
      ...(bleed > 0 ? [tagPath(bleed, r + bleed, 'BLEED')] : []),
      tagPath(0, r, 'CUT'),
    ],
    guides: [],
  }

  return {
    templateId: 'hang_tag',
    titleZh: '吊牌',
    titleEn: 'Hang Tag',
    fileBase: `hang-tag-${W}x${H}${folded ? '-folded' : ''}`,
    finishedSizeLabel: `${W} × ${H} mm（Ø${holeD} mm 孔${folded ? '，对折' : ''}）`,
    flatSizeLabel: `含出血 ${round2(flatW + 2 * bleed)} × ${round2(H + 2 * bleed)} mm`,
    netAreaM2: round2((flatW * H) / 1_000_000),
    sheets: [sheet],
    warnings: holeTop - holeD / 2 < 6 ? ['孔边距离顶边不足 6 mm，挂绳拉扯易撕裂，建议增大孔距顶边。'] : [],
    meta: [
      { label: '成品尺寸', value: `${W} × ${H} mm${folded ? '（展开宽 ' + flatW + ' mm）' : ''}` },
      { label: '圆角 / 挂孔', value: `R${r} mm / Ø${holeD} mm（距顶 ${holeTop} mm）` },
      { label: '出血 / 安全区', value: `${bleed} mm / ${safe} mm` },
    ],
    preview3d: {
      kind: 'hang_tag',
      widthMm: W,
      heightMm: H,
      holeDiameterMm: holeD,
      holeOffsetTopMm: holeTop,
      folded,
    },
  }
}
