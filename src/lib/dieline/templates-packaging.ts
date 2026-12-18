import {
  assertRange,
  polygonAreaM2,
  pt2,
  rectPolygon,
  round2,
  seg2,
  type DielineDocument,
  type DielineSheet,
} from './types'
import { coreCrossSheet } from './templates-legacy'

export type DrawerBoxInput = {
  lengthMm: number
  widthMm: number
  heightMm: number
  boardThicknessMm?: number
  clearanceMm?: number
  turnInMm?: number
  bleedMm?: number
  thumbNotch?: boolean
}

export function buildDrawerDieline(input: DrawerBoxInput): DielineDocument {
  const L = input.lengthMm
  const W = input.widthMm
  const H = input.heightMm
  const t = input.boardThicknessMm ?? 2
  const clearance = input.clearanceMm ?? 1.5
  const turnIn = input.turnInMm ?? 15
  const bleed = input.bleedMm ?? 3
  const thumbNotch = input.thumbNotch ?? true

  assertRange('内长 L', L, 40, 450)
  assertRange('内宽 W', W, 30, 350)
  assertRange('内高 H', H, 15, 150)
  assertRange('灰板厚度', t, 0.5, 3)
  assertRange('抽拉间隙', clearance, 0.5, 5)
  assertRange('包边', turnIn, 8, 25)
  assertRange('出血', bleed, 0, 10)

  // 1) 外套筒展开：粘口 + 底 + 右侧 + 顶 + 左侧
  const sleeveL = round2(L + 2 * t + clearance)
  const sleeveW = round2(W + 2 * t + clearance)
  const sleeveH = round2(H + 2 * t + clearance)
  const glueW = round2(Math.min(22, Math.max(12, sleeveH * 0.35)))
  const sleeveFlatW = round2(glueW + 2 * sleeveW + 2 * sleeveH)
  const sleeveFlatH = round2(sleeveL + 2 * bleed)

  const sx0 = 0
  const sx1 = glueW
  const sx2 = glueW + sleeveW
  const sx3 = glueW + sleeveW + sleeveH
  const sx4 = glueW + 2 * sleeveW + sleeveH

  const sleeveSheet: DielineSheet = {
    partCode: 'SLEEVE',
    partName: '外套筒（带粘口）',
    widthMm: sleeveFlatW,
    heightMm: sleeveFlatH,
    bleedPolygons: bleed > 0 ? [rectPolygon(-bleed, 0, sleeveFlatW + 2 * bleed, sleeveFlatH)] : [],
    cutPolygons: thumbNotch ? [] : [rectPolygon(0, bleed, sleeveFlatW, sleeveL)],
    roundedRects: [],
    circles: [],
    paths: thumbNotch
      ? [
          {
            layer: 'CUT' as const,
            commands: [
              { type: 'move' as const, point: pt2(0, bleed) },
              { type: 'line' as const, point: pt2(sx1 + sleeveW / 2 - 9, bleed) },
              {
                type: 'arc' as const,
                center: pt2(sx1 + sleeveW / 2, bleed),
                radius: 9,
                startAngleDeg: 180,
                endAngleDeg: 0,
                sweep: 'counterclockwise' as const,
              },
              { type: 'line' as const, point: pt2(sx3 + sleeveW / 2 - 9, bleed) },
              {
                type: 'arc' as const,
                center: pt2(sx3 + sleeveW / 2, bleed),
                radius: 9,
                startAngleDeg: 180,
                endAngleDeg: 0,
                sweep: 'counterclockwise' as const,
              },
              { type: 'line' as const, point: pt2(sleeveFlatW, bleed) },
              { type: 'line' as const, point: pt2(sleeveFlatW, bleed + sleeveL) },
              { type: 'line' as const, point: pt2(0, bleed + sleeveL) },
              { type: 'close' as const },
            ],
          },
        ]
      : [],
    guides: [],
    creases: [
      seg2(sx1, bleed, sx1, bleed + sleeveL),
      seg2(sx2, bleed, sx2, bleed + sleeveL),
      seg2(sx3, bleed, sx3, bleed + sleeveL),
      seg2(sx4, bleed, sx4, bleed + sleeveL),
    ],
    perforations: [],
    glueAreas: [{ x: sx0, y: bleed, width: glueW, height: sleeveL }],
    nicks: [],
    dimensions: [
      { from: pt2(0, -10), to: pt2(sleeveFlatW, -10), label: `${sleeveFlatW} flat W`, orientation: 'horizontal' },
      { from: pt2(sleeveFlatW + 10, bleed), to: pt2(sleeveFlatW + 10, bleed + sleeveL), label: `${sleeveL} L`, orientation: 'vertical' },
    ],
    labels: [
      { x: sx0 + glueW / 2, y: bleed + sleeveL / 2, text: 'GLUE' },
      { x: sx1 + sleeveW / 2, y: bleed + sleeveL / 2, text: `TOP ${sleeveW}x${sleeveL}` },
      { x: sx2 + sleeveH / 2, y: bleed + sleeveL / 2, text: `SIDE ${sleeveH}` },
      { x: sx3 + sleeveW / 2, y: bleed + sleeveL / 2, text: `BASE ${sleeveW}x${sleeveL}` },
      { x: sx4 + sleeveH / 2, y: bleed + sleeveL / 2, text: `SIDE ${sleeveH}` },
    ],
  }

  // 2) 内抽屉盒（十字展开灰板 + 包边面纸）
  const wrap = round2(turnIn + bleed)
  const trayCoreW = round2(W + 2 * H)
  const trayCoreH = round2(L + 2 * H)
  const trayFlatW = round2(trayCoreW + 2 * wrap)
  const trayFlatH = round2(trayCoreH + 2 * wrap)

  const bx1 = wrap
  const bx2 = wrap + H
  const bx3 = wrap + H + W
  const bx4 = wrap + 2 * H + W
  const by1 = wrap
  const by2 = wrap + H
  const by3 = wrap + H + L
  const by4 = wrap + 2 * H + L

  const traySheet: DielineSheet = {
    partCode: 'TRAY',
    partName: '内抽屉（包边面纸）',
    widthMm: trayFlatW,
    heightMm: trayFlatH,
    bleedPolygons: bleed > 0 ? [rectPolygon(0, 0, trayFlatW, trayFlatH)] : [],
    cutPolygons: [rectPolygon(bleed, bleed, trayCoreW + 2 * turnIn, trayCoreH + 2 * turnIn)],
    roundedRects: [],
    circles: [],
    creases: [
      seg2(bx1, by2, bx4, by2),
      seg2(bx1, by3, bx4, by3),
      seg2(bx2, by1, bx2, by4),
      seg2(bx3, by1, bx3, by4),
    ],
    perforations: [],
    glueAreas: [],
    nicks: [],
    dimensions: [
      { from: pt2(0, -10), to: pt2(trayFlatW, -10), label: `${trayFlatW} flat W`, orientation: 'horizontal' },
      { from: pt2(trayFlatW + 10, 0), to: pt2(trayFlatW + 10, trayFlatH), label: `${trayFlatH} flat H`, orientation: 'vertical' },
    ],
    labels: [
      { x: bx2 + W / 2, y: by2 + L / 2, text: `TRAY ${W}x${L}x${H}` },
    ],
  }

  const trayCoreSheet = coreCrossSheet({
    partCode: 'TRAY_CORE',
    partName: '内抽屉灰板芯（V槽预览）',
    lengthMm: L,
    widthMm: W,
    heightMm: H,
    boardThicknessMm: t,
  })

  return {
    templateId: 'drawer',
    titleZh: '抽屉盒',
    titleEn: 'Rigid Drawer & Sleeve Box',
    fileBase: `drawer-${L}x${W}x${H}`,
    finishedSizeLabel: `内径 ${L}×${W}×${H} mm / 套筒 ${sleeveL}×${sleeveW}×${sleeveH} mm`,
    flatSizeLabel: `套筒 ${sleeveFlatW}×${sleeveFlatH} / 内托 ${trayFlatW}×${trayFlatH} mm`,
    netAreaM2: round2((sleeveFlatW * sleeveL + polygonAreaM2(traySheet.cutPolygons[0]) * 1_000_000 + polygonAreaM2(trayCoreSheet.cutPolygons[0]) * 1_000_000) / 1_000_000),
    sheets: [sleeveSheet, traySheet, trayCoreSheet],
    warnings: [
      `抽拉间隙按 ${clearance} mm 与灰板 ${t} mm 推导，打样前请向工厂确认抽拉阻尼与拇指扣位置。`,
      '已增加内抽屉灰板芯与 V 槽位置预览；槽宽、槽深仍须待工厂工艺确认。',
    ],
    meta: [
      { label: '内盒净尺寸', value: `${L} × ${W} × ${H} mm` },
      { label: '外套筒外径', value: `${sleeveL} × ${sleeveW} × ${sleeveH} mm` },
      { label: '套筒展开尺寸', value: `${sleeveFlatW} × ${sleeveFlatH} mm` },
      { label: '内托面纸展开', value: `${trayFlatW} × ${trayFlatH} mm` },
      { label: '部件', value: '外套筒、内抽屉面纸、内抽屉灰板芯' },
    ],
    preview3d: {
      kind: 'drawer',
      lengthMm: L,
      widthMm: W,
      heightMm: H,
      boardThicknessMm: t,
      clearanceMm: clearance,
    },
  }
}

