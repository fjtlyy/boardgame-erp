/**
 * 上机跑纸（调机纸）规则（用户 2026-12-19 定）：
 * 按每个上机面（每版正面、每个背面版）分别计：
 * - 印数 ≤ 10,000：CMYK 跑纸 150 张；
 * - 每增加一个专色，多跑纸 100 张；
 * - 印数超过 10,000：每多 10,000 印（不足一档按一档）多跑纸 100 张。
 * 算例（CMYK 无专色）：8,000 印=150；8,000 印+1 专色=250；
 * 15,000 印=250；25,000 印=350；20,000 印=250；20,001 印=350。
 * 同一背面只出一个背面版时，背面跑纸只计一次（按背面总印数计档）。
 */

export const MAKEREADY_BASE_SHEETS = 150
export const MAKEREADY_PER_SPOT_COLOR = 100
export const MAKEREADY_PER_10K_OVER = 100
export const MAKEREADY_TIER_IMPRESSIONS = 10_000

export type MakereadyFace = {
  label: string
  impressions: number
  spotColorCount: number
  sheets: number
}

export function calcMakereadySheets(impressions: number, spotColorCount = 0): number {
  if (!Number.isFinite(impressions) || impressions <= 0) return 0
  if (!Number.isInteger(spotColorCount) || spotColorCount < 0) {
    throw new Error('专色数必须为非负整数')
  }
  const overTiers =
    impressions > MAKEREADY_TIER_IMPRESSIONS
      ? Math.ceil((impressions - MAKEREADY_TIER_IMPRESSIONS) / MAKEREADY_TIER_IMPRESSIONS)
      : 0
  return (
    MAKEREADY_BASE_SHEETS +
    spotColorCount * MAKEREADY_PER_SPOT_COLOR +
    overTiers * MAKEREADY_PER_10K_OVER
  )
}

export function makereadyFacesTotal(faces: MakereadyFace[]): number {
  return faces.reduce((sum, f) => sum + f.sheets, 0)
}

export type SpotColorCounts = {
  /** 正面专色数；null=规格提到专色但数量待确认 */
  front: number | null
  back: number | null
  pending: boolean
  basis: string
}

function intOrNull(v: unknown): number | null {
  const n = typeof v === 'string' ? Number(v) : v
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : null
}

function textFromValues(values: Record<string, unknown>): string {
  const parts: string[] = []
  for (const key of ['remark', 'note', 'printing', 'printNote']) {
    if (typeof values[key] === 'string') parts.push(values[key] as string)
  }
  const ext = values.extensions
  if (Array.isArray(ext)) {
    for (const n of ext) {
      if (!n || typeof n !== 'object') continue
      const o = n as Record<string, unknown>
      if (typeof o.name === 'string') parts.push(o.name)
      if (typeof o.value === 'string') parts.push(o.value)
    }
  }
  return parts.join(' ')
}

/**
 * 专色数解析：手工字段 spotColorCount（每面）/ spotColorCountFront|Back 优先；
 * 其次 colorMode 色数（5c=CMYK+1 专色）；其次规格文字「2个专色/专色×2/
 * Pantone 编号个数」。只写「专色」没写数量时 pending 待确认，不猜。
 */
export function parseSpotColorCounts(
  values: Record<string, unknown> | null | undefined,
): SpotColorCounts {
  if (!values) return { front: 0, back: 0, pending: false, basis: '未填专色，按 CMYK 计' }
  const perFace = intOrNull(values.spotColorCount)
  const frontExplicit = intOrNull(values.spotColorCountFront)
  const backExplicit = intOrNull(values.spotColorCountBack)
  if (perFace !== null || frontExplicit !== null || backExplicit !== null) {
    return {
      front: frontExplicit ?? perFace ?? 0,
      back: backExplicit ?? perFace ?? 0,
      pending: false,
      basis: '手工填写专色数',
    }
  }

  const colorMode =
    typeof values.colorMode === 'string' ? values.colorMode.trim().toLowerCase() : ''
  const text = `${colorMode} ${textFromValues(values)}`

  const counted =
    text.match(/(\d+)\s*个?\s*专色/) ?? text.match(/专色\s*[x×*]\s*(\d+)/i)
  if (counted) {
    const n = Number(counted[1])
    return { front: n, back: n, pending: false, basis: `规格文字写明 ${n} 个专色（按每面计）` }
  }
  const pantoneCodes = new Set(
    [...text.matchAll(/pantone\s*([0-9]{3,4}[a-z]?)/gi)].map((m) => m[1].toLowerCase()),
  )
  if (pantoneCodes.size > 0) {
    return {
      front: pantoneCodes.size,
      back: pantoneCodes.size,
      pending: false,
      basis: `规格文字 Pantone ${pantoneCodes.size} 个专色（按每面计）`,
    }
  }

  const cm = colorMode.match(/^(\d+)\s*c\s*[-+]\s*(\d+)\s*c$/)
  if (cm) {
    const front = Math.max(0, Number(cm[1]) - 4)
    const back = Math.max(0, Number(cm[2]) - 4)
    if (/专色|pantone/i.test(text) && front === 0 && back === 0) {
      return { front: null, back: null, pending: true, basis: '规格提到专色但未写数量，待确认' }
    }
    return {
      front,
      back,
      pending: false,
      basis: front || back ? `印刷色 ${colorMode} 含专色` : 'CMYK 无专色',
    }
  }
  if (/专色|pantone/i.test(text)) {
    return { front: null, back: null, pending: true, basis: '规格提到专色但未写数量，待确认' }
  }
  return { front: 0, back: 0, pending: false, basis: '未填专色，按 CMYK 计' }
}
