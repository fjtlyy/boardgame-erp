/**
 * 已有卡牌刀模：型号解析与尺寸匹配（纯函数，单位 mm）。
 *
 * 匹配规则（界面/助手共用同一逻辑）：
 * - 精确：宽高一致为同向精确；宽高互换为横竖互换精确（刀模可旋转使用，单独标注）。
 * - 无精确时给「前后最接近」：先按长短边排序比较（旋转等价），
 *   较小 = 两边均不大于目标、面积最接近的一组尺寸；
 *   较大 = 两边均不小于目标、面积最接近的一组尺寸。
 *   若某一侧没有完全包络的尺寸（如一边大一边小），按面积最接近兜底并标注。
 * - 同组尺寸的全部型号一起列出（含圆角/把数/国产进口备注）。
 */

export type CardDie = {
  id?: string
  model: string
  widthMm: number
  heightMm: number
  cornerRadiusMm: number | null
  note: string
  active: boolean
}

export type ParsedDieModel = Omit<CardDie, 'id' | 'active'>

const SIZE_RE = /(\d+(?:\.\d+)?)\s*[xX×*＊]\s*(\d+(?:\.\d+)?)/

/** 解析刀模型号：63X88R3进口刀2把 / 70X120R2(国产) / 76X1272把(=76x127,2把) */
export function parseDieModel(raw: string): ParsedDieModel | null {
  const model = raw.trim()
  const m = model.match(/^(\d+(?:\.\d+)?)\s*[xX×*＊]\s*(\d+(?:\.\d+)?)\s*(.*)$/)
  if (!m) return null
  const widthMm = Number(m[1])
  let heightMm = Number(m[2])
  let rest = (m[3] ?? '').trim()
  // 76X1272把：高与把数粘连（127 + 2把）。高 >300 且紧跟「把」时拆末位为把数。
  if (heightMm > 300 && rest.startsWith('把') && Number.isInteger(heightMm)) {
    const s = String(heightMm)
    heightMm = Number(s.slice(0, -1))
    rest = `${s.slice(-1)}${rest}`
  }
  if (!(widthMm > 0 && widthMm <= 1000 && heightMm > 0 && heightMm <= 1000)) return null
  const corner = rest.match(/R\s*(\d+(?:\.\d+)?)/i)
  return {
    model,
    widthMm,
    heightMm,
    cornerRadiusMm: corner ? Number(corner[1]) : null,
    note: rest,
  }
}

/** 解析用户输入的卡牌尺寸：63x88 / 63×88 / 63*88 / 63 x 88mm */
export function parseCardSizeInput(raw: string): { widthMm: number; heightMm: number } | null {
  const m = raw.match(SIZE_RE)
  if (!m) return null
  const widthMm = Number(m[1])
  const heightMm = Number(m[2])
  if (!(widthMm >= 5 && widthMm <= 1000 && heightMm >= 5 && heightMm <= 1000)) return null
  return { widthMm, heightMm }
}

export type DieMatchGroup = {
  /** 该组尺寸（按型号原始宽高展示取组内第一个的宽高，长短边排序后比较） */
  widthMm: number
  heightMm: number
  dies: CardDie[]
  /** 与目标长短边的差值 mm（较小为负、较大为正） */
  shortSideDiffMm: number
  longSideDiffMm: number
  /** true=两边完全包络（较小两边都不大于/较大两边都不小于），false=面积兜底 */
  enveloping: boolean
}

export type DieMatchResult =
  | { kind: 'exact'; widthMm: number; heightMm: number; sameOrientation: CardDie[]; swapped: CardDie[] }
  | {
      kind: 'nearest'
      widthMm: number
      heightMm: number
      smaller: DieMatchGroup | null
      larger: DieMatchGroup | null
    }

const EPS = 0.001
const sorted = (w: number, h: number): [number, number] => (w <= h ? [w, h] : [h, w])
const area = (w: number, h: number) => w * h

function groupBySortedSize(dies: CardDie[]): Map<string, CardDie[]> {
  const map = new Map<string, CardDie[]>()
  for (const d of dies) {
    const [s, l] = sorted(d.widthMm, d.heightMm)
    const key = `${s}x${l}`
    const arr = map.get(key) ?? []
    arr.push(d)
    map.set(key, arr)
  }
  return map
}

