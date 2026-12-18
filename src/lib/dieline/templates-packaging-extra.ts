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
  type V2TemplateId,
} from './types'
import { coreCrossSheet } from './templates-legacy'

type ExtraShape =
  | 'auto_bottom'
  | 'telescopic'
  | 'fefco_0427'
  | 'gable'
  | 'sleeve'
  | 'tray_sleeve'
  | 'hex'
  | 'octagon'
  | 'tube'
  | 'triangle'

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
    dimensions: [
      {
        from: pt2(0, -10),
        to: pt2(partial.widthMm, -10),
        label: `${round2(partial.widthMm)} flat W`,
        orientation: 'horizontal',
      },
      {
        from: pt2(partial.widthMm + 10, 0),
        to: pt2(partial.widthMm + 10, partial.heightMm),
        label: `${round2(partial.heightMm)} flat H`,
        orientation: 'vertical',
      },
    ],
    labels: [],
    paths: [],
    guides: [],
    ...partial,
  }
}

function doc(input: {
  templateId: V2TemplateId
  titleZh: string
  titleEn: string
  fileBase: string
  finishedSizeLabel: string
  sheets: DielineSheet[]
  warnings: string[]
  meta: Array<{ label: string; value: string }>
  shape: ExtraShape
  lengthMm: number
  widthMm: number
  heightMm: number
  lidDepthMm?: number
}): DielineDocument {
  const area = input.sheets.reduce(
    (sum, item) =>
      sum +
      item.cutPolygons.reduce((part, polygon) => part + polygonAreaM2(polygon), 0) +
      item.circles.reduce((part, circle) => part + (Math.PI * circle.r * circle.r) / 1_000_000, 0),
    0,
  )
  return {
    templateId: input.templateId,
    titleZh: input.titleZh,
    titleEn: input.titleEn,
    fileBase: input.fileBase,
    finishedSizeLabel: input.finishedSizeLabel,
    flatSizeLabel: input.sheets.map((item) => `${item.partCode} ${round2(item.widthMm)}×${round2(item.heightMm)}`).join(' / ') + ' mm',
    netAreaM2: round2(area),
    sheets: input.sheets,
    warnings: input.warnings,
    meta: input.meta,
    preview3d: {
      kind: 'packaging_extra',
      shape: input.shape,
      lengthMm: input.lengthMm,
      widthMm: input.widthMm,
      heightMm: input.heightMm,
      lidDepthMm: input.lidDepthMm,
    },
  }
}

function regularPolygon(cx: number, cy: number, radius: number, sides: number, rotationDeg = -90): Point2D[] {
  return Array.from({ length: sides }, (_, index) => {
    const angle = ((rotationDeg + (360 / sides) * index) * Math.PI) / 180
    return pt2(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius)
  })
}

export type AutoBottomInput = {
  lengthMm: number
  widthMm: number
  heightMm: number
  thicknessMm?: number
  glueFlapMm?: number
  tongueMm?: number
  bleedMm?: number
}

