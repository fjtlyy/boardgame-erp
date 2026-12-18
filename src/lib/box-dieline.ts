/**
 * 白卡盒参数化刀线几何（V1 预览）。
 *
 * 纯函数：输入盒型与成品尺寸，输出面板、刀线轮廓、压线、尺寸标注，
 * 以及可下载的 SVG / DXF。3D 预览复用同一份面板与铰链参数，
 * 避免刀线图和实物模型各算一套尺寸。
 *
 * 注意：默认粘口、插舌、防尘翼等参数是报价预览模板，
 * 生产前必须用工厂真实刀模校准。
 */

export type BoxType = 'tuck_end' | 'lock_bottom' | 'mailer'

export const BOX_TYPE_LABELS: Record<BoxType, string> = {
  tuck_end: '双插盒（顺插/反插纸卡盒）',
  lock_bottom: '扣底盒',
  mailer: '飞机盒',
}

export type DielineTemplate = BoxType | 'rigid' | 'card'

export const DIELINE_TEMPLATE_LABELS: Record<DielineTemplate, string> = {
  ...BOX_TYPE_LABELS,
  rigid: '天地盒',
  card: '卡牌',
}

export type Point = { x: number; y: number }
export type Segment = { from: Point; to: Point }

export type DielinePanel = {
  code: string
  name: string
  x: number
  y: number
  widthMm: number
  heightMm: number
  kind: 'body' | 'flap' | 'glue' | 'lid' | 'base'
}

export type DimensionAnnotation = {
  from: Point
  to: Point
  label: string
  orientation: 'horizontal' | 'vertical'
}

export type TuckStyle = 'reverse' | 'straight'

export type BoxDielineInput = {
  boxType: BoxType
  lengthMm: number
  widthMm: number
  heightMm: number
  thicknessMm?: number
  glueFlapMm?: number
  tongueMm?: number
  tuckStyle?: TuckStyle
}

export type BoxDieline = {
  boxType: BoxType
  tuckStyle: TuckStyle
  lengthMm: number
  widthMm: number
  heightMm: number
  thicknessMm: number
  glueFlapMm: number
  tongueMm: number
  dustFlapMm: number
  lockAllowanceMm: number
  sideFlapMm: number
  envelopeWidthMm: number
  envelopeHeightMm: number
  netAreaM2: number
  panels: DielinePanel[]
  cutOutline: Point[]
  creases: Segment[]
  dimensions: DimensionAnnotation[]
  warnings: string[]
}

const round2 = (n: number) => Math.round(n * 100) / 100
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n))
const p = (x: number, y: number): Point => ({ x: round2(x), y: round2(y) })
const seg = (x1: number, y1: number, x2: number, y2: number): Segment => ({
  from: p(x1, y1),
  to: p(x2, y2),
})

function polygonAreaM2(points: Point[]) {
  let sum = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    sum += a.x * b.y - b.x * a.y
  }
  return Math.abs(sum) / 2 / 1_000_000
}

function validate(input: BoxDielineInput) {
  const values = [
    ['长度 L', input.lengthMm, 30, 600],
    ['盒深 W', input.widthMm, 15, 500],
    ['高度 H', input.heightMm, 15, 400],
  ] as const
  for (const [label, value, min, max] of values) {
    if (!Number.isFinite(value) || value < min || value > max) {
      throw new Error(`${label}须在 ${min}–${max} mm 之间`)
    }
  }
  const thickness = input.thicknessMm ?? 0.5
  if (!Number.isFinite(thickness) || thickness < 0.1 || thickness > 3) {
    throw new Error('纸厚须在 0.1–3 mm 之间')
  }
}

