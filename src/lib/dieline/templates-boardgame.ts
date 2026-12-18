import {
  assertRange,
  polygonAreaM2,
  pt2,
  rectPolygon,
  round2,
  seg2,
  type DielineCircle,
  type DielineDocument,
  type DielinePath,
  type DielineSheet,
  type Point2D,
  type Segment2D,
} from './types'

export type BoardFoldType = 'flat' | 'bi_fold' | 'quad_fold' | 'six_fold'

export type BoardDielineInput = {
  widthMm: number
  heightMm: number
  foldType?: BoardFoldType
  boardThicknessMm?: number
  wrapMm?: number
  bleedMm?: number
  coreGapMm?: number
}

export function buildBoardDieline(input: BoardDielineInput): DielineDocument {
  const W = input.widthMm
  const H = input.heightMm
  const foldType = input.foldType ?? 'quad_fold'
  const t = input.boardThicknessMm ?? 2
  const wrap = input.wrapMm ?? 15
  const bleed = input.bleedMm ?? 3
  const coreGap = input.coreGapMm ?? 3

  assertRange('展开宽 W', W, 120, 1000)
  assertRange('展开高 H', H, 120, 1000)
  assertRange('灰板厚度', t, 1.5, 3)
  assertRange('包边', wrap, 12, 25)
  assertRange('出血', bleed, 0, 10)
  assertRange('灰板中缝间隙', coreGap, 0, 8)

  const totalMargin = round2(wrap + bleed)
  const flatW = round2(W + 2 * totalMargin)
  const flatH = round2(H + 2 * totalMargin)

  const creases: Segment2D[] = [
    seg2(totalMargin, totalMargin, totalMargin + W, totalMargin),
    seg2(totalMargin, totalMargin + H, totalMargin + W, totalMargin + H),
    seg2(totalMargin, totalMargin, totalMargin, totalMargin + H),
    seg2(totalMargin + W, totalMargin, totalMargin + W, totalMargin + H),
  ]

  let foldedW = W
  let foldedH = H
  let foldLabel = '平板无折'
  if (foldType === 'bi_fold') {
    foldedW = round2(W / 2)
    foldLabel = '对折'
    creases.push(seg2(totalMargin + W / 2, totalMargin, totalMargin + W / 2, totalMargin + H))
  } else if (foldType === 'quad_fold') {
    foldedW = round2(W / 2)
    foldedH = round2(H / 2)
    foldLabel = '四折'
    creases.push(
      seg2(totalMargin + W / 2, totalMargin, totalMargin + W / 2, totalMargin + H),
      seg2(totalMargin, totalMargin + H / 2, totalMargin + W, totalMargin + H / 2),
    )
  } else if (foldType === 'six_fold') {
    foldedW = round2(W / 3)
    foldedH = round2(H / 2)
    foldLabel = '六折'
    creases.push(
      seg2(totalMargin + W / 3, totalMargin, totalMargin + W / 3, totalMargin + H),
      seg2(totalMargin + (W * 2) / 3, totalMargin, totalMargin + (W * 2) / 3, totalMargin + H),
      seg2(totalMargin, totalMargin + H / 2, totalMargin + W, totalMargin + H / 2),
    )
  }

  const sheet: DielineSheet = {
    partCode: 'GAME_BOARD',
    partName: `棋板面纸（${foldLabel}）`,
    widthMm: flatW,
    heightMm: flatH,
    bleedPolygons: bleed > 0 ? [rectPolygon(0, 0, flatW, flatH)] : [],
    cutPolygons: [rectPolygon(bleed, bleed, W + 2 * wrap, H + 2 * wrap)],
    roundedRects: [],
    circles: [],
    creases,
    perforations: [],
    glueAreas: [],
    nicks: [],
    dimensions: [
      { from: pt2(totalMargin, -10), to: pt2(totalMargin + W, -10), label: `${W} W`, orientation: 'horizontal' },
      { from: pt2(flatW + 10, totalMargin), to: pt2(flatW + 10, totalMargin + H), label: `${H} H`, orientation: 'vertical' },
    ],
    labels: [
      { x: totalMargin + W / 2, y: totalMargin + H / 2, text: `BOARD ${W}x${H} (${foldLabel})` },
    ],
  }

  const cols = foldType === 'flat' ? 1 : foldType === 'six_fold' ? 3 : 2
  const rows = foldType === 'quad_fold' || foldType === 'six_fold' ? 2 : 1
  const corePanelW = round2((W - (cols - 1) * coreGap) / cols)
  const corePanelH = round2((H - (rows - 1) * coreGap) / rows)
  const corePolygons: Point2D[][] = []
  const coreLabels: DielineSheet['labels'] = []
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const x = round2(col * (corePanelW + coreGap))
      const y = round2(row * (corePanelH + coreGap))
      corePolygons.push(rectPolygon(x, y, corePanelW, corePanelH))
      coreLabels.push({
        x: round2(x + corePanelW / 2),
        y: round2(y + corePanelH / 2),
        text: `CORE ${corePanelW}x${corePanelH} T${t}`,
      })
    }
  }
  const coreSheet: DielineSheet = {
    partCode: 'BOARD_CORE',
    partName: `棋板灰板分片（${cols}×${rows}，中缝 ${coreGap}mm）`,
    widthMm: W,
    heightMm: H,
    bleedPolygons: [],
    cutPolygons: corePolygons,
    roundedRects: [],
    circles: [],
    creases: [],
    perforations: [],
    glueAreas: [],
    nicks: [],
    dimensions: [
      { from: pt2(0, -10), to: pt2(W, -10), label: `${W} core W`, orientation: 'horizontal' },
      { from: pt2(W + 10, 0), to: pt2(W + 10, H), label: `${H} core H`, orientation: 'vertical' },
    ],
    labels: coreLabels,
    paths: [],
    guides: [],
  }
  const backingSheet: DielineSheet = {
    partCode: 'BOARD_BACKING',
    partName: `棋板背纸（${foldLabel}）`,
    widthMm: round2(W + 2 * bleed),
    heightMm: round2(H + 2 * bleed),
    bleedPolygons: bleed > 0 ? [rectPolygon(0, 0, W + 2 * bleed, H + 2 * bleed)] : [],
    cutPolygons: [rectPolygon(bleed, bleed, W, H)],
    roundedRects: [],
    circles: [],
    creases: creases
      .filter((crease) => {
        const verticalFold =
          crease.from.x === crease.to.x &&
          crease.from.x > totalMargin &&
          crease.from.x < totalMargin + W
        const horizontalFold =
          crease.from.y === crease.to.y &&
          crease.from.y > totalMargin &&
          crease.from.y < totalMargin + H
        return verticalFold || horizontalFold
      })
      .map((crease) => ({
        from: pt2(crease.from.x - wrap, crease.from.y - wrap),
        to: pt2(crease.to.x - wrap, crease.to.y - wrap),
      })),
    perforations: [],
    glueAreas: [],
    nicks: [],
    dimensions: [
      { from: pt2(bleed, -10), to: pt2(bleed + W, -10), label: `${W} backing W`, orientation: 'horizontal' },
      { from: pt2(W + 2 * bleed + 10, bleed), to: pt2(W + 2 * bleed + 10, bleed + H), label: `${H} backing H`, orientation: 'vertical' },
    ],
    labels: [{ x: bleed + W / 2, y: bleed + H / 2, text: `BACKING ${W}x${H}` }],
    paths: [],
    guides: [],
  }

  return {
    templateId: 'board',
    titleZh: '桌游棋板',
    titleEn: 'Game Board',
    fileBase: `board-${foldType}-${W}x${H}`,
    finishedSizeLabel: `展开 ${W}×${H} mm / 收纳 ${foldedW}×${foldedH} mm`,
    flatSizeLabel: `面纸含包边出血 ${flatW}×${flatH} mm`,
    netAreaM2: round2(polygonAreaM2(sheet.cutPolygons[0])),
    sheets: [sheet, coreSheet, backingSheet],
    warnings: [
      `灰板厚 ${t} mm（${foldLabel}），已按中缝 ${coreGap} mm 输出灰板分片与背纸；间隙与背纸搭接仍须待工厂工艺确认。`,
    ],
    meta: [
      { label: '棋板展开净尺寸', value: `${W} × ${H} mm` },
      { label: '折叠收纳尺寸', value: `${foldedW} × ${foldedH} mm` },
      { label: '包边/出血', value: `${wrap} mm / ${bleed} mm` },
      { label: '面纸展开总尺寸', value: `${flatW} × ${flatH} mm` },
      { label: '灰板分片', value: `${cols}×${rows} 片，每片 ${corePanelW}×${corePanelH} mm，中缝 ${coreGap} mm` },
      { label: '部件', value: '面纸、灰板分片、背纸' },
    ],
    preview3d: {
      kind: 'board',
      widthMm: W,
      heightMm: H,
      foldType,
      boardThicknessMm: t,
    },
  }
}

