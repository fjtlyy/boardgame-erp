/**
 * 卡牌印刷生产放数（加放/损耗）规则（用户 2026-12-19/20 确认）：
 *
 *   印刷数量 N + 生产放数 + 调机数量 = 订纸总数量
 *
 * - 印刷数量 N：成品对应的净印张（大张），不是套数、不是卡牌总张数。
 * - 调机数量只放印刷机上机调机所需数量：胶印按印刷面逐面计
 *   （每 CMYK 面 150 张，每面每组专色 +100 张；同一背面面数=
 *   正面版数+1，不同背面=正面版数+背面版数，不用「面数×上机
 *   次数」重复乘）。后道固定放数不计入调机数量。
 * - 生产放数 = 后道各工序固定放数 + 变动损耗 ceil(N × 最终变动率)，
 *   变动率按 N 阶梯
 *   递减，胶印基础率始终计入，后道按启用工序累加，再乘难度
 *   系数、加难度附加率。N<300 时生产放数保底 10 张（开关默认开）。
 * - 旧「1 万内 150、每专色 +100、超 1 万每档 +100」跑纸规则与
 *   旧按套数生产放数均被本公式替代，不再叠加。
 *
 * 阶梯费率与固定放数集中在本文件配置对象，后期改数值只改这里；
 * 参数主数据维护页未做，页面展示构成供核对。
 */

export type SpoilageProcessKey =
  | 'varnish'
  | 'lamination'
  | 'foil'
  | 'spot_uv'
  | 'emboss'
  | 'laser'
  | 'die_cut_sorting'

export type SpoilageDifficultyKey =
  | 'heavy_ink'
  | 'borderless'
  | 'thick_or_blackcore'
  | 'specialty_paper'
  | 'strict_quantity'

export const SPOILAGE_PROCESS_LABELS: Record<SpoilageProcessKey, string> = {
  varnish: '过油',
  lamination: '覆膜',
  foil: '烫金',
  spot_uv: '局UV',
  emboss: '压纹',
  laser: '镭射',
  die_cut_sorting: '模切理牌',
}

export const SPOILAGE_DIFFICULTY_LABELS: Record<SpoilageDifficultyKey, string> = {
  heavy_ink: '满版深色',
  borderless: '无白边出血',
  thick_or_blackcore: '黑芯/高克重纸',
  specialty_paper: '特种纸',
  strict_quantity: '严格足数',
}

/** N 阶梯上界（含）：≤1000 / 1001–5000 / 5001–20000 / >20000 */
export const SPOILAGE_TIER_LIMITS = [1000, 5000, 20000, Number.POSITIVE_INFINITY] as const

export const PRODUCTION_SPOILAGE_CONFIG = {
  /** 胶印调机：每 CMYK 印刷面固定张数 */
  offsetFixedPerCmykFace: 150,
  /** 胶印调机：每面每组专色追加张数 */
  offsetFixedPerSpotColorPerFace: 100,
  /** 后道各工序固定放数（计入生产放数；模切理牌合并一道） */
  postFixedSheets: {
    varnish: 30,
    lamination: 40,
    foil: 60,
    spot_uv: 60,
    emboss: 60,
    laser: 60,
    die_cut_sorting: 30,
  } satisfies Record<SpoilageProcessKey, number>,
  /** 胶印基础变动率（按 N 阶梯，始终计入） */
  offsetVarRates: [0.015, 0.012, 0.008, 0.005],
  /** 后道基础变动率（按 N 阶梯；模切理牌只取模切档，理牌不叠加） */
  postVarRates: {
    varnish: [0.01, 0.008, 0.005, 0.004],
    lamination: [0.01, 0.008, 0.005, 0.004],
    foil: [0.02, 0.015, 0.012, 0.008],
    spot_uv: [0.02, 0.015, 0.012, 0.008],
    emboss: [0.02, 0.015, 0.012, 0.008],
    laser: [0.02, 0.015, 0.012, 0.008],
    die_cut_sorting: [0.015, 0.01, 0.008, 0.005],
  } satisfies Record<SpoilageProcessKey, number[]>,
  /** 难度修正：附加率（百分点）与乘数 */
  difficultyAddRates: {
    heavy_ink: 0.01,
    borderless: 0.005,
    strict_quantity: 0.01,
  } as Partial<Record<SpoilageDifficultyKey, number>>,
  difficultyMultipliers: {
    thick_or_blackcore: 1.2,
    specialty_paper: 1.3,
  } as Partial<Record<SpoilageDifficultyKey, number>>,
  /** 小批量生产放数保底：N 小于该值时生产放数至少 minVarSpoilage 张 */
  minVarSpoilageBelowNetSheets: 300,
  minVarSpoilageSheets: 10,
} as const

