import { z } from 'zod'

import {
  parseOrderReference,
  type LastOrderRef,
  type OrderRefMatch,
} from './ai-actions'
import { isDraftPatchIntent } from './mobile-draft-patch'
import type { AiPageContext } from './ai-control'
import type { SelectedComponentRef, SelectedOrderRef } from './ai-selection'
import type { AiPlan } from './ai-plan'
import type { OrderStatus } from './order-status-workflow'

/**
 * 控制台 AI 自然语言助手：意图识别与查询条件解析（纯函数，可单测）。
 *
 * 分层原则（与智能录入一致）：规则优先覆盖常见问法；规则识别不了时
 * 服务端才在配置了 LLM 的情况下让模型做意图分类（结构化校验后才执行）；
 * 未配置模型则降级为规则结果并明示。写操作（建单/推状态/发货/收付款）只生成草稿/确认卡，
 * 本模块不落库、不执行任何写操作。
 */

export type AssistantIntent =
  | 'create_order'
  | 'patch_order_draft'
  | 'query_orders'
  | 'order_detail'
  | 'paper_order_query'
  | 'quote_estimate'
  | 'finance_query'
  | 'tax_rebate_query'
  | 'invoice_query'
  | 'die_query'
  | 'delivery_query'
  | 'advance_order_status'
  | 'create_shipment'
  | 'record_payment'
  | 'update_order'
  | 'generate_dieline'
  | 'subcontract'
  | 'shipment_batch'
  | 'invoice_action'
  | 'copy_order'
  | 'tax_rebate_update'
  | 'quote_convert'
  | 'party'
  | 'dictionary'
  | 'order_file'
  | 'customs'
  | 'paper_order_action'
  | 'report_export'
  | 'misc_query'
  | 'coverage'
  | 'audit_query'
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
  /** 数量筛选语义：sets=订单总套数(total_sets)，cardsPerSet=单套卡牌张数(components card values.quantity)，amount=订单金额 */
  quantityKind: 'sets' | 'cardsPerSet' | 'amount' | null
  minQuantity: number | null
  maxQuantity: number | null
  /** 统计问法：直接报符合条件订单数量+列表 */
  countOnly: boolean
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
    quantityKind: null,
    minQuantity: null,
    maxQuantity: null,
    countOnly: false,
    labels: [],
  }
}

export type AssistantContext = {
  /** 上一轮订单查询的筛选条件，追问时合并 */
  lastOrderFilter: OrderQueryFilter | null
  /** 上一轮展示的订单列表（用于「第一单」「这单」指代消解） */
  lastOrders?: LastOrderRef[]
  /** 当前存在未确认建单草稿时，用于判断「客户是…/改成3000套」增量修改意图 */
  hasActiveDraft?: boolean
  /** 全局入口的当前页面上下文（服务端复核订单对象，不只信客户端） */
  pageContext?: AiPageContext | null
  /** 待澄清的结构化计划（用户答复选项后服务端校验续接，不信任客户端字段） */
  pendingPlan?: AiPlan | null
  pendingPlanText?: string | null
  /** 建订单逐项问答状态（服务端 Zod 校验续接） */
  orderDialogue?: unknown
  /** 对话中点亮选中的订单/配件（服务端复核，操作范围以此收窄） */
  selectedOrders?: SelectedOrderRef[]
  selectedComponents?: SelectedComponentRef[]
}

export type IntentResult = {
  intent: AssistantIntent
  /** 规则命中的依据说明，界面标注「规则识别」时展示 */
  basis: string
  orderFilter: OrderQueryFilter | null
  /** 单单详情或行动目标订单引用 */
  orderRef?: OrderRefMatch | null
  /** 应收/应付按往来单位筛选时的名称提示 */
  financePartyHint?: string | null
  /** navigate 意图的目标页 */
  navHref: string | null
  navLabel: string | null
  /** finance_query 的子类：应收/应付/利润 */
  financeKind: 'receivable' | 'payable' | 'profit' | null
  /** 是否为追问（合并了上一轮上下文） */
  followUp: boolean
  /** 复杂数值/统计问法：优先交 LLM 解析结构化条件，规则仅作降级 */
  needsLlm: boolean
}