function tuckLikeDieline(input: BoxDielineInput, lockBottom: boolean): BoxDieline {
  const tuckStyle: TuckStyle = input.tuckStyle === 'straight' ? 'straight' : 'reverse'
  const straightTuck = !lockBottom && tuckStyle === 'straight'
  const L = input.lengthMm
  const W = input.widthMm
  const H = input.heightMm
  const glue = input.glueFlapMm ?? clamp(W * 0.19, 12, 20)
  const tongue = input.tongueMm ?? clamp(W * 0.2, 12, 22)
  const dust = Math.max(18, L / 2 - 4)
  const lockAllowance = lockBottom ? clamp(W * 0.15, 8, 20) : 0
  const topDepth = W + tongue
  const bottomDepth = lockBottom ? W + lockAllowance : W + tongue
  const envelopeWidth = glue + 2 * W + 2 * L
  const envelopeHeight = topDepth + H + bottomDepth

  const x0 = 0
  const x1 = glue
  const x2 = glue + W
  const x3 = glue + W + L
  const x4 = glue + 2 * W + L
  const x5 = envelopeWidth
  const bodyTop = topDepth
  const bodyBottom = topDepth + H
  const dustTop = bodyTop - dust
  const dustBottom = bodyBottom + dust
  const tongueInset = Math.min(6, L * 0.07)

  const panels: DielinePanel[] = [
    { code: 'glue', name: '粘口', x: x0, y: bodyTop, widthMm: glue, heightMm: H, kind: 'glue' },
    { code: 'side_left', name: '侧面', x: x1, y: bodyTop, widthMm: W, heightMm: H, kind: 'body' },
    { code: 'front', name: '正面', x: x2, y: bodyTop, widthMm: L, heightMm: H, kind: 'body' },
    { code: 'side_right', name: '侧面', x: x3, y: bodyTop, widthMm: W, heightMm: H, kind: 'body' },
    { code: 'back', name: '背面', x: x4, y: bodyTop, widthMm: L, heightMm: H, kind: 'body' },
    {
      code: 'top_lid',
      name: '上盖',
      x: lockBottom ? x2 : x4,
      y: tongue,
      widthMm: L,
      heightMm: W,
      kind: 'lid',
    },
    {
      code: 'top_tongue',
      name: '上插舌',
      x: (lockBottom ? x2 : x4) + tongueInset,
      y: 0,
      widthMm: L - tongueInset * 2,
      heightMm: tongue,
      kind: 'flap',
    },
    { code: 'dust_top_left', name: '防尘翼', x: x1, y: dustTop, widthMm: W, heightMm: dust, kind: 'flap' },
    { code: 'dust_top_right', name: '防尘翼', x: x3, y: dustTop, widthMm: W, heightMm: dust, kind: 'flap' },
    {
      code: 'bottom',
      name: lockBottom ? '扣底' : '下盖',
      x: straightTuck ? x4 : x2,
      y: bodyBottom,
      widthMm: L,
      heightMm: lockBottom ? bottomDepth : W,
      kind: 'base',
    },
    ...(lockBottom
      ? []
      : [
          {
            code: 'bottom_tongue',
            name: '下插舌',
            x: (straightTuck ? x4 : x2) + tongueInset,
            y: bodyBottom + W,
            widthMm: L - tongueInset * 2,
            heightMm: tongue,
            kind: 'flap' as const,
          },
        ]),
    { code: 'dust_bottom_left', name: '防尘翼', x: x1, y: bodyBottom, widthMm: W, heightMm: dust, kind: 'flap' },
    { code: 'dust_bottom_right', name: '防尘翼', x: x3, y: bodyBottom, widthMm: W, heightMm: dust, kind: 'flap' },
  ]

  const notchRadius = Math.min(10, L * 0.14)
  const notchPoints = (
    centerX: number,
    edgeY: number,
    direction: 1 | -1,
    reverse = false,
  ) => {
    const points = Array.from({ length: 9 }, (_, index) => {
      const angle = Math.PI - (index / 8) * Math.PI
      return p(
        centerX + Math.cos(angle) * notchRadius,
        edgeY + direction * Math.sin(angle) * notchRadius,
      )
    })
    return reverse ? points.reverse() : points
  }
  const dustInset = Math.min(10, W * 0.12)
  const glueTaper = Math.min(5, H * 0.05)
  const reverseTuckOutline = [
    p(x0, bodyTop + glueTaper),
    p(x1, bodyTop),
    p(x1 + dustInset, dustTop),
    p(x2 - dustInset, dustTop),
    p(x2, bodyTop),
    ...notchPoints((x2 + x3) / 2, bodyTop, 1),
    p(x3, bodyTop),
    p(x3 + dustInset, dustTop),
    p(x4 - dustInset, dustTop),
    p(x4, bodyTop),
    p(x4, tongue),
    p(x4 + tongueInset, 0),
    p(x5 - tongueInset, 0),
    p(x5, tongue),
    p(x5, bodyBottom),
    ...notchPoints((x4 + x5) / 2, bodyBottom, -1, true),
    p(x4, bodyBottom),
    p(x4 - dustInset, dustBottom),
    p(x3 + dustInset, dustBottom),
    p(x3, bodyBottom),
    p(x3, bodyBottom + W),
    p(x3 - tongueInset, envelopeHeight),
    p(x2 + tongueInset, envelopeHeight),
    p(x2, bodyBottom + W),
    p(x2, bodyBottom),
    p(x2 - dustInset, dustBottom),
    p(x1 + dustInset, dustBottom),
    p(x1, bodyBottom),
    p(x0, bodyBottom - glueTaper),
  ]
  const straightTuckOutline = [
    p(x0, bodyTop + glueTaper),
    p(x1, bodyTop),
    p(x1 + dustInset, dustTop),
    p(x2 - dustInset, dustTop),
    p(x2, bodyTop),
    ...notchPoints((x2 + x3) / 2, bodyTop, 1),
    p(x3, bodyTop),
    p(x3 + dustInset, dustTop),
    p(x4 - dustInset, dustTop),
    p(x4, bodyTop),
    p(x4, tongue),
    p(x4 + tongueInset, 0),
    p(x5 - tongueInset, 0),
    p(x5, tongue),
    p(x5, bodyBottom + W),
    p(x5 - tongueInset, envelopeHeight),
    p(x4 + tongueInset, envelopeHeight),
    p(x4, bodyBottom + W),
    p(x4, bodyBottom),
    p(x4 - dustInset, dustBottom),
    p(x3 + dustInset, dustBottom),
    p(x3, bodyBottom),
    ...notchPoints((x2 + x3) / 2, bodyBottom, -1, true),
    p(x2, bodyBottom),
    p(x2 - dustInset, dustBottom),
    p(x1 + dustInset, dustBottom),
    p(x1, bodyBottom),
    p(x0, bodyBottom - glueTaper),
  ]
  const cutOutline = lockBottom ? [
    p(x0, bodyTop),
    p(x1, bodyTop),
    p(x1 + Math.min(10, W * 0.12), dustTop),
    p(x2 - Math.min(10, W * 0.12), dustTop),
    p(x2, bodyTop),
    p(x2, tongue),
    p(x2 + tongueInset, 0),
    p(x3 - tongueInset, 0),
    p(x3, tongue),
    p(x3, bodyTop),
    p(x3 + Math.min(10, W * 0.12), dustTop),
    p(x4 - Math.min(10, W * 0.12), dustTop),
    p(x4, bodyTop),
    p(x4, tongue),
    p(x4 + tongueInset, 0),
    p(x5 - tongueInset, 0),
    p(x5, tongue),
    p(x5, bodyBottom),
    p(x5, envelopeHeight),
    p(x4, envelopeHeight),
    p(x4, bodyBottom),
    p(x4 - Math.min(10, W * 0.12), dustBottom),
    p(x3 + Math.min(10, W * 0.12), dustBottom),
    p(x3, bodyBottom),
    p(x3, envelopeHeight),
    p(x2, envelopeHeight),
    p(x2, bodyBottom),
    p(x2 - Math.min(10, W * 0.12), dustBottom),
    p(x1 + Math.min(10, W * 0.12), dustBottom),
    p(x1, bodyBottom),
    p(x0, bodyBottom),
  ] : straightTuck ? straightTuckOutline : reverseTuckOutline

  const creases = [
    seg(x1, bodyTop, x1, bodyBottom),
    seg(x2, bodyTop, x2, bodyBottom),
    seg(x3, bodyTop, x3, bodyBottom),
    seg(x4, bodyTop, x4, bodyBottom),
    seg(x1, bodyTop, x5, bodyTop),
    seg(x1, bodyBottom, x5, bodyBottom),
    ...(lockBottom
      ? [seg(x2, tongue, x3, tongue), seg(x4, tongue, x5, tongue)]
      : [
          seg(x4, tongue, x5, tongue),
          straightTuck
            ? seg(x4, bodyBottom + W, x5, bodyBottom + W)
            : seg(x2, bodyBottom + W, x3, bodyBottom + W),
        ]),
  ]

  const dimensions: DimensionAnnotation[] = [
    { from: p(x0, -18), to: p(x1, -18), label: `${round2(glue)}`, orientation: 'horizontal' },
    { from: p(x1, -18), to: p(x2, -18), label: `${W} W`, orientation: 'horizontal' },
    { from: p(x2, -18), to: p(x3, -18), label: `${L} L`, orientation: 'horizontal' },
    { from: p(x3, -18), to: p(x4, -18), label: `${W} W`, orientation: 'horizontal' },
    { from: p(x4, -18), to: p(x5, -18), label: `${L} L`, orientation: 'horizontal' },
    { from: p(-20, 0), to: p(-20, bodyTop), label: `${round2(topDepth)} 盖+插舌`, orientation: 'vertical' },
    { from: p(-20, bodyTop), to: p(-20, bodyBottom), label: `${H} H`, orientation: 'vertical' },
    {
      from: p(-20, bodyBottom),
      to: p(-20, envelopeHeight),
      label: lockBottom ? `${round2(bottomDepth)} 扣底` : `${round2(bottomDepth)} 盖+插舌`,
      orientation: 'vertical',
    },
    {
      from: p(0, envelopeHeight + 20),
      to: p(envelopeWidth, envelopeHeight + 20),
      label: `展开总宽 ${round2(envelopeWidth)} mm`,
      orientation: 'horizontal',
    },
    {
      from: p(envelopeWidth + 22, 0),
      to: p(envelopeWidth + 22, envelopeHeight),
      label: `展开总高 ${round2(envelopeHeight)} mm`,
      orientation: 'vertical',
    },
  ]

  const warnings = ['报价预览模板：粘口、插舌和防尘翼参数生产前需工厂确认']
  if (H > W * 1.8) warnings.push('盒高明显大于盒宽，请确认纸张克重和挺度')
  if (L < 50 || W < 35) warnings.push('盒型尺寸较小，请确认糊盒机最小加工尺寸')

  return {
    boxType: input.boxType,
    tuckStyle,
    lengthMm: L,
    widthMm: W,
    heightMm: H,
    thicknessMm: input.thicknessMm ?? 0.5,
    glueFlapMm: round2(glue),
    tongueMm: round2(tongue),
    dustFlapMm: round2(dust),
    lockAllowanceMm: round2(lockAllowance),
    sideFlapMm: 0,
    envelopeWidthMm: round2(envelopeWidth),
    envelopeHeightMm: round2(envelopeHeight),
    netAreaM2: round2(polygonAreaM2(cutOutline) * 1_000_000) / 1_000_000,
    panels,
    cutOutline,
    creases,
    dimensions,
    warnings,
  }
}