export type SpoilageFace = {
  label: string
  /** 该面专色组数（CMYK 之外） */
  spotColorCount: number
}

export type ProductionSpoilageInput = {
  /** 印刷数量 N：净印张（大张） */
  netSheets: number
  /** 印刷面清单：正面各版 + 背面版（同一背面只一个背面面） */
  faces: SpoilageFace[]
  processes?: SpoilageProcessKey[]
  difficultyFlags?: SpoilageDifficultyKey[]
  /** N<300 生产放数保底 10 张开关，默认开 */
  minVarSpoilageEnabled?: boolean
}

export type ProductionSpoilageResult = {
  /** 印刷数量 N */
  netSheets: number
  /** 调机数量（仅印刷机上机调机，= offsetFixed） */
  fixedSpoilage: number
  /** 调机数量构成：胶印逐面 150 + 专色 100/面/组 */
  offsetFixed: number
  /** 生产放数·后道固定部分 */
  postFixed: number
  /** 基础变动率（胶印 + 后道，未含难度修正） */
  baseVarRate: number
  factorMult: number
  factorAdd: number
  /** 最终变动率 = baseVarRate × factorMult + factorAdd */
  finalVarRate: number
  /** 生产放数·变动损耗部分（向上取整，含小批量保底） */
  varSpoilage: number
  /** 生产放数 = 后道固定 + 变动损耗 */
  productionSpoilage: number
  /** 生产放数 + 调机数量 */
  totalSpoilage: number
  /** 订纸总数量 = N + 生产放数 + 调机数量 */
  totalSheets: number
  /** 综合损耗率 = totalSpoilage / N，保留 4 位小数 */
  overallSpoilageRate: number
  processes: SpoilageProcessKey[]
  difficultyFlags: SpoilageDifficultyKey[]
  /** 逐面调机构成（胶印部分） */
  faceFixed: Array<SpoilageFace & { sheets: number }>
  /** 生产放数·后道固定构成 */
  postFixedDetail: Array<{ process: SpoilageProcessKey; label: string; sheets: number }>
  /** 变动率构成（胶印/后道逐项） */
  varRateDetail: Array<{ key: string; label: string; rate: number }>
  /**
   * 生产放数逐工序明细（展示用）：每道后道 = 后道固定 + 按变动率
   * 占比分摊的变动张数，另列胶印变动；各行合计 = 生产放数。
   * 变动张数用最大余数法取整分摊，保证对账一致。
   */
  productionDetail: Array<{
    key: string
    label: string
    postFixedSheets: number
    varSheets: number
    totalSheets: number
  }>
}

function tierIndex(netSheets: number): number {
  const idx = SPOILAGE_TIER_LIMITS.findIndex((limit) => netSheets <= limit)
  return idx >= 0 ? idx : SPOILAGE_TIER_LIMITS.length - 1
}

