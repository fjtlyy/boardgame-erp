import { z } from 'zod'

import type { OrderStatus } from './order-status-workflow'

/**
 * 控制台 AI 自然语言助手：意图识别与查询条件解析（纯函数，可单测）。
 *
 * 分层原则（与智能录入一致）：规则优先覆盖常见问法；规则识别不了时
 * 服务端才在配置了 LLM 的情况下让模型做意图分类（结构化校验后才执行）；
 * 未配置模型则降级为规则结果并明示。写操作（建单等）只生成草稿/确认卡，
 * 本模块不落库、不执行任何写操作。
 */

export type AssistantIntent =
  | 'create_order'
  | 'query_orders'
  | 'finance_query'
  | 'tax_rebate_query'
  | 'invoice_query'
  | 'delivery_query'
  | 'navigate'
  | 'unknown'

export type OrderQueryFilter = {
  /** 关键词：客户/游戏名/订单号等，传给订单列表关键词搜索（多词 AND） */
  keyword: string
  statuses: OrderStatus[]
  /** 未发完（shipped < total） */
  unshipped: boolean
  /** 出货逾期未发完 */
  deliveryOverdue: boolean
  /** 临近出货（提醒窗口内） */
  deliveryDueSoon: boolean
  /** 部分发货未发完 */
  partialUnfinished: boolean
  /** 创建日期范围（含），YYYY-MM-DD */
  createdFrom: string | null
  createdTo: string | null
  /** 人类可读的筛选说明，展示给用户核对 */
  labels: string[]
}

export function emptyOrderQueryFilter(): OrderQueryFilter {
  return {
    keyword: '',
    statuses: [],
    unshipped: false,
    deliveryOverdue: false,
    deliveryDueSoon: false,
    partialUnfinished: false,
    createdFrom: null,
    createdTo: null,
    labels: [],
  }
}

export type AssistantContext = {
  /** 上一轮订单查询的筛选条件，追问时合并 */
  lastOrderFilter: OrderQueryFilter | null
}

export type IntentResult = {
  intent: AssistantIntent
  /** 规则命中的依据说明，界面标注「规则识别」时展示 */
  basis: string
  orderFilter: OrderQueryFilter | null
  /** navigate 意图的目标页 */
  navHref: string | null
  navLabel: string | null
  /** finance_query 的子类：应收/应付/利润 */
  financeKind: 'receivable' | 'payable' | 'profit' | null
  /** 是否为追问（合并了上一轮上下文） */
  followUp: boolean
}

export const ASSISTANT_EXAMPLES = [
  '给示例客户做 5000 套卡牌，63×88mm，300g 黑芯纸，下月交货',
  '查一下上个月未发货的订单',
  '哪些订单出货逾期了',
  '逾期应收有多少',
  '退税待申报还有多少',
  '进项发票待确认有几张',
  '打开进项发票',
] as const

const NAV_TARGETS: Array<{ keywords: string[]; href: string; label: string }> = [
  { keywords: ['进项发票', '发票台账'], href: '/incoming-invoices', label: '进项发票' },
  { keywords: ['应收应付', '对账', '应收', '应付'], href: '/finance', label: '应收应付' },
  { keywords: ['退税'], href: '/tax-rebates', label: '退税跟踪' },
  { keywords: ['报价', '利润'], href: '/quotes', label: '报价与利润' },
  { keywords: ['订单文件', '文件库', '图稿', '刀模'], href: '/order-files', label: '订单文件' },
  { keywords: ['新建客户', '客户'], href: '/customers', label: '客户' },
  { keywords: ['供应商'], href: '/suppliers', label: '供应商' },
  { keywords: ['订纸'], href: '/paper-orders', label: '订纸工单' },
  { keywords: ['装箱', '装托'], href: '/tools/pack', label: '装箱装托' },
  { keywords: ['成本计算'], href: '/tools/card-cost', label: '成本计算器' },
  { keywords: ['新建订单'], href: '/orders/new', label: '新建订单' },
  { keywords: ['订单列表', '全部订单', '订单'], href: '/orders', label: '订单' },
]

