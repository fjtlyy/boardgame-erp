import { z } from 'zod'

import { resolveComponentKind } from './component-kind'
import { normalizeProductName } from './product-identity'
import {
  parseCardBackModeFromText,
  resolveCardBackMode,
  type CardBackMode,
} from './card-back-mode'

export { normalizeProductName } from './product-identity'

/**
 * 智能订单录入核心纯函数：历史检索打分/别名展开、一句话规则解析、
 * 大模型输出防编造校验、发给模型前的脱敏。
 * 不碰 DB 与网络，可单测；服务端编排在 src/server/smart-order-entry.ts。
 */

// ─── 历史商品卡片 ─────────────────────────────────────────────────────────────

export type HistoryComponent = {
  type: string
  alias: string | null
  values: Record<string, unknown>
  /** 受控种类码（kind_code）；历史旧数据可空，判断时 resolveComponentKind 映射 */
  kindCode?: string
}

export type HistoryProductCard = {
  productName: string | null
  orderId: string
  orderCode: string
  orderTitle: string
  orderDate: string
  customerId: string
  customerName: string
  sameCustomer: boolean
  sets: number | null
  currency: string
  totalAmount: number | null
  components: HistoryComponent[]
  summary: string
  score: number
  matchReasons: string[]
  /** 来源订单超过 6 个月，价格可能已变动 */
  stale: boolean
  /** 数据来源：商品库（erp.products，优先）/ 历史订单 / 商品模板兜底 */
  source?: 'history' | 'template' | 'product' | 'sample'
  /** source='product' 时的商品身份 id */
  productId?: string
}

export type AliasEntry = {
  kind: 'product' | 'customer'
  alias: string
  target: string
  customerId: string | null
  usageCount: number
}

/** 关键词分词：空白/逗号/顿号分隔，去空去重 */
export function tokenizeKeyword(keyword: string): string[] {
  const seen = new Set<string>()
  for (const t of keyword.split(/[\s,，、;；]+/)) {
    const v = t.trim()
    if (v) seen.add(v)
  }
  return [...seen]
}

/**
 * 别名展开：关键词命中别名时，把别名指向的目标词作为等价词加入。
 * 返回每个原始词对应的等价词组（组内任一命中即算该词命中，组间 AND）。
 */
export function expandKeywordTokens(
  keyword: string,
  aliases: AliasEntry[],
  customerId?: string | null,
): string[][] {
  const tokens = tokenizeKeyword(keyword)
  const productAliases = aliases.filter(
    (a) => a.kind === 'product' && (a.customerId === null || a.customerId === customerId),
  )
  return tokens.map((token) => {
    const group = [token]
    for (const a of productAliases) {
      if (a.alias.toLowerCase() === token.toLowerCase() && !group.includes(a.target)) {
        group.push(a.target)
      }
    }
    return group
  })
}

const ACCESSORY_TYPE_LABELS: Record<string, string> = {
  card: '卡牌',
  box: '盒子',
  custom: '自定义配件',
}

/** 配件摘要一行：卡牌 63x88 300g黑芯 哑膜 ×54张/套 */
export function componentSummary(c: HistoryComponent): string {
  const v = c.values ?? {}
  const label =
    c.alias ||
    (typeof v.alias === 'string' && v.alias) ||
    (typeof v.kindLabel === 'string' && v.kindLabel) ||
    ACCESSORY_TYPE_LABELS[c.type] ||
    c.type
  const parts: string[] = [label]
  if (c.type === 'card') {
    if (typeof v.sizeMm === 'string' && v.sizeMm) parts.push(v.sizeMm)
    if (typeof v.paperType === 'string' && v.paperType) parts.push(v.paperType)
    else if (typeof v.paperWeight === 'number') parts.push(`${v.paperWeight}gsm`)
    if (typeof v.finish === 'string' && v.finish) parts.push(v.finish)
    if (typeof v.quantity === 'number') parts.push(`×${v.quantity}张/套`)
  } else if (c.type === 'box') {
    if (typeof v.boxType === 'string' && v.boxType) parts.push(v.boxType)
    if (typeof v.outerSizeMm === 'string' && v.outerSizeMm) parts.push(v.outerSizeMm)
    if (typeof v.finish === 'string' && v.finish) parts.push(v.finish)
    if (typeof v.quantity === 'number') parts.push(`×${v.quantity}个/套`)
  } else {
    if (typeof v.sizeMm === 'string' && v.sizeMm) parts.push(v.sizeMm)
    if (Array.isArray(v.extensions)) {
      for (const node of v.extensions as Array<Record<string, unknown>>) {
        if (typeof node?.value === 'string' && node.value.trim()) parts.push(node.value.trim())
      }
    }
    if (typeof v.quantity === 'number') parts.push(`×${v.quantity}件/套`)
  }
  return parts.join(' ')
}

/** 商品可搜索文本：标题、商品名、配件别名/种类、纸张/工艺等 values 字符串 */
export function productSearchText(input: {
  orderTitle: string
  productName: string | null
  components: HistoryComponent[]
}): { nameText: string; aliasText: string; fullText: string } {
  const nameText = [input.productName ?? '', input.orderTitle].join(' ').toLowerCase()
  const aliasParts: string[] = []
  const valueParts: string[] = []
  for (const c of input.components) {
    aliasParts.push(c.alias ?? '', ACCESSORY_TYPE_LABELS[c.type] ?? c.type)
    for (const [k, val] of Object.entries(c.values ?? {})) {
      if (k === 'sku' || k === 'extensions') continue
      if (typeof val === 'string' && val.trim()) {
        valueParts.push(val)
        if (k === 'alias' || k === 'kindLabel') aliasParts.push(val)
      }
    }
  }
  const aliasText = aliasParts.join(' ').toLowerCase()
  return {
    nameText,
    aliasText,
    fullText: `${nameText} ${aliasText} ${valueParts.join(' ').toLowerCase()}`,
  }
}

export type HistoryCandidate = Omit<HistoryProductCard, 'score' | 'matchReasons' | 'stale' | 'summary'>

/**
 * 历史商品检索打分（纯函数）：多关键词组间 AND、组内等价词任一命中；
 * 同客户优先、商品名命中、别名命中、最近、使用次数加权。
 * 无关键词时只按客户+最近排序（选客户默认展示最近商品）。
 */
export function rankHistoryProducts(
  candidates: HistoryCandidate[],
  opts: {
    customerId?: string | null
    keyword?: string
    aliases?: AliasEntry[]
    usageByProductName?: Map<string, number>
    now?: Date
    limit?: number
  },
): HistoryProductCard[] {
  const now = opts.now ?? new Date()
  const groups = expandKeywordTokens(opts.keyword ?? '', opts.aliases ?? [], opts.customerId)
  const hasKeyword = groups.length > 0
  const out: HistoryProductCard[] = []

  for (const c of candidates) {
    const { nameText, aliasText, fullText } = productSearchText(c)
    let score = 0
    const reasons: string[] = []

    if (hasKeyword) {
      let allHit = true
      for (const group of groups) {
        const hitName = group.some((t) => nameText.includes(t.toLowerCase()))
        const hitAlias = group.some((t) => aliasText.includes(t.toLowerCase()))
        const hitFull = group.some((t) => fullText.includes(t.toLowerCase()))
        if (!hitFull) {
          allHit = false
          break
        }
        if (hitName) {
          score += 50
          reasons.push('商品名命中')
        } else if (hitAlias) {
          score += 30
          reasons.push('配件别名命中')
        } else {
          score += 10
          reasons.push('规格命中')
        }
        if (group.length > 1 && !fullText.includes(group[0].toLowerCase())) {
          reasons.push(`别名「${group[0]}」→「${group[1]}」`)
        }
      }
      if (!allHit) continue
    }

    if (opts.customerId && c.customerId === opts.customerId) {
      score += 100
      reasons.push('同客户')
    } else if (opts.customerId) {
      reasons.push('其他客户')
    }

    const ageDays = (now.getTime() - new Date(c.orderDate).getTime()) / 86_400_000
    if (ageDays <= 90) score += 20
    else if (ageDays <= 180) score += 10
    else if (ageDays <= 365) score += 5

    const usage = c.productName ? (opts.usageByProductName?.get(c.productName) ?? 0) : 0
    if (usage > 0) score += Math.min(usage, 10)

    out.push({
      ...c,
      sameCustomer: !!opts.customerId && c.customerId === opts.customerId,
      summary: c.components.map(componentSummary).join(' + '),
      score,
      matchReasons: [...new Set(reasons)],
      stale: ageDays > 183,
    })
  }

  out.sort((a, b) => b.score - a.score || b.orderDate.localeCompare(a.orderDate))
  return out.slice(0, opts.limit ?? 10)
}

// ─── 游戏名自动加载：填名称 → 最近一次同名商品全部数据 ─────────────────────────

export type GameNameMatch = {
  kind: 'exact' | 'fuzzy' | 'none'
  /** 精确命中时自动加载的最近一次数据；模糊/无命中为 null */
  autoLoad: HistoryProductCard | null
  /** 候选版本列表（精确时为全部同名版本，模糊时为相近商品），最近在前、同客户优先 */
  candidates: HistoryProductCard[]
}

function toCard(c: HistoryCandidate, customerId: string | null | undefined, now: Date, reasons: string[]): HistoryProductCard {
  const ageDays = (now.getTime() - new Date(c.orderDate).getTime()) / 86_400_000
  return {
    ...c,
    sameCustomer: !!customerId && c.customerId === customerId,
    summary: c.components.map(componentSummary).join(' + '),
    score: 0,
    matchReasons: reasons,
    stale: ageDays > 183,
    source: c.source ?? 'history',
  }
}

/** 同客户优先，其次最近一次 */
function byCustomerThenRecency(customerId: string | null | undefined) {
  return (a: HistoryCandidate, b: HistoryCandidate) => {
    const aSame = customerId && a.customerId === customerId ? 1 : 0
    const bSame = customerId && b.customerId === customerId ? 1 : 0
    if (aSame !== bSame) return bSame - aSame
    // 商品库优先，其次历史订单，模板兜底（同客户维度内）
    const rank = (c: HistoryCandidate) =>
      c.source === 'product' ? 0 : c.source === 'template' ? 2 : 1
    if (rank(a) !== rank(b)) return rank(a) - rank(b)
    return b.orderDate.localeCompare(a.orderDate)
  }
}

/**
 * 按游戏名称解析自动加载目标（纯函数）：
 * - 精确同名（或别名指向该商品名）：同客户最近一次优先，无同客户则跨客户最近一次，
 *   autoLoad 直接给出，界面无需再点带入；
 * - 无精确命中：模糊候选（名称互含/分词命中），按同客户、相近度、最近排序供点选；
 * - 都没有：none。
 * candidates 含历史订单与模板兜底（source='template'），历史优先于模板。
 */
export function resolveGameNameMatch(
  candidates: HistoryCandidate[],
  opts: {
    name: string
    customerId?: string | null
    aliases?: AliasEntry[]
    now?: Date
    limit?: number
  },
): GameNameMatch {
  const now = opts.now ?? new Date()
  const limit = opts.limit ?? 5
  const query = normalizeProductName(opts.name)
  if (!query) return { kind: 'none', autoLoad: null, candidates: [] }

  // 别名指向的商品名也算精确（客户专属别名只对该客户生效；未选客户时通用别名生效）
  const aliasTargets = new Set<string>()
  for (const a of opts.aliases ?? []) {
    if (a.kind !== 'product') continue
    if (a.customerId !== null && a.customerId !== opts.customerId) continue
    if (normalizeProductName(a.alias) === query) aliasTargets.add(normalizeProductName(a.target))
  }

  const named = candidates.filter((c) => c.productName && normalizeProductName(c.productName))
  const exact = named
    .filter((c) => {
      const n = normalizeProductName(c.productName as string)
      return n === query || aliasTargets.has(n)
    })
    .sort(byCustomerThenRecency(opts.customerId))

  if (exact.length > 0) {
    const cards = exact
      .slice(0, limit)
      .map((c) =>
        toCard(c, opts.customerId, now, [
          aliasTargets.has(normalizeProductName(c.productName as string)) && normalizeProductName(c.productName as string) !== query
            ? '别名精确命中'
            : '游戏名精确命中',
          ...(opts.customerId && c.customerId === opts.customerId ? ['同客户'] : ['其他客户']),
        ]),
      )
    return { kind: 'exact', autoLoad: cards[0], candidates: cards }
  }

  // 模糊：名称互含或分词全部命中名称；相近度 = 互含长度比
  const tokens = tokenizeKeyword(opts.name).map((t) => normalizeProductName(t))
  const fuzzy = named
    .map((c) => {
      const n = normalizeProductName(c.productName as string)
      let closeness = 0
      if (n.includes(query) || query.includes(n)) {
        closeness = Math.min(n.length, query.length) / Math.max(n.length, query.length)
      } else if (tokens.length > 0 && tokens.every((t) => n.includes(t))) {
        closeness = 0.5
      }
      return { c, closeness }
    })
    .filter((x) => x.closeness > 0)
    .sort((a, b) => {
      const aSame = opts.customerId && a.c.customerId === opts.customerId ? 1 : 0
      const bSame = opts.customerId && b.c.customerId === opts.customerId ? 1 : 0
      if (aSame !== bSame) return bSame - aSame
      if (a.closeness !== b.closeness) return b.closeness - a.closeness
      return b.c.orderDate.localeCompare(a.c.orderDate)
    })
    .slice(0, limit)
    .map(({ c }) =>
      toCard(c, opts.customerId, now, [
        '名称相近',
        ...(opts.customerId && c.customerId === opts.customerId ? ['同客户'] : ['其他客户']),
      ]),
    )

  if (fuzzy.length > 0) return { kind: 'fuzzy', autoLoad: null, candidates: fuzzy }
  return { kind: 'none', autoLoad: null, candidates: [] }
}