function mailerDieline(input: BoxDielineInput): BoxDieline {
  const L = input.lengthMm
  const W = input.widthMm
  const H = input.heightMm
  const tongue = input.tongueMm ?? clamp(H * 0.55, 15, 35)
  const sideFlap = clamp(H * 0.75, 15, 45)
  const envelopeWidth = L + 2 * H + 2 * sideFlap
  const envelopeHeight = 2 * W + 2 * H + tongue

  const x0 = 0
  const x1 = sideFlap
  const x2 = sideFlap + H
  const x3 = sideFlap + H + L
  const x4 = sideFlap + 2 * H + L
  const x5 = envelopeWidth
  const y0 = 0
  const y1 = tongue
  const y2 = tongue + W
  const y3 = tongue + W + H
  const y4 = tongue + 2 * W + H
  const y5 = envelopeHeight

  const panels: DielinePanel[] = [
    { code: 'tongue', name: '前插舌', x: x2, y: y0, widthMm: L, heightMm: tongue, kind: 'flap' },
    { code: 'lid', name: '盒盖', x: x2, y: y1, widthMm: L, heightMm: W, kind: 'lid' },
    { code: 'lid_side_left', name: '盖侧翼', x: x1, y: y1, widthMm: H, heightMm: W, kind: 'flap' },
    { code: 'lid_side_right', name: '盖侧翼', x: x3, y: y1, widthMm: H, heightMm: W, kind: 'flap' },
    { code: 'back_wall', name: '后墙', x: x2, y: y2, widthMm: L, heightMm: H, kind: 'body' },
    { code: 'base', name: '盒底', x: x2, y: y3, widthMm: L, heightMm: W, kind: 'base' },
    { code: 'side_left', name: '左侧墙', x: x1, y: y3, widthMm: H, heightMm: W, kind: 'body' },
    { code: 'side_right', name: '右侧墙', x: x3, y: y3, widthMm: H, heightMm: W, kind: 'body' },
    { code: 'glue_left', name: '侧翼', x: x0, y: y3, widthMm: sideFlap, heightMm: W, kind: 'glue' },
    { code: 'glue_right', name: '侧翼', x: x4, y: y3, widthMm: sideFlap, heightMm: W, kind: 'glue' },
    { code: 'front_wall', name: '前墙', x: x2, y: y4, widthMm: L, heightMm: H, kind: 'body' },
  ]

  const cutOutline = [
    p(x2, y0),
    p(x3, y0),
    p(x3, y1),
    p(x4, y1),
    p(x4, y2),
    p(x3, y2),
    p(x3, y3),
    p(x5, y3),
    p(x5, y4),
    p(x3, y4),
    p(x3, y5),
    p(x2, y5),
    p(x2, y4),
    p(x0, y4),
    p(x0, y3),
    p(x2, y3),
    p(x2, y2),
    p(x1, y2),
    p(x1, y1),
    p(x2, y1),
  ]

  const creases = [
    seg(x2, y1, x3, y1),
    seg(x1, y1, x1, y2),
    seg(x2, y1, x2, y2),
    seg(x3, y1, x3, y2),
    seg(x4, y1, x4, y2),
    seg(x2, y2, x3, y2),
    seg(x2, y3, x3, y3),
    seg(x0, y3, x5, y3),
    seg(x0, y4, x5, y4),
    seg(x1, y3, x1, y4),
    seg(x2, y3, x2, y4),
    seg(x3, y3, x3, y4),
    seg(x4, y3, x4, y4),
  ]

  const dimensions: DimensionAnnotation[] = [
    { from: p(x0, -18), to: p(x1, -18), label: `${round2(sideFlap)}`, orientation: 'horizontal' },
    { from: p(x1, -18), to: p(x2, -18), label: `${H} H`, orientation: 'horizontal' },
    { from: p(x2, -18), to: p(x3, -18), label: `${L} L`, orientation: 'horizontal' },
    { from: p(x3, -18), to: p(x4, -18), label: `${H} H`, orientation: 'horizontal' },
    { from: p(x4, -18), to: p(x5, -18), label: `${round2(sideFlap)}`, orientation: 'horizontal' },
    { from: p(-20, y0), to: p(-20, y1), label: `${round2(tongue)} 插舌`, orientation: 'vertical' },
    { from: p(-20, y1), to: p(-20, y2), label: `${W} W`, orientation: 'vertical' },
    { from: p(-20, y2), to: p(-20, y3), label: `${H} H`, orientation: 'vertical' },
    { from: p(-20, y3), to: p(-20, y4), label: `${W} W`, orientation: 'vertical' },
    { from: p(-20, y4), to: p(-20, y5), label: `${H} H`, orientation: 'vertical' },
    {
      from: p(0, envelopeHeight + 20),
      to: p(envelopeWidth, envelopeHeight + 20),
      label: `展开总宽 ${round2(envelopeWidth)} mm`,
      orientation: 'horizontal',
    },
    {
      from: p(envelopeWidth + 22, 0),
      to: p(envelopeWidth + 22, envelopeHeight),
      label: `展开总高 ${round2(envelopeHeight)} mm`,
      orientation: 'vertical',
    },
  ]

  return {
    boxType: input.boxType,
    tuckStyle: 'reverse',
    lengthMm: L,
    widthMm: W,
    heightMm: H,
    thicknessMm: input.thicknessMm ?? 0.5,
    glueFlapMm: 0,
    tongueMm: round2(tongue),
    dustFlapMm: 0,
    lockAllowanceMm: 0,
    sideFlapMm: round2(sideFlap),
    envelopeWidthMm: round2(envelopeWidth),
    envelopeHeightMm: round2(envelopeHeight),
    netAreaM2: round2(polygonAreaM2(cutOutline) * 1_000_000) / 1_000_000,
    panels,
    cutOutline,
    creases,
    dimensions,
    warnings: ['报价预览模板：飞机盒侧翼和锁扣参数生产前需工厂确认'],
  }
}