export type BookBoxInput = {
  lengthMm: number
  widthMm: number
  heightMm: number
  boardThicknessMm?: number
  flapMm?: number
  turnInMm?: number
  bleedMm?: number
  hasMagnet?: boolean
}

export function buildBookBoxDieline(input: BookBoxInput): DielineDocument {
  const L = input.lengthMm
  const W = input.widthMm
  const H = input.heightMm
  const t = input.boardThicknessMm ?? 2
  const flap = input.flapMm ?? 45
  const turnIn = input.turnInMm ?? 15
  const bleed = input.bleedMm ?? 3
  const hasMagnet = input.hasMagnet ?? true

  assertRange('内长 L', L, 60, 450)
  assertRange('内宽 W', W, 50, 350)
  assertRange('内高 H', H, 20, 150)
  assertRange('灰板厚度', t, 1.5, 3)
  assertRange('翻盖搭舌', flap, 25, 90)
  assertRange('包边', turnIn, 10, 25)
  assertRange('出血', bleed, 0, 10)

  const spineH = round2(H + 2 * t)
  const coverW = round2(W + 2 * t + 3)
  const coverL = round2(L + 2 * t + 2)
  const hingeGap = round2(t * 1.5)
  const wrap = round2(turnIn + bleed)

  // 外壳展开宽：包边 + 底面 + 书脊 + 前盖 + 翻盖舌 + 包边
  const shellInnerW = round2(coverW + hingeGap + spineH + hingeGap + coverW + hingeGap + flap)
  const shellFlatW = round2(shellInnerW + 2 * wrap)
  const shellFlatH = round2(coverL + 2 * wrap)

  const xBase0 = wrap
  const xBase1 = xBase0 + coverW
  const xSpine0 = xBase1 + hingeGap
  const xSpine1 = xSpine0 + spineH
  const xLid0 = xSpine1 + hingeGap
  const xLid1 = xLid0 + coverW
  const xFlap0 = xLid1 + hingeGap
  const xFlap1 = xFlap0 + flap

  const shellSheet: DielineSheet = {
    partCode: 'SHELL',
    partName: '书型外壳（书脊+翻盖）',
    widthMm: shellFlatW,
    heightMm: shellFlatH,
    bleedPolygons: bleed > 0 ? [rectPolygon(0, 0, shellFlatW, shellFlatH)] : [],
    cutPolygons: [rectPolygon(bleed, bleed, shellInnerW + 2 * turnIn, coverL + 2 * turnIn)],
    roundedRects: [],
    circles: hasMagnet
      ? [
          { cx: round2(xFlap0 + flap / 2), cy: round2(wrap + coverL * 0.25), r: 5, layer: 'MAGNET' },
          { cx: round2(xFlap0 + flap / 2), cy: round2(wrap + coverL * 0.75), r: 5, layer: 'MAGNET' },
        ]
      : [],
    creases: [
      seg2(xBase1, wrap, xBase1, wrap + coverL),
      seg2(xSpine0, wrap, xSpine0, wrap + coverL),
      seg2(xSpine1, wrap, xSpine1, wrap + coverL),
      seg2(xLid0, wrap, xLid0, wrap + coverL),
      seg2(xLid1, wrap, xLid1, wrap + coverL),
      seg2(xFlap0, wrap, xFlap0, wrap + coverL),
      seg2(xBase0, wrap, xFlap1, wrap),
      seg2(xBase0, wrap + coverL, xFlap1, wrap + coverL),
    ],
    perforations: [],
    glueAreas: [],
    nicks: [],
    dimensions: [
      { from: pt2(0, -10), to: pt2(shellFlatW, -10), label: `${shellFlatW} flat W`, orientation: 'horizontal' },
      { from: pt2(shellFlatW + 10, 0), to: pt2(shellFlatW + 10, shellFlatH), label: `${shellFlatH} flat H`, orientation: 'vertical' },
    ],
    labels: [
      { x: (xBase0 + xBase1) / 2, y: wrap + coverL / 2, text: `BASE ${coverW}x${coverL}` },
      { x: (xSpine0 + xSpine1) / 2, y: wrap + coverL / 2, text: `SPINE ${spineH}` },
      { x: (xLid0 + xLid1) / 2, y: wrap + coverL / 2, text: `LID ${coverW}x${coverL}` },
      { x: (xFlap0 + xFlap1) / 2, y: wrap + coverL / 2, text: hasMagnet ? `MAG FLAP ${flap}` : `FLAP ${flap}` },
    ],
  }

  // 内盒（三面贴壳粘接，此处输出内盒完整包边展开供核算）
  const innerCoreW = round2(W + 2 * H)
  const innerCoreH = round2(L + 2 * H)
  const innerFlatW = round2(innerCoreW + 2 * wrap)
  const innerFlatH = round2(innerCoreH + 2 * wrap)

  const innerSheet: DielineSheet = {
    partCode: 'INNER_BOX',
    partName: '内盒（灰板贴面）',
    widthMm: innerFlatW,
    heightMm: innerFlatH,
    bleedPolygons: bleed > 0 ? [rectPolygon(0, 0, innerFlatW, innerFlatH)] : [],
    cutPolygons: [rectPolygon(bleed, bleed, innerCoreW + 2 * turnIn, innerCoreH + 2 * turnIn)],
    roundedRects: [],
    circles: [],
    creases: [
      seg2(wrap, wrap + H, wrap + innerCoreW, wrap + H),
      seg2(wrap, wrap + H + L, wrap + innerCoreW, wrap + H + L),
      seg2(wrap + H, wrap, wrap + H, wrap + innerCoreH),
      seg2(wrap + H + W, wrap, wrap + H + W, wrap + innerCoreH),
    ],
    perforations: [],
    glueAreas: [],
    nicks: [],
    dimensions: [
      { from: pt2(0, -10), to: pt2(innerFlatW, -10), label: `${innerFlatW} flat W`, orientation: 'horizontal' },
      { from: pt2(innerFlatW + 10, 0), to: pt2(innerFlatW + 10, innerFlatH), label: `${innerFlatH} flat H`, orientation: 'vertical' },
    ],
    labels: [
      { x: wrap + H + W / 2, y: wrap + H + L / 2, text: `INNER ${W}x${L}x${H}` },
    ],
  }

  const shellCoreSheet: DielineSheet = {
    partCode: 'SHELL_CORE',
    partName: '书型外壳灰板芯（分片预览）',
    widthMm: shellInnerW,
    heightMm: coverL,
    bleedPolygons: [],
    cutPolygons: [
      rectPolygon(0, 0, coverW, coverL),
      rectPolygon(coverW + hingeGap, 0, spineH, coverL),
      rectPolygon(coverW + hingeGap + spineH + hingeGap, 0, coverW, coverL),
      rectPolygon(coverW + hingeGap + spineH + hingeGap + coverW + hingeGap, 0, flap, coverL),
    ],
    roundedRects: [],
    circles: hasMagnet
      ? [
          { cx: round2(coverW + hingeGap + spineH + hingeGap + coverW + hingeGap + flap / 2), cy: round2(coverL * 0.25), r: 5, layer: 'MAGNET' },
          { cx: round2(coverW + hingeGap + spineH + hingeGap + coverW + hingeGap + flap / 2), cy: round2(coverL * 0.75), r: 5, layer: 'MAGNET' },
        ]
      : [],
    creases: [],
    perforations: [],
    glueAreas: [],
    nicks: [],
    dimensions: [
      { from: pt2(0, -10), to: pt2(shellInnerW, -10), label: `${shellInnerW} core W`, orientation: 'horizontal' },
      { from: pt2(shellInnerW + 10, 0), to: pt2(shellInnerW + 10, coverL), label: `${coverL} core H`, orientation: 'vertical' },
    ],
    labels: [
      { x: coverW / 2, y: coverL / 2, text: `BASE CORE ${coverW}x${coverL}` },
      { x: coverW + hingeGap + spineH / 2, y: coverL / 2, text: `SPINE ${spineH}` },
      { x: coverW + hingeGap + spineH + hingeGap + coverW / 2, y: coverL / 2, text: `LID CORE ${coverW}x${coverL}` },
      { x: coverW + hingeGap + spineH + hingeGap + coverW + hingeGap + flap / 2, y: coverL / 2, text: `FLAP CORE ${flap}` },
    ],
    paths: [],
    guides: [
      seg2(coverW + hingeGap / 2, 0, coverW + hingeGap / 2, coverL),
      seg2(coverW + hingeGap + spineH + hingeGap / 2, 0, coverW + hingeGap + spineH + hingeGap / 2, coverL),
      seg2(coverW + hingeGap + spineH + hingeGap + coverW + hingeGap / 2, 0, coverW + hingeGap + spineH + hingeGap + coverW + hingeGap / 2, coverL),
    ],
  }
  const innerCoreSheet = coreCrossSheet({
    partCode: 'INNER_CORE',
    partName: '内盒灰板芯（V槽预览）',
    lengthMm: L,
    widthMm: W,
    heightMm: H,
    boardThicknessMm: t,
  })

  return {
    templateId: 'book_box',
    titleZh: '书型磁吸盒',
    titleEn: 'Magnetic Book-Style Box',
    fileBase: `book-box-${L}x${W}x${H}`,
    finishedSizeLabel: `内径 ${L}×${W}×${H} mm / 书壳 ${coverL}×${coverW}×${spineH} mm`,
    flatSizeLabel: `书壳 ${shellFlatW}×${shellFlatH} / 内盒 ${innerFlatW}×${innerFlatH} mm`,
    netAreaM2: round2(polygonAreaM2(shellSheet.cutPolygons[0]) + polygonAreaM2(innerSheet.cutPolygons[0])),
    sheets: [shellSheet, innerSheet, shellCoreSheet, innerCoreSheet],
    warnings: [
      `书脊槽隙按 ${hingeGap} mm（1.5×灰板厚）预留，${hasMagnet ? '含 2 处 Ø10 mm 磁铁埋孔示意（待工艺确认）' : '无磁吸翻盖'}。`,
      '已增加外壳分片灰板芯与内盒灰板芯预览；磁铁孔深、槽隙和 V 槽仍须待工厂工艺确认。',
    ],
    meta: [
      { label: '内盒净尺寸', value: `${L} × ${W} × ${H} mm` },
      { label: '书壳尺寸', value: `${coverL} × ${coverW} × ${spineH} mm` },
      { label: '书壳面纸展开', value: `${shellFlatW} × ${shellFlatH} mm` },
      { label: '内盒面纸展开', value: `${innerFlatW} × ${innerFlatH} mm` },
      { label: '部件', value: '外壳面纸、内盒面纸、外壳灰板芯、内盒灰板芯' },
    ],
    preview3d: {
      kind: 'book_box',
      lengthMm: L,
      widthMm: W,
      heightMm: H,
      boardThicknessMm: t,
      flapMm: flap,
      hasMagnet,
    },
  }
}