export function buildAutoBottomDieline(input: AutoBottomInput): DielineDocument {
  const L = input.lengthMm
  const W = input.widthMm
  const H = input.heightMm
  const t = input.thicknessMm ?? 0.5
  const glue = input.glueFlapMm ?? 15
  const tongue = input.tongueMm ?? Math.min(35, Math.max(18, W * 0.35))
  const bleed = input.bleedMm ?? 3
  assertRange('长 L', L, 40, 500)
  assertRange('宽 W', W, 30, 400)
  assertRange('高 H', H, 30, 400)
  assertRange('纸厚', t, 0.2, 1.2)
  assertRange('粘口', glue, 8, 30)
  assertRange('插舌', tongue, 12, 60)
  assertRange('出血', bleed, 0, 10)

  const dust = round2(Math.min(W / 2, Math.max(15, W * 0.42)))
  const bottom = round2(Math.min(L / 2 + 8, Math.max(W * 0.55, 28)))
  const flatW = round2(glue + 2 * L + 2 * W)
  const topAllowance = round2(Math.max(tongue, dust))
  const flatH = round2(topAllowance + H + bottom)
  const x = [0, glue, glue + L, glue + L + W, glue + 2 * L + W, flatW]
  const yTop = topAllowance
  const yBottom = topAllowance + H
  const outline = [
    pt2(x[0], yTop),
    pt2(x[1], yTop),
    pt2(x[1] + 4, yTop - tongue + 4),
    pt2(x[2] - 4, yTop - tongue + 4),
    pt2(x[2], yTop),
    pt2(x[2], yTop - dust),
    pt2(x[3], yTop - dust),
    pt2(x[3], yTop),
    pt2(x[3] + 4, yTop - tongue + 4),
    pt2(x[4] - 4, yTop - tongue + 4),
    pt2(x[4], yTop),
    pt2(x[4], yTop - dust),
    pt2(x[5], yTop - dust),
    pt2(x[5], yBottom),
    pt2(x[4] + W * 0.82, flatH),
    pt2(x[4] + W * 0.18, flatH),
    pt2(x[4], yBottom),
    pt2(x[3] + L * 0.88, flatH),
    pt2(x[3] + L * 0.12, flatH),
    pt2(x[3], yBottom),
    pt2(x[2] + W * 0.82, flatH - 4),
    pt2(x[2] + W * 0.18, flatH - 4),
    pt2(x[2], yBottom),
    pt2(x[1] + L * 0.88, flatH),
    pt2(x[1] + L * 0.12, flatH),
    pt2(x[1], yBottom),
    pt2(x[0], yBottom),
  ]
  const creases = [
    seg2(x[1], yTop, x[5], yTop),
    seg2(x[1], yBottom, x[5], yBottom),
    ...x.slice(1, 5).map((value) => seg2(value, yTop, value, yBottom)),
    seg2(x[1], yBottom, x[1] + L / 2, flatH),
    seg2(x[2], yBottom, x[1] + L / 2, flatH),
    seg2(x[3], yBottom, x[3] + L / 2, flatH),
    seg2(x[4], yBottom, x[3] + L / 2, flatH),
  ]
  const main = sheet({
    partCode: 'AUTO_BOTTOM',
    partName: '自动扣底盒展开',
    widthMm: flatW,
    heightMm: flatH,
    bleedPolygons: bleed > 0 ? [rectPolygon(-bleed, -bleed, flatW + 2 * bleed, flatH + 2 * bleed)] : [],
    cutPolygons: [outline],
    creases,
    glueAreas: [
      { x: 0, y: yTop, width: glue, height: H },
      { x: x[2] + W * 0.18, y: yBottom + bottom * 0.45, width: W * 0.64, height: bottom * 0.4 },
    ],
    labels: [
      { x: glue / 2, y: yTop + H / 2, text: 'GLUE' },
      { x: x[1] + L / 2, y: yTop + H / 2, text: `FRONT ${L}x${H}` },
      { x: x[2] + W / 2, y: yTop + H / 2, text: `SIDE ${W}` },
      { x: x[3] + L / 2, y: yTop + H / 2, text: `BACK ${L}x${H}` },
      { x: x[4] + W / 2, y: yTop + H / 2, text: `SIDE ${W}` },
      { x: x[1] + L / 2, y: yBottom + bottom / 2, text: 'AUTO LOCK BOTTOM' },
    ],
    guides: [seg2(x[1], yBottom + bottom / 2, x[5], yBottom + bottom / 2)],
  })
  return doc({
    templateId: 'auto_bottom',
    titleZh: '自动扣底盒',
    titleEn: 'Auto-Lock Bottom Carton',
    fileBase: `auto-bottom-${L}x${W}x${H}`,
    finishedSizeLabel: `${L}×${W}×${H} mm`,
    sheets: [main],
    warnings: [`纸厚 ${t} mm；自动扣底斜压线、底部胶位和锁扣余量为结构预览，待工厂工艺确认。`],
    meta: [
      { label: '成品尺寸', value: `${L} × ${W} × ${H} mm` },
      { label: '展开尺寸', value: `${flatW} × ${flatH} mm` },
      { label: '插舌 / 防尘翼', value: `${tongue} / ${dust} mm` },
      { label: '部件', value: '单片自动扣底展开' },
    ],
    shape: 'auto_bottom',
    lengthMm: L,
    widthMm: W,
    heightMm: H,
  })
}

export type TelescopicInput = {
  lengthMm: number
  widthMm: number
  heightMm: number
  lidDepthMm?: number
  boardThicknessMm?: number
  clearanceMm?: number
  turnInMm?: number
  bleedMm?: number
}

function rigidWrapSheet(input: {
  partCode: string
  partName: string
  lengthMm: number
  widthMm: number
  depthMm: number
  turnInMm: number
  bleedMm: number
}): DielineSheet {
  const wrap = input.turnInMm + input.bleedMm
  const coreW = input.widthMm + 2 * input.depthMm
  const coreH = input.lengthMm + 2 * input.depthMm
  const flatW = coreW + 2 * wrap
  const flatH = coreH + 2 * wrap
  return sheet({
    partCode: input.partCode,
    partName: input.partName,
    widthMm: round2(flatW),
    heightMm: round2(flatH),
    bleedPolygons: input.bleedMm > 0 ? [rectPolygon(0, 0, flatW, flatH)] : [],
    cutPolygons: [rectPolygon(input.bleedMm, input.bleedMm, coreW + 2 * input.turnInMm, coreH + 2 * input.turnInMm)],
    creases: [
      seg2(wrap, wrap + input.depthMm, wrap + coreW, wrap + input.depthMm),
      seg2(wrap, wrap + input.depthMm + input.lengthMm, wrap + coreW, wrap + input.depthMm + input.lengthMm),
      seg2(wrap + input.depthMm, wrap, wrap + input.depthMm, wrap + coreH),
      seg2(wrap + input.depthMm + input.widthMm, wrap, wrap + input.depthMm + input.widthMm, wrap + coreH),
    ],
    labels: [{ x: flatW / 2, y: flatH / 2, text: `${input.partCode} ${input.lengthMm}x${input.widthMm}x${input.depthMm}` }],
  })
}