export function buildBoxDieline(input: BoxDielineInput): BoxDieline {
  validate(input)
  if (input.boxType === 'mailer') return mailerDieline(input)
  return tuckLikeDieline(input, input.boxType === 'lock_bottom')
}

export type CardDielineInput = {
  widthMm: number
  heightMm: number
  radiusMm: number
  bleedMm?: number
  safeMm?: number
}

export type CardDieline = {
  widthMm: number
  heightMm: number
  radiusMm: number
  bleedMm: number
  safeMm: number
  bleedWidthMm: number
  bleedHeightMm: number
  bleedRadiusMm: number
  safeWidthMm: number
  safeHeightMm: number
  safeRadiusMm: number
  warnings: string[]
}

export function buildCardDieline(input: CardDielineInput): CardDieline {
  const bleed = input.bleedMm ?? 3
  const safe = input.safeMm ?? 3
  const checks = [
    ['卡牌宽度 W', input.widthMm, 20, 300],
    ['卡牌高度 H', input.heightMm, 20, 350],
    ['圆角 R', input.radiusMm, 0, Math.min(input.widthMm, input.heightMm) / 2],
    ['出血', bleed, 0, 15],
    ['安全边距', safe, 0, Math.max(0, Math.min(input.widthMm, input.heightMm) / 2 - 2)],
  ] as const
  for (const [label, value, min, max] of checks) {
    if (!Number.isFinite(value) || value < min || value > max) {
      throw new Error(`${label}须在 ${min}–${round2(max)} mm 之间`)
    }
  }
  return {
    widthMm: round2(input.widthMm),
    heightMm: round2(input.heightMm),
    radiusMm: round2(input.radiusMm),
    bleedMm: round2(bleed),
    safeMm: round2(safe),
    bleedWidthMm: round2(input.widthMm + bleed * 2),
    bleedHeightMm: round2(input.heightMm + bleed * 2),
    bleedRadiusMm: round2(input.radiusMm + bleed),
    safeWidthMm: round2(input.widthMm - safe * 2),
    safeHeightMm: round2(input.heightMm - safe * 2),
    safeRadiusMm: round2(Math.max(0, input.radiusMm - safe)),
    warnings: ['卡牌刀线预览：圆角和成品尺寸生产前请与现有刀模核对'],
  }
}