function toGroup(
  dies: CardDie[],
  target: [number, number],
  enveloping: boolean,
): DieMatchGroup {
  const [s, l] = sorted(dies[0]!.widthMm, dies[0]!.heightMm)
  return {
    widthMm: dies[0]!.widthMm,
    heightMm: dies[0]!.heightMm,
    dies,
    shortSideDiffMm: round2(s - target[0]),
    longSideDiffMm: round2(l - target[1]),
    enveloping,
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

export function matchDies(
  size: { widthMm: number; heightMm: number },
  dies: readonly CardDie[],
): DieMatchResult {
  const active = dies.filter((d) => d.active)
  const { widthMm: w, heightMm: h } = size
  const sameOrientation = active.filter(
    (d) => Math.abs(d.widthMm - w) < EPS && Math.abs(d.heightMm - h) < EPS,
  )
  const swapped =
    Math.abs(w - h) < EPS
      ? []
      : active.filter(
          (d) => Math.abs(d.widthMm - h) < EPS && Math.abs(d.heightMm - w) < EPS,
        )
  if (sameOrientation.length > 0 || swapped.length > 0) {
    return { kind: 'exact', widthMm: w, heightMm: h, sameOrientation, swapped }
  }

  const target = sorted(w, h)
  const targetArea = area(w, h)
  const groups = [...groupBySortedSize(active).values()]

  const pick = (side: 'smaller' | 'larger'): DieMatchGroup | null => {
    const candidates = groups
      .map((g) => {
        const [s, l] = sorted(g[0]!.widthMm, g[0]!.heightMm)
        return { g, s, l, a: area(s, l) }
      })
      .filter((c) => (side === 'smaller' ? c.a < targetArea - EPS : c.a > targetArea + EPS))
    if (candidates.length === 0) return null
    const enveloping = candidates.filter((c) =>
      side === 'smaller'
        ? c.s <= target[0] + EPS && c.l <= target[1] + EPS
        : c.s >= target[0] - EPS && c.l >= target[1] - EPS,
    )
    const pool = enveloping.length > 0 ? enveloping : candidates
    pool.sort((a, b) => {
      const da = Math.abs(a.a - targetArea)
      const db = Math.abs(b.a - targetArea)
      if (Math.abs(da - db) > EPS) return da - db
      const sideDiff = (c: typeof a) =>
        Math.abs(c.s - target[0]) + Math.abs(c.l - target[1])
      return sideDiff(a) - sideDiff(b)
    })
    return toGroup(pool[0]!.g, target, enveloping.length > 0)
  }

  return { kind: 'nearest', widthMm: w, heightMm: h, smaller: pick('smaller'), larger: pick('larger') }
}

/** 助手/提示文案共用：把匹配结果说成人话 */
export function describeDieMatch(result: DieMatchResult): string[] {
  const size = `${fmt(result.widthMm)}x${fmt(result.heightMm)}mm`
  if (result.kind === 'exact') {
    const lines = [`✅ ${size} 有现成刀模，可用现有刀模：`]
    for (const d of result.sameOrientation) lines.push(`· ${d.model}${dieSuffix(d)}`)
    for (const d of result.swapped) lines.push(`· ${d.model}${dieSuffix(d)}（横竖互换，旋转使用）`)
    return lines
  }
  const lines = [`⚠️ ${size} 没有完全适合的现成刀模，需新开刀模或改尺寸。最接近的前后尺寸：`]
  if (result.smaller) lines.push(`较小：${describeGroup(result.smaller)}`)
  else lines.push('较小：无（已是清单中最小一档）')
  if (result.larger) lines.push(`较大：${describeGroup(result.larger)}`)
  else lines.push('较大：无（已是清单中最大一档）')
  return lines
}

function describeGroup(g: DieMatchGroup): string {
  const models = g.dies.map((d) => `${d.model}${dieSuffix(d)}`).join('、')
  const diff = `短边 ${signed(g.shortSideDiffMm)}mm，长边 ${signed(g.longSideDiffMm)}mm`
  return `${fmt(g.widthMm)}x${fmt(g.heightMm)}mm（${diff}${g.enveloping ? '' : '，面积最接近'}）：${models}`
}

function dieSuffix(d: CardDie): string {
  const bits: string[] = []
  if (d.cornerRadiusMm != null && !/R/i.test(d.note)) bits.push(`圆角R${fmt(d.cornerRadiusMm)}`)
  if (d.note && !d.model.includes(d.note)) bits.push(d.note)
  return bits.length ? `（${bits.join('，')}）` : ''
}

function signed(n: number): string {
  return n > 0 ? `+${fmt(n)}` : fmt(n)
}

export function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : String(round2(n))
}