export type TokenShape = 'circle' | 'square' | 'hex'

export type PunchboardInput = {
  sheetWidthMm: number
  sheetHeightMm: number
  boardThicknessMm?: number
  marginMm?: number
  tokenShape?: TokenShape
  tokenSizeMm?: number
  gapMm?: number
  bleedMm?: number
  nickCount?: number
}

function hexPolygon(cx: number, cy: number, flatToFlat: number): Point2D[] {
  const r = flatToFlat / Math.sqrt(3)
  const pts: Point2D[] = []
  for (let i = 0; i < 6; i++) {
    const angle = ((30 + i * 60) * Math.PI) / 180
    pts.push(pt2(cx + r * Math.cos(angle), cy + r * Math.sin(angle)))
  }
  return pts
}


const NICK_HALF_MM = 0.8

function circleTokenPath(cx: number, cy: number, radius: number, nickCount: number): DielinePath {
  if (nickCount === 0) {
    return {
      layer: 'CUT',
      commands: [
        { type: 'move', point: pt2(cx + radius, cy) },
        {
          type: 'arc',
          center: pt2(cx, cy),
          radius: round2(radius),
          startAngleDeg: 0,
          endAngleDeg: 360,
          sweep: 'clockwise',
        },
        { type: 'close' },
      ],
    }
  }
  const centers = [-90, 90, 180, 0].slice(0, nickCount).sort((a, b) => a - b)
  const halfAngle = (Math.asin(Math.min(NICK_HALF_MM, radius * 0.4) / radius) * 180) / Math.PI
  const commands: DielinePath['commands'] = []
  centers.forEach((center, index) => {
    const start = center + halfAngle
    const nextCenter = centers[(index + 1) % centers.length] + (index === centers.length - 1 ? 360 : 0)
    const end = nextCenter - halfAngle
    const startRad = (start * Math.PI) / 180
    commands.push({
      type: 'move',
      point: pt2(cx + radius * Math.cos(startRad), cy + radius * Math.sin(startRad)),
    })
    commands.push({
      type: 'arc',
      center: pt2(cx, cy),
      radius: round2(radius),
      startAngleDeg: round2(start),
      endAngleDeg: round2(end),
      sweep: 'clockwise',
    })
  })
  return { layer: 'CUT', commands }
}

