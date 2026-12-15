import { z } from 'zod'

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
  /** 数据来源：历史订单（默认）或商品模板兜底 */
  source?: 'history' | 'template'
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
  } else if (typeof v.quantity === 'number') {
    parts.push(`×${v.quantity}件/套`)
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

/** 商品名归一：去首尾/合并空白、全角转半角、小写（精确匹配口径） */
export function normalizeProductName(name: string): string {
  return name
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
}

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
    // 历史订单优先于模板兜底（同客户维度内）
    const aTpl = a.source === 'template' ? 1 : 0
    const bTpl = b.source === 'template' ? 1 : 0
    if (aTpl !== bTpl) return aTpl - bTpl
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
): Array<{ type: string; alias: string | null; values: Record<string, unknown> }> {
  return components.map((c) => {
    const values = JSON.parse(JSON.stringify(c.values ?? {})) as Record<string, unknown>
    delete values.sku
    return { type: c.type, alias: c.alias, values }
  })
}

/** 把一张历史卡片转成可直接填入商品表单的草稿（套数+全部配件全字段） */
export function draftFromHistoryCard(card: HistoryProductCard): {
  name: string | null
  sets: number
  components: Array<{ type: string; alias: string | null; values: Record<string, unknown> }>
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
}

export type SmartParseFields = {
  customerId: string | null
  customerNameHint: string | null
  title: string | null
  productName: string | null
  sets: number | null
  poNumber: string | null
  currency: string | null
  totalAmount: number | null
  expectedShipDate: string | null
  card: {
    quantity: number | null
    sizeMm: string | null
    paperType: string | null
    paperWeight: number | null
    colorMode: string | null
    finish: string | null
    roundedCorner: boolean | null
  }
  box: {
    boxType: string | null
    outerSizeMm: string | null
    finish: string | null
  }
}