export function buildTelescopicDieline(input: TelescopicInput): DielineDocument {
  const L = input.lengthMm
  const W = input.widthMm
  const H = input.heightMm
  const lidDepth = input.lidDepthMm ?? round2(H * 0.78)
  const t = input.boardThicknessMm ?? 2
  const clearance = input.clearanceMm ?? 0.8
  const turnIn = input.turnInMm ?? 15
  const bleed = input.bleedMm ?? 3
  assertRange('地盒长 L', L, 50, 600)
  assertRange('地盒宽 W', W, 40, 500)
  assertRange('总高 H', H, 25, 300)
  assertRange('天盖深度', lidDepth, 15, 300)
  assertRange('灰板厚度', t, 1, 3.5)
  assertRange('套合间隙', clearance, 0.3, 3)
  assertRange('包边', turnIn, 8, 30)
  assertRange('出血', bleed, 0, 10)
  if (lidDepth >= H) throw new Error('全盖深度须小于总高 H')
  const baseDepth = round2(H - Math.max(8, H - lidDepth))
  const lidL = round2(L + 2 * t + clearance)
  const lidW = round2(W + 2 * t + clearance)
  const sheets = [
    rigidWrapSheet({ partCode: 'FULL_LID_WRAP', partName: '全盖天盖包纸', lengthMm: lidL, widthMm: lidW, depthMm: lidDepth, turnInMm: turnIn, bleedMm: bleed }),
    rigidWrapSheet({ partCode: 'BASE_WRAP', partName: '地盒包纸', lengthMm: L, widthMm: W, depthMm: baseDepth, turnInMm: turnIn, bleedMm: bleed }),
    coreCrossSheet({ partCode: 'FULL_LID_CORE', partName: '全盖天盖灰板芯（V槽预览）', lengthMm: lidL, widthMm: lidW, heightMm: lidDepth, boardThicknessMm: t }),
    coreCrossSheet({ partCode: 'BASE_CORE', partName: '地盒灰板芯（V槽预览）', lengthMm: L, widthMm: W, heightMm: baseDepth, boardThicknessMm: t }),
  ]
  return doc({
    templateId: 'telescopic',
    titleZh: '全盖式天地盒',
    titleEn: 'Full-Cover Telescopic Rigid Box',
    fileBase: `telescopic-${L}x${W}x${H}`,
    finishedSizeLabel: `地盒 ${L}×${W}×${baseDepth} / 全盖深 ${lidDepth} mm`,
    sheets,
    warnings: [`套合间隙 ${clearance} mm；全盖深度、V槽和包边转角待工厂工艺确认。`],
    meta: [
      { label: '地盒尺寸', value: `${L} × ${W} × ${baseDepth} mm` },
      { label: '全盖外径', value: `${lidL} × ${lidW} × ${lidDepth} mm` },
      { label: '灰板 / 间隙', value: `${t} / ${clearance} mm` },
      { label: '部件', value: '全盖包纸、地盒包纸、两件灰板芯' },
    ],
    shape: 'telescopic',
    lengthMm: lidL,
    widthMm: lidW,
    heightMm: H,
    lidDepthMm: lidDepth,
  })
}

export type Fefco0427Input = {
  lengthMm: number
  widthMm: number
  heightMm: number
  fluteThicknessMm?: number
  tuckMm?: number
  bleedMm?: number
}

export function buildFefco0427Dieline(input: Fefco0427Input): DielineDocument {
  const L = input.lengthMm
  const W = input.widthMm
  const H = input.heightMm
  const t = input.fluteThicknessMm ?? 3
  const tuck = input.tuckMm ?? 35
  const bleed = input.bleedMm ?? 3
  assertRange('内长 L', L, 80, 800)
  assertRange('内宽 W', W, 60, 600)
  assertRange('内高 H', H, 25, 300)
  assertRange('瓦楞厚度', t, 1.5, 8)
  assertRange('插舌', tuck, 20, 80)
  assertRange('出血', bleed, 0, 10)
  const side = round2(H + t)
  const flatW = round2(L + 2 * side)
  const flatH = round2(tuck + W + 2 * side + W * 0.55)
  const x1 = side
  const x2 = side + L
  const yTuck = tuck
  const yLid = tuck + W
  const yBase = yLid + side
  const yFront = yBase + W
  const outline = [
    pt2(x1 + 8, 0), pt2(x2 - 8, 0), pt2(x2, yTuck), pt2(flatW, yTuck), pt2(flatW, yLid),
    pt2(x2, yLid), pt2(x2, yBase), pt2(flatW, yBase), pt2(flatW, yFront), pt2(x2, yFront),
    pt2(x2, flatH), pt2(x1, flatH), pt2(x1, yFront), pt2(0, yFront), pt2(0, yBase),
    pt2(x1, yBase), pt2(x1, yLid), pt2(0, yLid), pt2(0, yTuck), pt2(x1, yTuck),
  ]
  const slotY = yFront + Math.min(18, W * 0.18)
  const main = sheet({
    partCode: 'FEFCO_0427',
    partName: 'FEFCO 0427 邮寄盒展开',
    widthMm: flatW,
    heightMm: flatH,
    bleedPolygons: bleed > 0 ? [rectPolygon(-bleed, -bleed, flatW + 2 * bleed, flatH + 2 * bleed)] : [],
    cutPolygons: [outline],
    roundedRects: [
      { x: x1 + L * 0.22, y: slotY, width: Math.min(42, L * 0.22), height: Math.max(5, t + 2), radius: 2.5, layer: 'CUT' },
      { x: x1 + L * 0.62, y: slotY, width: Math.min(42, L * 0.22), height: Math.max(5, t + 2), radius: 2.5, layer: 'CUT' },
    ],
    creases: [
      seg2(x1, yTuck, x2, yTuck), seg2(0, yLid, flatW, yLid), seg2(0, yBase, flatW, yBase),
      seg2(0, yFront, flatW, yFront), seg2(x1, yTuck, x1, flatH), seg2(x2, yTuck, x2, flatH),
    ],
    labels: [
      { x: flatW / 2, y: tuck / 2, text: `TUCK ${tuck}` },
      { x: flatW / 2, y: yTuck + W / 2, text: `LID ${L}x${W}` },
      { x: flatW / 2, y: yBase + W / 2, text: `BASE ${L}x${W}` },
      { x: side / 2, y: yBase + W / 2, text: 'WING' },
      { x: flatW - side / 2, y: yBase + W / 2, text: 'WING' },
    ],
  })
  return doc({
    templateId: 'fefco_0427',
    titleZh: 'FEFCO 0427 邮寄盒',
    titleEn: 'FEFCO 0427 Mailer Carton',
    fileBase: `fefco-0427-${L}x${W}x${H}`,
    finishedSizeLabel: `内径 ${L}×${W}×${H} mm`,
    sheets: [main],
    warnings: [`瓦楞厚 ${t} mm；插舌槽位、侧翼锁扣和压线补偿待纸箱厂工艺确认。`],
    meta: [
      { label: '内径', value: `${L} × ${W} × ${H} mm` },
      { label: '展开尺寸', value: `${flatW} × ${flatH} mm` },
      { label: '插舌', value: `${tuck} mm` },
      { label: '部件', value: '一体邮寄盒展开' },
    ],
    shape: 'fefco_0427',
    lengthMm: L,
    widthMm: W,
    heightMm: H,
  })
}