function circleNickSegments(cx: number, cy: number, radius: number, nickCount: number): Segment2D[] {
  return [-90, 90, 180, 0].slice(0, nickCount).map((angle) => {
    const rad = (angle * Math.PI) / 180
    const px = cx + radius * Math.cos(rad)
    const py = cy + radius * Math.sin(rad)
    const tx = -Math.sin(rad)
    const ty = Math.cos(rad)
    return seg2(px - tx * NICK_HALF_MM, py - ty * NICK_HALF_MM, px + tx * NICK_HALF_MM, py + ty * NICK_HALF_MM)
  })
}

function polygonTokenPath(points: Point2D[], nickEdgeIndexes: number[]): DielinePath {
  const commands: DielinePath['commands'] = []
  points.forEach((from, index) => {
    const to = points[(index + 1) % points.length]
    if (index === 0) commands.push({ type: 'move', point: from })
    if (!nickEdgeIndexes.includes(index)) {
      commands.push({ type: 'line', point: to })
      return
    }
    const dx = to.x - from.x
    const dy = to.y - from.y
    const length = Math.hypot(dx, dy)
    const ux = dx / length
    const uy = dy / length
    const midX = (from.x + to.x) / 2
    const midY = (from.y + to.y) / 2
    commands.push({
      type: 'line',
      point: pt2(midX - ux * NICK_HALF_MM, midY - uy * NICK_HALF_MM),
    })
    commands.push({
      type: 'move',
      point: pt2(midX + ux * NICK_HALF_MM, midY + uy * NICK_HALF_MM),
    })
    commands.push({ type: 'line', point: to })
  })
  // Do not emit close: after a nick gap, PDF/SVG close would join to the
  // current subpath start and create a diagonal across the token.
  return { layer: 'CUT', commands }
}