export type RigidBoxInput = {
  lengthMm: number
  widthMm: number
  heightMm: number
  boardThicknessMm: number
  turnInMm?: number
  bleedMm?: number
  clearanceMm?: number
}

export type RigidBoxPart = {
  part: 'lid' | 'base'
  lengthMm: number
  widthMm: number
  heightMm: number
  turnInMm: number
  tabMm: number
  bleedMm: number
  safeMm: number
  envelopeWidthMm: number
  envelopeHeightMm: number
  panels: DielinePanel[]
  cutOutline: Point[]
  bleedOutline: Point[]
  creases: Segment[]
  dimensions: DimensionAnnotation[]
  warnings: string[]
}

export type RigidBoxDieline = {
  lid: RigidBoxPart
  base: RigidBoxPart
  boardThicknessMm: number
  clearancePerSideMm: number
  warnings: string[]
}

function rigidPart(
  part: 'lid' | 'base',
  L: number,
  W: number,
  H: number,
  turnIn: number,
  bleed: number,
): RigidBoxPart {
  const tab = Math.min(turnIn, Math.max(8, H - 4))
  const a = L / 2
  const b = W / 2
  const t = turnIn
  const tp = Math.min(2, t * 0.25, tab * 0.25)
  const flatW = L + 2 * H + 2 * t
  const flatH = W + 2 * H + 2 * t
  const centered: Array<[number, number]> = [
    [-a + tp, -b - H - t], [a - tp, -b - H - t], [a, -b - H],
    [a + tab, -b - H + tp], [a + tab, -b - tp], [a, -b],
    [a + H, -b], [a + H + t, -b + tp], [a + H + t, b - tp], [a + H, b],
    [a, b], [a + tab, b + tp], [a + tab, b + H - tp], [a, b + H],
    [a - tp, b + H + t], [-a + tp, b + H + t], [-a, b + H],
    [-a - tab, b + H - tp], [-a - tab, b + tp], [-a, b],
    [-a - H, b], [-a - H - t, b - tp], [-a - H - t, -b + tp], [-a - H, -b],
    [-a, -b], [-a - tab, -b - tp], [-a - tab, -b - H + tp], [-a, -b - H],
  ]
  const cutOutline = centered.map(([x, y]) => p(x + flatW / 2, y + flatH / 2))
  const bleedOutline = centered.map(([x, y]) =>
    p(
      flatW / 2 + (x * (flatW + bleed * 2)) / flatW,
      flatH / 2 + (y * (flatH + bleed * 2)) / flatH,
    ),
  )
  const x0 = t
  const x1 = t + H
  const x2 = t + H + L
  const x3 = t + 2 * H + L
  const y0 = t
  const y1 = t + H
  const y2 = t + H + W
  const y3 = t + 2 * H + W
  const centerName = part === 'lid' ? '天盖顶面' : '地盒底面'
  const panels: DielinePanel[] = [
    { code: 'center', name: centerName, x: x1, y: y1, widthMm: L, heightMm: W, kind: part === 'lid' ? 'lid' : 'base' },
    { code: 'back_wall', name: '后墙', x: x1, y: y0, widthMm: L, heightMm: H, kind: 'body' },
    { code: 'front_wall', name: '前墙', x: x1, y: y2, widthMm: L, heightMm: H, kind: 'body' },
    { code: 'left_wall', name: '左墙', x: x0, y: y1, widthMm: H, heightMm: W, kind: 'body' },
    { code: 'right_wall', name: '右墙', x: x2, y: y1, widthMm: H, heightMm: W, kind: 'body' },
    { code: 'turn_in_top', name: '包边', x: x1, y: 0, widthMm: L, heightMm: t, kind: 'flap' },
    { code: 'turn_in_bottom', name: '包边', x: x1, y: y3, widthMm: L, heightMm: t, kind: 'flap' },
    { code: 'turn_in_left', name: '包边', x: 0, y: y1, widthMm: t, heightMm: W, kind: 'flap' },
    { code: 'turn_in_right', name: '包边', x: x3, y: y1, widthMm: t, heightMm: W, kind: 'flap' },
  ]
  const creases = [
    seg(x1, y1, x2, y1), seg(x1, y2, x2, y2), seg(x1, y1, x1, y2), seg(x2, y1, x2, y2),
    seg(x1, y0, x2, y0), seg(x1, y3, x2, y3), seg(x0, y1, x0, y2), seg(x3, y1, x3, y2),
    seg(x1, y0, x1, y1), seg(x2, y0, x2, y1), seg(x1, y2, x1, y3), seg(x2, y2, x2, y3),
  ]
  const dimensions: DimensionAnnotation[] = [
    { from: p(0, -18), to: p(x0, -18), label: `${round2(t)} 包边`, orientation: 'horizontal' },
    { from: p(x0, -18), to: p(x1, -18), label: `${round2(H)} H`, orientation: 'horizontal' },
    { from: p(x1, -18), to: p(x2, -18), label: `${round2(L)} L`, orientation: 'horizontal' },
    { from: p(x2, -18), to: p(x3, -18), label: `${round2(H)} H`, orientation: 'horizontal' },
    { from: p(x3, -18), to: p(flatW, -18), label: `${round2(t)} 包边`, orientation: 'horizontal' },
    { from: p(-20, 0), to: p(-20, y0), label: `${round2(t)} 包边`, orientation: 'vertical' },
    { from: p(-20, y0), to: p(-20, y1), label: `${round2(H)} H`, orientation: 'vertical' },
    { from: p(-20, y1), to: p(-20, y2), label: `${round2(W)} W`, orientation: 'vertical' },
    { from: p(-20, y2), to: p(-20, y3), label: `${round2(H)} H`, orientation: 'vertical' },
    { from: p(-20, y3), to: p(-20, flatH), label: `${round2(t)} 包边`, orientation: 'vertical' },
    { from: p(0, flatH + 20), to: p(flatW, flatH + 20), label: `展开总宽 ${round2(flatW)} mm`, orientation: 'horizontal' },
    { from: p(flatW + 22, 0), to: p(flatW + 22, flatH), label: `展开总高 ${round2(flatH)} mm`, orientation: 'vertical' },
  ]
  return {
    part,
    lengthMm: round2(L),
    widthMm: round2(W),
    heightMm: round2(H),
    turnInMm: round2(t),
    tabMm: round2(tab),
    bleedMm: round2(bleed),
    safeMm: 3,
    envelopeWidthMm: round2(flatW),
    envelopeHeightMm: round2(flatH),
    panels,
    cutOutline,
    bleedOutline,
    creases,
    dimensions,
    warnings: ['天地盒为包纸展开预览，不含灰板芯板/V槽刀线，生产前需工厂确认'],
  }
}