export type GableInput = {
  lengthMm: number
  widthMm: number
  heightMm: number
  handleHeightMm?: number
  thicknessMm?: number
  glueFlapMm?: number
  bleedMm?: number
}

export function buildGableDieline(input: GableInput): DielineDocument {
  const L = input.lengthMm
  const W = input.widthMm
  const H = input.heightMm
  const handle = input.handleHeightMm ?? 55
  const t = input.thicknessMm ?? 0.6
  const glue = input.glueFlapMm ?? 15
  const bleed = input.bleedMm ?? 3
  assertRange('长 L', L, 60, 500)
  assertRange('宽 W', W, 40, 400)
  assertRange('盒身高 H', H, 50, 500)
  assertRange('手提高度', handle, 30, 120)
  assertRange('纸厚', t, 0.25, 1.5)
  assertRange('粘口', glue, 8, 30)
  assertRange('出血', bleed, 0, 10)
  const roof = round2(Math.sqrt((W / 2) ** 2 + handle ** 2))
  const bottom = round2(Math.min(W / 2 + 10, 55))
  const flatW = round2(glue + 2 * L + 2 * W)
  const flatH = round2(roof + handle * 0.55 + H + bottom)
  const x = [0, glue, glue + L, glue + L + W, glue + 2 * L + W, flatW]
  const yBody = round2(roof + handle * 0.55)
  const yBottom = yBody + H
  const outline = [
    pt2(x[0], yBody), pt2(x[1], yBody), pt2(x[1] + L * 0.18, handle * 0.35),
    pt2(x[1] + L * 0.82, handle * 0.35), pt2(x[2], yBody), pt2(x[2] + W / 2, yBody - roof),
    pt2(x[3], yBody), pt2(x[3] + L * 0.18, handle * 0.35), pt2(x[3] + L * 0.82, handle * 0.35),
    pt2(x[4], yBody), pt2(x[4] + W / 2, yBody - roof), pt2(x[5], yBody), pt2(x[5], yBottom),
    pt2(x[4] + W * 0.85, flatH), pt2(x[4] + W * 0.15, flatH), pt2(x[4], yBottom),
    pt2(x[3] + L * 0.88, flatH), pt2(x[3] + L * 0.12, flatH), pt2(x[3], yBottom),
    pt2(x[2] + W * 0.85, flatH - 4), pt2(x[2] + W * 0.15, flatH - 4), pt2(x[2], yBottom),
    pt2(x[1] + L * 0.88, flatH), pt2(x[1] + L * 0.12, flatH), pt2(x[1], yBottom), pt2(x[0], yBottom),
  ]
  const holeW = Math.min(90, Math.max(45, L * 0.48))
  const main = sheet({
    partCode: 'GABLE',
    partName: '手提盒展开',
    widthMm: flatW,
    heightMm: flatH,
    bleedPolygons: bleed > 0 ? [rectPolygon(-bleed, -bleed, flatW + 2 * bleed, flatH + 2 * bleed)] : [],
    cutPolygons: [outline],
    roundedRects: [
      { x: x[1] + (L - holeW) / 2, y: handle * 0.48, width: holeW, height: 16, radius: 8, layer: 'CUT' },
      { x: x[3] + (L - holeW) / 2, y: handle * 0.48, width: holeW, height: 16, radius: 8, layer: 'CUT' },
    ],
    creases: [
      seg2(x[1], yBody, x[5], yBody), seg2(x[1], yBottom, x[5], yBottom),
      ...x.slice(1, 5).map((value) => seg2(value, yBody, value, yBottom)),
      seg2(x[2], yBody, x[2] + W / 2, yBody - roof), seg2(x[3], yBody, x[2] + W / 2, yBody - roof),
      seg2(x[4], yBody, x[4] + W / 2, yBody - roof), seg2(x[5], yBody, x[4] + W / 2, yBody - roof),
    ],
    glueAreas: [{ x: 0, y: yBody, width: glue, height: H }],
    labels: [
      { x: glue / 2, y: yBody + H / 2, text: 'GLUE' },
      { x: x[1] + L / 2, y: yBody + H / 2, text: `FRONT ${L}x${H}` },
      { x: x[2] + W / 2, y: yBody + H / 2, text: `SIDE ${W}` },
      { x: x[3] + L / 2, y: yBody + H / 2, text: `BACK ${L}x${H}` },
      { x: x[4] + W / 2, y: yBody + H / 2, text: `SIDE ${W}` },
      { x: x[1] + L / 2, y: yBody - handle * 0.25, text: 'HANDLE' },
    ],
  })
  return doc({
    templateId: 'gable',
    titleZh: '手提盒',
    titleEn: 'Gable Handle Box',
    fileBase: `gable-${L}x${W}x${H}`,
    finishedSizeLabel: `${L}×${W}×${H} mm + 手提 ${handle} mm`,
    sheets: [main],
    warnings: [`纸厚 ${t} mm；手提孔承重、屋顶折线和锁底结构待工厂工艺确认。`],
    meta: [
      { label: '盒身尺寸', value: `${L} × ${W} × ${H} mm` },
      { label: '手提高度', value: `${handle} mm` },
      { label: '展开尺寸', value: `${flatW} × ${flatH} mm` },
      { label: '部件', value: '一体手提盒展开' },
    ],
    shape: 'gable',
    lengthMm: L,
    widthMm: W,
    heightMm: H + handle,
  })
}