export function calcProductionSpoilage(
  input: ProductionSpoilageInput,
): ProductionSpoilageResult {
  const { netSheets } = input
  if (!Number.isInteger(netSheets) || netSheets < 0) {
    throw new Error('印刷数量必须为非负整数')
  }
  const processes = [...new Set(input.processes ?? [])]
  const difficultyFlags = [...new Set(input.difficultyFlags ?? [])]
  const cfg = PRODUCTION_SPOILAGE_CONFIG

  const faceFixed = input.faces.map((f) => {
    if (!Number.isInteger(f.spotColorCount) || f.spotColorCount < 0) {
      throw new Error('专色数必须为非负整数')
    }
    return {
      ...f,
      sheets:
        cfg.offsetFixedPerCmykFace +
        f.spotColorCount * cfg.offsetFixedPerSpotColorPerFace,
    }
  })
  const offsetFixed = faceFixed.reduce((s, f) => s + f.sheets, 0)
  const postFixedDetail = processes.map((process) => ({
    process,
    label: SPOILAGE_PROCESS_LABELS[process],
    sheets: cfg.postFixedSheets[process],
  }))
  const postFixed = postFixedDetail.reduce((s, p) => s + p.sheets, 0)
  // 调机数量只含印刷机上机调机；后道固定全部计入生产放数。
  const fixedSpoilage = offsetFixed

  const tier = tierIndex(netSheets)
  const varRateDetail = [
    { key: 'offset', label: '胶印', rate: cfg.offsetVarRates[tier] },
    ...processes.map((process) => ({
      key: process,
      label: SPOILAGE_PROCESS_LABELS[process],
      rate: cfg.postVarRates[process][tier],
    })),
  ]
  const baseVarRate = varRateDetail.reduce((s, r) => s + r.rate, 0)

  let factorMult = 1
  let factorAdd = 0
  for (const flag of difficultyFlags) {
    factorAdd += cfg.difficultyAddRates[flag] ?? 0
    factorMult *= cfg.difficultyMultipliers[flag] ?? 1
  }
  const finalVarRate = baseVarRate * factorMult + factorAdd

  let varSpoilage = Math.ceil(netSheets * finalVarRate)
  if (
    (input.minVarSpoilageEnabled ?? true) &&
    netSheets > 0 &&
    netSheets < cfg.minVarSpoilageBelowNetSheets
  ) {
    varSpoilage = Math.max(varSpoilage, cfg.minVarSpoilageSheets)
  }

  const productionSpoilage = postFixed + varSpoilage
  // 变动张数按各工序变动率占比分摊（难度修正的增量同比例分摊），
  // 最大余数法取整：余数大者优先补 1，同余按构成顺序，保证合计
  // 恰等于变动损耗，逐工序明细合计恰等于生产放数。
  const varAlloc = new Map<string, number>()
  if (baseVarRate > 0 && varSpoilage > 0) {
    const raw = varRateDetail.map((d, i) => ({
      key: d.key,
      i,
      exact: (varSpoilage * d.rate) / baseVarRate,
    }))
    let assigned = 0
    for (const r of raw) {
      const floor = Math.floor(r.exact)
      varAlloc.set(r.key, floor)
      assigned += floor
    }
    const byRemainder = [...raw].sort(
      (a, b) => b.exact - Math.floor(b.exact) - (a.exact - Math.floor(a.exact)) || a.i - b.i,
    )
    for (let k = 0; assigned < varSpoilage && k < byRemainder.length; k++, assigned++) {
      varAlloc.set(byRemainder[k].key, (varAlloc.get(byRemainder[k].key) ?? 0) + 1)
    }
  }
  const productionDetail = [
    ...postFixedDetail.map((p) => {
      const varSheets = varAlloc.get(p.process) ?? 0
      return {
        key: p.process,
        label: p.label,
        postFixedSheets: p.sheets,
        varSheets,
        totalSheets: p.sheets + varSheets,
      }
    }),
    {
      key: 'offset',
      label: '胶印变动',
      postFixedSheets: 0,
      varSheets: varAlloc.get('offset') ?? 0,
      totalSheets: varAlloc.get('offset') ?? 0,
    },
  ]
  const totalSpoilage = fixedSpoilage + productionSpoilage
  return {
    netSheets,
    fixedSpoilage,
    offsetFixed,
    postFixed,
    baseVarRate,
    factorMult,
    factorAdd,
    finalVarRate,
    varSpoilage,
    productionSpoilage,
    totalSpoilage,
    totalSheets: netSheets + totalSpoilage,
    overallSpoilageRate:
      netSheets > 0 ? Math.round((totalSpoilage / netSheets) * 10000) / 10000 : 0,
    processes,
    difficultyFlags,
    faceFixed,
    postFixedDetail,
    varRateDetail,
    productionDetail,
  }
}