/** 深拷贝配件全部字段（卡牌/盒子/说明书等自定义配件），仅去掉实例 SKU */
export function cloneHistoryComponents(
  components: HistoryComponent[],
): Array<{ type: string; alias: string | null; values: Record<string, unknown>; kindCode: string }> {
  return components.map((c) => {
    const values = JSON.parse(JSON.stringify(c.values ?? {})) as Record<string, unknown>
    delete values.sku
    // 历史部件按 kind_code 归类（旧数据无码时按 kindLabel 映射，未知保留 custom）
    const kindCode = resolveComponentKind(c).kindCode
    return { type: c.type, alias: c.alias, values, kindCode }
  })
}

/** 把一张历史卡片转成可直接填入商品表单的草稿（套数+全部配件全字段） */
export function draftFromHistoryCard(card: HistoryProductCard): {
  name: string | null
  sets: number
  components: Array<{ type: string; alias: string | null; values: Record<string, unknown>; kindCode: string }>
} {
  return {
    name: card.productName,
    sets: card.sets ?? 1000,
    components: cloneHistoryComponents(card.components),
  }
}

/**
 * 自动加载决策（纯函数，供界面状态机与测试共用）：
 * - 无精确命中 → none；已加载同一来源 → skip（防重复触发）；
 * - 表单已有手动内容且与上次自动加载快照不一致 → confirm（不自动覆盖）；
 * - 其余（空白或仍是上次自动加载内容）→ load。
 */
export function decideGameNameAutoload(input: {
  match: GameNameMatch
  loadedSourceKey: string | null
  hasManualContent: boolean
}): 'load' | 'confirm' | 'skip' | 'none' {
  const target = input.match.autoLoad
  if (!target) return 'none'
  const key = `${target.orderId}:${target.productName ?? ''}`
  if (input.loadedSourceKey === key) return 'skip'
  if (input.hasManualContent) return 'confirm'
  return 'load'
}

export function gameNameSourceKey(card: HistoryProductCard): string {
  return `${card.orderId}:${card.productName ?? ''}`
}

// ─── 一句话录入：结构与来源标注 ───────────────────────────────────────────────

export type FieldSource = '原文' | '历史订单' | '默认值' | 'AI推断'

export type SmartComponentDraft = {
  type: string
  alias: string | null
  values: Record<string, unknown>
  kindCode?: string
}

export type SmartCardFields = {
  quantity: number | null
  sizeMm: string | null
  paperType: string | null
  paperWeight: number | null
  colorMode: string | null
  /** 同一背面/不同背面必选；原文未提及为 null，草稿标待确认不默认 */ 
  cardBackMode: CardBackMode | null
  spotColorCount: number | null
  finish: string | null
  roundedCorner: boolean | null
}

export type SmartBoxFields = {
  boxType: string | null
  outerSizeMm: string | null
  finish: string | null
  outerPaper: string | null
  paperWeight: number | null
  remark: string | null
}

export type SmartManualFields = {
  quantity: number | null
  sizeMm: string | null
  paperType: string | null
  paperWeight: number | null
  colorMode: string | null
  finish: string | null
  fold: string | null
  remark: string | null
}

/**
 * 一句话建单材质克重默认值（用户 2026-12-16 确认，可维护常量）：
 * 原文未注明材质/克重时才套用，来源标注「默认值」且确认页可改；
 * 原文注明时一律用原文值，默认值不得覆盖。
 */
export const SMART_MATERIAL_DEFAULTS = {
  /** 白卡盒子默认 300 克白卡纸 */
  boxWhiteCard: { paperWeight: 300, outerPaper: '300g白卡纸' },
  /** 卡牌默认 300 克铜版纸 */
  card: { paperWeight: 300, paperType: '300g铜版纸' },
  /** 说明书默认 128 克铜版纸 */
  manual: { paperWeight: 128, paperType: '128g铜版纸' },
} as const

export type SmartProductFields = {
  name: string | null
  sets: number | null
  card: SmartCardFields
  box: SmartBoxFields
  manual: SmartManualFields
}

export type SmartParseFields = {
  customerId: string | null
  customerNameHint: string | null
  title: string | null
  /** 兼容旧单商品调用方：始终镜像 products[0] */
  productName: string | null
  sets: number | null
  poNumber: string | null
  currency: string | null
  totalAmount: number | null
  expectedShipDate: string | null
  card: SmartCardFields
  box: SmartBoxFields
  manual: SmartManualFields
  /** 参照产品名：「规格和 POP 一样」中的 POP，无则 null（旧草稿 JSON 可缺省） */
  referenceProductName?: string | null
  /** 多商品订单的完整结构；单商品时长度为 1 或 0 */
  products: SmartProductFields[]
}

export type SmartProductDraft = {
  name: string | null
  sets: number
  components: SmartComponentDraft[]
}

export type SmartParseResult = {
  engine: 'rule' | 'llm'
  fields: SmartParseFields
  /** 兼容旧调用方：products[0] */
  product: SmartProductDraft | null
  /** 全部商品草稿（多商品订单逐个预填） */
  products: SmartProductDraft[]
  sources: Record<string, string>
  warnings: string[]
  /** 历史补全来源订单号（仅确实借用历史规格时标注） */
  historyOrderCode: string | null
  /** 逐商品历史引用来源（自身历史优先，参照产品兜底） */
  historySources?: ProductHistorySource[]
}

export type ProductHistorySource = {
  productName: string | null
  kind: 'own' | 'reference'
  orderCode: string
  orderDate: string
  stale: boolean
  /** kind='reference' 时的参照产品名 */
  referenceName?: string | null
  /** 规格来源层级：商品库 / 历史订单 / 模板 */
  source?: 'history' | 'template' | 'product' | 'sample'
}

export function emptySmartCard(): SmartCardFields {
  return {
    quantity: null,
    sizeMm: null,
    paperType: null,
    paperWeight: null,
    colorMode: null,
    cardBackMode: null,
    spotColorCount: null,
    finish: null,
    roundedCorner: null,
  }
}

export function emptySmartBox(): SmartBoxFields {
  return {
    boxType: null,
    outerSizeMm: null,
    finish: null,
    outerPaper: null,
    paperWeight: null,
    remark: null,
  }
}

export function emptySmartManual(): SmartManualFields {
  return {
    quantity: null,
    sizeMm: null,
    paperType: null,
    paperWeight: null,
    colorMode: null,
    finish: null,
    fold: null,
    remark: null,
  }
}

export function emptySmartProduct(name: string | null = null): SmartProductFields {
  return {
    name,
    sets: null,
    card: emptySmartCard(),
    box: emptySmartBox(),
    manual: emptySmartManual(),
  }
}

export function emptySmartFields(): SmartParseFields {
  return {
    customerId: null,
    customerNameHint: null,
    title: null,
    productName: null,
    sets: null,
    poNumber: null,
    currency: null,
    totalAmount: null,
    expectedShipDate: null,
    card: emptySmartCard(),
    box: emptySmartBox(),
    manual: emptySmartManual(),
    referenceProductName: null,
    products: [],
  }
}

/** 把 products[0] 镜像回旧单商品字段，保持既有调用方兼容 */
export function syncLegacySmartFields(fields: SmartParseFields): SmartParseFields {
  const first = fields.products[0]
  if (first) {
    fields.productName = first.name
    fields.sets = first.sets
    fields.card = first.card
    fields.box = first.box
    fields.manual = first.manual
  }
  return fields
}

export type CustomerRef = { id: string; code: string; name: string }

/** 在原文中匹配已有客户：名称/编号/客户别名子串命中，取最长命中防误配 */
export function matchCustomerInText(
  text: string,
  customers: CustomerRef[],
  aliases: AliasEntry[] = [],
): { customer: CustomerRef; matchedBy: string } | null {
  const lower = text.toLowerCase()
  const holder: { best: { customer: CustomerRef; matchedBy: string; len: number } | null } = {
    best: null,
  }
  const consider = (customer: CustomerRef, needle: string, by: string) => {
    const n = needle.trim()
    if (n.length < 2) return
    if (lower.includes(n.toLowerCase()) && (!holder.best || n.length > holder.best.len)) {
      holder.best = { customer, matchedBy: by, len: n.length }
    }
  }
  for (const c of customers) {
    consider(c, c.name, '客户名称')
    consider(c, c.code, '客户编号')
  }
  for (const a of aliases) {
    if (a.kind !== 'customer') continue
    const target = customers.find(
      (c) => c.name === a.target || c.code === a.target || c.id === a.customerId,
    )
    if (target) consider(target, a.alias, `客户别名「${a.alias}」`)
  }
  return holder.best ? { customer: holder.best.customer, matchedBy: holder.best.matchedBy } : null
}

// ─── 规则解析器（无模型时降级；金额等关键字段也由它本地提取） ─────────────────

function parseNumberToken(s: string): number {
  return Number(s.replace(/,/g, ''))
}