export type SleeveInput = {
  lengthMm: number
  widthMm: number
  heightMm: number
  thicknessMm?: number
  glueFlapMm?: number
  clearanceMm?: number
  bleedMm?: number
}

function sleeveSheet(input: SleeveInput & { partCode: string; partName: string }): DielineSheet {
  const L = input.lengthMm
  const W = input.widthMm
  const H = input.heightMm
  const glue = input.glueFlapMm ?? 15
  const clearance = input.clearanceMm ?? 1
  const bleed = input.bleedMm ?? 3
  const panelL = round2(L + clearance)
  const panelW = round2(W + clearance)
  const flatW = round2(glue + 2 * panelL + 2 * panelW)
  const flatH = round2(H + 2 * bleed)
  const x = [0, glue, glue + panelL, glue + panelL + panelW, glue + 2 * panelL + panelW, flatW]
  return sheet({
    partCode: input.partCode,
    partName: input.partName,
    widthMm: flatW,
    heightMm: flatH,
    bleedPolygons: bleed > 0 ? [rectPolygon(-bleed, 0, flatW + 2 * bleed, flatH)] : [],
    cutPolygons: [rectPolygon(0, bleed, flatW, H)],
    creases: x.slice(1, 5).map((value) => seg2(value, bleed, value, bleed + H)),
    glueAreas: [{ x: 0, y: bleed, width: glue, height: H }],
    labels: [
      { x: glue / 2, y: flatH / 2, text: 'GLUE' },
      { x: x[1] + panelL / 2, y: flatH / 2, text: `FRONT ${panelL}` },
      { x: x[2] + panelW / 2, y: flatH / 2, text: `SIDE ${panelW}` },
      { x: x[3] + panelL / 2, y: flatH / 2, text: `BACK ${panelL}` },
      { x: x[4] + panelW / 2, y: flatH / 2, text: `SIDE ${panelW}` },
    ],
  })
}

export function buildSleeveDieline(input: SleeveInput): DielineDocument {
  const { lengthMm: L, widthMm: W, heightMm: H } = input
  assertRange('套合长 L', L, 40, 600)
  assertRange('套合宽 W', W, 30, 500)
  assertRange('套筒高 H', H, 20, 400)
  assertRange('纸厚', input.thicknessMm ?? 0.5, 0.2, 2)
  assertRange('粘口', input.glueFlapMm ?? 15, 8, 35)
  assertRange('套合间隙', input.clearanceMm ?? 1, 0, 5)
  assertRange('出血', input.bleedMm ?? 3, 0, 10)
  const main = sleeveSheet({ ...input, partCode: 'SLEEVE', partName: '纸套筒展开' })
  return doc({
    templateId: 'sleeve',
    titleZh: '纸套筒',
    titleEn: 'Paper Sleeve',
    fileBase: `sleeve-${L}x${W}x${H}`,
    finishedSizeLabel: `套合 ${L}×${W} mm / 高 ${H} mm`,
    sheets: [main],
    warnings: [`纸厚 ${input.thicknessMm ?? 0.5} mm；套合间隙 ${input.clearanceMm ?? 1} mm，松紧待打样确认。`],
    meta: [
      { label: '套合尺寸', value: `${L} × ${W} mm` },
      { label: '套筒高度', value: `${H} mm` },
      { label: '展开尺寸', value: `${main.widthMm} × ${main.heightMm} mm` },
      { label: '部件', value: '单片套筒' },
    ],
    shape: 'sleeve',
    lengthMm: L,
    widthMm: W,
    heightMm: H,
  })
}