function polygonNickSegments(points: Point2D[], nickEdgeIndexes: number[]): Segment2D[] {
  return nickEdgeIndexes.map((index) => {
    const from = points[index]
    const to = points[(index + 1) % points.length]
    const dx = to.x - from.x
    const dy = to.y - from.y
    const length = Math.hypot(dx, dy)
    const ux = dx / length
    const uy = dy / length
    const midX = (from.x + to.x) / 2
    const midY = (from.y + to.y) / 2
    return seg2(
      midX - ux * NICK_HALF_MM,
      midY - uy * NICK_HALF_MM,
      midX + ux * NICK_HALF_MM,
      midY + uy * NICK_HALF_MM,
    )
  })
}

export function buildPunchboardDieline(input: PunchboardInput): DielineDocument {
  const sw = input.sheetWidthMm
  const sh = input.sheetHeightMm
  const t = input.boardThicknessMm ?? 2
  const margin = input.marginMm ?? 12
  const shape = input.tokenShape ?? 'circle'
  const size = input.tokenSizeMm ?? 25
  const gap = input.gapMm ?? 3
  const bleed = input.bleedMm ?? 3
  const nickCount = Math.max(0, Math.min(4, Math.floor(input.nickCount ?? 2)))

  assertRange('板材宽 W', sw, 100, 600)
  assertRange('板材高 H', sh, 100, 600)
  assertRange('灰板厚度', t, 1, 3)
  assertRange('边距', margin, 8, 30)
  assertRange('筹码尺寸', size, 12, 120)
  assertRange('刀缝间距', gap, 0, 15)
  assertRange('出血', bleed, 0, 6)

  const usableW = sw - 2 * margin
  const usableH = sh - 2 * margin
  if (size > usableW || size > usableH) {
    throw new Error('筹码尺寸大于可用排布区域，请增大板材或减小筹码尺寸/边距')
  }

  const circles: DielineCircle[] = []
  const cutPolygons: Point2D[][] = [rectPolygon(0, 0, sw, sh)]
  const cutPaths: DielinePath[] = []
  const nicks: Segment2D[] = []

  let cols = 0
  let rows = 0
  let totalTokens = 0

  if (shape === 'hex') {
    const stepX = size + gap
    const hexR = size / Math.sqrt(3)
    const hexH = 2 * hexR
    const stepY = 1.5 * hexR + gap * 0.866
    rows = Math.max(1, Math.floor((usableH - hexH) / stepY) + 1)
    for (let r = 0; r < rows; r++) {
      const offsetX = r % 2 === 1 ? stepX / 2 : 0
      const rowCols = Math.max(0, Math.floor((usableW - size - offsetX) / stepX) + 1)
      if (r === 0) cols = rowCols
      for (let c = 0; c < rowCols; c++) {
        const cx = margin + size / 2 + offsetX + c * stepX
        const cy = margin + hexR + r * stepY
        if (cx + size / 2 > sw - margin + 0.01 || cy + hexR > sh - margin + 0.01) continue
        const points = hexPolygon(cx, cy, size)
        const nickEdges = [0, 3, 1, 4].slice(0, nickCount)
        cutPaths.push(polygonTokenPath(points, nickEdges))
        nicks.push(...polygonNickSegments(points, nickEdges))
        totalTokens++
      }
    }
  } else {
    const step = size + gap
    cols = Math.floor((usableW + gap) / step)
    rows = Math.floor((usableH + gap) / step)
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = margin + c * step
        const y = margin + r * step
        const cx = x + size / 2
        const cy = y + size / 2
        if (shape === 'circle') {
          cutPaths.push(circleTokenPath(cx, cy, size / 2, nickCount))
          nicks.push(...circleNickSegments(cx, cy, size / 2, nickCount))
        } else {
          const points = rectPolygon(x, y, size, size)
          const nickEdges = [0, 2, 3, 1].slice(0, nickCount)
          cutPaths.push(polygonTokenPath(points, nickEdges))
          nicks.push(...polygonNickSegments(points, nickEdges))
        }
        totalTokens++
      }
    }
  }

  if (totalTokens < 1) {
    throw new Error('当前板材与边距下无法排入任何筹码')
  }

  const shapeLabel = shape === 'circle' ? '圆形' : shape === 'square' ? '方形' : '六边形'
  const warnings: string[] = []
  if (gap > 0 && gap < 2.5) {
    warnings.push(`当前刀距 ${gap} mm 偏窄，${t} mm 灰板留缝模切建议刀距 ≥ 2.5 mm，共刀模切则设为 0 mm。`)
  }
  warnings.push(
    nickCount > 0
      ? `每枚筹码刀线已留 ${nickCount} 处 1.6 mm 桥位缺口，并输出 NICK 图层；桥位宽仍须与模切厂确认。`
      : '当前桥位数为 0，筹码会完全切断，请确认是否需要防冲散桥位。',
  )

  const sheet: DielineSheet = {
    partCode: 'PUNCHBOARD',
    partName: `模切筹码板（${totalTokens} 枚 ${shapeLabel}）`,
    widthMm: sw,
    heightMm: sh,
    bleedPolygons: bleed > 0 ? [rectPolygon(-bleed, -bleed, sw + 2 * bleed, sh + 2 * bleed)] : [],
    cutPolygons,
    roundedRects: [],
    circles,
    creases: [],
    perforations: [],
    glueAreas: [],
    nicks,
    dimensions: [
      { from: pt2(0, -10), to: pt2(sw, -10), label: `${sw} W`, orientation: 'horizontal' },
      { from: pt2(sw + 10, 0), to: pt2(sw + 10, sh), label: `${sh} H`, orientation: 'vertical' },
    ],
    labels: [
      { x: sw / 2, y: margin / 2 + 1, text: `PUNCHBOARD ${sw}x${sh} | ${totalTokens} PCS (${shape.toUpperCase()} ${size}mm, GAP ${gap}mm)` },
    ],
    paths: cutPaths,
    guides: [],
  }

  return {
    templateId: 'punchboard',
    titleZh: '模切筹码板',
    titleEn: 'Token Punchboard',
    fileBase: `punchboard-${shape}-${size}mm-${sw}x${sh}`,
    finishedSizeLabel: `板材 ${sw}×${sh} mm · 共 ${totalTokens} 枚${shapeLabel}（${size} mm）`,
    flatSizeLabel: `含出血 ${round2(sw + 2 * bleed)}×${round2(sh + 2 * bleed)} mm`,
    netAreaM2: round2((sw * sh) / 1_000_000),
    sheets: [sheet],
    warnings,
    meta: [
      { label: '整板尺寸', value: `${sw} × ${sh} mm（厚 ${t} mm）` },
      { label: '单枚规格', value: `${shapeLabel} ${size} mm · 刀距 ${gap} mm` },
      { label: '排版结果', value: `${cols} 列 × ${rows} 行 · 共 ${totalTokens} 枚` },
      { label: '桥位设置', value: `${nickCount} 处/枚（防冲散）` },
    ],
    preview3d: {
      kind: 'punchboard',
      sheetWidthMm: sw,
      sheetHeightMm: sh,
      boardThicknessMm: t,
      marginMm: margin,
      tokenShape: shape,
      tokenSizeMm: size,
      gapMm: gap,
      cols,
      rows,
    },
  }
}