export type Fefco0201Input = {
  lengthMm: number
  widthMm: number
  heightMm: number
  fluteThicknessMm?: number
  glueFlapMm?: number
  slotWidthMm?: number
  bleedMm?: number
}

export function buildFefco0201Dieline(input: Fefco0201Input): DielineDocument {
  const L = input.lengthMm
  const W = input.widthMm
  const H = input.heightMm
  const t = input.fluteThicknessMm ?? 3
  const glue = input.glueFlapMm ?? 35
  const slotW = input.slotWidthMm ?? 6
  const bleed = input.bleedMm ?? 5

  assertRange('内长 L', L, 80, 1200)
  assertRange('内宽 W', W, 60, 900)
  assertRange('内高 H', H, 50, 900)
  assertRange('瓦楞厚度', t, 1.5, 8)
  assertRange('粘合搭口', glue, 25, 50)
  assertRange('开槽宽度', slotW, 4, 10)
  assertRange('出血', bleed, 0, 10)

  // 制造压线尺寸（内径 + 瓦楞折弯补偿）
  const mL = round2(L + t)
  const mW = round2(W + t)
  const mH = round2(H + 2 * t)
  const flapH = round2(mW / 2 + t / 2)
  const flatW = round2(glue + 2 * mL + 2 * mW)
  const flatH = round2(mH + 2 * flapH)

  const x0 = 0
  const x1 = glue
  const x2 = glue + mL
  const x3 = glue + mL + mW
  const x4 = glue + 2 * mL + mW
  const x5 = flatW
  const yTop = 0
  const yBodyTop = flapH
  const yBodyBot = flapH + mH
  const yBot = flatH
  const hs = round2(slotW / 2)

  // 外轮廓按开槽摇盖逐点顺时针走线
  const outline = [
    pt2(x0, yBodyTop),
    pt2(x1 - hs, yBodyTop),
    pt2(x1 + hs, yTop),
    pt2(x2 - hs, yTop),
    pt2(x2, yBodyTop),
    pt2(x2 + hs, yTop),
    pt2(x3 - hs, yTop),
    pt2(x3, yBodyTop),
    pt2(x3 + hs, yTop),
    pt2(x4 - hs, yTop),
    pt2(x4, yBodyTop),
    pt2(x4 + hs, yTop),
    pt2(x5 - hs, yTop),
    pt2(x5, yBodyTop),
    pt2(x5, yBodyBot),
    pt2(x5 - hs, yBot),
    pt2(x4 + hs, yBot),
    pt2(x4, yBodyBot),
    pt2(x4 - hs, yBot),
    pt2(x3 + hs, yBot),
    pt2(x3, yBodyBot),
    pt2(x3 - hs, yBot),
    pt2(x2 + hs, yBot),
    pt2(x2, yBodyBot),
    pt2(x2 - hs, yBot),
    pt2(x1 + hs, yBot),
    pt2(x1 - hs, yBodyBot),
    pt2(x0, yBodyBot),
  ]

  const sheet: DielineSheet = {
    partCode: 'RSC_0201',
    partName: 'FEFCO 0201 运输箱',
    widthMm: flatW,
    heightMm: flatH,
    bleedPolygons: bleed > 0 ? [rectPolygon(-bleed, -bleed, flatW + 2 * bleed, flatH + 2 * bleed)] : [],
    cutPolygons: [outline],
    roundedRects: [],
    circles: [],
    creases: [
      seg2(x1, yBodyTop, x5, yBodyTop),
      seg2(x1, yBodyBot, x5, yBodyBot),
      seg2(x1, yBodyTop, x1, yBodyBot),
      seg2(x2, yBodyTop, x2, yBodyBot),
      seg2(x3, yBodyTop, x3, yBodyBot),
      seg2(x4, yBodyTop, x4, yBodyBot),
    ],
    perforations: [],
    glueAreas: [{ x: x0, y: yBodyTop, width: glue, height: mH }],
    nicks: [],
    dimensions: [
      { from: pt2(0, -14), to: pt2(flatW, -14), label: `${flatW} flat W`, orientation: 'horizontal' },
      { from: pt2(flatW + 14, 0), to: pt2(flatW + 14, flatH), label: `${flatH} flat H`, orientation: 'vertical' },
    ],
    labels: [
      { x: x0 + glue / 2, y: yBodyTop + mH / 2, text: 'GLUE' },
      { x: x1 + mL / 2, y: yBodyTop + mH / 2, text: `L ${mL}` },
      { x: x2 + mW / 2, y: yBodyTop + mH / 2, text: `W ${mW}` },
      { x: x3 + mL / 2, y: yBodyTop + mH / 2, text: `L ${mL}` },
      { x: x4 + mW / 2, y: yBodyTop + mH / 2, text: `W ${mW}` },
    ],
  }

  return {
    templateId: 'fefco_0201',
    titleZh: 'FEFCO 0201 运输箱',
    titleEn: 'FEFCO 0201 RSC Carton',
    fileBase: `fefco-0201-${L}x${W}x${H}`,
    finishedSizeLabel: `内径 ${L}×${W}×${H} mm（压线 ${mL}×${mW}×${mH} mm）`,
    flatSizeLabel: `${flatW} × ${flatH} mm`,
    netAreaM2: round2(polygonAreaM2(outline)),
    sheets: [sheet],
    warnings: [
      `制造压线按瓦楞厚 ${t} mm 加放（L+t / W+t / H+2t），开槽宽 ${slotW} mm，上机前请与纸箱厂核对楞型补偿。`,
    ],
    meta: [
      { label: '箱内净尺寸', value: `${L} × ${W} × ${H} mm` },
      { label: '制造压线尺寸', value: `${mL} × ${mW} × ${mH} mm` },
      { label: '摇盖高', value: `${flapH} mm` },
      { label: '纸板展开总尺寸', value: `${flatW} × ${flatH} mm` },
    ],
    preview3d: {
      kind: 'fefco_0201',
      lengthMm: L,
      widthMm: W,
      heightMm: H,
      fluteThicknessMm: t,
    },
  }
}