export type TraySleeveInput = {
  lengthMm: number
  widthMm: number
  heightMm: number
  boardThicknessMm?: number
  clearanceMm?: number
  turnInMm?: number
  bleedMm?: number
}

export function buildTraySleeveDieline(input: TraySleeveInput): DielineDocument {
  const L = input.lengthMm
  const W = input.widthMm
  const H = input.heightMm
  const t = input.boardThicknessMm ?? 2
  const clearance = input.clearanceMm ?? 1.5
  const turnIn = input.turnInMm ?? 15
  const bleed = input.bleedMm ?? 3
  assertRange('内托长 L', L, 50, 600)
  assertRange('内托宽 W', W, 40, 500)
  assertRange('内托高 H', H, 20, 250)
  assertRange('灰板厚度', t, 1, 3.5)
  assertRange('套合间隙', clearance, 0.5, 5)
  assertRange('包边', turnIn, 8, 30)
  assertRange('出血', bleed, 0, 10)
  const tray = rigidWrapSheet({ partCode: 'TRAY_WRAP', partName: '内托包纸', lengthMm: L, widthMm: W, depthMm: H, turnInMm: turnIn, bleedMm: bleed })
  const core = coreCrossSheet({ partCode: 'TRAY_CORE', partName: '内托灰板芯（V槽预览）', lengthMm: L, widthMm: W, heightMm: H, boardThicknessMm: t })
  const sleeve = sleeveSheet({
    lengthMm: round2(L + 2 * t),
    widthMm: round2(W + 2 * t),
    heightMm: round2(H + 2 * t),
    thicknessMm: 0.5,
    glueFlapMm: 18,
    clearanceMm: clearance,
    bleedMm: bleed,
    partCode: 'OUTER_SLEEVE',
    partName: '外套筒展开',
  })
  return doc({
    templateId: 'tray_sleeve',
    titleZh: '托盘套筒盒',
    titleEn: 'Tray & Sleeve Box',
    fileBase: `tray-sleeve-${L}x${W}x${H}`,
    finishedSizeLabel: `内托 ${L}×${W}×${H} mm`,
    sheets: [sleeve, tray, core],
    warnings: [`套合间隙 ${clearance} mm；内托 V槽、套筒松紧和包边转角待工厂工艺确认。`],
    meta: [
      { label: '内托尺寸', value: `${L} × ${W} × ${H} mm` },
      { label: '灰板 / 间隙', value: `${t} / ${clearance} mm` },
      { label: '部件', value: '外套筒、内托包纸、内托灰板芯' },
    ],
    shape: 'tray_sleeve',
    lengthMm: L,
    widthMm: W,
    heightMm: H,
  })
}

export type PolygonBoxInput = {
  sideMm: number
  heightMm: number
  lidHeightMm?: number
  thicknessMm?: number
  glueFlapMm?: number
  clearanceMm?: number
  bleedMm?: number
}

function polygonBox(input: PolygonBoxInput, sides: 6 | 8): DielineDocument {
  const side = input.sideMm
  const H = input.heightMm
  const lidH = input.lidHeightMm ?? 35
  const t = input.thicknessMm ?? 0.6
  const glue = input.glueFlapMm ?? 12
  const clearance = input.clearanceMm ?? 1
  const bleed = input.bleedMm ?? 3
  assertRange('单边长', side, 25, 250)
  assertRange('盒身高 H', H, 30, 500)
  assertRange('盖高', lidH, 15, 200)
  assertRange('纸厚', t, 0.25, 2)
  assertRange('粘口', glue, 8, 30)
  assertRange('套合间隙', clearance, 0, 5)
  assertRange('出血', bleed, 0, 10)
  const radius = side / (2 * Math.sin(Math.PI / sides))
  const across = round2(radius * 2)
  const bodyFlatW = round2(glue + sides * side)
  const bodyFlatH = round2(H + 2 * bleed)
  const body = sheet({
    partCode: sides === 6 ? 'HEX_BODY' : 'OCT_BODY',
    partName: sides === 6 ? '六角盒身展开' : '八角盒身展开',
    widthMm: bodyFlatW,
    heightMm: bodyFlatH,
    bleedPolygons: bleed > 0 ? [rectPolygon(-bleed, 0, bodyFlatW + 2 * bleed, bodyFlatH)] : [],
    cutPolygons: [rectPolygon(0, bleed, bodyFlatW, H)],
    creases: Array.from({ length: sides }, (_, index) => seg2(glue + index * side, bleed, glue + index * side, bleed + H)),
    glueAreas: [{ x: 0, y: bleed, width: glue, height: H }],
    labels: [
      { x: glue / 2, y: bodyFlatH / 2, text: 'GLUE' },
      ...Array.from({ length: sides }, (_, index) => ({ x: glue + side * (index + 0.5), y: bodyFlatH / 2, text: `${index + 1}` })),
    ],
  })
  const capSheet = (partCode: string, partName: string, scale: number, depth: number): DielineSheet => {
    const capRadius = radius * scale
    const flap = Math.min(depth, side * 0.55)
    const size = round2((capRadius + flap) * 2)
    const center = size / 2
    const polygon = regularPolygon(center, center, capRadius, sides, sides === 6 ? 0 : 22.5)
    const outer = regularPolygon(center, center, capRadius + flap, sides, sides === 6 ? 0 : 22.5)
    return sheet({
      partCode,
      partName,
      widthMm: size,
      heightMm: size,
      bleedPolygons: bleed > 0 ? [rectPolygon(-bleed, -bleed, size + 2 * bleed, size + 2 * bleed)] : [],
      cutPolygons: [outer],
      creases: polygon.map((point, index) => seg2(point.x, point.y, polygon[(index + 1) % sides].x, polygon[(index + 1) % sides].y)),
      glueAreas: [],
      labels: [{ x: center, y: center, text: partCode }],
      guides: [seg2(center - capRadius, center, center + capRadius, center)],
    })
  }
  const lidScale = (radius + t + clearance) / radius
  const sheets = [body, capSheet('LID', '独立盒盖', lidScale, lidH), capSheet('BASE', '盒底', 1, Math.min(25, lidH))]
  const name = sides === 6 ? '六角盒' : '八角盒'
  return doc({
    templateId: sides === 6 ? 'hex_box' : 'octagon_box',
    titleZh: name,
    titleEn: sides === 6 ? 'Hexagonal Box' : 'Octagonal Box',
    fileBase: `${sides === 6 ? 'hex' : 'octagon'}-box-${side}x${H}`,
    finishedSizeLabel: `单边 ${side} / 外接圆 Ø${across} / 高 ${H} mm`,
    sheets,
    warnings: [`纸厚 ${t} mm；盖体套合间隙 ${clearance} mm，多边形转角压线补偿待工厂工艺确认。`],
    meta: [
      { label: '单边长', value: `${side} mm` },
      { label: '外接圆直径', value: `${across} mm` },
      { label: '盒身 / 盖高', value: `${H} / ${lidH} mm` },
      { label: '部件', value: '盒身、独立盒盖、盒底' },
    ],
    shape: sides === 6 ? 'hex' : 'octagon',
    lengthMm: across,
    widthMm: across,
    heightMm: H,
    lidDepthMm: lidH,
  })
}

