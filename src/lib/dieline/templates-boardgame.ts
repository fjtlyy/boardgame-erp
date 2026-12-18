import {
  assertRange,
  polygonAreaM2,
  pt2,
  rectPolygon,
  round2,
  seg2,
  type DielineCircle,
  type DielineDocument,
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
}

export function buildBoardDieline(input: BoardDielineInput): DielineDocument {
  const W = input.widthMm
  const H = input.heightMm
  const foldType = input.foldType ?? 'quad_fold'
  const t = input.boardThicknessMm ?? 2
  const wrap = input.wrapMm ?? 15
  const bleed = input.bleedMm ?? 3

  assertRange('展开宽 W', W, 120, 1000)
  assertRange('展开高 H', H, 120, 1000)
  assertRange('灰板厚度', t, 1.5, 3)
  assertRange('包边', wrap, 12, 25)
  assertRange('出血', bleed, 0, 10)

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

  return {
    templateId: 'board',
    titleZh: '桌游棋板',
    titleEn: 'Game Board',
    fileBase: `board-${foldType}-${W}x${H}`,
    finishedSizeLabel: `展开 ${W}×${H} mm / 收纳 ${foldedW}×${foldedH} mm`,
    flatSizeLabel: `面纸含包边出血 ${flatW}×${flatH} mm`,
    netAreaM2: round2(polygonAreaM2(sheet.cutPolygons[0])),
    sheets: [sheet],
    warnings: [
      `灰板厚 ${t} mm（${foldLabel}），多折灰板中缝间隙（一般 2–4 mm）与背纸搭接须待工厂工艺确认。`,
    ],
    meta: [
      { label: '棋板展开净尺寸', value: `${W} × ${H} mm` },
      { label: '折叠收纳尺寸', value: `${foldedW} × ${foldedH} mm` },
      { label: '包边/出血', value: `${wrap} mm / ${bleed} mm` },
      { label: '面纸展开总尺寸', value: `${flatW} × ${flatH} mm` },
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
        cutPolygons.push(hexPolygon(cx, cy, size))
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
          circles.push({ cx: round2(cx), cy: round2(cy), r: round2(size / 2), layer: 'CUT' })
        } else {
          cutPolygons.push(rectPolygon(x, y, size, size))
        }
        if (nickCount > 0) {
          nicks.push(seg2(cx - 0.8, y - 0.6, cx + 0.8, y + 0.6))
          if (nickCount >= 2) nicks.push(seg2(cx - 0.8, y + size - 0.6, cx + 0.8, y + size + 0.6))
          if (nickCount >= 3) nicks.push(seg2(x - 0.6, cy - 0.8, x + 0.6, cy + 0.8))
          if (nickCount >= 4) nicks.push(seg2(x + size - 0.6, cy - 0.8, x + size + 0.6, cy + 0.8))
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
  warnings.push(`每枚筹码标注 ${nickCount} 处桥位点（默认 0.8–1.2 mm），具体桥位宽请与模切厂确认。`)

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

  // 闭合凸耳分隔片轮廓
  const cutPoly: Point2D[] = []
  if (tabX0 > 0) {
    cutPoly.push(pt2(0, tabH), pt2(tabX0, tabH))
  }
  cutPoly.push(pt2(tabX0, 0), pt2(tabX1, 0))
  if (tabX1 < W) {
    cutPoly.push(pt2(tabX1, tabH), pt2(W, tabH))
  }
  cutPoly.push(pt2(W, totalH), pt2(0, totalH))

  const bleedPoly = rectPolygon(-bleed, -bleed, W + 2 * bleed, totalH + 2 * bleed)

  const sheet: DielineSheet = {
    partCode: 'CARD_DIVIDER',
    partName: '卡牌分隔片',
    widthMm: W,
    heightMm: totalH,
    bleedPolygons: bleed > 0 ? [bleedPoly] : [],
    cutPolygons: [cutPoly],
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
    perforations: [seg2(0, tabH, W, tabH)],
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
  }

  return {
    templateId: 'card_divider',
    titleZh: '卡牌分隔片',
    titleEn: 'Card Divider with Tab',
    fileBase: `card-divider-${W}x${totalH}-${tabPos}`,
    finishedSizeLabel: `${W} × ${totalH} mm（主体 ${bodyH} + 凸耳 ${tabH}）`,
    flatSizeLabel: `含出血 ${round2(W + 2 * bleed)} × ${round2(totalH + 2 * bleed)} mm`,
    netAreaM2: round2(polygonAreaM2(cutPoly)),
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