function isoDate(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null
  const dt = new Date(Date.UTC(y, m - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null
  return dt.toISOString().slice(0, 10)
}

const EN_MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
}


function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 商品名清洗：剥离标签前缀（游戏名称：/产品名称：/分别叫等）与标点残留。
 * 规则解析与 AI 输出两条路径共用，避免「，游戏名称：A」这类脏名落库，
 * 脏名还会导致逐商品数量按名匹配失败、被默认值覆盖。
 */
export function cleanProductName(raw: string): string {
  let name = raw.trim()
  for (let i = 0; i < 4; i += 1) {
    const next = name
      .replace(/^[\s,，、:：;；.。·\-—_]+/, '')
      .replace(/^[《“"「『]+/, '')
      .replace(
        /^(?:游戏名称|产品名称|商品名称|游戏名|产品名|商品名|名称|分别叫|分别是|分别为|分别|产品|商品|游戏)\s*[:：]?\s*/i,
        '',
      )
      .replace(/^(?:叫|是|为)\s*/, '')
      .trim()
    if (next === name) break
    name = next
  }
  return name.replace(/[》”"」』]+$/, '').replace(/[\s,，、:：;；.。]+$/, '').trim()
}

/**
 * 多商品名提取：游戏名称：A和B / 分别叫 A 和 B / 分别是 A、B / 《A》和《B》。
 * 名称可含空格与数字（如 CONNECTION 30），只按和/与/顿号拆分。
 */
export function extractMultiProductNames(text: string): string[] {
  const t = text.replace(/，/g, ',').replace(/；/g, ';').replace(/：/g, ':')
  const patterns = [
    /(?:游戏名称|产品名称|商品名称|游戏名|产品名|商品名)\s*:\s*([^。;\n]+)/,
    /(?:分别(?:叫|是|为)|产品(?:分别)?(?:叫|是|为|有)|商品(?:分别)?(?:叫|是|为|有))\s*([^。;\n]+)/,
    /(?:两个|两款|2个|2款)(?:产品|商品|游戏)\s*:?\s*([^。;\n]+)/,
  ]
  for (const re of patterns) {
    const m = t.match(re)
    if (!m) continue
    let chunk = m[1].split(/,?\s*(?:各|每(?:个|款)?\s*\d|每套|\d[\d,]*\s*套)/)[0]
    chunk = chunk.replace(/^(?:叫|是|为)\s*/, '')
    const names = chunk
      .split(/\s*(?:和|与|、|\/)\s*/)
      .map(cleanProductName)
      .filter((n) => n.length >= 2 && !/^(?:产品|商品|游戏|名称)$/.test(n))
    const unique = [...new Map(names.map((n) => [normalizeProductName(n), n])).values()]
    if (unique.length >= 2) return unique.slice(0, 20)
  }
  const quoted = [...t.matchAll(/《([^》]{2,60})》/g)].map((m) => cleanProductName(m[1]))
  const uniqueQuoted = [...new Map(quoted.map((n) => [normalizeProductName(n), n])).values()]
  return uniqueQuoted.length >= 2 ? uniqueQuoted.slice(0, 20) : []
}

/**
 * 参照产品提取：「规格和 POP 一样」「跟 POP 一样」「按 POP 的规格」
 * 「规格同 POP」「same specs as POP」。参照名只取紧邻的词组，
 * 不把整句吞进来；找不到返回 null。
 */
export function extractReferenceProductName(text: string): string | null {
  const t = text.replace(/，/g, ',').replace(/：/g, ':')
  const patterns = [
    /(?:规格|尺寸|工艺|配置)?\s*(?:和|与|跟)\s*[《“"「]?([^\s,，。;；:：、]{1,40}?)[》”"」]?\s*(?:的)?\s*(?:一样|相同|一致)/,
    /按\s*[《“"「]?([^\s,，。;；:：、]{1,40}?)[》”"」]?\s*(?:的)?\s*(?:规格|尺寸|工艺|配置)/,
    /(?:规格|尺寸|工艺)\s*(?:同|参照|参考)\s*[《“"「]?([^\s,，。;；:：、]{1,40}?)[》”"」]?(?=[\s,，。;；]|$)/,
    /same\s+(?:specs?|specifications?)\s+as\s+([A-Za-z0-9][A-Za-z0-9 _-]{0,40}?)(?=[\s,，。;；]|$)/i,
  ]
  for (const re of patterns) {
    const m = t.match(re)
    if (!m) continue
    const name = cleanProductName(m[1].replace(/(?:的)?(?:规格|尺寸|工艺|配置)$/, ''))
    if (
      name.length >= 1 &&
      !/^(?:盒子|卡片|卡牌|说明书|尺寸|规格|工艺|印刷|产品|商品|游戏|所有|全部)$/.test(name)
    ) {
      return name
    }
  }
  return null
}

/**
 * 产品数量列表提取：「OG 9,024 units Expansion: 7,080 units。80s: 8,000 units」
 * 或中文「甲产品 1000套，乙产品 2000套」。至少 2 项才算列表，
 * 避免把单商品句式误拆。名称清洗掉句首标签残留。
 */
export function extractProductQuantities(
  text: string,
): Array<{ name: string; sets: number }> {
  const t = text.replace(/，/g, ',').replace(/：/g, ':')
  const found: Array<{ name: string; sets: number }> = []
  const seen = new Set<string>()
  const push = (rawName: string, rawSets: string) => {
    let name = cleanProductName(rawName)
    // 剥离句首引导语残留（如「创建订单产品数量如下 OG」只剩 OG）
    name = name
      .replace(/^.*?(?:数量如下|如下|分别是|分别为|产品有|商品有|游戏有)\s*/i, '')
      .replace(/^(?:给|为)\s*\S+\s*(?:创建|做|下单).*$/i, '')
      .trim()
    const sets = parseNumberToken(rawSets)
    if (!name || name.length > 40 || !Number.isFinite(sets) || sets <= 0) return
    if (/^(?:units?|sets?|套|数量|规格|盒子|卡片|卡牌|说明书|订单|产品|商品|游戏)$/i.test(name)) return
    if (/(?:创建|订单|数量如下|规格|一样)/.test(name) && !/^[A-Za-z0-9 _-]+$/.test(name)) return
    const key = normalizeProductName(name)
    if (seen.has(key)) return
    seen.add(key)
    found.push({ name, sets })
  }

  // 英文/数字产品名 + units/sets（可带冒号，千分位逗号）
  const latinRe =
    /([A-Za-z][A-Za-z0-9_-]*(?:\s+[A-Za-z0-9][A-Za-z0-9_-]*){0,3})\s*:?\s*(\d[\d,]*)\s*(?:units?|sets?)\b/gi
  for (const m of t.matchAll(latinRe)) {
    // 名称里混入引导词时只取最后一段词组（如「如下 OG」→ OG 已由 push 清洗；
    // 「order OG」类取末词，避免把动词当产品名）
    const words = m[1].trim().split(/\s+/)
    const stop = new Set(['order', 'orders', 'product', 'products', 'quantity', 'following', 'as', 'the', 'a', 'an'])
    while (words.length > 1 && stop.has(words[0].toLowerCase())) words.shift()
    push(words.join(' '), m[2])
  }

  // 中文产品名 + 套：按标点分段，段首即产品名
  if (found.length < 2) {
    for (const segment of t.split(/[。;；\n,]/)) {
      const m = segment.match(
        /^\s*(?:产品|商品|游戏)?\s*([^\s:：]{2,30}?)\s*:?\s*(\d[\d,]*)\s*套/,
      )
      if (m) push(m[1], m[2])
    }
  }
  return found.length >= 2 ? found.slice(0, 20) : []
}

/**
 * 配件分段：按盒子/卡牌/说明书主标记切分原文，每段只提取本配件规格。
 * 连续逗号句式（无句号分隔）也靠下一个配件标记断段，禁止全文第一个
 * 尺寸/克重串到别的配件（如盒子 77x109x20 的前两维被当卡牌尺寸）。
 * 主标记只认配件名本身，盒型词（两头插盒）不作断段点，避免盒段被截断。
 */
export function accessorySegments(text: string): {
  box: string | null
  card: string | null
  manual: string | null
} {
  const t = text.replace(/，/g, ',').replace(/；/g, ';').replace(/：/g, ':')
  const markerRe =
    /(盒子|外盒|盒型|卡牌尺寸|卡牌规格|卡牌数量|卡牌是|卡牌为|卡牌:|牌组|说明书|manual|instruction)/gi
  type Kind = 'box' | 'card' | 'manual'
  const kindOf = (word: string): Kind =>
    /说明书|manual|instruction/i.test(word) ? 'manual' : /卡牌|牌组/.test(word) ? 'card' : 'box'
  const markers: Array<{ kind: Kind; index: number }> = []
  for (const m of t.matchAll(markerRe)) {
    if (m.index != null) markers.push({ kind: kindOf(m[1]), index: m.index })
  }
  const segmentFor = (kind: Kind): string | null => {
    // 卡牌段优先从「卡牌尺寸/规格」起，逐商品「卡牌数量」句不作段首
    const starts = markers.filter((x) => x.kind === kind)
    if (starts.length === 0) return null
    const start =
      kind === 'card'
        ? (starts.find((x) => /^卡牌(?:尺寸|规格|是|为|:)/.test(t.slice(x.index, x.index + 6))) ??
          starts[0])
        : starts[0]
    let end = t.length
    for (const marker of markers) {
      if (marker.index > start.index && marker.kind !== kind) {
        end = Math.min(end, marker.index)
      }
    }
    const sentenceEnd = t.slice(start.index).search(/[。;\n]/)
    if (sentenceEnd >= 0) end = Math.min(end, start.index + sentenceEnd)
    // 段尾若紧跟「两个产品都/各」等过渡词不影响提取，保留即可
    return t.slice(start.index, end)
  }
  return { box: segmentFor('box'), card: segmentFor('card'), manual: segmentFor('manual') }
}

/** 段内材质克重：300克白卡纸 / 300g铜版纸 / 蓝芯纸（无克重） */
function paperFromSegment(segment: string | null): {
  paperWeight: number | null
  paperKind: string | null
} {
  if (!segment) return { paperWeight: null, paperKind: null }
  const withWeight = segment.match(
    /(\d{2,4})\s*(?:gsm|g|克)\s*(白卡|黑芯|蓝芯|白芯|铜版|哑粉|双胶|牛皮|灰板)?(?:纸|卡)?/i,
  )
  const kindOnly = segment.match(/(白卡|黑芯|蓝芯|白芯|铜版|哑粉|双胶|牛皮)(?:纸|卡)/)
  return {
    paperWeight: withWeight ? Number(withWeight[1]) : null,
    paperKind: withWeight?.[2] ?? kindOnly?.[1] ?? null,
  }
}

function paperLabel(weight: number | null, kind: string | null): string | null {
  if (!kind) return null
  return weight ? `${weight}g${kind}纸` : `${kind}纸`
}

function finishFromSegment(segment: string): string | null {
  const m = segment.match(/(哑膜|光膜|亮膜|亮油|哑油|光油|UV|烫金|烫银|压纹|布纹|linen|matte|gloss)/i)
  if (!m) return null
  const map: Record<string, string> = { matte: '哑膜', gloss: '光膜', linen: '布纹' }
  return map[m[1].toLowerCase()] ?? m[1]
}


/** 单个游戏段内配件规格：只读本游戏段，禁止其他游戏尺寸/张数串入 */
export function parseProductSpecSegment(segment: string): {
  card: SmartCardFields; box: SmartBoxFields; manual: SmartManualFields
} {
  const card = emptySmartCard(); const box = emptySmartBox(); const manual = emptySmartManual()
  const markerRe = /(盒子|外盒|卡牌尺寸|卡牌规格|卡牌数量|卡牌是|卡牌为|卡牌:|牌组|说明书)/gi
  const markers = [...segment.matchAll(markerRe)].map((m) => ({ kind: /说明书/.test(m[1]) ? 'manual' : /卡牌|牌组/.test(m[1]) ? 'card' : 'box', index: m.index ?? 0 }))
  const segFor = (kind: string) => {
    const start = markers.find((x) => x.kind === kind)
    if (!start) return null
    const end = markers.filter((x) => x.index > start.index && x.kind !== kind).reduce((min, x) => Math.min(min, x.index), segment.length)
    return segment.slice(start.index, end)
  }
  const segs = { box: segFor('box'), card: segFor('card'), manual: segFor('manual') }
  const size3 = /(\d{2,4})\s*[x×*]\s*(\d{2,4})\s*[x×*]\s*(\d{2,4})\s*(?:mm)?/i
  const size2 = /(\d{2,4})\s*[x×*]\s*(\d{2,4})(?!\s*[x×*]\s*\d)\s*(?:mm)?/i
  if (segs.box) {
    const m = segs.box.match(size3); if (m) box.outerSizeMm = `${m[1]}x${m[2]}x${m[3]}`
    const type = segs.box.match(/(白卡两头插盒子?|两头插盒子?|天地盒|天地盖盒?|抽屉盒|磁吸盒|铁盒|木盒)/i) ?? segs.box.match(/(白卡插盒?|插盒)/i)
    if (type) box.boxType = type[1]
    box.finish = finishFromSegment(segs.box)
    const paper = paperFromSegment(segs.box)
    box.paperWeight = paper.paperWeight
    box.outerPaper = paperLabel(paper.paperWeight, paper.paperKind) ?? (/白卡/.test(segs.box) ? '白卡纸' : null)
    if (/四色印刷|CMYK/i.test(segs.box)) box.remark = '四色印刷'
  }
  if (segs.card) {
    const m = segs.card.match(size2); if (m) card.sizeMm = `${m[1]} x ${m[2]}`
    const q = segs.card.match(/每套(?:卡牌)?(?:张数|数量)?\s*(?:为|是|:)?\s*(\d+)\s*张/) ?? segs.card.match(/卡牌数量\s*(?:为|是|:)?\s*(\d+)\s*张/)
    if (q) card.quantity = Number(q[1])
    const paper = paperFromSegment(segs.card)
    card.paperWeight = paper.paperWeight
    card.paperType = paperLabel(paper.paperWeight, paper.paperKind)
    card.finish = finishFromSegment(segs.card)
    card.cardBackMode = parseCardBackModeFromText(segs.card)
    if (/四色双面|双面彩印|4c\s*[-+]\s*4c/i.test(segs.card)) card.colorMode = '4c-4c'
    else if (/四色印刷|CMYK/i.test(segs.card) && card.cardBackMode) card.colorMode = '4c-4c'
    else if (/4c\s*[-+]\s*1c|单面彩印/i.test(segs.card)) card.colorMode = '4c-1c'
  }
  if (segs.manual) {
    const m = segs.manual.match(size2); if (m) manual.sizeMm = `${m[1]} x ${m[2]}`
    const paper = paperFromSegment(segs.manual)
    manual.paperWeight = paper.paperWeight
    manual.paperType = paperLabel(paper.paperWeight, paper.paperKind)
    manual.fold = segs.manual.match(/(十字折|对折|三折|四折|风琴折|折页|折叠)/)?.[1] ?? null
    if (/四色双面|双面彩印|4c\s*[-+]\s*4c/i.test(segs.manual)) manual.colorMode = '4c-4c'
    else if (/四色印刷|CMYK/i.test(segs.manual)) manual.colorMode = '四色印刷'
    manual.finish = finishFromSegment(segs.manual)
  }
  return { card, box, manual }
}

/** 按游戏名出现位置切段；介绍句中的名单不作规格段首 */
export function productSpecSegments(text: string, names: string[]): Map<string, string> {
  const t = text.replace(/，/g, ',').replace(/：/g, ':')
  const starts: Array<{ name: string; index: number }> = []
  for (const name of names) {
    const re = new RegExp(escapeRegExp(name), 'gi')
    let chosen: number | null = null
    for (const m of t.matchAll(re)) {
      const after = t.slice(m.index, m.index + 80)
      if (/^\s*(?:的)?\s*(?:盒子|卡牌|说明书|规格|尺寸)/.test(after.slice(name.length))) { chosen = m.index; break }
    }
    if (chosen !== null) starts.push({ name, index: chosen })
  }
  starts.sort((a, b) => a.index - b.index)
  const out = new Map<string, string>()
  starts.forEach((st, i) => out.set(normalizeProductName(st.name), t.slice(st.index, starts[i + 1]?.index ?? t.length)))
  return out
}

export function parseOrderTextByRules(
  text: string,
  opts: { customers?: CustomerRef[]; aliases?: AliasEntry[]; now?: Date } = {},
): { fields: SmartParseFields; sources: Record<string, string>; warnings: string[] } {
  const fields = emptySmartFields()
  const sources: Record<string, string> = {}
  const warnings: string[] = []
  const now = opts.now ?? new Date()
  const t = text.replace(/，/g, ',').replace(/：/g, ':')

  const matched = matchCustomerInText(text, opts.customers ?? [], opts.aliases ?? [])
  if (matched) {
    fields.customerId = matched.customer.id
    fields.customerNameHint = matched.customer.name
    sources.customerId = `原文（${matched.matchedBy}）`
  } else {
    const hint = t.match(/(?:客人名字叫|客户名字叫|客人名称叫|客户名称叫|客人叫|客户叫)\s*([^\s,，。;；]{2,30})/i) ?? t.match(/(?:给|客户[:\s]*|customer[:\s]*)\s*([^\s,，。;；]{2,30}?)(?:做|下单|订|的订单|订单|,|\s|$)/i)
    if (hint) {
      fields.customerNameHint = hint[1].trim()
      warnings.push(`未匹配到已有客户「${fields.customerNameHint}」，请手动选择或新建客户`)
    }
  }

  // 套数：5000套 / 5,000 sets / 数量:5000
  const setsMatch =
    t.match(/(\d[\d,]*)\s*(?:套|sets?\b|units?\b)/i) ??
    t.match(/(?:数量|qty|quantity)\s*[:：]?\s*(\d[\d,]*)/i)
  if (setsMatch) {
    fields.sets = parseNumberToken(setsMatch[1])
    sources.sets = '原文'
  }

  // 每套张数
  const perSet =
    t.match(/每套\s*(\d+)\s*张/) ??
    t.match(/(\d+)\s*张\s*\/\s*套/) ??
    t.match(/(\d+)\s*cards?\s*(?:per|\/)\s*(?:set|deck)/i)
  if (perSet) {
    fields.card.quantity = Number(perSet[1])
    sources['card.quantity'] = '原文'
  }

  // 分段规格：盒子/卡牌/说明书各段只提取本配件尺寸、材质、工艺。
  // 无分段标记时才走全文兜底，且二维尺寸先剔除全部三维尺寸，
  // 禁止盒子三维尺寸的前两维被当成卡牌尺寸。
  const segments = accessorySegments(t)
  const size3Re = /(\d{2,4})\s*[x×*]\s*(\d{2,4})\s*[x×*]\s*(\d{2,4})\s*(?:mm)?/i
  const size2Re = /(\d{2,4})\s*[x×*]\s*(\d{2,4})(?!\s*[x×*]\s*\d)\s*(?:mm)?/i
  const boxSize = (segments.box ?? t).match(size3Re)
  if (boxSize) {
    fields.box.outerSizeMm = `${boxSize[1]}x${boxSize[2]}x${boxSize[3]}`
    sources['box.outerSizeMm'] = '原文'
  }
  const cardSizeText = segments.card ?? t.replace(new RegExp(size3Re.source, 'gi'), ' ')
  const cardSize = cardSizeText.match(size2Re)
  if (cardSize) {
    fields.card.sizeMm = `${cardSize[1]} x ${cardSize[2]}`
    sources['card.sizeMm'] = '原文'
  }

  // 材质克重分段归属：盒段克重归盒子、卡段归卡牌、说明书段归说明书
  const boxPaper = paperFromSegment(segments.box)
  if (boxPaper.paperWeight != null) {
    fields.box.paperWeight = boxPaper.paperWeight
    sources['box.paperWeight'] = '原文'
  }
  const boxPaperLabel = paperLabel(boxPaper.paperWeight, boxPaper.paperKind)
  if (boxPaperLabel) {
    fields.box.outerPaper = boxPaperLabel
    sources['box.outerPaper'] = '原文'
  }
  const cardPaper = paperFromSegment(segments.card)
  if (segments.card) {
    if (cardPaper.paperWeight != null) {
      fields.card.paperWeight = cardPaper.paperWeight
      sources['card.paperWeight'] = '原文'
    }
    const label = paperLabel(cardPaper.paperWeight, cardPaper.paperKind)
    if (label) {
      fields.card.paperType = label
      sources['card.paperType'] = '原文'
    }
  } else {
    // 无卡牌分段的简短句式（如「63x88，300gsm 蓝芯纸」）走全文提取
    const weight = t.match(/(\d{2,4})\s*(?:gsm|g\b|克)/i)
    if (weight && !segments.box) {
      fields.card.paperWeight = Number(weight[1])
      sources['card.paperWeight'] = '原文'
    }
    const paperKind = t.match(/(黑芯|蓝芯|白芯|铜版|哑粉|双胶|牛皮)(?:纸|卡)?/)
    if (paperKind && !segments.box) {
      fields.card.paperType = paperLabel(fields.card.paperWeight, paperKind[1])
      sources['card.paperType'] = '原文'
    } else if (/blue core/i.test(t)) {
      fields.card.paperType = paperLabel(fields.card.paperWeight, '蓝芯')
      sources['card.paperType'] = '原文'
    } else if (/black core/i.test(t)) {
      fields.card.paperType = paperLabel(fields.card.paperWeight, '黑芯')
      sources['card.paperType'] = '原文'
    }
  }
  const manualPaper = paperFromSegment(segments.manual)
  if (manualPaper.paperWeight != null) {
    fields.manual.paperWeight = manualPaper.paperWeight
    sources['manual.paperWeight'] = '原文'
  }
  const manualPaperLabel = paperLabel(manualPaper.paperWeight, manualPaper.paperKind)
  if (manualPaperLabel) {
    fields.manual.paperType = manualPaperLabel
    sources['manual.paperType'] = '原文'
  }

  // 印刷色：卡段优先判单双面；无卡段时全文判
  const colorText = segments.card ?? t
  if (/4c\s*\+\s*4c|双面彩印|两面印刷|双面印刷|double[- ]sided/i.test(colorText)) {
    fields.card.colorMode = '4c-4c'
    sources['card.colorMode'] = '原文'
  } else if (/4c\s*\+\s*1c|单面彩印|单面印刷/i.test(colorText)) {
    fields.card.colorMode = '4c-1c'
    sources['card.colorMode'] = '原文'
  } else if (/4c\s*\+\s*0c/i.test(colorText)) {
    fields.card.colorMode = '4c-0c'
    sources['card.colorMode'] = '原文'
  } else if (/CMYK/i.test(colorText)) {
    // 原文只说 CMYK 印刷、未说单双面：按四色双面预填，来源标注供核对
    fields.card.colorMode = '4c-4c'
    sources['card.colorMode'] = '原文（CMYK印刷，单双面请核对）'
  }

  const backMode = parseCardBackModeFromText(segments.card ?? t)
  if (backMode) {
    fields.card.cardBackMode = backMode
    sources['card.cardBackMode'] = '原文'
  }

  const spotText = segments.card ?? t
  const spotCounted =
    spotText.match(/(\d+)\s*个?\s*专色/) ?? spotText.match(/专色\s*[x×*]\s*(\d+)/i)
  if (spotCounted) {
    fields.card.spotColorCount = Number(spotCounted[1])
    sources['card.spotColorCount'] = '原文'
  } else {
    const pantone = new Set(
      [...spotText.matchAll(/pantone\s*([0-9]{3,4}[a-z]?)/gi)].map((m) =>
        m[1].toLowerCase(),
      ),
    )
    if (pantone.size > 0) {
      fields.card.spotColorCount = pantone.size
      sources['card.spotColorCount'] = '原文'
    }
  }

  const cardFinish = finishFromSegment(segments.card ?? t)
  if (cardFinish) {
    fields.card.finish = cardFinish
    sources['card.finish'] = '原文'
  }
  if (/圆角|rounded corners?/i.test(segments.card ?? t)) {
    fields.card.roundedCorner = true
    sources['card.roundedCorner'] = '原文'
  }

  const boxType = (segments.box ?? t).match(
    /(两头插盒子?|白卡两头插盒子?|天地盒|天地盖盒?|白卡插盒?|插盒|抽屉盒|磁吸盒|铁盒|木盒|tuck box|rigid box|drawer box|magnetic box|tin box)/i,
  )
  if (boxType) {
    fields.box.boxType = boxType[1]
    sources['box.boxType'] = '原文'
    if (!fields.box.outerPaper && /白卡/.test(boxType[1])) {
      fields.box.outerPaper = '白卡纸'
      sources['box.outerPaper'] = '原文'
    }
  }
  if (segments.box) {
    const f = finishFromSegment(segments.box)
    if (f) {
      fields.box.finish = f
      sources['box.finish'] = '原文'
    }
    if (/CMYK/i.test(segments.box)) {
      fields.box.remark = 'CMYK印刷'
      sources['box.remark'] = '原文'
    }
    if (!fields.box.outerPaper && /白卡/.test(segments.box)) {
      fields.box.outerPaper = '白卡纸'
      sources['box.outerPaper'] = '原文'
    }
  }
  if (segments.manual) {
    const mm = segments.manual.match(size2Re)
    if (mm) {
      fields.manual.sizeMm = `${mm[1]} x ${mm[2]}`
      sources['manual.sizeMm'] = '原文'
    }
    const fold = segments.manual.match(/(十字折|对折|三折|四折|风琴折|折页|折叠)/)
    if (fold) {
      fields.manual.fold = fold[1]
      sources['manual.fold'] = '原文'
    }
    if (/CMYK/i.test(segments.manual)) {
      fields.manual.colorMode = 'CMYK'
      sources['manual.colorMode'] = '原文'
    }
    const mf = finishFromSegment(segments.manual)
    if (mf) {
      fields.manual.finish = mf
      sources['manual.finish'] = '原文'
    }
    const qty =
      segments.manual.match(/(\d+|一|两|二)\s*张说明书|说明书\s*(\d+)\s*张/) ??
      // 「都有一张说明书」：数量在说明书标记之前，回看标记前 12 字
      t.match(/(\d+|一|两|二)\s*张说明书/)
    if (qty) {
      const raw = qty[1] ?? qty[2]
      fields.manual.quantity = raw === '一' ? 1 : raw === '两' || raw === '二' ? 2 : Number(raw)
      sources['manual.quantity'] = '原文'
    } else if (/一张说明书|说明书一张|每套.*说明书/.test(t)) {
      fields.manual.quantity = 1
      sources['manual.quantity'] = '原文'
    }
  }

  // PO 号
  const po = t.match(/\bPO\s*(?:no\.?|number|#|:)?\s*[:#]?\s*([A-Za-z0-9][A-Za-z0-9-]{2,63})/i)
  if (po) {
    fields.poNumber = po[1]
    sources.poNumber = '原文'
  }

  // 金额与币种：仅原文明确出现才填
  const amountPatterns: Array<{ re: RegExp; currency?: string }> = [
    { re: /\$\s*([\d,]+(?:\.\d{1,2})?)/, currency: 'USD' },
    { re: /€\s*([\d,]+(?:\.\d{1,2})?)/, currency: 'EUR' },
    { re: /¥\s*([\d,]+(?:\.\d{1,2})?)/, currency: 'CNY' },
    { re: /\b(USD|CNY|RMB|EUR|GBP|JPY)\s*([\d,]+(?:\.\d{1,2})?)/i },
    { re: /(?:金额|总价|报价|total|amount)\s*[:：]?\s*([\d,]+(?:\.\d{1,2})?)/i },
  ]
  for (const p of amountPatterns) {
    const m = t.match(p.re)
    if (!m) continue
    if (p.currency) {
      fields.totalAmount = parseNumberToken(m[1])
      fields.currency = p.currency
    } else if (/^(USD|CNY|RMB|EUR|GBP|JPY)$/i.test(m[1])) {
      fields.currency = m[1].toUpperCase() === 'RMB' ? 'CNY' : m[1].toUpperCase()
      fields.totalAmount = parseNumberToken(m[2])
    } else {
      fields.totalAmount = parseNumberToken(m[1])
    }
    sources.totalAmount = '原文'
    if (fields.currency) sources.currency = '原文'
    break
  }
  if (!fields.currency) {
    const cur = t.match(/\b(USD|CNY|RMB|EUR|GBP|JPY)\b/i)
    if (cur) {
      fields.currency = cur[1].toUpperCase() === 'RMB' ? 'CNY' : cur[1].toUpperCase()
      sources.currency = '原文'
    }
  }

  // 交期：绝对日期 / M月D日 / 下月D号 / 英文月
  let ship: string | null = null
  const abs = t.match(/(\d{4})\s*[-/年]\s*(\d{1,2})\s*[-/月]\s*(\d{1,2})\s*日?/)
  if (abs) ship = isoDate(Number(abs[1]), Number(abs[2]), Number(abs[3]))
  if (!ship) {
    const rel = t.match(/下个?月\s*(\d{1,2})\s*[号日]/)
    if (rel) {
      const y = now.getFullYear() + (now.getMonth() === 11 ? 1 : 0)
      const m = ((now.getMonth() + 1) % 12) + 1
      ship = isoDate(y, m, Number(rel[1]))
    }
  }
  if (!ship) {
    const md = t.match(/(?:交期|交货|出货|发货|ship(?:ping)?(?:\s*date)?|delivery)[^\d]{0,6}(\d{1,2})\s*月\s*(\d{1,2})\s*[号日]/i)
      ?? t.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[号日](?:交货|出货|发货|交)?/)
    if (md) {
      const y = now.getFullYear()
      ship = isoDate(y, Number(md[1]), Number(md[2]))
      if (ship && ship < now.toISOString().slice(0, 10)) {
        ship = isoDate(y + 1, Number(md[1]), Number(md[2]))
      }
    }
  }
  if (!ship) {
    const en = t.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(\d{4}))?/i)
    if (en) {
      const y = en[3] ? Number(en[3]) : now.getFullYear()
      ship = isoDate(y, EN_MONTHS[en[1].toLowerCase()], Number(en[2]))
      if (ship && !en[3] && ship < now.toISOString().slice(0, 10)) {
        ship = isoDate(y + 1, EN_MONTHS[en[1].toLowerCase()], Number(en[2]))
      }
    }
  }
  if (ship) {
    fields.expectedShipDate = ship
    sources.expectedShipDate = '原文'
  }

  // 参照产品：「规格和 POP 一样」——规格本身不在原文，服务端按历史引用补全
  fields.referenceProductName = extractReferenceProductName(text)
  if (fields.referenceProductName) sources.referenceProductName = '原文（参照产品）'

  // 商品名：产品数量列表优先（OG 9,024 units Expansion: 7,080 units…），
  // 其次多商品（分别叫 A 和 B），其次书名号/引号/「产品:」，最后品类词
  const productQuantities = extractProductQuantities(text)
  const multiNames = extractMultiProductNames(text)
  const named =
    t.match(/《([^》]{1,60})》/) ??
    t.match(
      /(?:游戏名称|产品名称|商品名称|产品|商品|product|item)\s*[:：]\s*([^\n,，。;；]{1,60})/i,
    ) ??
    t.match(/[“"]([^”"]{2,60})[”"]/)
  if (productQuantities.length >= 2) {
    sources.productName = '原文（产品数量列表）'
  } else if (multiNames.length >= 2) {
    sources.productName = '原文（多商品）'
  } else if (named) {
    fields.productName = cleanProductName(named[1])
    sources.productName = '原文'
  } else if (/卡牌|卡组|playing cards|card game/i.test(t)) {
    fields.productName = '卡牌'
    sources.productName = '原文（品类词）'
  } else if (/桌游|board ?game/i.test(t)) {
    fields.productName = '桌游'
    sources.productName = '原文（品类词）'
  }

  // 组装 products：共享规格分发到每个商品，差异规格（卡牌张数/套数）逐商品落
  const names =
    productQuantities.length >= 2
      ? productQuantities.map((p) => p.name)
      : multiNames.length >= 2
        ? multiNames
        : fields.productName
          ? [fields.productName]
          : []
  const eachSets = t.match(/各\s*(\d[\d,]*)\s*(?:套|sets?\b)/i)
  // 逐商品卡牌数量顺序兜底：原文依次出现与商品数相同的「卡牌数量为 N 张」时按序落位
  const quantitySequence = [...t.matchAll(/卡牌数量\s*(?:为|是|:)?\s*(\d+)\s*张/g)].map((m) =>
    Number(m[1]),
  )
  fields.products = names.map((name, i) => {
    const product: SmartProductFields = {
      name,
      sets:
        productQuantities.length >= 2
          ? productQuantities[i].sets
          : eachSets
            ? parseNumberToken(eachSets[1])
            : fields.sets,
      card: { ...fields.card },
      box: { ...fields.box },
      manual: { ...fields.manual },
    }
    if (productQuantities.length >= 2) sources[`products[${i}].sets`] = '原文（产品数量列表）'
    // 逐商品套数：名称附近的「N套」（非「各N套」共享时）
    if (!eachSets && names.length > 1) {
      const near = t.match(new RegExp(`${escapeRegExp(name)}[^。;\\n]{0,24}?(\\d[\\d,]*)\\s*套`, 'i'))
      if (near) product.sets = parseNumberToken(near[1])
    }
    // 逐商品卡牌张数：NAME 卡牌数量为 N 张 / NAME N张
    const cardQty =
      t.match(new RegExp(`${escapeRegExp(name)}\\s*卡牌数量\\s*(?:为|是|:)?\\s*(\\d+)\\s*张`, 'i')) ??
      t.match(new RegExp(`${escapeRegExp(name)}[^。;\\n]{0,16}?卡牌\\s*(\\d+)\\s*张`, 'i'))
    if (cardQty) {
      product.card.quantity = Number(cardQty[1])
      sources[`products[${i}].card.quantity`] = '原文'
    } else if (
      names.length > 1 &&
      quantitySequence.length === names.length &&
      quantitySequence[i] != null
    ) {
      // 名称写法与数量句不完全一致时按出现顺序落位，仍是原文明确值
      product.card.quantity = quantitySequence[i]
      sources[`products[${i}].card.quantity`] = '原文（按顺序对应）'
    }
    if (eachSets) sources[`products[${i}].sets`] = '原文（各套数）'
    sources[`products[${i}].name`] = '原文'
    return product
  })
  // 多游戏逐段绑定：有本游戏规格段时整套以本段为准，未写配件不借其他游戏
  if (names.length > 1) {
    const byName = productSpecSegments(t, names)
    fields.products.forEach((product, i) => {
      const seg = product.name ? byName.get(normalizeProductName(product.name)) : null
      if (!seg) return
      const spec = parseProductSpecSegment(seg)
      const hasOwnSpecs = Boolean(spec.box.outerSizeMm || spec.card.sizeMm)
      if (hasOwnSpecs) {
        product.card = spec.card; product.box = spec.box; product.manual = spec.manual
      } else if (spec.card.quantity != null) {
        product.card.quantity = spec.card.quantity
      }
      sources[`products[${i}].spec`] = '原文（按游戏分段）'
    })
  }
  syncLegacySmartFields(fields)

  if (fields.products.length > 1) {
    const setsLabel = eachSets ? `各${fields.products[0].sets?.toLocaleString()}套` : ''
    fields.title = `${names.join(' + ')}${setsLabel ? ` ${setsLabel}` : ''}`
    sources.title = '原文（自动生成标题，可改）'
  } else if (fields.productName) {
    fields.title = fields.sets
      ? `${fields.productName} ${fields.sets.toLocaleString()}套`
      : fields.productName
    sources.title = '原文（自动生成标题，可改）'
  }

  return { fields, sources, warnings }
}

// ─── 大模型输出校验与防编造 ───────────────────────────────────────────────────

const NullableString = z.string().trim().max(200).nullable().optional()
const NullableNumber = z.number().finite().nullable().optional()

const LlmCardSchema = z.object({
  quantity: NullableNumber,
  sizeMm: NullableString,
  paperType: NullableString,
  paperWeight: NullableNumber,
  colorMode: NullableString,
  finish: NullableString,
  roundedCorner: z.boolean().nullable().optional(),
  cardBackMode: z.enum(['same', 'different']).nullable().optional(),
})
const LlmBoxSchema = z.object({
  boxType: NullableString,
  outerSizeMm: NullableString,
  finish: NullableString,
  outerPaper: NullableString,
  paperWeight: NullableNumber,
  remark: NullableString,
})
const LlmManualSchema = z.object({
  quantity: NullableNumber,
  sizeMm: NullableString,
  paperType: NullableString,
  paperWeight: NullableNumber,
  colorMode: NullableString,
  finish: NullableString,
  fold: NullableString,
  remark: NullableString,
})
const LlmProductSchema = z.object({
  name: NullableString,
  sets: NullableNumber,
  card: LlmCardSchema.nullable().optional(),
  box: LlmBoxSchema.nullable().optional(),
  manual: LlmManualSchema.nullable().optional(),
})

export const LlmOrderOutputSchema = z.object({
  customerName: NullableString,
  title: NullableString,
  productName: NullableString,
  referenceProductName: NullableString,
  sets: NullableNumber,
  poNumber: NullableString,
  currency: NullableString,
  totalAmount: NullableNumber,
  expectedShipDate: NullableString,
  card: LlmCardSchema.nullable().optional(),
  box: LlmBoxSchema.nullable().optional(),
  manual: LlmManualSchema.nullable().optional(),
  products: z.array(LlmProductSchema).max(20).nullable().optional(),
})

export type LlmOrderOutput = z.infer<typeof LlmOrderOutputSchema>

type RawObj = Record<string, unknown>

function asObj(v: unknown): RawObj | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as RawObj) : null
}

function pick(obj: RawObj | null, keys: string[]): unknown {
  if (!obj) return undefined
  for (const k of keys) if (obj[k] !== undefined) return obj[k]
  return undefined
}

function normNumber(v: unknown): number | null | undefined {
  if (v === undefined) return undefined
  if (v === null || v === '') return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
  if (typeof v === 'string') {
    const m = v.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/)
    return m ? Number(m[0]) : undefined
  }
  return undefined
}

function normString(v: unknown): string | null | undefined {
  if (v === undefined) return undefined
  if (v === null) return null
  if (typeof v === 'string') return v.trim() ? v.trim().slice(0, 200) : null
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  return undefined
}

function normBool(v: unknown): boolean | null | undefined {
  if (v === undefined) return undefined
  if (v === null) return null
  if (typeof v === 'boolean') return v
  if (typeof v === 'string') {
    if (/^(true|yes|是|有|圆角)$/i.test(v.trim())) return true
    if (/^(false|no|否|无|直角)$/i.test(v.trim())) return false
  }
  return undefined
}

function normSize(v: unknown): string | null | undefined {
  const s = normString(v)
  if (!s) return s
  return s.replace(/\s*(?:mm|毫米)\s*$/i, '').replace(/[×*]/g, 'x').trim()
}

function normCard(raw: unknown): RawObj | undefined {
  const o = asObj(raw)
  if (!o) return raw === null ? undefined : undefined
  return {
    quantity: normNumber(pick(o, ['quantity', 'cardQuantity', 'count', 'cardsPerSet', 'perSet', '张数', '数量'])),
    sizeMm: normSize(pick(o, ['sizeMm', 'size', 'dimensions', 'cardSize', '尺寸'])),
    paperType: normString(pick(o, ['paperType', 'paper', 'material', '纸张', '纸张类型'])),
    paperWeight: normNumber(pick(o, ['paperWeight', 'weight', 'gsm', '克重'])),
    colorMode: normString(pick(o, ['colorMode', 'color', 'printing', 'print', '印刷', '印刷色'])),
    finish: normString(pick(o, ['finish', 'surfaceFinish', 'coating', 'surface', '表面处理', '表面工艺', '工艺'])),
    roundedCorner: normBool(pick(o, ['roundedCorner', 'rounded', '圆角'])),
    cardBackMode: (() => {
      const v = normString(pick(o, ['cardBackMode', 'backMode', '卡牌背面', '背面模式']))
      return v === 'same' || v === 'different' ? v : v ? parseCardBackModeFromText(v) : null
    })(),
  }
}

function normBox(raw: unknown): RawObj | undefined {
  const o = asObj(raw)
  if (!o) return undefined
  return {
    boxType: normString(pick(o, ['boxType', 'type', 'style', '盒型'])),
    outerSizeMm: normSize(pick(o, ['outerSizeMm', 'outerSize', 'sizeMm', 'size', 'dimensions', '外尺寸', '尺寸'])),
    finish: normString(pick(o, ['finish', 'surfaceFinish', 'coating', 'surface', '表面处理', '表面工艺', '工艺'])),
    outerPaper: normString(pick(o, ['outerPaper', 'paper', 'material', '外纸', '材质'])),
    paperWeight: normNumber(pick(o, ['paperWeight', 'weight', 'gsm', '克重'])),
    remark: normString(pick(o, ['remark', 'note', 'printing', 'print', '备注', '印刷'])),
  }
}

function normManual(raw: unknown): RawObj | undefined {
  const o = asObj(raw)
  if (!o) return undefined
  return {
    quantity: normNumber(pick(o, ['quantity', 'count', '数量'])),
    sizeMm: normSize(pick(o, ['sizeMm', 'size', 'dimensions', '尺寸'])),
    paperType: normString(pick(o, ['paperType', 'paper', 'material', '纸张', '材质'])),
    paperWeight: normNumber(pick(o, ['paperWeight', 'weight', 'gsm', '克重'])),
    colorMode: normString(pick(o, ['colorMode', 'color', 'printing', 'print', '印刷'])),
    finish: normString(pick(o, ['finish', 'surfaceFinish', 'coating', '表面处理', '工艺'])),
    fold: normString(pick(o, ['fold', 'folding', 'foldType', '折法', '折叠'])),
    remark: normString(pick(o, ['remark', 'note', '备注'])),
  }
}

function normProduct(raw: unknown, shared: RawObj): RawObj | null {
  const o = asObj(raw)
  if (!o) return null
  const specs = asObj(pick(o, ['specs', 'spec', 'components', 'accessories', '配件'])) ?? o
  return {
    name: (() => { const n = normString(pick(o, ['name', 'productName', 'product_name', 'title', 'gameName', '游戏名称', '产品名', '商品名', '名称'])); return n ? cleanProductName(n) : n })(),
    sets: normNumber(pick(o, ['sets', 'setQuantity', 'quantity', 'qty', 'units', '套数', '数量'])),
    card: normCard(pick(specs, ['card', 'cards', 'cardSpec', '卡牌']) ?? shared.card),
    box: normBox(pick(specs, ['box', 'boxes', 'boxSpec', '盒子', '外盒']) ?? shared.box),
    manual: normManual(
      pick(specs, ['manual', 'instructions', 'instruction', 'manualSpec', '说明书']) ?? shared.manual,
    ),
  }
}

/**
 * AI 输出容错归一：解包 data/result/order、字段别名、数字字符串、单位后缀、
 * products/items 数组与单商品对象。单个坏字段丢弃，不整段拒绝。
 */
export function normalizeLlmOrderOutput(raw: unknown): LlmOrderOutput | null {
  let root = asObj(raw)
  if (!root) return null
  for (const key of ['data', 'result', 'order', 'draft', 'output']) {
    const inner = asObj(root[key])
    if (inner && Object.keys(inner).length > 0) {
      root = { ...root, ...inner }
      break
    }
  }
  const shared: RawObj = {
    card: pick(root, ['card', 'cards', 'cardSpec', '卡牌']),
    box: pick(root, ['box', 'boxes', 'boxSpec', '盒子', '外盒']),
    manual: pick(root, ['manual', 'instructions', 'instruction', 'manualSpec', '说明书']),
  }
  const rawProducts = pick(root, ['products', 'items', 'orderItems', 'productList', '商品', '产品'])
  let products: RawObj[] | undefined
  if (Array.isArray(rawProducts)) {
    products = rawProducts
      .map((item) => normProduct(item, shared))
      .filter((x): x is RawObj => x !== null)
  } else if (asObj(rawProducts)) {
    const one = normProduct(rawProducts, shared)
    products = one ? [one] : undefined
  }
  const normalized: RawObj = {
    customerName: normString(pick(root, ['customerName', 'customer_name', 'customer', 'client', 'clientName', '客户', '客户名'])),
    title: normString(pick(root, ['title', 'orderTitle', '标题'])),
    productName: (() => { const n = normString(pick(root, ['productName', 'product_name', 'gameName', '游戏名称', '产品名', '商品名'])); return n ? cleanProductName(n) : n })(),
    referenceProductName: (() => { const n = normString(pick(root, ['referenceProductName', 'reference_product_name', 'referenceProduct', 'reference', '参照产品', '参照'])); return n ? cleanProductName(n) : n })(),
    sets: normNumber(pick(root, ['sets', 'setQuantity', 'quantity', 'qty', '套数'])),
    poNumber: normString(pick(root, ['poNumber', 'po_number', 'po', 'poNo', '订单号'])),
    currency: normString(pick(root, ['currency', '币种'])),
    totalAmount: normNumber(pick(root, ['totalAmount', 'total_amount', 'amount', 'total', '金额', '总价'])),
    expectedShipDate: normString(pick(root, ['expectedShipDate', 'shipDate', 'deliveryDate', '交期', '出货日'])),
    card: normCard(shared.card),
    box: normBox(shared.box),
    manual: normManual(shared.manual),
    products,
  }
  const parsed = LlmOrderOutputSchema.safeParse(normalized)
  if (!parsed.success) return null
  const hasUsable = Object.values(parsed.data).some(
    (v) => v !== undefined && v !== null && !(Array.isArray(v) && v.length === 0),
  )
  return hasUsable ? parsed.data : null
}

/** 原文是否包含某数值（忽略千分位逗号与小数尾零） */
export function numberAppearsInText(value: number, text: string): boolean {
  const normalized = text.replace(/,/g, '')
  const candidates = [
    String(value),
    value.toFixed(2).replace(/\.?0+$/, ''),
    value.toFixed(2),
  ]
  return candidates.some((c) => c && normalized.includes(c))
}

/**
 * 把模型输出并入规则结果并做防编造校验：
 * 金额、套数、每套张数、克重、日期、PO 号必须能在原文中找到出处，
 * 找不到就丢弃并警告；客户只接受与已有客户/别名匹配且原文出现过的。
 * 结构偏差先归一容错，单个坏字段丢弃、其余部分采纳，不整段拒绝。
 * 原文/规则已明确的规格优先，AI 与历史都不得覆盖。
 */
export function mergeLlmOutput(
  base: { fields: SmartParseFields; sources: Record<string, string>; warnings: string[] },
  llmRaw: unknown,
  originalText: string,
  customers: CustomerRef[],
  aliases: AliasEntry[] = [],
): { fields: SmartParseFields; sources: Record<string, string>; warnings: string[] } {
  const fields: SmartParseFields = JSON.parse(JSON.stringify(base.fields))
  const sources = { ...base.sources }
  const warnings = [...base.warnings]
  const llm = normalizeLlmOrderOutput(llmRaw)
  if (!llm) {
    warnings.push('AI 返回结构无法识别，已忽略 AI 结果，仅用规则解析')
    return { fields, sources, warnings }
  }
  const drop = (label: string) =>
    warnings.push(`AI 给出的${label}在原文中找不到出处，已丢弃（防编造）`)
  const textHas = (v: string) =>
    originalText.toLowerCase().includes(v.toLowerCase()) ||
    // 尺寸类：数字组都在原文即可（分隔符写法可不同）
    (/\d/.test(v) &&
      v
        .split(/[^0-9.]+/)
        .filter(Boolean)
        .every((n) => numberAppearsInText(Number(n), originalText)))

  if (!fields.customerId && llm.customerName) {
    const m = matchCustomerInText(llm.customerName, customers, aliases)
    if (m && originalText.toLowerCase().includes(llm.customerName.toLowerCase())) {
      fields.customerId = m.customer.id
      fields.customerNameHint = m.customer.name
      sources.customerId = 'AI推断（已与已有客户核对）'
    } else if (!fields.customerNameHint) {
      fields.customerNameHint = llm.customerName
      warnings.push(`AI 识别到客户「${llm.customerName}」，未匹配到已有客户，请手动选择或新建`)
    }
  }
  if (llm.title && !fields.title) {
    fields.title = llm.title
    sources.title = 'AI推断'
  }
  if (llm.referenceProductName && !fields.referenceProductName) {
    if (textHas(llm.referenceProductName)) {
      fields.referenceProductName = llm.referenceProductName
      sources.referenceProductName = 'AI推断（原文有出处）'
    } else drop('参照产品')
  }
  if (llm.totalAmount != null && fields.totalAmount == null) {
    const amountHasContext = new RegExp(`(?:USD|CNY|RMB|EUR|GBP|JPY|\\$|€|¥|金额|总价|报价|total|amount)[^\\d]{0,8}${llm.totalAmount}|${llm.totalAmount}[^\\d]{0,8}(?:USD|CNY|RMB|EUR|GBP|JPY|美元|美金|元)`, 'i').test(originalText.replace(/,/g, ''))
    if (amountHasContext) {
      fields.totalAmount = llm.totalAmount
      sources.totalAmount = 'AI推断（原文有出处）'
    } else drop('金额')
  }
  if (llm.currency && !fields.currency && /^[A-Za-z]{3}$/.test(llm.currency)) {
    if (new RegExp(`\\b${llm.currency}\\b|${llm.currency === 'USD' ? '美元|美金|\\$' : llm.currency === 'CNY' ? '人民币|¥' : llm.currency === 'EUR' ? '欧元|€' : ''}`, 'i').test(originalText)) {
      fields.currency = llm.currency.toUpperCase()
      sources.currency = 'AI推断（原文有出处）'
    } else drop('币种')
  }
  if (llm.poNumber && !fields.poNumber) {
    if (originalText.includes(llm.poNumber)) {
      fields.poNumber = llm.poNumber
      sources.poNumber = 'AI推断（原文有出处）'
    } else drop('PO号')
  }
  if (llm.expectedShipDate && !fields.expectedShipDate) {
    const d = llm.expectedShipDate
    const [y, mo, da] = d.split('-').map(Number)
    const valid = /^\d{4}-\d{2}-\d{2}$/.test(d) && isoDate(y, mo, da) === d
    const inText =
      originalText.includes(d) ||
      (valid &&
        (originalText.includes(`${mo}月${da}`) ||
          originalText.includes(`${mo}/${da}`) ||
          originalText.includes(`${mo}-${da}`) ||
          /下个?月/.test(originalText)))
    if (valid && inText) {
      fields.expectedShipDate = d
      sources.expectedShipDate = 'AI推断（原文有出处）'
    } else drop('交期')
  }

  // AI 商品列表：名称须在原文出现；规则已拆出多商品时按名合并只补缺失，
  // 规则只有品类词单商品而 AI 拆出多商品时采纳 AI 拆分（规格仍逐字段校验出处）。
  type LlmProduct = NonNullable<LlmOrderOutput['products']>[number]
  const llmProducts: LlmProduct[] = (llm.products ?? []).filter(
    (prod) => prod.name && textHas(prod.name),
  )
  if ((llm.products?.length ?? 0) > llmProducts.length) {
    warnings.push('AI 给出的部分商品名在原文中找不到出处，已丢弃（防编造）')
  }
  const ruleIsGenericSingle =
    fields.products.length <= 1 &&
    (!fields.products[0]?.name || ['卡牌', '桌游'].includes(fields.products[0].name))
  if (ruleIsGenericSingle && llmProducts.length === 1 && llmProducts[0].name) {
    if (fields.products.length === 0) {
      fields.products = [
        { name: llmProducts[0].name, sets: null, card: emptySmartCard(), box: emptySmartBox(), manual: emptySmartManual() },
      ]
    } else {
      fields.products[0].name = llmProducts[0].name
    }
    sources.productName = 'AI推断（名称原文有出处）'
  }
  if (llmProducts.length > 1 && ruleIsGenericSingle) {
    fields.products = llmProducts.map((prod) => ({
      name: prod.name ?? null,
      sets: null,
      card: emptySmartCard(),
      box: emptySmartBox(),
      manual: emptySmartManual(),
    }))
    sources.productName = 'AI推断（多商品，名称原文有出处）'
  } else if (fields.products.length === 0 && llmProducts.length === 1) {
    fields.products = [
      {
        name: llmProducts[0].name ?? llm.productName ?? null,
        sets: null,
        card: emptySmartCard(),
        box: emptySmartBox(),
        manual: emptySmartManual(),
      },
    ]
  } else if (fields.products.length === 0 && llm.productName && textHas(llm.productName)) {
    fields.products = [
      {
        name: llm.productName,
        sets: null,
        card: emptySmartCard(),
        box: emptySmartBox(),
        manual: emptySmartManual(),
      },
    ]
    sources.productName = 'AI推断'
  }

  const sharedCard = llm.card ?? {}
  const sharedBox = llm.box ?? {}
  const sharedManual = llm.manual ?? {}
  // AI 规格同样受分段约束：尺寸/克重须在本配件段内有出处，防串配件
  const segments = accessorySegments(originalText)
  const byProductSegment = productSpecSegments(originalText, fields.products.map((x) => x.name ?? '').filter(Boolean))
  const numbersInSegment = (value: string, segment: string | null): boolean => {
    if (segment === null) return true
    const nums = value.split(/[^0-9.]+/).filter(Boolean)
    return nums.length === 0 || nums.every((n) => numberAppearsInText(Number(n), segment))
  }
  const weightInSegment = (weight: number, segment: string | null): boolean =>
    segment === null || numberAppearsInText(weight, segment)

  fields.products.forEach((product, i) => {
    const prod =
      llmProducts.find(
        (x) => x.name && product.name && normalizeProductName(x.name) === normalizeProductName(product.name),
      ) ?? (fields.products.length === 1 ? llmProducts[0] : undefined)
    const pText = product.name ? byProductSegment.get(normalizeProductName(product.name)) : null
    const rawPSeg = pText ? accessorySegments(pText) : segments
    const pSeg = pText ? { box: rawPSeg.box ?? '', card: rawPSeg.card ?? '', manual: rawPSeg.manual ?? '' } : rawPSeg
    const aiSets = prod?.sets ?? (fields.products.length === 1 ? llm.sets : null)
    if (aiSets != null && product.sets == null) {
      const setsHasContext = new RegExp(`(?:${product.name ? escapeRegExp(product.name) + '[^。;\\n]{0,24}?' : ''}|各\\s*)${aiSets}\\s*(?:套|sets?|units?)|${aiSets}\\s*(?:套|sets?|units?)`, 'i').test(originalText.replace(/,/g, ''))
      if (setsHasContext) {
        product.sets = aiSets
        sources[`products[${i}].sets`] = 'AI推断（原文有出处）'
      } else drop(`商品「${product.name ?? i + 1}」套数`)
    }
    const card = fields.products.length > 1 && pText ? { ...(prod?.card ?? {}) } : { ...sharedCard, ...(prod?.card ?? {}) }
    if (card.quantity != null && product.card.quantity == null) {
      // 多商品时数量须与本商品对应：名称句/顺序序列/每套共享，三者之一吻合才采纳
      const sequence = [...originalText.matchAll(/卡牌数量\s*(?:为|是|[:：])?\s*(\d+)\s*张/g)].map(
        (m) => Number(m[1]),
      )
      const nameClause =
        product.name != null &&
        new RegExp(
          `${escapeRegExp(product.name)}[^。;\\n]{0,24}?卡牌数量\\s*(?:为|是|[:：])?\\s*${card.quantity}\\s*张`,
          'i',
        ).test(originalText)
      const quantityOk =
        fields.products.length <= 1
          ? numberAppearsInText(card.quantity, originalText)
          : nameClause ||
            (sequence.length === fields.products.length && sequence[i] === card.quantity) ||
            new RegExp(`每套\\s*${card.quantity}\\s*张`).test(originalText)
      if (quantityOk) {
        product.card.quantity = card.quantity
        sources[`products[${i}].card.quantity`] = 'AI推断（原文有出处）'
      } else drop(`商品「${product.name ?? i + 1}」每套张数`)
    }
    const fillStr = (
      target: Record<string, unknown>,
      key: string,
      value: string | null | undefined,
      label: string,
      segment: string | null = null,
    ) => {
      if (!value || target[key]) return
      if (!numbersInSegment(value, segment)) {
        drop(label)
        return
      }
      if (!textHas(value) && !/CMYK|4c|哑膜|光膜|亮膜|UV|烫金|烫银|压纹|布纹|插盒|天地盖|抽屉盒|磁吸盒|铁盒|木盒|十字折|对折|三折|四折|风琴折/i.test(value)) {
        drop(label)
        return
      }
      target[key] = value
      sources[`products[${i}].${label}`] = 'AI推断'
    }
    fillStr(product.card as unknown as Record<string, unknown>, 'sizeMm', card.sizeMm, 'card.sizeMm', pSeg.card)
    fillStr(product.card as unknown as Record<string, unknown>, 'paperType', card.paperType, 'card.paperType', pSeg.card)
    fillStr(product.card as unknown as Record<string, unknown>, 'colorMode', card.colorMode, 'card.colorMode')
    fillStr(product.card as unknown as Record<string, unknown>, 'finish', card.finish, 'card.finish')
    if (card.paperWeight != null && product.card.paperWeight == null) {
      if (numberAppearsInText(card.paperWeight, originalText) && weightInSegment(card.paperWeight, pSeg.card)) {
        product.card.paperWeight = card.paperWeight
        sources[`products[${i}].card.paperWeight`] = 'AI推断（原文有出处）'
      } else drop('纸张克重')
    }
    const llmBackMode = (card as { cardBackMode?: CardBackMode | null }).cardBackMode
    if (llmBackMode && product.card.cardBackMode == null) {
      // 防编造：原文必须有对应说法才采信模型给的背面模式
      if (parseCardBackModeFromText(originalText) === llmBackMode) {
        product.card.cardBackMode = llmBackMode
        sources[`products[${i}].card.cardBackMode`] = 'AI推断（原文有出处）'
      } else drop('卡牌背面模式')
    }
    if (card.roundedCorner != null && product.card.roundedCorner == null) {
      product.card.roundedCorner = card.roundedCorner
      sources[`products[${i}].card.roundedCorner`] = 'AI推断'
    }
    const box = fields.products.length > 1 && pText ? { ...(prod?.box ?? {}) } : { ...sharedBox, ...(prod?.box ?? {}) }
    fillStr(product.box as unknown as Record<string, unknown>, 'boxType', box.boxType, 'box.boxType')
    fillStr(product.box as unknown as Record<string, unknown>, 'outerSizeMm', box.outerSizeMm, 'box.outerSizeMm', pSeg.box)
    fillStr(product.box as unknown as Record<string, unknown>, 'finish', box.finish, 'box.finish')
    fillStr(product.box as unknown as Record<string, unknown>, 'outerPaper', box.outerPaper, 'box.outerPaper', pSeg.box)
    fillStr(product.box as unknown as Record<string, unknown>, 'remark', box.remark, 'box.remark')
    if (box.paperWeight != null && product.box.paperWeight == null) {
      if (numberAppearsInText(box.paperWeight, originalText) && weightInSegment(box.paperWeight, pSeg.box)) {
        product.box.paperWeight = box.paperWeight
        sources[`products[${i}].box.paperWeight`] = 'AI推断（原文有出处）'
      } else drop('盒子克重')
    }
    const manual = fields.products.length > 1 && pText ? { ...(prod?.manual ?? {}) } : { ...sharedManual, ...(prod?.manual ?? {}) }
    if (manual.quantity != null && product.manual.quantity == null) {
      if (numberAppearsInText(manual.quantity, originalText)) {
        product.manual.quantity = manual.quantity
        sources[`products[${i}].manual.quantity`] = 'AI推断（原文有出处）'
      } else drop('说明书数量')
    }
    fillStr(product.manual as unknown as Record<string, unknown>, 'sizeMm', manual.sizeMm, 'manual.sizeMm', pSeg.manual)
    fillStr(product.manual as unknown as Record<string, unknown>, 'paperType', manual.paperType, 'manual.paperType', pSeg.manual)
    if (manual.paperWeight != null && product.manual.paperWeight == null) {
      if (numberAppearsInText(manual.paperWeight, originalText) && weightInSegment(manual.paperWeight, pSeg.manual)) {
        product.manual.paperWeight = manual.paperWeight
        sources[`products[${i}].manual.paperWeight`] = 'AI推断（原文有出处）'
      } else drop('说明书克重')
    }
    fillStr(product.manual as unknown as Record<string, unknown>, 'colorMode', manual.colorMode, 'manual.colorMode')
    fillStr(product.manual as unknown as Record<string, unknown>, 'finish', manual.finish, 'manual.finish')
    fillStr(product.manual as unknown as Record<string, unknown>, 'fold', manual.fold, 'manual.fold')
    fillStr(product.manual as unknown as Record<string, unknown>, 'remark', manual.remark, 'manual.remark')
  })

  if (fields.products.length > 1 && !fields.title) {
    fields.title = fields.products.map((p) => p.name).filter(Boolean).join(' + ')
    sources.title = 'AI推断（自动生成标题，可改）'
  }
  syncLegacySmartFields(fields)
  return { fields, sources, warnings }
}

// ─── 脱敏：发给模型前替换客户名/联系方式，默认遮蔽金额 ───────────────────────

export function desensitizeForLlm(
  text: string,
  opts: { customers?: CustomerRef[]; aliases?: AliasEntry[]; sendAmounts?: boolean } = {},
): { text: string; replacements: Array<{ placeholder: string; original: string }> } {
  let out = text
  const replacements: Array<{ placeholder: string; original: string }> = []
  const names = new Set<string>()
  for (const c of opts.customers ?? []) {
    names.add(c.name)
    if (c.code.length >= 3) names.add(c.code)
  }
  for (const a of opts.aliases ?? []) {
    if (a.kind === 'customer') names.add(a.alias)
  }
  let idx = 0
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    if (name.length < 2 || !out.includes(name)) continue
    idx += 1
    const placeholder = `客户${String.fromCharCode(64 + idx)}`
    out = out.split(name).join(placeholder)
    replacements.push({ placeholder, original: name })
  }
  // 邮箱 / 电话
  out = out.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[邮箱]')
  out = out.replace(/(?<!\d)(?:\+?\d[\d\s-]{7,}\d)(?!\d)/g, (m) =>
    m.replace(/\D/g, '').length >= 9 ? '[电话]' : m,
  )
  if (!opts.sendAmounts) {
    out = out
      .replace(/([$€¥])\s*[\d,]+(?:\.\d{1,2})?/g, '$1[金额]')
      .replace(/\b(USD|CNY|RMB|EUR|GBP|JPY)\s*[\d,]+(?:\.\d{1,2})?/gi, '$1 [金额]')
      .replace(/((?:金额|总价|报价|total|amount)\s*[:：]?\s*)[\d,]+(?:\.\d{1,2})?/gi, '$1[金额]')
  }
  return { text: out, replacements }
}

// ─── 历史引用解析：自身历史优先，参照产品兜底 ─────────────────────────────────

export type SmartHistoryContext = {
  /** 旧单商品路径的历史卡片（兼容） */
  legacy?: HistoryProductCard | null
  /** 逐产品自身历史，key 为 normalizeProductName(产品名) */
  ownByProductName?: Record<string, HistoryProductCard | null>
  /** 参照产品历史卡片 */
  reference?: HistoryProductCard | null
  referenceName?: string | null
}

/**
 * 解析逐产品历史引用（纯函数）：
 * - 只用同客户历史，绝不借其他客户规格；
 * - 产品自身精确同名（或别名）命中取同客户最近一次；
 * - 自身无精确命中时才用参照产品；参照同样只认同客户精确命中；
 * - 模糊多候选/找不到参照时列候选追问，不乱猜、不静默退回默认规格。
 */
export function resolveProductHistoryContext(
  candidates: HistoryCandidate[],
  opts: {
    customerId?: string | null
    productNames: string[]
    referenceName?: string | null
    aliases?: AliasEntry[]
    now?: Date
  },
): { context: SmartHistoryContext; warnings: string[] } {
  const warnings: string[] = []
  const context: SmartHistoryContext = {
    ownByProductName: {},
    reference: null,
    referenceName: opts.referenceName ?? null,
  }
  if (!opts.customerId) {
    if (opts.referenceName || opts.productNames.length > 0) {
      warnings.push('未识别到客户，无法引用该客户的历史规格，请先选择客户后重试')
    }
    return { context, warnings }
  }
  const sameCustomer = candidates.filter((c) => c.customerId === opts.customerId)

  for (const name of opts.productNames) {
    if (!name || ['卡牌', '桌游'].includes(name)) continue
    const match = resolveGameNameMatch(sameCustomer, {
      name,
      customerId: opts.customerId,
      aliases: opts.aliases,
      now: opts.now,
    })
    if (match.kind === 'exact' && match.autoLoad) {
      context.ownByProductName![normalizeProductName(name)] = match.autoLoad
    } else if (match.kind === 'fuzzy' && match.candidates.length > 0) {
      const list = [...new Set(match.candidates.map((c) => c.productName).filter(Boolean))].join('、')
      warnings.push(`产品「${name}」在该客户历史中有多个相近候选（${list}），请确认是哪一个，未自动引用`)
    }
  }

  if (opts.referenceName) {
    const match = resolveGameNameMatch(sameCustomer, {
      name: opts.referenceName,
      customerId: opts.customerId,
      aliases: opts.aliases,
      now: opts.now,
    })
    if (match.kind === 'exact' && match.autoLoad) {
      context.reference = match.autoLoad
    } else if (match.kind === 'fuzzy' && match.candidates.length > 0) {
      const list = [...new Set(match.candidates.map((c) => c.productName).filter(Boolean))].join('、')
      warnings.push(
        `参照产品「${opts.referenceName}」有多个相近候选（${list}），请确认是哪一个，未自动引用参照规格`,
      )
    } else {
      warnings.push(
        `未找到参照产品「${opts.referenceName}」在该客户的商品库/历史订单，请确认参照产品名称或先补规格，未自动套用默认规格冒充`,
      )
    }
  }
  return { context, warnings }
}

// ─── 商品草稿组装：原文规格 + 历史补全 + 默认值 ───────────────────────────────

function hasCardSpec(p: SmartProductFields): boolean {
  return Object.values(p.card).some((v) => v != null)
}
function hasBoxSpec(p: SmartProductFields): boolean {
  return Object.values(p.box).some((v) => v != null)
}
function hasManualSpec(p: SmartProductFields): boolean {
  return Object.values(p.manual).some((v) => v != null)
}

/** 原文规格是否已足够完整，无需借历史规格（盒+卡+说明书关键字段齐全） */
export function smartSpecsExplicit(fields: SmartParseFields): boolean {
  if (fields.products.length === 0) return false
  return fields.products.every(
    (p) =>
      p.card.sizeMm &&
      p.card.quantity != null &&
      p.box.outerSizeMm &&
      (p.manual.sizeMm || !hasManualSpec(p)),
  )
}

function manualComponent(
  manual: SmartManualFields,
  outSources: Record<string, string>,
  prefix: string,
): SmartComponentDraft {
  const extensions: Array<Record<string, unknown>> = []
  const add = (id: string, name: string, value: string | null) => {
    if (value) extensions.push({ id, name, valueType: 'text', value })
  }
  // 说明书材质未注明时默认 128 克铜版纸（SMART_MATERIAL_DEFAULTS），标注来源可改
  const paperType = manual.paperType ?? SMART_MATERIAL_DEFAULTS.manual.paperType
  const paperWeight = manual.paperWeight ?? SMART_MATERIAL_DEFAULTS.manual.paperWeight
  if (!manual.paperType || manual.paperWeight == null) {
    outSources[`${prefix}.manual.paperType`] =
      `默认值（${SMART_MATERIAL_DEFAULTS.manual.paperType}，请核对）`
  }
  add('sizeMm', '尺寸', manual.sizeMm ? `${manual.sizeMm}mm` : null)
  add('paperType', '纸张', paperType)
  add('fold', '折法', manual.fold)
  add('colorMode', '印刷', manual.colorMode)
  add('finish', '表面工艺', manual.finish)
  add('remark', '备注', manual.remark)
  return {
    type: 'custom',
    kindCode: 'manual',
    alias: '说明书',
    values: {
      kindLabel: '说明书',
      quantity: manual.quantity ?? 1,
      paperType,
      paperWeight,
      ...(extensions.length ? { extensions } : {}),
    },
  }
}

function componentsFromExplicit(
  product: SmartProductFields,
  outSources: Record<string, string>,
  index: number,
): SmartComponentDraft[] {
  const components: SmartComponentDraft[] = []
  const prefix = `products[${index}]`
  if (hasCardSpec(product) || product.name === '卡牌' || !hasBoxSpec(product)) {
    // 卡牌材质未注明时默认 300 克铜版纸（SMART_MATERIAL_DEFAULTS），原文值优先
    const values: Record<string, unknown> = {
      alias: '卡牌',
      quantity: product.card.quantity ?? 54,
      shape: 'rect',
      sizeMm: product.card.sizeMm ?? '63 x 88',
      paperType: product.card.paperType ?? SMART_MATERIAL_DEFAULTS.card.paperType,
      paperWeight: product.card.paperWeight ?? SMART_MATERIAL_DEFAULTS.card.paperWeight,
      colorMode: product.card.colorMode ?? '4c-4c',
      roundedCorner: product.card.roundedCorner ?? true,
      cornerRadiusMm: 3.5,
      independentPack: false,
    }
    if (product.card.finish) values.finish = product.card.finish
    if (product.card.cardBackMode) values.cardBackMode = product.card.cardBackMode
    if (product.card.spotColorCount != null) values.spotColorCount = product.card.spotColorCount
    components.push({ type: 'card', kindCode: 'card', alias: '卡牌', values })
    const defaulted: string[] = []
    if (product.card.quantity == null) defaulted.push('每套张数54')
    if (!product.card.sizeMm) defaulted.push('尺寸63x88')
    if (!product.card.paperType || product.card.paperWeight == null) {
      defaulted.push(SMART_MATERIAL_DEFAULTS.card.paperType)
      outSources[`${prefix}.card.paperType`] =
        `默认值（${SMART_MATERIAL_DEFAULTS.card.paperType}，请核对）`
    }
    if (!product.card.colorMode) defaulted.push('双面彩印')
    if (defaulted.length) {
      outSources[`${prefix}.card.defaults`] = `默认值（${defaulted.join('、')}，请核对）`
      if (index === 0) outSources['card.defaults'] = outSources[`${prefix}.card.defaults`]
    }
  }
  if (hasBoxSpec(product)) {
    // 白卡盒子未注明克重时默认 300 克白卡纸；原文注明克重/材质时用原文值
    const isWhiteCard =
      /白卡/.test(product.box.outerPaper ?? '') || /白卡/.test(product.box.boxType ?? '')
    const boxPaperDefaulted = isWhiteCard && product.box.paperWeight == null
    const values: Record<string, unknown> = {
      alias: '外盒',
      quantity: 1,
      outerSizeMm: product.box.outerSizeMm ?? '',
      outerPaper: boxPaperDefaulted
        ? SMART_MATERIAL_DEFAULTS.boxWhiteCard.outerPaper
        : (product.box.outerPaper ?? '157g铜版纸'),
      // 原文给了白卡等外纸时不默认套灰板芯纸，留待确认避免误导
      innerCardboard: product.box.outerPaper || isWhiteCard ? '待确认' : '1200g灰板',
      hasInsert: false,
    }
    const boxPaperWeight =
      product.box.paperWeight ??
      (boxPaperDefaulted ? SMART_MATERIAL_DEFAULTS.boxWhiteCard.paperWeight : null)
    if (boxPaperWeight != null) values.paperWeight = boxPaperWeight
    if (boxPaperDefaulted) {
      outSources[`${prefix}.box.outerPaper`] =
        `默认值（${SMART_MATERIAL_DEFAULTS.boxWhiteCard.outerPaper}，请核对）`
    } else if (!product.box.outerPaper) {
      outSources[`${prefix}.box.outerPaper`] = '默认值（157g铜版纸，请核对）'
    }
    if (product.box.boxType) values.boxType = product.box.boxType
    if (product.box.finish) values.finish = product.box.finish
    if (product.box.remark) values.remark = product.box.remark
    components.push({ type: 'box', kindCode: 'box', alias: '外盒', values })
    if (!product.box.outerSizeMm) {
      outSources[`${prefix}.box.defaults`] = '盒子外尺寸未识别，请补填；外纸/芯纸为默认值'
    } else if (product.box.outerPaper || isWhiteCard) {
      outSources[`${prefix}.box.innerCardboard`] = '芯纸待确认（原文只给了外纸）'
    }
  }
  if (hasManualSpec(product)) {
    components.push(manualComponent(product.manual, outSources, prefix))
  }
  return components
}

function isManualComponent(c: {
  type: string
  alias: string | null
  values: Record<string, unknown>
  kindCode?: string
}): boolean {
  // 按 kind_code 判断（规则书/manual 等历史写法映射后同为 manual），不再只认「说明书」字面
  return resolveComponentKind(c).kindCode === 'manual'
}

function componentSignature(components: HistoryComponent[]): string {
  return components
    .map((c) => {
      const values = { ...c.values }
      delete values.sku
      return `${c.type}:${c.alias ?? ''}:${JSON.stringify(values, Object.keys(values).sort())}`
    })
    .sort()
    .join('|')
}

/**
 * 把历史整套部件与原文明确规格合并：
 * 历史为底（盒子/卡片/说明书/其他配件全保留），原文明确字段逐项覆盖，
 * 原文新增的配件类型追加。默认值不覆盖历史。
 */
function mergeHistoryComponents(
  product: SmartProductFields,
  history: HistoryProductCard,
  outSources: Record<string, string>,
  index: number,
): SmartComponentDraft[] {
  const explicit = componentsFromExplicit(product, outSources, index)
  const merged: SmartComponentDraft[] = cloneHistoryComponents(history.components).map((c) => ({
    type: c.type,
    kindCode: c.kindCode,
    alias: c.alias,
    values: c.values,
  }))

  const overlay = (
    target: SmartComponentDraft,
    values: Record<string, unknown>,
    explicitKeys: Array<[string, unknown]>,
  ) => {
    for (const [key, val] of explicitKeys) {
      if (val != null && val !== '') target.values[key] = val
    }
    void values
  }

  // 卡牌：原文有卡牌规格才覆盖对应字段；无则整张用历史
  if (hasCardSpec(product)) {
    const explicitCard = explicit.find((c) => c.type === 'card')
    const target = merged.find((c) => c.type === 'card')
    if (target && explicitCard) {
      overlay(target, explicitCard.values, [
        ['quantity', product.card.quantity],
        ['sizeMm', product.card.sizeMm],
        ['paperType', product.card.paperType],
        ['paperWeight', product.card.paperWeight],
        ['colorMode', product.card.colorMode],
        ['cardBackMode', product.card.cardBackMode],
        ['spotColorCount', product.card.spotColorCount],
        ['finish', product.card.finish],
        ['roundedCorner', product.card.roundedCorner],
      ])
      // 明示覆盖后清掉与历史矛盾的默认来源标注
      if (product.card.paperType) delete outSources[`products[${index}].card.paperType`]
      delete outSources[`products[${index}].card.defaults`]
      if (index === 0) delete outSources['card.defaults']
    } else if (explicitCard) {
      merged.unshift(explicitCard)
    }
  }
  // 盒子：同理
  if (hasBoxSpec(product)) {
    const explicitBox = explicit.find((c) => c.type === 'box')
    const target = merged.find((c) => c.type === 'box')
    if (target && explicitBox) {
      overlay(target, explicitBox.values, [
        ['boxType', product.box.boxType],
        ['outerSizeMm', product.box.outerSizeMm],
        ['finish', product.box.finish],
        ['outerPaper', product.box.outerPaper],
        ['paperWeight', product.box.paperWeight],
        ['remark', product.box.remark],
      ])
      if (product.box.outerPaper) delete outSources[`products[${index}].box.outerPaper`]
      delete outSources[`products[${index}].box.defaults`]
      delete outSources[`products[${index}].box.innerCardboard`]
    } else if (explicitBox) {
      merged.push(explicitBox)
    }
  }
  // 说明书：历史 custom 说明书为底，明示字段覆盖并同步 extensions
  if (hasManualSpec(product)) {
    const explicitManual = explicit.find((c) => isManualComponent(c))
    const target = merged.find((c) => isManualComponent(c))
    if (target && explicitManual) {
      overlay(target, explicitManual.values, [
        ['quantity', product.manual.quantity],
        ['sizeMm', product.manual.sizeMm],
        ['paperType', product.manual.paperType],
        ['paperWeight', product.manual.paperWeight],
        ['colorMode', product.manual.colorMode],
        ['finish', product.manual.finish],
        ['fold', product.manual.fold],
        ['remark', product.manual.remark],
      ])
      const ext = Array.isArray(target.values.extensions)
        ? [...(target.values.extensions as Array<Record<string, unknown>>)]
        : []
      const setExt = (id: string, name: string, value: string | null) => {
        if (!value) return
        const i = ext.findIndex((e) => e.id === id || e.name === name)
        const node = { id, name, valueType: 'text', value }
        if (i >= 0) ext[i] = { ...ext[i], ...node }
        else ext.push(node)
      }
      setExt('sizeMm', '尺寸', product.manual.sizeMm ? `${product.manual.sizeMm}mm` : null)
      setExt('paperType', '纸张', product.manual.paperType)
      setExt('fold', '折法', product.manual.fold)
      setExt('colorMode', '印刷', product.manual.colorMode)
      setExt('finish', '表面工艺', product.manual.finish)
      setExt('remark', '备注', product.manual.remark)
      if (ext.length) target.values.extensions = ext
      if (product.manual.paperType) delete outSources[`products[${index}].manual.paperType`]
    } else if (explicitManual) {
      merged.push(explicitManual)
    }
  }
  // 原文明示的其他配件类型（历史没有的）追加
  for (const c of explicit) {
    const covered =
      (c.type === 'card' && hasCardSpec(product)) ||
      (c.type === 'box' && hasBoxSpec(product)) ||
      (isManualComponent(c) && hasManualSpec(product))
    if (!covered) continue
    const exists =
      c.type === 'custom'
        ? merged.some((m) => isManualComponent(m))
        : merged.some((m) => m.type === c.type)
    if (!exists) merged.push(c)
  }
  return merged
}

/**
 * 组装全部商品草稿：
 * - 优先级：原文明确规格 > 产品自身历史 > 参照产品历史 > 默认值（标注）；
 * - 历史整套部件复制（盒子/卡片/说明书/其他配件），只换本次套数，
 *   不带旧数量/PO/日期/金额；
 * - 旧单商品调用方传 HistoryProductCard 仍兼容（legacy 语义）；
 * - 返回 usedHistory/historySources 供界面标注来源与跨客户/过期警告。
 */
export function buildProductsDraft(
  fields: SmartParseFields,
  sources: Record<string, string>,
  history: HistoryProductCard | SmartHistoryContext | null,
): {
  products: SmartProductDraft[]
  sources: Record<string, string>
  usedHistory: boolean
  historySources: ProductHistorySource[]
  warnings: string[]
} {
  const outSources = { ...sources }
  const warnings: string[] = []
  const ctx: SmartHistoryContext =
    history && 'components' in history ? { legacy: history } : (history ?? {})
  const legacy = ctx.legacy ?? null
  const productFields =
    fields.products.length > 0
      ? fields.products
      : fields.productName || hasCardSpec({ name: null, sets: null, card: fields.card, box: fields.box, manual: fields.manual }) || hasBoxSpec({ name: null, sets: null, card: fields.card, box: fields.box, manual: fields.manual })
        ? [
            {
              name: fields.productName,
              sets: fields.sets,
              card: fields.card,
              box: fields.box,
              manual: fields.manual,
            },
          ]
        : legacy
          ? [
              {
                name: legacy.productName,
                sets: legacy.sets,
                card: emptySmartCard(),
                box: emptySmartBox(),
                manual: emptySmartManual(),
              },
            ]
          : []
  if (productFields.length === 0) {
    return { products: [], sources: outSources, usedHistory: false, historySources: [], warnings }
  }

  let usedHistory = false
  const historySources: ProductHistorySource[] = []
  const products = productFields.map((product, index) => {
    const own =
      (product.name ? ctx.ownByProductName?.[normalizeProductName(product.name)] : null) ?? null
    const reference = ctx.reference ?? null
    // legacy 仅旧单商品路径；多商品不借 legacy 串规格
    const legacyForProduct = productFields.length === 1 ? legacy : null
    const chosen = own ?? reference ?? legacyForProduct
    const kind: ProductHistorySource['kind'] = own ? 'own' : 'reference'

    const sets = product.sets ?? 0
    if (product.sets == null) {
      outSources[`products[${index}].sets`] = '待填写（原文未给套数，请确认）'
      warnings.push(`产品「${product.name ?? index + 1}」套数待填写：原文未给套数，请补充后再确认创建`)
    }

    // 原文规格已完整覆盖历史全部配件类型与关键字段时不借历史，
    // 避免明确规格被历史（尤其其他客户）污染；缺任何一块才整套引用补齐。
    const needsHistory =
      chosen != null &&
      chosen.components.some((hc) => {
        if (hc.type === 'card') {
          return !hasCardSpec(product) || !product.card.sizeMm || product.card.quantity == null || !product.card.paperType
        }
        if (hc.type === 'box') return !hasBoxSpec(product) || !product.box.outerSizeMm
        if (isManualComponent(hc)) return !hasManualSpec(product) || !product.manual.sizeMm
        return true
      })

    let components: SmartComponentDraft[]
    if (chosen && needsHistory) {
      components = mergeHistoryComponents(product, chosen, outSources, index)
      usedHistory = true
      const fromLibrary = chosen.source === 'product'
      const fromSample = chosen.source === 'sample'
      const label =
        kind === 'own'
          ? fromLibrary
            ? fromSample ? `打样单 ${chosen.orderCode}（${chosen.productName ?? product.name ?? ''}，客户已确认）` : `商品库 ${chosen.productName ?? product.name ?? ''}（来源订单 ${chosen.orderCode}）`
            : `自身历史订单 ${chosen.orderCode}（${chosen.productName ?? product.name ?? ''}）`
          : reference && chosen === reference
            ? fromLibrary
              ? `参照产品 ${ctx.referenceName ?? chosen.productName ?? ''} 商品库（来源订单 ${chosen.orderCode}）`
              : `参照产品 ${ctx.referenceName ?? chosen.productName ?? ''} 历史订单 ${chosen.orderCode}`
            : `历史订单 ${chosen.orderCode}`
      outSources[`products[${index}].history`] = label
      if (index === 0) outSources.components = `规格引用${label}`
      historySources.push({
        productName: product.name,
        kind,
        orderCode: chosen.orderCode,
        orderDate: chosen.orderDate,
        stale: chosen.stale,
        referenceName: kind === 'reference' ? (ctx.referenceName ?? null) : null,
        source: chosen.source ?? 'history',
      })
      // 自身历史与参照不一致时以自身为准并标出差异供核对
      if (own && reference && componentSignature(own.components) !== componentSignature(reference.components)) {
        outSources[`products[${index}].history`] =
          `${label}；与参照 ${ctx.referenceName ?? reference.productName ?? ''} 规格不同，已按自身历史，请核对`
        warnings.push(
          `产品「${product.name ?? index + 1}」自身历史规格与参照 ${ctx.referenceName ?? ''} 不同，已按自身历史（${own.orderCode}），请核对`,
        )
      }
    } else {
      components = componentsFromExplicit(product, outSources, index)
    }

    for (const c of components) {
      if (c.type === 'card' && !resolveCardBackMode(c.values)) {
        warnings.push(
          `产品「${product.name ?? index + 1}」卡牌背面未确认：请确认是同一背面（通用牌背）还是不同背面，补选后才能保存订单`,
        )
        outSources[`products[${index}].card.cardBackMode`] = '待确认（同一背面/不同背面）'
      }
    }

    return {
      name: product.name ?? (index === 0 ? legacyForProduct?.productName ?? null : null),
      sets,
      components,
    }
  })

  return { products, sources: outSources, usedHistory, historySources, warnings }
}

/** 兼容旧调用方：单商品草稿 */
export function buildProductDraft(
  fields: SmartParseFields,
  sources: Record<string, string>,
  history: HistoryProductCard | SmartHistoryContext | null,
): { product: SmartParseResult['product']; sources: Record<string, string> } {
  const { products, sources: out } = buildProductsDraft(fields, sources, history)
  return { product: products[0] ?? null, sources: out }
}