export const buildHexBoxDieline = (input: PolygonBoxInput) => polygonBox(input, 6)
export const buildOctagonBoxDieline = (input: PolygonBoxInput) => polygonBox(input, 8)

export type TubeBoxInput = {
  diameterMm: number
  heightMm: number
  lidHeightMm?: number
  overlapMm?: number
  thicknessMm?: number
  clearanceMm?: number
  bleedMm?: number
}

export function buildTubeBoxDieline(input: TubeBoxInput): DielineDocument {
  const D = input.diameterMm
  const H = input.heightMm
  const lidH = input.lidHeightMm ?? 35
  const overlap = input.overlapMm ?? 15
  const t = input.thicknessMm ?? 0.8
  const clearance = input.clearanceMm ?? 1
  const bleed = input.bleedMm ?? 3
  assertRange('直径 D', D, 40, 400)
  assertRange('筒身高 H', H, 40, 700)
  assertRange('盖高', lidH, 15, 250)
  assertRange('搭接', overlap, 8, 40)
  assertRange('材料厚度', t, 0.3, 3)
  assertRange('套合间隙', clearance, 0, 5)
  assertRange('出血', bleed, 0, 10)
  const circumference = round2(Math.PI * D)
  const bodyW = round2(circumference + overlap)
  const bodyH = round2(H + 2 * bleed)
  const body = sheet({
    partCode: 'TUBE_BODY',
    partName: '圆筒筒身展开',
    widthMm: bodyW,
    heightMm: bodyH,
    bleedPolygons: bleed > 0 ? [rectPolygon(-bleed, 0, bodyW + 2 * bleed, bodyH)] : [],
    cutPolygons: [rectPolygon(0, bleed, bodyW, H)],
    creases: [seg2(overlap, bleed, overlap, bleed + H)],
    glueAreas: [{ x: 0, y: bleed, width: overlap, height: H }],
    labels: [
      { x: overlap / 2, y: bodyH / 2, text: 'GLUE' },
      { x: overlap + circumference / 2, y: bodyH / 2, text: `CIRCUMFERENCE ${circumference}` },
    ],
    guides: [seg2(overlap + circumference / 4, bleed, overlap + circumference / 4, bleed + H), seg2(overlap + circumference / 2, bleed, overlap + circumference / 2, bleed + H), seg2(overlap + (circumference * 3) / 4, bleed, overlap + (circumference * 3) / 4, bleed + H)],
  })
  const cap = (partCode: string, partName: string, diameter: number, depth: number): DielineSheet => {
    const bandW = round2(Math.PI * diameter + overlap)
    const discSize = round2(diameter + 2 * Math.min(18, depth * 0.6))
    return sheet({
      partCode,
      partName,
      widthMm: Math.max(bandW, discSize),
      heightMm: round2(depth + discSize + 12),
      bleedPolygons: bleed > 0 ? [rectPolygon(-bleed, -bleed, Math.max(bandW, discSize) + 2 * bleed, depth + discSize + 12 + 2 * bleed)] : [],
      cutPolygons: [rectPolygon(0, 0, bandW, depth)],
      circles: [{ cx: discSize / 2, cy: depth + 12 + discSize / 2, r: discSize / 2, layer: 'CUT' }],
      creases: [seg2(overlap, 0, overlap, depth)],
      glueAreas: [{ x: 0, y: 0, width: overlap, height: depth }],
      labels: [
        { x: bandW / 2, y: depth / 2, text: `${partCode} BAND Ø${round2(diameter)}` },
        { x: discSize / 2, y: depth + 12 + discSize / 2, text: `${partCode} DISC` },
      ],
      guides: [{ from: pt2(discSize / 2 - diameter / 2, depth + 12 + discSize / 2), to: pt2(discSize / 2 + diameter / 2, depth + 12 + discSize / 2) }],
    })
  }
  const lidD = round2(D + 2 * t + clearance)
  const sheets = [body, cap('LID', '筒盖（围边+圆片）', lidD, lidH), cap('BASE', '筒底（围边+圆片）', D, Math.min(30, lidH))]
  return doc({
    templateId: 'tube_box',
    titleZh: '圆筒纸盒',
    titleEn: 'Round Tube Box',
    fileBase: `tube-box-${D}x${H}`,
    finishedSizeLabel: `Ø${D}×${H} mm / 盖高 ${lidH} mm`,
    sheets,
    warnings: [`材料厚 ${t} mm；卷筒搭接、圆片粘合边和盖体间隙 ${clearance} mm 待工厂工艺确认。`],
    meta: [
      { label: '筒身直径 / 高', value: `Ø${D} × ${H} mm` },
      { label: '筒身周长', value: `${circumference} mm` },
      { label: '盖体直径 / 高', value: `Ø${lidD} × ${lidH} mm` },
      { label: '部件', value: '筒身、筒盖、筒底' },
    ],
    shape: 'tube',
    lengthMm: D,
    widthMm: D,
    heightMm: H,
    lidDepthMm: lidH,
  })
}