const STATUS_KEYWORDS: Array<{ keywords: string[]; statuses: OrderStatus[]; label: string }> = [
  { keywords: ['草稿'], statuses: ['draft'], label: '草稿' },
  { keywords: ['待排产', '已确认'], statuses: ['confirmed'], label: '已确认/待排产' },
  { keywords: ['生产中', '备料'], statuses: ['in_production'], label: '生产中' },
  { keywords: ['待质检', '质检'], statuses: ['production_complete_awaiting_qc', 'qc_passed_awaiting_stock_in'], label: '质检阶段' },
  { keywords: ['待发货', '待入库'], statuses: ['partially_stocked_awaiting_shipment', 'stocked_awaiting_shipment'], label: '待发货' },
  { keywords: ['部分发货', '发了一部分'], statuses: ['partially_shipped'], label: '部分发货' },
  { keywords: ['待收款', '未收款'], statuses: ['fully_shipped_awaiting_payment', 'partially_completed_awaiting_payment'], label: '待收款' },
  { keywords: ['已归档', '归档'], statuses: ['order_archived'], label: '已归档' },
]

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function fmtDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** 相对日期解析：上个月/本月/最近 N 天/今年/去年。today 为 YYYY-MM-DD。 */
export function parseRelativeDateRange(
  text: string,
  today: string,
): { from: string; to: string; label: string } | null {
  const [y, m] = today.split('-').map(Number)
  if (!y || !m) return null
  if (/上个?月|上月/.test(text)) {
    const from = new Date(y, m - 2, 1)
    const to = new Date(y, m - 1, 0)
    return { from: fmtDate(from), to: fmtDate(to), label: '上个月创建' }
  }
  if (/这个?月|本月/.test(text)) {
    return { from: fmtDate(new Date(y, m - 1, 1)), to: today, label: '本月创建' }
  }
  const recent = text.match(/最近\s*(\d{1,3})\s*天/)
  if (recent) {
    const days = Number(recent[1])
    const base = new Date(`${today}T00:00:00`)
    const from = new Date(base.getTime() - (days - 1) * 86_400_000)
    return { from: fmtDate(from), to: today, label: `最近 ${days} 天创建` }
  }
  if (/今年/.test(text)) return { from: `${y}-01-01`, to: today, label: '今年创建' }
  if (/去年/.test(text)) return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31`, label: '去年创建' }
  return null
}

const QUERY_STOPWORDS = [
  '查一下', '查一查', '查询', '查', '看一下', '看看', '列出', '显示', '有哪些', '哪些',
  '多少', '几张', '几个', '到哪一步了', '到哪一步', '进度', '状态', '的订单', '订单',
  '其中', '这些', '那些', '只看', '再', '帮我', '请', '一下', '了', '吗', '呢', '的',
]

/** 从查询句里剥掉功能词，剩下的作为关键词（客户名/游戏名/订单号） */
export function extractQueryKeyword(text: string): string {
  let s = text
  for (const w of [
    '上个月', '上月', '这个月', '本月', '今年', '去年', '未发货', '没发货', '还没发',
    '出货逾期', '逾期', '临近出货', '交期临近', '交期', '临近', '快到期', '部分发货', '发了一部分', '未发完',
    '草稿', '待排产', '已确认', '生产中', '备料', '待质检', '质检', '待发货', '待入库',
    '待收款', '未收款', '已归档', '归档',
  ]) {
    s = s.split(w).join(' ')
  }
  s = s.replace(/最近\s*\d{1,3}\s*天/g, ' ')
  for (const w of QUERY_STOPWORDS) s = s.split(w).join(' ')
  return s.replace(/[，。？?！!、：:；;「」『』“”"'（）()]/g, ' ').replace(/\s+/g, ' ').trim()
}

export function parseOrderQueryFilter(text: string, today: string): OrderQueryFilter {
  const filter = emptyOrderQueryFilter()
  if (/未发货|没发货|还没发|未发完/.test(text)) {
    filter.unshipped = true
    filter.labels.push('未发完')
  }
  if (/出货逾期|逾期未发|交期逾期/.test(text) || (/逾期/.test(text) && /订单|出货|交期/.test(text))) {
    filter.deliveryOverdue = true
    filter.unshipped = true
    filter.labels.push('出货逾期')
  }
  if (/临近出货|快到期|马上到期|即将出货/.test(text)) {
    filter.deliveryDueSoon = true
    filter.labels.push('临近出货')
  }
  if (/部分发货|发了一部分|批次未发完/.test(text)) {
    filter.partialUnfinished = true
    filter.labels.push('批次未发完')
  }
  for (const s of STATUS_KEYWORDS) {
    if (s.keywords.some((k) => text.includes(k))) {
      filter.statuses.push(...s.statuses)
      filter.labels.push(s.label)
    }
  }
  const range = parseRelativeDateRange(text, today)
  if (range) {
    filter.createdFrom = range.from
    filter.createdTo = range.to
    filter.labels.push(range.label)
  }
  filter.keyword = extractQueryKeyword(text)
  if (filter.keyword) filter.labels.push(`关键词「${filter.keyword}」`)
  return filter
}

/** 追问合并：上一轮条件为底，本轮新条件覆盖/叠加 */
export function mergeOrderFilters(
  prev: OrderQueryFilter,
  next: OrderQueryFilter,
): OrderQueryFilter {
  return {
    keyword: next.keyword || prev.keyword,
    statuses: next.statuses.length ? next.statuses : prev.statuses,
    unshipped: prev.unshipped || next.unshipped,
    deliveryOverdue: prev.deliveryOverdue || next.deliveryOverdue,
    deliveryDueSoon: prev.deliveryDueSoon || next.deliveryDueSoon,
    partialUnfinished: prev.partialUnfinished || next.partialUnfinished,
    createdFrom: next.createdFrom ?? prev.createdFrom,
    createdTo: next.createdTo ?? prev.createdTo,
    labels: [...new Set([...prev.labels, ...next.labels])],
  }
}

const FOLLOW_UP_RE = /^(其中|这些|那些|只看|再|那|然后)|其中|只看/
const CREATE_RE =
  /^(新建|创建|生成|录入|下单|做一?个?订单|帮我(新建|创建|生成|录入))|做\s*\d+\s*套|生产\s*\d+\s*套|订\s*\d+\s*套|\d+\s*套.*(卡牌|桌游|游戏|盒)/
const QUERY_RE = /查|看|列出|显示|有哪些|哪些|多少|几张|几个|到哪一步|进度|状态/
const NAV_RE = /^(打开|进入|去|跳转|前往)/

export function classifyIntent(
  rawText: string,
  today: string,
  context: AssistantContext = { lastOrderFilter: null },
): IntentResult {
  const text = rawText.trim()
  const base: IntentResult = {
    intent: 'unknown',
    basis: '未识别',
    orderFilter: null,
    navHref: null,
    navLabel: null,
    financeKind: null,
    followUp: false,
  }
  if (!text) return base

  // 追问：有上一轮订单查询上下文且本句是筛选式追问
  if (context.lastOrderFilter && FOLLOW_UP_RE.test(text) && !CREATE_RE.test(text)) {
    const next = parseOrderQueryFilter(text, today)
    return {
      ...base,
      intent: 'query_orders',
      basis: '追问合并上一轮筛选',
      orderFilter: mergeOrderFilters(context.lastOrderFilter, next),
      followUp: true,
    }
  }

  // 财务查询（利润/应收/应付）优先于订单查询，避免「待收款订单利润」误判
  if (/利润|毛利|赚了|盈利/.test(text)) {
    return { ...base, intent: 'finance_query', financeKind: 'profit', basis: '利润关键词' }
  }
  if (/应收|欠款|逾期.*款|款.*逾期|未收款金额|收款/.test(text) && !/订单/.test(text)) {
    return { ...base, intent: 'finance_query', financeKind: 'receivable', basis: '应收关键词' }
  }
  if (/应付|欠供应商|要付.*款|付款/.test(text) && !/订单/.test(text)) {
    return { ...base, intent: 'finance_query', financeKind: 'payable', basis: '应付关键词' }
  }
  if (/退税/.test(text)) {
    return { ...base, intent: 'tax_rebate_query', basis: '退税关键词' }
  }
  if (/发票/.test(text) && (QUERY_RE.test(text) || /待确认|待核对/.test(text))) {
    return { ...base, intent: 'invoice_query', basis: '发票查询关键词' }
  }
  if (/交期|临近出货|出货逾期|子合同逾期|批次未发完/.test(text) && !/订单/.test(text.replace(/交期|出货/g, ''))) {
    // 纯交期问法走交期摘要；带客户/游戏名等具体条件时落到订单查询
    const kw = extractQueryKeyword(text)
    if (!kw) return { ...base, intent: 'delivery_query', basis: '交期关键词' }
  }

  // 导航：打开/去 + 页面名；「新建客户」这类也归导航（写操作在目标页确认）
  if (NAV_RE.test(text) || /^新建(客户|供应商)$/.test(text)) {
    for (const t of NAV_TARGETS) {
      if (t.keywords.some((k) => text.includes(k))) {
        return { ...base, intent: 'navigate', navHref: t.href, navLabel: t.label, basis: '导航关键词' }
      }
    }
  }

  // 建单：一句话订单描述（数量+套/明确建单动词），且不是查询句
  if (CREATE_RE.test(text) && !/^(查|看|列出)/.test(text)) {
    return { ...base, intent: 'create_order', basis: '建单句式（数量/套数或建单动词）' }
  }

  // 订单查询
  if (QUERY_RE.test(text) || /订单/.test(text) || /未发货|逾期|临近出货/.test(text)) {
    return {
      ...base,
      intent: 'query_orders',
      basis: '订单查询句式',
      orderFilter: parseOrderQueryFilter(text, today),
    }
  }

  return base
}

/** 权限门：利润/应收/应付/退税仅管理员；返回拒绝原因或 null */
export function assistantPermissionDenial(
  intent: AssistantIntent,
  financeKind: IntentResult['financeKind'],
  isAdmin: boolean,
): string | null {
  if (isAdmin) return null
  if (intent === 'finance_query') {
    return financeKind === 'profit'
      ? '利润数据仅管理员可见，我不能为你查询。'
      : '应收应付数据仅管理员可见，我不能为你查询。'
  }
  if (intent === 'tax_rebate_query') return '退税数据仅管理员可见，我不能为你查询。'
  return null
}

/** LLM 意图分类输出校验（模型只做分类与关键词抽取，不直接执行） */
export const LlmIntentSchema = z.object({
  intent: z.enum([
    'create_order',
    'query_orders',
    'finance_query',
    'tax_rebate_query',
    'invoice_query',
    'delivery_query',
    'navigate',
    'unknown',
  ]),
  keyword: z.string().max(100).nullable().optional(),
  navLabel: z.string().max(50).nullable().optional(),
})

export type LlmIntent = z.infer<typeof LlmIntentSchema>

/** 把 LLM 分类结果转成 IntentResult；导航目标必须在白名单内，关键词须在原文出现 */
export function intentFromLlm(
  raw: unknown,
  text: string,
  today: string,
): IntentResult | null {
  const parsed = LlmIntentSchema.safeParse(raw)
  if (!parsed.success) return null
  const { intent, keyword, navLabel } = parsed.data
  const base: IntentResult = {
    intent,
    basis: 'AI 意图识别',
    orderFilter: null,
    navHref: null,
    navLabel: null,
    financeKind: null,
    followUp: false,
  }
  if (intent === 'query_orders' || intent === 'delivery_query') {
    const filter = parseOrderQueryFilter(text, today)
    // 模型抽的关键词必须能在原文找到，防编造筛选条件
    if (keyword && text.includes(keyword)) {
      filter.keyword = keyword
      if (!filter.labels.some((l) => l.includes(keyword))) {
        filter.labels.push(`关键词「${keyword}」`)
      }
    }
    return { ...base, intent: 'query_orders', orderFilter: filter }
  }
  if (intent === 'navigate') {
    const target = NAV_TARGETS.find(
      (t) => t.label === navLabel || t.keywords.some((k) => text.includes(k)),
    )
    if (!target) return null
    return { ...base, navHref: target.href, navLabel: target.label }
  }
  if (intent === 'finance_query') {
    const kind = /利润|毛利/.test(text) ? 'profit' : /应付|付款/.test(text) ? 'payable' : 'receivable'
    return { ...base, financeKind: kind }
  }
  return base
}