export function buildRigidBoxDieline(input: RigidBoxInput): RigidBoxDieline {
  const turnIn = input.turnInMm ?? 15
  const bleed = input.bleedMm ?? 3
  const checks = [
    ['天盖长度 L', input.lengthMm, 40, 500],
    ['天盖宽度 W', input.widthMm, 40, 400],
    ['天盖高度 H', input.heightMm, 15, 200],
    ['灰板厚度', input.boardThicknessMm, 0.8, 4],
    ['包边', turnIn, 8, 30],
    ['出血', bleed, 0, 10],
  ] as const
  for (const [label, value, min, max] of checks) {
    if (!Number.isFinite(value) || value < min || value > max) {
      throw new Error(`${label}须在 ${min}–${max} mm 之间`)
    }
  }
  const bt = input.boardThicknessMm
  const clearancePerSideMm = Math.max(0, input.clearanceMm ?? 0.5)
  const lid = rigidPart('lid', input.lengthMm, input.widthMm, input.heightMm, turnIn, bleed)
  const base = rigidPart(
    'base',
    input.lengthMm - bt * 2 - clearancePerSideMm * 2,
    input.widthMm - bt * 2 - clearancePerSideMm * 2,
    input.heightMm - bt,
    turnIn,
    bleed,
  )
  return {
    lid,
    base,
    boardThicknessMm: round2(bt),
    clearancePerSideMm,
    warnings: [
      '地盒按灰板厚度与每边 0.5mm 滑动间隙自动计算',
      '天地盒为包纸展开预览，不含灰板芯板/V槽刀线，生产前需工厂确认',
    ],
  }
}


function escapeXml(text: string) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

type SvgDieline = {
  envelopeWidthMm: number
  envelopeHeightMm: number
  panels: DielinePanel[]
  cutOutline: Point[]
  bleedOutline?: Point[]
  creases: Segment[]
  dimensions: DimensionAnnotation[]
}