export type TriangleBoxInput = {
  sideMm: number
  lengthMm: number
  thicknessMm?: number
  glueFlapMm?: number
  bleedMm?: number
}

export function buildTriangleBoxDieline(input: TriangleBoxInput): DielineDocument {
  const side = input.sideMm
  const length = input.lengthMm
  const t = input.thicknessMm ?? 0.6
  const glue = input.glueFlapMm ?? 12
  const bleed = input.bleedMm ?? 3
  assertRange('三角边长', side, 40, 400)
  assertRange('筒长 L', length, 60, 800)
  assertRange('纸厚', t, 0.25, 2)
  assertRange('粘口', glue, 8, 30)
  assertRange('出血', bleed, 0, 10)
  const flatW = round2(glue + 3 * side)
  const flatH = round2(length + 2 * bleed)
  const body = sheet({
    partCode: 'TRIANGLE_BODY',
    partName: '三角柱盒身展开',
    widthMm: flatW,
    heightMm: flatH,
    bleedPolygons: bleed > 0 ? [rectPolygon(-bleed, 0, flatW + 2 * bleed, flatH)] : [],
    cutPolygons: [rectPolygon(0, bleed, flatW, length)],
    creases: [0, 1, 2].map((index) => seg2(glue + index * side, bleed, glue + index * side, bleed + length)),
    glueAreas: [{ x: 0, y: bleed, width: glue, height: length }],
    labels: [
      { x: glue / 2, y: flatH / 2, text: 'GLUE' },
      ...[0, 1, 2].map((index) => ({ x: glue + side * (index + 0.5), y: flatH / 2, text: `FACE ${index + 1} ${side}` })),
    ],
  })
  const capH = round2((Math.sqrt(3) / 2) * side)
  const flap = Math.min(22, side * 0.28)
  const capW = round2(side + 2 * flap)
  const capSheet = (partCode: string, partName: string): DielineSheet => sheet({
    partCode,
    partName,
    widthMm: capW,
    heightMm: round2(capH + flap),
    bleedPolygons: bleed > 0 ? [rectPolygon(-bleed, -bleed, capW + 2 * bleed, capH + flap + 2 * bleed)] : [],
    cutPolygons: [[
      pt2(flap, capH + flap), pt2(flap + side, capH + flap), pt2(capW, capH),
      pt2(capW / 2, 0), pt2(0, capH),
    ]],
    creases: [
      seg2(flap, capH + flap, capW / 2, flap),
      seg2(flap + side, capH + flap, capW / 2, flap),
      seg2(flap, capH + flap, flap + side, capH + flap),
    ],
    glueAreas: [{ x: flap, y: capH, width: side, height: flap }],
    labels: [{ x: capW / 2, y: capH * 0.72, text: partCode }],
  })
  const sheets = [body, capSheet('END_CAP_A', '三角端盖 A'), capSheet('END_CAP_B', '三角端盖 B')]
  return doc({
    templateId: 'triangle_box',
    titleZh: '三角盒',
    titleEn: 'Triangular Prism Box',
    fileBase: `triangle-box-${side}x${length}`,
    finishedSizeLabel: `等边三角边 ${side} / 长 ${length} mm`,
    sheets,
    warnings: [`纸厚 ${t} mm；端盖粘合翼和三角转角压线补偿待工厂工艺确认。`],
    meta: [
      { label: '三角边长', value: `${side} mm` },
      { label: '盒长', value: `${length} mm` },
      { label: '展开尺寸', value: `${flatW} × ${flatH} mm` },
      { label: '部件', value: '三角柱盒身、两件端盖' },
    ],
    shape: 'triangle',
    lengthMm: side,
    widthMm: capH,
    heightMm: length,
  })
}