export type SmartParseResult = {
  engine: 'rule' | 'llm'
  fields: SmartParseFields
  /** 可直接带入表单的商品草稿（已合并历史补全/默认值）；无商品信息时为 null */
  product: { name: string | null; sets: number; components: SmartComponentDraft[] } | null
  sources: Record<string, string>
  warnings: string[]
  /** 历史补全来源订单号（有则标注） */
  historyOrderCode: string | null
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
    card: {
      quantity: null,
      sizeMm: null,
      paperType: null,
      paperWeight: null,
      colorMode: null,
      finish: null,
      roundedCorner: null,
    },
    box: { boxType: null, outerSizeMm: null, finish: null },
  }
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
    const hint = t.match(/(?:给|客户[:\s]*|customer[:\s]*)\s*([^\s,，。;；]{2,30}?)(?:做|下单|订|的订单|订单|,|\s|$)/i)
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

  // 尺寸：三维优先判盒子，二维判卡牌
  const size3 = t.match(/(\d{2,4})\s*[x×*]\s*(\d{2,4})\s*[x×*]\s*(\d{2,4})\s*(?:mm)?/i)
  if (size3) {
    fields.box.outerSizeMm = `${size3[1]}x${size3[2]}x${size3[3]}`
    sources['box.outerSizeMm'] = '原文'
  }
  const size2 = t.replace(size3?.[0] ?? '', '').match(/(\d{2,3})\s*[x×*]\s*(\d{2,3})\s*(?:mm)?/i)
  if (size2) {
    fields.card.sizeMm = `${size2[1]} x ${size2[2]}`
    sources['card.sizeMm'] = '原文'
  }

  // 纸张克重与类型
  const weight = t.match(/(\d{2,4})\s*(?:gsm|g\b|克)/i)
  if (weight) {
    fields.card.paperWeight = Number(weight[1])
    sources['card.paperWeight'] = '原文'
  }
  const paperKind = t.match(/(黑芯|蓝芯|白芯|铜版|哑粉|双胶|牛皮)(?:纸|卡)?/)
  if (paperKind) {
    const kind = paperKind[1]
    fields.card.paperType = fields.card.paperWeight
      ? `${fields.card.paperWeight}g${kind}纸`
      : `${kind}纸`
    sources['card.paperType'] = '原文'
  } else if (/blue core/i.test(t)) {
    fields.card.paperType = fields.card.paperWeight ? `${fields.card.paperWeight}g蓝芯纸` : '蓝芯纸'
    sources['card.paperType'] = '原文'
  } else if (/black core/i.test(t)) {
    fields.card.paperType = fields.card.paperWeight ? `${fields.card.paperWeight}g黑芯纸` : '黑芯纸'
    sources['card.paperType'] = '原文'
  }

  if (/4c\s*\+\s*4c|双面彩印|double[- ]sided/i.test(t)) {
    fields.card.colorMode = '4c-4c'
    sources['card.colorMode'] = '原文'
  } else if (/4c\s*\+\s*1c|单面彩印/i.test(t)) {
    fields.card.colorMode = '4c-1c'
    sources['card.colorMode'] = '原文'
  } else if (/4c\s*\+\s*0c/i.test(t)) {
    fields.card.colorMode = '4c-0c'
    sources['card.colorMode'] = '原文'
  }

  const finish = t.match(/(哑膜|光膜|亮膜|UV|烫金|烫银|压纹|布纹|linen|matte|gloss)/i)
  if (finish) {
    const map: Record<string, string> = { matte: '哑膜', gloss: '光膜', linen: '布纹' }
    fields.card.finish = map[finish[1].toLowerCase()] ?? finish[1]
    sources['card.finish'] = '原文'
  }
  if (/圆角|rounded corners?/i.test(t)) {
    fields.card.roundedCorner = true
    sources['card.roundedCorner'] = '原文'
  }

  const boxType = t.match(/(天地盖|插盒|抽屉盒|磁吸盒|铁盒|木盒|tuck box|rigid box|drawer box|magnetic box|tin box)/i)
  if (boxType) {
    fields.box.boxType = boxType[1]
    sources['box.boxType'] = '原文'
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

  // 商品名：书名号/引号/「产品:」优先，其次品类词
  const named =
    t.match(/《([^》]{1,60})》/) ??
    t.match(/(?:产品|商品|product|item)\s*[:：]\s*([^\n,，。;；]{1,60})/i) ??
    t.match(/[“"]([^”"]{2,60})[”"]/)
  if (named) {
    fields.productName = named[1].trim()
    sources.productName = '原文'
  } else if (/卡牌|卡组|playing cards|card game/i.test(t)) {
    fields.productName = '卡牌'
    sources.productName = '原文（品类词）'
  } else if (/桌游|board ?game/i.test(t)) {
    fields.productName = '桌游'
    sources.productName = '原文（品类词）'
  }
  if (fields.productName) {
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

export const LlmOrderOutputSchema = z.object({
  customerName: NullableString,
  title: NullableString,
  productName: NullableString,
  sets: NullableNumber,
  poNumber: NullableString,
  currency: NullableString,
  totalAmount: NullableNumber,
  expectedShipDate: NullableString,
  card: z
    .object({
      quantity: NullableNumber,
      sizeMm: NullableString,
      paperType: NullableString,
      paperWeight: NullableNumber,
      colorMode: NullableString,
      finish: NullableString,
      roundedCorner: z.boolean().nullable().optional(),
    })
    .nullable()
    .optional(),
  box: z
    .object({
      boxType: NullableString,
      outerSizeMm: NullableString,
      finish: NullableString,
    })
    .nullable()
    .optional(),
})

export type LlmOrderOutput = z.infer<typeof LlmOrderOutputSchema>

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
  const parsed = LlmOrderOutputSchema.safeParse(llmRaw)
  if (!parsed.success) {
    warnings.push('AI 返回结构不符合预期，已忽略 AI 结果，仅用规则解析')
    return { fields, sources, warnings }
  }
  const llm = parsed.data
  const drop = (label: string) =>
    warnings.push(`AI 给出的${label}在原文中找不到出处，已丢弃（防编造）`)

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
  if (llm.productName && !fields.productName) {
    fields.productName = llm.productName
    sources.productName = 'AI推断'
  }
  if (llm.sets != null && fields.sets == null) {
    if (numberAppearsInText(llm.sets, originalText)) {
      fields.sets = llm.sets
      sources.sets = 'AI推断（原文有出处）'
    } else drop('套数')
  }
  if (llm.totalAmount != null && fields.totalAmount == null) {
    if (numberAppearsInText(llm.totalAmount, originalText)) {
      fields.totalAmount = llm.totalAmount
      sources.totalAmount = 'AI推断（原文有出处）'
    } else drop('金额')
  }
  if (llm.currency && !fields.currency && /^[A-Za-z]{3}$/.test(llm.currency)) {
    fields.currency = llm.currency.toUpperCase()
    sources.currency = 'AI推断'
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
    // 日期出处：原文含完整日期，或含月/日数字组合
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
  const card = llm.card ?? {}
  if (card.quantity != null && fields.card.quantity == null) {
    if (numberAppearsInText(card.quantity, originalText)) {
      fields.card.quantity = card.quantity
      sources['card.quantity'] = 'AI推断（原文有出处）'
    } else drop('每套张数')
  }
  if (card.sizeMm && !fields.card.sizeMm) {
    fields.card.sizeMm = card.sizeMm
    sources['card.sizeMm'] = 'AI推断'
  }
  if (card.paperType && !fields.card.paperType) {
    fields.card.paperType = card.paperType
    sources['card.paperType'] = 'AI推断'
  }
  if (card.paperWeight != null && fields.card.paperWeight == null) {
    if (numberAppearsInText(card.paperWeight, originalText)) {
      fields.card.paperWeight = card.paperWeight
      sources['card.paperWeight'] = 'AI推断（原文有出处）'
    } else drop('纸张克重')
  }
  if (card.colorMode && !fields.card.colorMode) {
    fields.card.colorMode = card.colorMode
    sources['card.colorMode'] = 'AI推断'
  }
  if (card.finish && !fields.card.finish) {
    fields.card.finish = card.finish
    sources['card.finish'] = 'AI推断'
  }
  if (card.roundedCorner != null && fields.card.roundedCorner == null) {
    fields.card.roundedCorner = card.roundedCorner
    sources['card.roundedCorner'] = 'AI推断'
  }
  const box = llm.box ?? {}
  if (box.boxType && !fields.box.boxType) {
    fields.box.boxType = box.boxType
    sources['box.boxType'] = 'AI推断'
  }
  if (box.outerSizeMm && !fields.box.outerSizeMm) {
    fields.box.outerSizeMm = box.outerSizeMm
    sources['box.outerSizeMm'] = 'AI推断'
  }
  if (box.finish && !fields.box.finish) {
    fields.box.finish = box.finish
    sources['box.finish'] = 'AI推断'
  }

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

// ─── 商品草稿组装：原文规格 + 历史补全 + 默认值 ───────────────────────────────

/**
 * 组装可带入表单的商品草稿：
 * - 有历史卡片时以其配件为底，原文明确给出的规格覆盖，缺失字段标注历史来源；
 * - 无历史时按原文规格新建卡牌/盒子配件，必填缺失用默认值并标注。
 */
export function buildProductDraft(
  fields: SmartParseFields,
  sources: Record<string, string>,
  history: HistoryProductCard | null,
): { product: SmartParseResult['product']; sources: Record<string, string> } {
  const outSources = { ...sources }
  const hasCardSpec = Object.values(fields.card).some((v) => v != null)
  const hasBoxSpec = Object.values(fields.box).some((v) => v != null)
  if (!fields.productName && !hasCardSpec && !hasBoxSpec && !history) {
    return { product: null, sources: outSources }
  }

  const sets = fields.sets ?? history?.sets ?? 1000
  if (fields.sets == null) {
    outSources.sets = history?.sets ? `历史订单 ${history.orderCode}` : '默认值（1000套，请确认）'
  }

  let components: SmartComponentDraft[]
  if (history) {
    components = history.components.map((c) => {
      const values = { ...c.values }
      delete values.sku
      return { type: c.type, alias: c.alias, values }
    })
    outSources.components = `历史订单 ${history.orderCode}`
    // 原文规格覆盖历史同类配件
    const cardCmp = components.find((c) => c.type === 'card')
    if (cardCmp && hasCardSpec) {
      if (fields.card.quantity != null) cardCmp.values.quantity = fields.card.quantity
      if (fields.card.sizeMm) cardCmp.values.sizeMm = fields.card.sizeMm
      if (fields.card.paperType) cardCmp.values.paperType = fields.card.paperType
      if (fields.card.paperWeight != null) cardCmp.values.paperWeight = fields.card.paperWeight
      if (fields.card.colorMode) cardCmp.values.colorMode = fields.card.colorMode
      if (fields.card.finish) cardCmp.values.finish = fields.card.finish
      if (fields.card.roundedCorner != null) {
        cardCmp.values.roundedCorner = fields.card.roundedCorner
        if (fields.card.roundedCorner && cardCmp.values.cornerRadiusMm == null) {
          cardCmp.values.cornerRadiusMm = 3.5
        }
      }
    }
    const boxCmp = components.find((c) => c.type === 'box')
    if (boxCmp && hasBoxSpec) {
      if (fields.box.boxType) boxCmp.values.boxType = fields.box.boxType
      if (fields.box.outerSizeMm) boxCmp.values.outerSizeMm = fields.box.outerSizeMm
      if (fields.box.finish) boxCmp.values.finish = fields.box.finish
    }
  } else {
    components = []
    if (hasCardSpec || fields.productName === '卡牌' || !hasBoxSpec) {
      const values: Record<string, unknown> = {
        alias: '卡牌',
        quantity: fields.card.quantity ?? 54,
        shape: 'rect',
        sizeMm: fields.card.sizeMm ?? '63 x 88',
        paperType: fields.card.paperType ?? '300g黑芯纸',
        colorMode: fields.card.colorMode ?? '4c-4c',
        roundedCorner: fields.card.roundedCorner ?? true,
        cornerRadiusMm: 3.5,
        independentPack: false,
      }
      if (fields.card.paperWeight != null) values.paperWeight = fields.card.paperWeight
      if (fields.card.finish) values.finish = fields.card.finish
      components.push({ type: 'card', alias: '卡牌', values })
      const defaulted: string[] = []
      if (fields.card.quantity == null) defaulted.push('每套张数54')
      if (!fields.card.sizeMm) defaulted.push('尺寸63x88')
      if (!fields.card.paperType) defaulted.push('300g黑芯纸')
      if (!fields.card.colorMode) defaulted.push('双面彩印')
      if (defaulted.length) {
        outSources['card.defaults'] = `默认值（${defaulted.join('、')}，请核对）`
      }
    }
    if (hasBoxSpec) {
      const values: Record<string, unknown> = {
        alias: '外盒',
        quantity: 1,
        outerSizeMm: fields.box.outerSizeMm ?? '',
        outerPaper: '157g铜版纸',
        innerCardboard: '1200g灰板',
        hasInsert: false,
      }
      if (fields.box.boxType) values.boxType = fields.box.boxType
      if (fields.box.finish) values.finish = fields.box.finish
      components.push({ type: 'box', alias: '外盒', values })
      if (!fields.box.outerSizeMm) {
        outSources['box.defaults'] = '盒子外尺寸未识别，请补填；外纸/芯纸为默认值'
      }
    }
  }

  return {
    product: {
      name: fields.productName ?? history?.productName ?? null,
      sets,
      components,
    },
    sources: outSources,
  }
}