function renderDielineSvg(dieline: SvgDieline, heading: string, subtitle: string) {
  const margin = 58
  const width = dieline.envelopeWidthMm + margin * 2
  const height = dieline.envelopeHeightMm + margin * 2 + 34
  const ox = margin
  const oy = margin + 34
  const X = (x: number) => round2(ox + x)
  const Y = (y: number) => round2(oy + y)
  const outline = dieline.cutOutline.map((point) => `${X(point.x)},${Y(point.y)}`).join(' ')

  const panels = dieline.panels
    .map(
      (panel) => `
    <rect x="${X(panel.x)}" y="${Y(panel.y)}" width="${panel.widthMm}" height="${panel.heightMm}" fill="${panel.kind === 'glue' ? 'url(#glueHatch)' : '#f7fbff'}" stroke="none"/>
    <text x="${X(panel.x + panel.widthMm / 2)}" y="${Y(panel.y + panel.heightMm / 2)}" class="panel-label">${escapeXml(panel.name)}</text>`,
    )
    .join('')

  const creases = dieline.creases
    .map(
      (line) =>
        `<line x1="${X(line.from.x)}" y1="${Y(line.from.y)}" x2="${X(line.to.x)}" y2="${Y(line.to.y)}"/>`,
    )
    .join('')

  const dimensions = dieline.dimensions
    .map((dim) => {
      const x1 = X(dim.from.x)
      const y1 = Y(dim.from.y)
      const x2 = X(dim.to.x)
      const y2 = Y(dim.to.y)
      const mx = (x1 + x2) / 2
      const my = (y1 + y2) / 2
      const text =
        dim.orientation === 'horizontal'
          ? `<text x="${mx}" y="${my - 4}" class="dim-label">${escapeXml(dim.label)}</text>`
          : `<text x="${mx - 5}" y="${my}" class="dim-label" transform="rotate(-90 ${mx - 5} ${my})">${escapeXml(dim.label)}</text>`
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" marker-start="url(#arrow)" marker-end="url(#arrow)"/>${text}`
    })
    .join('')

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${height}mm" viewBox="0 0 ${width} ${height}">
  <defs>
    <marker id="arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
      <path d="M0,0 L7,3.5 L0,7 z" fill="#111827"/>
    </marker>
    <pattern id="glueHatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect width="5" height="5" fill="#e8f7ee"/>
      <line x1="0" y1="0" x2="0" y2="5" stroke="#159947" stroke-width="0.8"/>
    </pattern>
    <style>
      text { font-family: Arial, "Microsoft YaHei", sans-serif; fill: #111827; }
      .title { font-size: 15px; font-weight: 700; }
      .subtitle { font-size: 9px; fill: #b91c1c; font-weight: 700; }
      .panel-label { font-size: 8px; text-anchor: middle; dominant-baseline: middle; }
      .dim-label { font-size: 8px; font-weight: 600; text-anchor: middle; }
    </style>
  </defs>
  <rect width="${width}" height="${height}" fill="white"/>
  <g id="INFO">
    <text x="18" y="24" class="title">${escapeXml(heading)}</text>
    <text x="18" y="40" class="subtitle">${escapeXml(subtitle)}</text>
  </g>
  <g id="PANELS">${panels}</g>
  ${dieline.bleedOutline ? `<g id="BLEED"><polygon points="${dieline.bleedOutline.map((point) => `${X(point.x)},${Y(point.y)}`).join(' ')}" fill="none" stroke="#0284c7" stroke-width="0.55"/></g>` : ''}
  <g id="CUT"><polygon points="${outline}" fill="none" stroke="#e00000" stroke-width="0.8" stroke-linejoin="round"/></g>
  <g id="CREASE" stroke="#0066cc" stroke-width="0.55" stroke-dasharray="4 2.5">${creases}</g>
  <g id="DIMENSION" stroke="#111827" stroke-width="0.4">${dimensions}</g>
</svg>`
}

export function dielineToSvg(dieline: BoxDieline, title?: string) {
  return renderDielineSvg(
    dieline,
    title ?? `${BOX_TYPE_LABELS[dieline.boxType]} ${dieline.lengthMm}×${dieline.widthMm}×${dieline.heightMm} mm`,
    `报价预览：生产前需工厂确认 · 单位 mm · 展开 ${dieline.envelopeWidthMm}×${dieline.envelopeHeightMm} mm`,
  )
}

export function rigidPartToSvg(rigid: RigidBoxDieline, part: RigidBoxPart) {
  const name = part.part === 'lid' ? '天地盒天盖' : '天地盒地盒'
  return renderDielineSvg(
    part,
    `${name} ${part.lengthMm}×${part.widthMm}×${part.heightMm} mm`,
    `包纸展开预览：灰板 ${rigid.boardThicknessMm}mm · 包边 ${part.turnInMm}mm · 出血 ${part.bleedMm}mm · 生产前需工厂确认`,
  )
}

export function cardToSvg(card: CardDieline) {
  const margin = 58
  const width = card.bleedWidthMm + margin * 2
  const height = card.bleedHeightMm + margin * 2 + 34
  const cx = width / 2
  const cy = margin + 34 + card.bleedHeightMm / 2
  const rect = (w: number, h: number, r: number, attrs: string) =>
    `<rect x="${round2(cx - w / 2)}" y="${round2(cy - h / 2)}" width="${w}" height="${h}" rx="${r}" ry="${r}" ${attrs}/>`
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${height}mm" viewBox="0 0 ${width} ${height}">
  <defs><style>text{font-family:Arial,"Microsoft YaHei",sans-serif;fill:#111827}.title{font-size:15px;font-weight:700}.subtitle{font-size:9px;fill:#b91c1c;font-weight:700}.label{font-size:8px;font-weight:600;text-anchor:middle}</style></defs>
  <rect width="${width}" height="${height}" fill="white"/>
  <g id="INFO"><text x="18" y="24" class="title">卡牌 ${card.widthMm}×${card.heightMm} mm R${card.radiusMm}</text><text x="18" y="40" class="subtitle">出血 ${card.bleedWidthMm}×${card.bleedHeightMm} mm · 安全 ${card.safeWidthMm}×${card.safeHeightMm} mm · 生产前与刀模核对</text></g>
  <g id="BLEED">${rect(card.bleedWidthMm, card.bleedHeightMm, card.bleedRadiusMm, 'fill="#f0f9ff" stroke="#0284c7" stroke-width="0.55"')}</g>
  <g id="CUT">${rect(card.widthMm, card.heightMm, card.radiusMm, 'fill="white" stroke="#e00000" stroke-width="0.8"')}</g>
  <g id="SAFE">${rect(card.safeWidthMm, card.safeHeightMm, card.safeRadiusMm, 'fill="none" stroke="#15803d" stroke-width="0.55" stroke-dasharray="4 2.5"')}</g>
  <g id="DIMENSION" stroke="#111827" stroke-width="0.4">
    <line x1="${cx - card.widthMm / 2}" y1="${cy - card.bleedHeightMm / 2 - 14}" x2="${cx + card.widthMm / 2}" y2="${cy - card.bleedHeightMm / 2 - 14}"/>
    <line x1="${cx + card.bleedWidthMm / 2 + 14}" y1="${cy - card.heightMm / 2}" x2="${cx + card.bleedWidthMm / 2 + 14}" y2="${cy + card.heightMm / 2}"/>
  </g>
  <text x="${cx}" y="${cy - card.bleedHeightMm / 2 - 18}" class="label">${card.widthMm} mm</text>
  <text x="${cx + card.bleedWidthMm / 2 + 20}" y="${cy}" class="label" transform="rotate(-90 ${cx + card.bleedWidthMm / 2 + 20} ${cy})">${card.heightMm} mm</text>
  <text x="${cx}" y="${cy}" class="label">SAFE ${card.safeWidthMm}×${card.safeHeightMm} mm</text>
</svg>`
}


type DxfDieline = SvgDieline & { info: string }

function renderDielineDxf(dieline: DxfDieline) {
  const lines: string[] = []
  const pair = (code: number, value: string | number) => {
    lines.push(String(code), String(value))
  }
  const line = (layer: string, a: Point, b: Point) => {
    pair(0, 'LINE')
    pair(8, layer)
    pair(10, a.x)
    pair(20, -a.y)
    pair(30, 0)
    pair(11, b.x)
    pair(21, -b.y)
    pair(31, 0)
  }
  const text = (layer: string, x: number, y: number, height: number, value: string) => {
    pair(0, 'TEXT')
    pair(8, layer)
    pair(10, x)
    pair(20, -y)
    pair(30, 0)
    pair(40, height)
    pair(1, value)
  }

  pair(0, 'SECTION')
  pair(2, 'HEADER')
  pair(9, '$INSUNITS')
  pair(70, 4) // millimetres
  pair(0, 'ENDSEC')
  pair(0, 'SECTION')
  pair(2, 'ENTITIES')

  dieline.bleedOutline?.forEach((point, index, points) => {
    line('BLEED', point, points[(index + 1) % points.length])
  })
  dieline.cutOutline.forEach((point, index) => {
    line('CUT', point, dieline.cutOutline[(index + 1) % dieline.cutOutline.length])
  })
  dieline.creases.forEach((crease) => line('CREASE', crease.from, crease.to))
  dieline.dimensions.forEach((dim) => {
    line('DIMENSION', dim.from, dim.to)
    text(
      'DIMENSION',
      (dim.from.x + dim.to.x) / 2,
      (dim.from.y + dim.to.y) / 2 - 3,
      5,
      dim.label.replace(/[^\x20-\x7E]/g, ''),
    )
  })
  text(
    'INFO',
    0,
    -42,
    7,
    dieline.info,
  )

  pair(0, 'ENDSEC')
  pair(0, 'EOF')
  return `${lines.join('\n')}\n`
}


export function dielineToDxf(dieline: BoxDieline) {
  return renderDielineDxf({
    ...dieline,
    info: `${dieline.boxType.toUpperCase()} ${dieline.lengthMm}x${dieline.widthMm}x${dieline.heightMm} mm PREVIEW ONLY`,
  })
}

export function rigidPartToDxf(part: RigidBoxPart) {
  return renderDielineDxf({
    ...part,
    info: `RIGID ${part.part.toUpperCase()} ${part.lengthMm}x${part.widthMm}x${part.heightMm} mm WRAP PREVIEW ONLY`,
  })
}

export function cardToDxf(card: CardDieline) {
  const rounded = (w: number, h: number, r: number) => {
    const points: Point[] = []
    const corners = [
      [w / 2 - r, -h / 2 + r, -90],
      [w / 2 - r, h / 2 - r, 0],
      [-w / 2 + r, h / 2 - r, 90],
      [-w / 2 + r, -h / 2 + r, 180],
    ] as const
    for (const [cx, cy, start] of corners) {
      for (let i = 0; i <= 8; i++) {
        const angle = ((start + i * 11.25) * Math.PI) / 180
        points.push(p(cx + Math.cos(angle) * r, cy + Math.sin(angle) * r))
      }
    }
    return points
  }
  const bleed = rounded(card.bleedWidthMm, card.bleedHeightMm, card.bleedRadiusMm)
  const cut = rounded(card.widthMm, card.heightMm, card.radiusMm)
  const safe = rounded(card.safeWidthMm, card.safeHeightMm, card.safeRadiusMm)
  const shift = (points: Point[]) =>
    points.map((point) => p(point.x + card.bleedWidthMm / 2, point.y + card.bleedHeightMm / 2))
  return renderDielineDxf({
    envelopeWidthMm: card.bleedWidthMm,
    envelopeHeightMm: card.bleedHeightMm,
    panels: [],
    bleedOutline: shift(bleed),
    cutOutline: shift(cut),
    creases: safe.map((point, index) => {
      const a = shift([point])[0]
      const b = shift([safe[(index + 1) % safe.length]])[0]
      return { from: a, to: b }
    }),
    dimensions: [
      { from: p(card.bleedMm, -14), to: p(card.bleedMm + card.widthMm, -14), label: `${card.widthMm} mm`, orientation: 'horizontal' },
      { from: p(card.bleedWidthMm + 14, card.bleedMm), to: p(card.bleedWidthMm + 14, card.bleedMm + card.heightMm), label: `${card.heightMm} mm`, orientation: 'vertical' },
    ],
    info: `CARD ${card.widthMm}x${card.heightMm} R${card.radiusMm} mm PREVIEW ONLY`,
  })
}