export type CardDividerInput = {
  widthMm: number
  bodyHeightMm: number
  tabHeightMm?: number
  tabWidthMm?: number
  tabPosition?: 'left' | 'center' | 'right'
  radiusMm?: number
  bleedMm?: number
  safeMm?: number
}

export function buildCardDividerDieline(input: CardDividerInput): DielineDocument {
  const W = input.widthMm
  const bodyH = input.bodyHeightMm
  const tabH = input.tabHeightMm ?? 12
  const tabW = Math.min(W, input.tabWidthMm ?? Math.min(36, round2(W * 0.45)))
  const tabPos = input.tabPosition ?? 'left'
  const r = input.radiusMm ?? 3
  const bleed = input.bleedMm ?? 3
  const safe = input.safeMm ?? 3

  assertRange('分隔片宽 W', W, 50, 150)
  assertRange('主体高', bodyH, 70, 180)
  assertRange('凸耳高', tabH, 8, 30)
  assertRange('凸耳宽', tabW, 18, W)
  assertRange('圆角', r, 0, 8)
  assertRange('出血', bleed, 0, 6)
  assertRange('安全边距', safe, 2, 8)

  const totalH = round2(bodyH + tabH)
  const tabX0 =
    tabPos === 'left' ? 0 : tabPos === 'right' ? round2(W - tabW) : round2((W - tabW) / 2)
  const tabX1 = round2(tabX0 + tabW)

  const dividerPath = (
    offset: number,
    radius: number,
    layer: 'CUT' | 'BLEED',
  ): DielinePath => {
    const x0 = -offset
    const x1 = W + offset
    const y0 = -offset
    const y1 = totalH + offset
    const shoulderY = tabH - offset
    const tx0 = tabX0 - offset
    const tx1 = tabX1 + offset
    const rr = Math.max(0, Math.min(radius, tabW / 2 + offset, tabH + offset))
    return {
      layer,
      commands: [
        { type: 'move', point: pt2(tx0 + rr, y0) },
        { type: 'line', point: pt2(tx1 - rr, y0) },
        {
          type: 'arc',
          center: pt2(tx1 - rr, y0 + rr),
          radius: round2(rr),
          startAngleDeg: -90,
          endAngleDeg: 0,
          sweep: 'clockwise',
        },
        { type: 'line', point: pt2(tx1, shoulderY) },
        { type: 'line', point: pt2(x1, shoulderY) },
        { type: 'line', point: pt2(x1, y1 - rr) },
        {
          type: 'arc',
          center: pt2(x1 - rr, y1 - rr),
          radius: round2(rr),
          startAngleDeg: 0,
          endAngleDeg: 90,
          sweep: 'clockwise',
        },
        { type: 'line', point: pt2(x0 + rr, y1) },
        {
          type: 'arc',
          center: pt2(x0 + rr, y1 - rr),
          radius: round2(rr),
          startAngleDeg: 90,
          endAngleDeg: 180,
          sweep: 'clockwise',
        },
        { type: 'line', point: pt2(x0, shoulderY) },
        { type: 'line', point: pt2(tx0, shoulderY) },
        { type: 'line', point: pt2(tx0, y0 + rr) },
        {
          type: 'arc',
          center: pt2(tx0 + rr, y0 + rr),
          radius: round2(rr),
          startAngleDeg: 180,
          endAngleDeg: 270,
          sweep: 'clockwise',
        },
        { type: 'close' },
      ],
    }
  }

  const sheet: DielineSheet = {
    partCode: 'CARD_DIVIDER',
    partName: '卡牌分隔片',
    widthMm: W,
    heightMm: totalH,
    bleedPolygons: [],
    cutPolygons: [],
    roundedRects: [
      {
        x: safe,
        y: tabH + safe,
        width: round2(W - 2 * safe),
        height: round2(bodyH - 2 * safe),
        radius: Math.max(0, round2(r - safe)),
        layer: 'SAFE',
      },
    ],
    circles: [],
    creases: [],
    perforations: [],
    glueAreas: [],
    nicks: [],
    dimensions: [
      { from: pt2(0, -10), to: pt2(W, -10), label: `${W} W`, orientation: 'horizontal' },
      { from: pt2(W + 10, 0), to: pt2(W + 10, totalH), label: `${totalH} H`, orientation: 'vertical' },
      { from: pt2(tabX0, tabH + 8), to: pt2(tabX1, tabH + 8), label: `${tabW} tab`, orientation: 'horizontal' },
    ],
    labels: [
      { x: W / 2, y: tabH + bodyH / 2, text: `DIVIDER ${W}x${bodyH}+${tabH}` },
    ],
    paths: [
      ...(bleed > 0 ? [dividerPath(bleed, r + bleed, 'BLEED')] : []),
      dividerPath(0, r, 'CUT'),
    ],
    guides: [seg2(0, tabH, W, tabH)],
  }

  return {
    templateId: 'card_divider',
    titleZh: '卡牌分隔片',
    titleEn: 'Card Divider with Tab',
    fileBase: `card-divider-${W}x${totalH}-${tabPos}`,
    finishedSizeLabel: `${W} × ${totalH} mm（主体 ${bodyH} + 凸耳 ${tabH}）`,
    flatSizeLabel: `含出血 ${round2(W + 2 * bleed)} × ${round2(totalH + 2 * bleed)} mm`,
    netAreaM2: round2((W * bodyH + tabW * tabH) / 1_000_000),
    sheets: [sheet],
    warnings: [
      `凸耳位置：${tabPos === 'left' ? '居左' : tabPos === 'center' ? '居中' : '居右'}（${tabW}×${tabH} mm），请确认卡盒内高能容纳总高 ${totalH} mm。`,
    ],
    meta: [
      { label: '成品总尺寸', value: `${W} × ${totalH} mm` },
      { label: '主体 / 凸耳高', value: `${bodyH} mm / ${tabH} mm` },
      { label: '凸耳宽与圆角', value: `${tabW} mm / R${r} mm` },
      { label: '出血 / 安全区', value: `${bleed} mm / ${safe} mm` },
    ],
    preview3d: {
      kind: 'card_divider',
      widthMm: W,
      bodyHeightMm: bodyH,
      tabHeightMm: tabH,
      tabWidthMm: tabW,
      tabPosition: tabPos,
    },
  }
}