const PROCESS_KEYS = Object.keys(SPOILAGE_PROCESS_LABELS) as SpoilageProcessKey[]
const DIFFICULTY_KEYS = Object.keys(
  SPOILAGE_DIFFICULTY_LABELS,
) as SpoilageDifficultyKey[]

function textBag(values: Record<string, unknown> | null | undefined): string {
  if (!values) return ''
  const parts: string[] = []
  for (const key of [
    'finish', 'surfaceTreatment', 'paperType', 'paperName', 'remark', 'note',
    'printing', 'printNote', 'colorMode',
  ]) {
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

function explicitKeys<T extends string>(
  values: Record<string, unknown> | null | undefined,
  field: string,
  allowed: T[],
): T[] | null {
  const raw = values?.[field]
  if (!Array.isArray(raw)) return null
  return raw.filter((v): v is T => typeof v === 'string' && allowed.includes(v as T))
}

/**
 * 后道工序识别：显式 processes 数组（勾选）优先；否则从表面处理/
 * 规格文字识别过油、覆膜、烫金、局UV、压纹、镭射；模切理牌为
 * 卡牌默认工序始终启用。识别不了不默认加其他工序。
 */
export function detectSpoilageProcesses(input: {
  finish?: string | null
  values?: Record<string, unknown> | null
}): SpoilageProcessKey[] {
  const explicit = explicitKeys(input.values, 'processes', PROCESS_KEYS)
  const found = new Set<SpoilageProcessKey>(explicit ?? [])
  if (!explicit) {
    const text = `${input.finish ?? ''} ${textBag(input.values)}`
    const noFinish = /^(无|不覆膜|不上油|none)$/i.test((input.finish ?? '').trim())
    if (!noFinish) {
      if (/过油|水性油|哑油|光油|上油|专用油|varnish/i.test(text)) found.add('varnish')
      if (/覆膜|光膜|哑膜|亮膜|lamination/i.test(text)) found.add('lamination')
    }
    if (/烫金|烫银|烫箔|foil/i.test(text)) found.add('foil')
    if (/局\s*uv|局部\s*uv|spot\s*uv/i.test(text)) found.add('spot_uv')
    if (/压纹|压凹凸|emboss/i.test(text)) found.add('emboss')
    if (/镭射|激光|laser/i.test(text)) found.add('laser')
  }
  found.add('die_cut_sorting')
  return PROCESS_KEYS.filter((k) => found.has(k))
}

/**
 * 难度标签识别：显式 difficultyFlags 数组（勾选）优先；黑芯/≥350g
 * 从纸张识别，特种纸从纸名识别；满版深色、无白边、严格足数只认
 * 规格文字明写或勾选，默认不加。
 */
export function detectSpoilageDifficulty(input: {
  paperName?: string | null
  paperWeightGsm?: number | null
  values?: Record<string, unknown> | null
}): SpoilageDifficultyKey[] {
  const explicit = explicitKeys(input.values, 'difficultyFlags', DIFFICULTY_KEYS)
  const found = new Set<SpoilageDifficultyKey>(explicit ?? [])
  const text = `${input.paperName ?? ''} ${textBag(input.values)}`
  if (/黑芯|black\s*core/i.test(text) || (input.paperWeightGsm ?? 0) >= 350) {
    found.add('thick_or_blackcore')
  }
  if (/金银卡|珠光|特种|纹理纸|specialty/i.test(text)) {
    found.add('specialty_paper')
  }
  if (!explicit) {
    if (/满版深色|大面积纯黑|满版黑|heavy\s*ink/i.test(text)) found.add('heavy_ink')
    if (/无白边|borderless/i.test(text)) found.add('borderless')
    if (/严格足数|零短装|strict/i.test(text)) found.add('strict_quantity')
  }
  return DIFFICULTY_KEYS.filter((k) => found.has(k))
}

function pct(rate: number): string {
  return `${(rate * 100).toFixed(2).replace(/\.?0+$/, '')}%`
}

/** 构成汇总一行：印刷数量/生产放数/调机数量/订纸总数量 + 依据。 */
export function summarizeProductionSpoilage(r: ProductionSpoilageResult): string {
  const post = r.postFixedDetail.length
    ? `后道固定${r.postFixed}（${r.postFixedDetail.map((p) => `${p.label}${p.sheets}`).join('+')}）+`
    : ''
  const rates = r.varRateDetail.map((d) => `${d.label}${pct(d.rate)}`).join('+')
  const difficulty = r.difficultyFlags.length
    ? `，难度${r.difficultyFlags.map((f) => SPOILAGE_DIFFICULTY_LABELS[f]).join('、')}`
    : ''
  return (
    `印刷数量 ${r.netSheets.toLocaleString('zh-CN')} + 生产放数 ${r.productionSpoilage.toLocaleString('zh-CN')}` +
    `（${post}变动${r.varSpoilage}，变动率 ${pct(r.finalVarRate)}=${rates}${difficulty}）` +
    ` + 调机数量 ${r.fixedSpoilage.toLocaleString('zh-CN')}` +
    `（印刷机上机调机，胶印逐面${r.offsetFixed}）` +
    ` = 订纸总数量 ${r.totalSheets.toLocaleString('zh-CN')} 张`
  )
}

export type ProductionDetailRow = ProductionSpoilageResult['productionDetail'][number]

/**
 * 从候选/生成依据快照读生产放数逐工序明细（旧快照无此字段或
 * 合计与当前生产放数对不上时返回 null，页面不展示错位明细）。
 */
export function productionDetailFromSnapshot(
  spoilage: unknown,
  expectedProductionSheets?: number | null,
): ProductionDetailRow[] | null {
  if (!spoilage || typeof spoilage !== 'object') return null
  const detail = (spoilage as { productionDetail?: unknown }).productionDetail
  if (!Array.isArray(detail) || detail.length === 0) return null
  const rows: ProductionDetailRow[] = []
  for (const row of detail) {
    if (!row || typeof row !== 'object') return null
    const r = row as Record<string, unknown>
    if (
      typeof r.label !== 'string' ||
      typeof r.totalSheets !== 'number' ||
      !Number.isFinite(r.totalSheets)
    ) {
      return null
    }
    rows.push({
      key: typeof r.key === 'string' ? r.key : r.label,
      label: r.label,
      postFixedSheets: typeof r.postFixedSheets === 'number' ? r.postFixedSheets : 0,
      varSheets: typeof r.varSheets === 'number' ? r.varSheets : 0,
      totalSheets: r.totalSheets,
    })
  }
  const sum = rows.reduce((a, r) => a + r.totalSheets, 0)
  if (expectedProductionSheets != null && sum !== expectedProductionSheets) return null
  return rows
}

/** 逐工序明细一行小字：过油 40张 · 模切理牌 45张 · 胶印变动 15张 */
export function formatProductionDetail(rows: ProductionDetailRow[]): string {
  return rows
    .map((r) => `${r.label} ${r.totalSheets.toLocaleString('zh-CN')}张`)
    .join(' · ')
}