export const ASSISTANT_EXAMPLES = [
  '给示例客户做 5000 套卡牌，63×88mm，300g 黑芯纸，下月交货',
  '查一下上个月未发货的订单',
  '哪些订单出货逾期了',
  '逾期应收有多少',
  '退税待申报还有多少',
  '进项发票待确认有几张',
  '打开进项发票',
  '示例客户所有订单旗下，卡牌 150 张的全部改成 151 张',
] as const

const NAV_TARGETS: Array<{ keywords: string[]; href: string; label: string }> = [
  { keywords: ['进项发票', '发票台账'], href: '/incoming-invoices', label: '进项发票' },
  { keywords: ['应收应付', '对账', '应收', '应付'], href: '/finance', label: '应收应付' },
  { keywords: ['退税'], href: '/tax-rebates', label: '退税跟踪' },
  { keywords: ['审计记录', '审计'], href: '/audit', label: '审计记录' },
  { keywords: ['报价', '利润'], href: '/quotes', label: '报价与利润' },
  { keywords: ['已有刀模', '刀模清单'], href: '/card-dies', label: '已有刀模' },
  { keywords: ['订单文件', '文件库', '图稿'], href: '/order-files', label: '订单文件' },
  { keywords: ['新建客户', '客户'], href: '/customers', label: '客户' },
  { keywords: ['供应商'], href: '/suppliers', label: '供应商' },
  { keywords: ['订纸'], href: '/paper-orders', label: '订纸工单' },
  { keywords: ['装箱', '装托'], href: '/tools/pack', label: '装箱装托' },
  { keywords: ['成本计算'], href: '/tools/card-cost', label: '成本计算器' },
  { keywords: ['刀线工具', '刀线'], href: '/tools/box-3d', label: '刀线工具' },
  { keywords: ['对账单'], href: '/finance/statement', label: '对账单' },
  { keywords: ['订纸规则', '前缀规则'], href: '/paper-orders/rules', label: '订纸客户前缀规则' },
  { keywords: ['控制台', '首页'], href: '/', label: '控制台' },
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

function monthLastDay(year: number, month: number): string {
  return fmtDate(new Date(year, month, 0))
}

function normalizeYmd(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const d = new Date(year, month - 1, day)
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null
  return `${year}-${pad(month)}-${pad(day)}`
}

/**
 * 日期范围解析（兼容相对日期 + 任意显式起止日期/年月/季度/半年）。today 为 YYYY-MM-DD。
 */
export function parseRelativeDateRange(
  text: string,
  today: string,
): { from: string; to: string; label: string } | null {
  const [y, m] = today.split('-').map(Number)
  if (!y || !m) return null

  // 1. 显式起止日期：2026-03-01 到/至/- 2026-06-30 或 2026年3月1日 到 2026年6月30日
  const fullYmdRe =
    /(\d{4})\s*[-/年.]\s*(\d{1,2})\s*[-/月.]\s*(\d{1,2})日?\s*(?:到|至|~|—|–|-)\s*(\d{4})\s*[-/年.]\s*(\d{1,2})\s*[-/月.]\s*(\d{1,2})日?/
  const fullM = text.match(fullYmdRe)
  if (fullM) {
    const f = normalizeYmd(Number(fullM[1]), Number(fullM[2]), Number(fullM[3]))
    const t = normalizeYmd(Number(fullM[4]), Number(fullM[5]), Number(fullM[6]))
    if (f && t && f <= t) {
      return { from: f, to: t, label: `${f} 至 ${t}` }
    }
  }

  // 2. 同年/省略年的月日范围：3月1日到5月15日 / 2026年3月1日到5月15日
  const mdRangeRe =
    /(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?\s*(?:到|至|~|—|–|-)\s*(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?/
  const mdM = text.match(mdRangeRe)
  if (mdM) {
    const fy = mdM[1] ? Number(mdM[1]) : y
    const ty = mdM[4] ? Number(mdM[4]) : fy
    const f = normalizeYmd(fy, Number(mdM[2]), Number(mdM[3]))
    const t = normalizeYmd(ty, Number(mdM[5]), Number(mdM[6]))
    if (f && t && f <= t) {
      return { from: f, to: t, label: `${f} 至 ${t}` }
    }
  }

  // 3. 年月范围：2026年1月到3月 / 2026-01 到 2026-03 / 1月到3月
  const ymRangeRe =
    /(?:(\d{4})\s*[-/年.]\s*)?(\d{1,2})\s*月份?\s*(?:到|至|~|—|–|-)\s*(?:(\d{4})\s*[-/年.]\s*)?(\d{1,2})\s*月份?/
  const ymM = text.match(ymRangeRe)
  if (ymM) {
    const fy = ymM[1] ? Number(ymM[1]) : y
    const fm = Number(ymM[2])
    const ty = ymM[3] ? Number(ymM[3]) : fy
    const tm = Number(ymM[4])
    if (fm >= 1 && fm <= 12 && tm >= 1 && tm <= 12) {
      const f = `${fy}-${pad(fm)}-01`
      const t = monthLastDay(ty, tm)
      if (f <= t) return { from: f, to: t, label: `${fy}年${fm}月-${ty === fy ? '' : `${ty}年`}${tm}月` }
    }
  }

  // 4. 季度与半年（支持去年/2025年/今年）
  const targetYearMatch = text.match(/(\d{4})\s*年/)
  const targetYear = targetYearMatch ? Number(targetYearMatch[1]) : /去年/.test(text) ? y - 1 : y
  const qMatch = text.match(/(?:第?\s*([1-4一二三四])\s*季度|Q([1-4]))/i)
  if (qMatch) {
    const qMap: Record<string, number> = { '1': 1, 一: 1, '2': 2, 二: 2, '3': 3, 三: 3, '4': 4, 四: 4 }
    const q = qMap[(qMatch[1] ?? qMatch[2]).toUpperCase()] ?? 1
    const sm = (q - 1) * 3 + 1
    const em = q * 3
    return {
      from: `${targetYear}-${pad(sm)}-01`,
      to: monthLastDay(targetYear, em),
      label: `${targetYear}年Q${q}`,
    }
  }
  if (/上半年/.test(text)) {
    return { from: `${targetYear}-01-01`, to: `${targetYear}-06-30`, label: `${targetYear}年上半年` }
  }
  if (/下半年/.test(text)) {
    return { from: `${targetYear}-07-01`, to: `${targetYear}-12-31`, label: `${targetYear}年下半年` }
  }

  // 5. 相对日期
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

  // 6. 单月：2026年5月 / 5月份 / 5月
  const singleMonth = text.match(/(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月份?/)
  if (singleMonth) {
    const sy = singleMonth[1] ? Number(singleMonth[1]) : /去年/.test(text) ? y - 1 : y
    const sm = Number(singleMonth[2])
    if (sm >= 1 && sm <= 12) {
      return {
        from: `${sy}-${pad(sm)}-01`,
        to: monthLastDay(sy, sm),
        label: `${sy}年${sm}月`,
      }
    }
  }

  if (/今年/.test(text)) return { from: `${y}-01-01`, to: today, label: '今年创建' }
  if (/去年/.test(text)) return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31`, label: '去年创建' }
  return null
}

export const parseDateRange = parseRelativeDateRange

const QUERY_STOPWORDS = [
  '查看一下', '查看', '查一下', '查一查', '查询', '查', '看一下', '看看', '列出', '显示', '有哪些', '哪些',
  '统计一下', '统计', '汇总', '下单数量', '下单量', '下单数', '下了多少', '下单', '套数', '数量',
  '多少', '几张', '几个', '到哪一步了', '到哪一步', '进度', '状态', '的订单', '订单',
  '其中', '这些', '那些', '只看', '再', '帮我', '请', '一下', '了', '吗', '呢', '的',
  '所有', '全部', '名下', '相关', '有关', '之间', '期间', '以内', '之内', '到', '至',
]

/** 从查询句里剥掉功能词，剩下的作为关键词（客户名/游戏名/订单号） */
export function extractQueryKeyword(text: string): string {
  // 「客户」仅作功能词时清洗，避免误伤含客户二字的客户名
  let s = text.replace(/查看客户|客户名下|客户所有|客户全部|客人/g, ' ')
  s = s.replace(/(^|\s)客户(?=\s|$)/g, ' ')
  // 剥离显式日期表达式，避免把日期数字当成关键词
  s = s
    .replace(/\d{4}\s*[-/年.]\s*\d{1,2}\s*[-/月.]\s*\d{1,2}日?/g, ' ')
    .replace(/\d{1,2}\s*月\s*\d{1,2}\s*[日号]?/g, ' ')
    .replace(/(?:\d{4}\s*[-/年.]\s*)?\d{1,2}\s*月份?/g, ' ')
    .replace(/\d{4}\s*年/g, ' ')
    .replace(/第?\s*[1-4一二三四]\s*季度|Q[1-4]/gi, ' ')
    .replace(/上半年|下半年/g, ' ')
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
  return s.replace(/[，。？?！!、：:；;「」『』“”"'（）()~—–-]/g, ' ').replace(/\s+/g, ' ').trim()
}

const COMPARE_RE = /超过|大于|多于|少于|低于|不少于|不低于|不超过|不高于|至少|至多|以上|以下|大于等于|小于等于/
const STATS_RE = /多少个|多少单|多少套|几套|数量|合计|总计|总数|一共|统计|下单量|下单数|下了多少/
const NUM_UNIT_RE = /\d+(?:\.\d+)?\s*(?:张|套|个|元|块)/

/** 复杂数值/统计问法判定：命中则优先 LLM，本地规则不截胡整句当关键词 */
export function needsLlmQuery(text: string): boolean {
  return COMPARE_RE.test(text) || NUM_UNIT_RE.test(text) && STATS_RE.test(text) || STATS_RE.test(text) && /订单|卡牌|套数|金额/.test(text)
}

/** 规则降级数量条件解析（LLM 未配置/失败时用），整数严格大于转 min+1 */
export function parseQuantityCondition(text: string): Pick<OrderQueryFilter,'quantityKind'|'minQuantity'|'maxQuantity'|'countOnly'|'labels'> | null {
  const m = text.match(/(超过|大于|多于|少于|低于|不少于|不低于|不超过|不高于|至少|至多|大于等于|小于等于)?\s*(\d+(?:\.\d+)?)\s*(张|套|个|元|块)?\s*(以上|以下|以内|以外)?/)
  const hasCompare = COMPARE_RE.test(text)
  if (!m || !hasCompare) return null
  const op = m[1] ?? m[4] ?? ''
  const n = Number(m[2]); const unit = m[3] ?? ''
  const kind: OrderQueryFilter['quantityKind'] = unit==='张'||/卡牌/.test(text) ? 'cardsPerSet' : unit==='元'||unit==='块'||/金额/.test(text) ? 'amount' : 'sets'
  let min: number|null=null, max: number|null=null
  if (/超过|大于|多于/.test(op) && !/等于/.test(op)) min = kind==='amount'? n : Math.floor(n)+1
  else if (/不少于|不低于|至少|大于等于|以上/.test(op)) min=n
  else if (/少于|低于/.test(op) && !/等于/.test(op)) max = kind==='amount'? n : Math.ceil(n)-1
  else if (/不超过|不高于|至多|小于等于|以下|以内/.test(op)) max=n
  else return null
  const kindLabel = kind==='cardsPerSet'?'单套卡牌张数':kind==='amount'?'订单金额':'订单总套数'
  const range = min!=null&&max!=null?`${min}–${max}`:min!=null?`≥${min}`:`≤${max}`
  return { quantityKind:kind, minQuantity:min, maxQuantity:max, countOnly:STATS_RE.test(text), labels:[`${kindLabel} ${range}${kind==='cardsPerSet'?' 张':kind==='sets'?' 套':' 元'}`] }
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
  const qty = parseQuantityCondition(text)
  if (qty) { Object.assign(filter, qty); filter.labels.push(...qty.labels) }
  if (STATS_RE.test(text)) filter.countOnly = true
  const hasNumericCompare = COMPARE_RE.test(text) || (NUM_UNIT_RE.test(text) && STATS_RE.test(text))
  filter.keyword = hasNumericCompare ? '' : extractQueryKeyword(text)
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
    quantityKind: next.quantityKind ?? prev.quantityKind,
    minQuantity: next.minQuantity ?? prev.minQuantity,
    maxQuantity: next.maxQuantity ?? prev.maxQuantity,
    countOnly: prev.countOnly || next.countOnly,
    labels: [...new Set([...prev.labels, ...next.labels])],
  }
}

const FOLLOW_UP_RE = /^(其中|这些|那些|只看|再|那|然后)|其中|只看/
const CREATE_RE =
  /^(新建|创建|生成|录入|下单|下个?订单|做一?个?订单|我要下|帮我(新建|创建|生成|录入))|做\s*\d+\s*套|生产\s*\d+\s*套|订\s*\d+\s*套|\d+\s*套.*(卡牌|桌游|游戏|盒)/
const QUERY_RE = /查|看|列出|显示|有哪些|哪些|多少|几张|几个|到哪一步|进度|状态/
const NAV_RE = /^(打开|进入|去|跳转|前往)/
const QUOTE_ESTIMATE_RE = /估价|估个价|报价多少|大概多少钱|测算报价|算个报价/
const RECORD_PAYMENT_RE =
  /(?:收到|登记收款|记一笔收款|回款|付给|登记付款|付款给|打款给|支付给|汇给)/
const ADVANCE_STATUS_RE =
  /(?:^|\s)(?:把|将)?.*?(?:改成|改为|推进到|更新为|标记为|设为|推进下一步)|推进.*状态|((?:BG|ORD|PO|SO|O)[-_]?[A-Z0-9]{2,}(?:[-_][A-Z0-9]+)*|第\s*(?:\d+|[一二两三四五六七八九十])\s*(?:单|个|条|笔)|这单|该订单).*(?:推进|改成|改为|标记为|设为|开工|开始生产|质检通过|已入库|入库完成|归档)/i
const CREATE_SHIPMENT_RE =
  /(?:登记|创建|发一?批).*发货|发一批|(?:(?:BG|ORD|PO|SO|O)[-_]?[A-Z0-9]{2,}(?:[-_][A-Z0-9]+)*|第\s*(?:\d+|[一二两三四五六七八九十])\s*(?:单|个|条|笔)|这单|给.*).*发\s*\d+\s*套/i
const ORDER_DETAIL_RE = /详情|全貌|明细|到哪一步|进度|文件|子合同|发货情况|怎么样|看看|查/

function extractFinancePartyHint(text: string): string | null {
  let s = text
  for (const w of [
    '查看一下', '查看', '查一下', '查一查', '查询', '查', '问一下', '帮我', '请',
    '客户', '供应商', '逾期', '应收款', '应付款', '应收', '应付', '欠款', '未收款',
    '账款', '货款', '余额', '金额', '多少', '还有', '有多少', '有几笔', '哪些', '的', '有', '吗', '呢',
  ]) {
    s = s.split(w).join(' ')
  }
  const cleaned = s.replace(/[，。？?！!、：:；;「」『』“”"'（）()]/g, ' ').replace(/\s+/g, ' ').trim()
  return cleaned.length >= 2 ? cleaned : null
}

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
    orderRef: null,
    financePartyHint: null,
    navHref: null,
    navLabel: null,
    financeKind: null,
    followUp: false,
    needsLlm: false,
  }
  if (!text) return base

  const lastOrders = context.lastOrders ?? []
  const orderRef = parseOrderReference(text, lastOrders)

  // 显式写操作意图（只生成确认卡，绝不直接写库）
  const isQueryQuestion = /有多少|几笔|几单|哪些|吗\??$|？$/.test(text) && !/^(把|将|登记|帮我登记|帮我把)/.test(text)
  if (
    !isQueryQuestion &&
    RECORD_PAYMENT_RE.test(text) &&
    (/\d/.test(text) || /登记收款|登记付款/.test(text))
  ) {
    return { ...base, intent: 'record_payment', orderRef, basis: '收付款登记指令' }
  }
  if (
    !isQueryQuestion &&
    !/^(查|看|列出)/.test(text) &&
    ADVANCE_STATUS_RE.test(text) &&
    !/新建|创建|生成/.test(text)
  ) {
    return { ...base, intent: 'advance_order_status', orderRef, basis: '订单状态推进指令' }
  }
  if (
    !isQueryQuestion &&
    !/未发货|部分发货的订单|^(查|看|列出)/.test(text) &&
    CREATE_SHIPMENT_RE.test(text)
  ) {
    return { ...base, intent: 'create_shipment', orderRef, basis: '分批发货登记指令' }
  }

  // 快速估价（置于 CREATE_RE 之前，避免「5000 套卡牌报价多少」误判建单）
  if (QUOTE_ESTIMATE_RE.test(text) && !NAV_RE.test(text)) {
    return { ...base, intent: 'quote_estimate', basis: '报价估算关键词' }
  }

  // 多轮对话增量修改当前待确认建单草稿
  if (isDraftPatchIntent(text, Boolean(context.hasActiveDraft))) {
    return { ...base, intent: 'patch_order_draft', basis: '基于当前草稿增量修改' }
  }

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

  // 单订单全貌（显式订单号或指代上一轮「第一单/这单」）
  if (orderRef && ORDER_DETAIL_RE.test(text) && !NAV_RE.test(text)) {
    return { ...base, intent: 'order_detail', orderRef, basis: '单订单全貌查询' }
  }

  // 财务查询（利润/应收/应付）优先于订单查询，避免「待收款订单利润」误判
  if (/利润|毛利|赚了|盈利/.test(text)) {
    return {
      ...base,
      intent: 'finance_query',
      financeKind: 'profit',
      orderFilter: parseOrderQueryFilter(text, today),
      basis: '利润关键词',
    }
  }
  if (/应收|欠款|逾期.*款|款.*逾期|未收款金额|收款/.test(text) && !/订单/.test(text)) {
    return {
      ...base,
      intent: 'finance_query',
      financeKind: 'receivable',
      financePartyHint: extractFinancePartyHint(text),
      basis: '应收关键词',
    }
  }
  if (/应付|欠供应商|要付.*款|付款/.test(text) && !/订单/.test(text)) {
    return {
      ...base,
      intent: 'finance_query',
      financeKind: 'payable',
      financePartyHint: extractFinancePartyHint(text),
      basis: '应付关键词',
    }
  }
  if (/退税/.test(text)) {
    return { ...base, intent: 'tax_rebate_query', basis: '退税关键词' }
  }
  if (/发票/.test(text) && (QUERY_RE.test(text) || /待确认|待核对/.test(text))) {
    return { ...base, intent: 'invoice_query', basis: '发票查询关键词' }
  }
  // 刀模查询：「63x88有刀模吗」尺寸+刀模（登录可查）；纯「打开刀模」走导航
  if (/刀模/.test(text) && /\d+(?:\.\d+)?\s*[xX×*]\s*\d+(?:\.\d+)?/.test(text)) {
    return { ...base, intent: 'die_query', basis: '卡牌尺寸查刀模' }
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

  // 订纸工单查询（置于导航之后，避免影响「打开订纸工单」）
  if (/订纸|纸单/.test(text)) {
    return { ...base, intent: 'paper_order_query', basis: '订纸工单关键词' }
  }

  // 复杂数值/统计查询优先 LLM（服务端处理），规则结果仅降级
  if (needsLlmQuery(text) && /订单|卡牌|套数|金额|数量/.test(text) && !/^(新建|创建|生成|录入)/.test(text)) {
    return { ...base, intent:'query_orders', basis:'复杂数值/统计问法，优先 AI 解析', needsLlm:true, orderFilter: parseOrderQueryFilter(text,today) }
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

/** 权限门：利润/应收/应付/退税/报价测算/收付款登记仅管理员；返回拒绝原因或 null */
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
  if (intent === 'quote_estimate') return '报价测算仅管理员可用，我不能为你查询。'
  if (intent === 'record_payment') return '收付款登记仅管理员可用，我不能为你操作。'
  return null
}

/** LLM 意图分类输出校验（模型只做分类与关键词抽取，不直接执行） */
export const LlmIntentSchema = z.object({
  intent: z.enum([
    'create_order',
    'query_orders',
    'order_detail',
    'paper_order_query',
    'quote_estimate',
    'finance_query',
    'tax_rebate_query',
    'invoice_query',
    'die_query',
    'delivery_query',
    'advance_order_status',
    'create_shipment',
    'record_payment',
    'navigate',
    'unknown',
  ]),
  keyword: z.string().max(100).nullable().optional(),
  navLabel: z.string().max(50).nullable().optional(),
  quantityKind: z.enum(['sets','cardsPerSet','amount']).nullable().optional(),
  minQuantity: z.number().nonnegative().nullable().optional(),
  maxQuantity: z.number().nonnegative().nullable().optional(),
  countOnly: z.boolean().optional(),
})

export type LlmIntent = z.infer<typeof LlmIntentSchema>

/** 把 LLM 分类结果转成 IntentResult；导航目标必须在白名单内，关键词反脱敏后须在原文出现 */
export function intentFromLlm(
  raw: unknown,
  text: string,
  today: string,
  replacements: Array<{ placeholder: string; original: string }> = [],
): IntentResult | null {
  const parsed = LlmIntentSchema.safeParse(raw)
  if (!parsed.success) return null
  const { intent, keyword, navLabel, quantityKind, minQuantity, maxQuantity, countOnly } = parsed.data
  const base: IntentResult = {
    intent,
    basis: 'AI 意图识别',
    orderFilter: null,
    navHref: null,
    navLabel: null,
    financeKind: null,
    followUp: false,
    needsLlm: false,
  }
  if (intent === 'query_orders' || intent === 'delivery_query') {
    const filter = parseOrderQueryFilter(text, today)
    // 反脱敏：将「客户A」等占位代号还原为原文中的客户名再校验，避免防编造校验误丢
    let restoredKeyword = keyword?.trim() || null
    if (restoredKeyword && replacements.length > 0) {
      for (const { placeholder, original } of replacements) {
        if (restoredKeyword.includes(placeholder)) {
          restoredKeyword = restoredKeyword.split(placeholder).join(original)
        }
      }
    }
    // 模型抽的关键词必须能在原文找到，防编造筛选条件
    if (restoredKeyword && text.includes(restoredKeyword)) {
      filter.keyword = restoredKeyword
      filter.labels = filter.labels.filter((l) => !l.startsWith('关键词「'))
      filter.labels.push(`关键词「${restoredKeyword}」`)
    }
    // 数量条件：数值须在原文出现（允许整数严格大于/小于 ±1 语义换算，防编造），区间须合法
    const hasRawNum = (n: number) =>
      new RegExp(`(^|[^0-9.])${String(n).replace('.', '\\.')}([^0-9.]|$)`).test(text)
    const validBound = (n: number | null | undefined, side: 'min' | 'max') => {
      if (n == null) return false
      if (hasRawNum(n)) return true
      if (quantityKind !== 'amount' && Number.isInteger(n)) {
        if (side === 'min' && n > 0 && hasRawNum(n - 1) && /超过|大于|多于/.test(text)) return true
        if (side === 'max' && hasRawNum(n + 1) && /少于|低于/.test(text)) return true
      }
      return false
    }
    const minOk = validBound(minQuantity, 'min')
    const maxOk = validBound(maxQuantity, 'max')
    if (quantityKind && (minOk || maxOk)) {
      filter.quantityKind = quantityKind
      filter.minQuantity = minOk ? minQuantity! : null
      filter.maxQuantity = maxOk ? maxQuantity! : null
      if (filter.minQuantity != null && filter.maxQuantity != null && filter.minQuantity > filter.maxQuantity) {
        filter.minQuantity = null
        filter.maxQuantity = null
        filter.quantityKind = null
      } else {
        const kl = quantityKind === 'cardsPerSet' ? '单套卡牌张数' : quantityKind === 'amount' ? '订单金额' : '订单总套数'
        const unit = quantityKind === 'cardsPerSet' ? ' 张' : quantityKind === 'sets' ? ' 套' : ' 元'
        const range =
          filter.minQuantity != null && filter.maxQuantity != null
            ? `${filter.minQuantity}–${filter.maxQuantity}`
            : filter.minQuantity != null
              ? `≥${filter.minQuantity}`
              : `≤${filter.maxQuantity}`
        filter.labels = filter.labels.filter(
          (l) => !l.startsWith('单套卡牌张数 ') && !l.startsWith('订单金额 ') && !l.startsWith('订单总套数 '),
        )
        filter.labels.push(`${kl} ${range}${unit}`)
      }
    }
    if (countOnly) filter.countOnly = true
    // 复杂问法关键词清洗：去掉数量短语残留
    if (needsLlmQuery(text) && !restoredKeyword) filter.keyword = ''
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
