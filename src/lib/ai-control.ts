import { z } from 'zod'

/**
 * AI 自然语言全覆盖总控 · 第一批地基（纯逻辑层，可单测，不碰 DB）。
 *
 * 设计：自然语言是 ERP 的总控层，每个功能注册成一个可调用动作
 * （查/建/改/删/生成/导出/跳转），声明模块、权限与确认等级；
 * AI 只负责听懂人话、选动作、填参数，真正执行走现有服务端逻辑，
 * 权限、金额重算、状态机校验一个不少。后续模块按同一注册表模式接入，
 * 覆盖清单由注册表生成，已接通/待接通诚实标注。
 */

// ─── 页面上下文 ──────────────────────────────────────────────────────────────

export type AiPageKind =
  | 'dashboard'
  | 'order_detail'
  | 'order_list'
  | 'order_new'
  | 'invoice'
  | 'incoming_invoice'
  | 'sub_contract'
  | 'shipment'
  | 'customer'
  | 'supplier'
  | 'finance'
  | 'quote'
  | 'tax_rebate'
  | 'paper_order'
  | 'card_die'
  | 'order_file'
  | 'dieline_tool'
  | 'other'

export type AiPageContext = {
  kind: AiPageKind
  /** 页面中文名（面板标签展示；服务端会用真实对象名覆盖订单标签） */
  label: string
  pathname: string
  /** 订单详情页的订单 id（服务端必须复核存在与权限，不只信客户端） */
  orderId: string | null
  /** 列表筛选等可读标签 */
  filterLabels: string[]
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const PAGE_RULES: Array<{ test: RegExp; kind: AiPageKind; label: string }> = [
  { test: /^\/orders\/new/, kind: 'order_new', label: '新建订单' },
  { test: /^\/orders\/[^/]+/, kind: 'order_detail', label: '订单详情' },
  { test: /^\/orders/, kind: 'order_list', label: '订单列表' },
  { test: /^\/incoming-invoices/, kind: 'incoming_invoice', label: '进项发票' },
  { test: /^\/invoices/, kind: 'invoice', label: '发票' },
  { test: /^\/sub-contracts/, kind: 'sub_contract', label: '子合同拆单' },
  { test: /^\/shipments/, kind: 'shipment', label: '发货批次' },
  { test: /^\/customers/, kind: 'customer', label: '客户' },
  { test: /^\/suppliers/, kind: 'supplier', label: '供应商' },
  { test: /^\/finance/, kind: 'finance', label: '应收应付' },
  { test: /^\/quotes/, kind: 'quote', label: '报价与利润' },
  { test: /^\/tax-rebates/, kind: 'tax_rebate', label: '退税跟踪' },
  { test: /^\/paper-orders/, kind: 'paper_order', label: '订纸工单' },
  { test: /^\/card-dies/, kind: 'card_die', label: '已有刀模' },
  { test: /^\/order-files/, kind: 'order_file', label: '订单文件' },
  { test: /^\/tools\/box-3d/, kind: 'dieline_tool', label: '刀线工具' },
]

/** 由路由 + 查询参数推导页面上下文（客户端与服务端共用同一口径） */
export function parsePageContext(
  pathname: string,
  searchParams: Record<string, string | undefined> = {},
): AiPageContext {
  const path = pathname || '/'
  if (path === '/') {
    return { kind: 'dashboard', label: '控制台', pathname: path, orderId: null, filterLabels: [] }
  }
  for (const rule of PAGE_RULES) {
    if (!rule.test.test(path)) continue
    let orderId: string | null = null
    if (rule.kind === 'order_detail') {
      const seg = path.split('/')[2] ?? ''
      orderId = UUID_RE.test(seg) ? seg : null
    }
    const filterLabels: string[] = []
    if (rule.kind === 'order_list') {
      if (searchParams.deliveryOverdue === '1') filterLabels.push('出货逾期')
      if (searchParams.deliveryDueSoon === '1') filterLabels.push('临近出货')
      if (searchParams.keyword) filterLabels.push(`关键词「${searchParams.keyword.slice(0, 40)}」`)
      if (searchParams.status) filterLabels.push(`状态 ${searchParams.status.slice(0, 40)}`)
    }
    return { kind: rule.kind, label: rule.label, pathname: path, orderId, filterLabels }
  }
  return { kind: 'other', label: '当前页面', pathname: path, orderId: null, filterLabels: [] }
}

export const AiPageContextSchema = z.object({
  kind: z.string().max(40),
  label: z.string().max(60),
  pathname: z.string().max(300),
  orderId: z.string().uuid().nullable(),
  filterLabels: z.array(z.string().max(80)).max(10),
})

// ─── 动作注册表 ──────────────────────────────────────────────────────────────

export type AiActionKind = 'query' | 'create' | 'update' | 'delete' | 'generate' | 'export' | 'navigate'
export type AiConfirmTier = 'direct' | 'diff_confirm' | 'admin_confirm'
export type AiPermission = 'staff' | 'admin'

export type AiActionDef = {
  id: string
  module: string
  label: string
  kind: AiActionKind
  permission: AiPermission
  confirmTier: AiConfirmTier
  /** 是否已接通执行；false = 已登记待后续批次接入，面板诚实标注 */
  connected: boolean
  examples: string[]
}

/**
 * 全覆盖动作注册表：系统里有什么，这里就登记什么。
 * connected=false 的动作被问到时明确回复「待接通」，绝不假装能做。
 */
export const AI_ACTION_REGISTRY: readonly AiActionDef[] = [
  // 订单与 BOM（第一批）
  { id: 'order.query', module: '订单', label: '查订单（列表/思维导图/计数）', kind: 'query', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['查一下上个月未发货的订单', '卡牌超过20张的订单有多少'] },
  { id: 'order.detail', module: '订单', label: '订单全貌（进度/拆单/发货/文件）', kind: 'query', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['第一单详情'] },
  { id: 'order.create_draft', module: '订单', label: '一句话建单草稿（确认才保存）', kind: 'create', permission: 'staff', confirmTier: 'diff_confirm', connected: true, examples: ['给示例客户做 5000 套卡牌，63×88mm'] },
  { id: 'order.update', module: '订单', label: '修改订单（出货日/套数/标题/备注/部件规格）', kind: 'update', permission: 'staff', confirmTier: 'diff_confirm', connected: true, examples: ['把预计出货改到下周五', '套数改成 3500', '卡牌改成 63×88'] },
  { id: 'order.advance_status', module: '订单', label: '推进订单状态', kind: 'update', permission: 'staff', confirmTier: 'diff_confirm', connected: true, examples: ['把第一单推进到生产中'] },
  { id: 'order.copy', module: '订单', label: '复制订单为新单', kind: 'create', permission: 'staff', confirmTier: 'diff_confirm', connected: false, examples: ['复制这个订单再做一单'] },
  // 刀线与刀模（第一批）
  { id: 'dieline.generate', module: '刀线', label: '自然语言生成刀线（卡牌/双插盒等）', kind: 'generate', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['生成一个 63×88 的刀线', '生成 66×91×22.5 反插卡牌盒刀线'] },
  { id: 'dieline.save_to_order', module: '刀线', label: '刀线保存到订单部件（刀模类别）', kind: 'create', permission: 'staff', confirmTier: 'diff_confirm', connected: true, examples: ['给游戏 A 盒子生成刀线并保存'] },
  { id: 'dieline.export_pdf', module: '刀线', label: '下载标注 PDF', kind: 'export', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['下载这张刀线的标注 PDF'] },
  { id: 'die.query', module: '刀线', label: '查已有刀模', kind: 'query', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['63x88有刀模吗'] },
  // 已有写动作（确认卡）
  { id: 'shipment.create', module: '发货', label: '登记分批发货', kind: 'create', permission: 'staff', confirmTier: 'diff_confirm', connected: true, examples: ['给第一单发 500 套，海运'] },
  { id: 'payment.record', module: '财务', label: '登记收付款', kind: 'create', permission: 'admin', confirmTier: 'admin_confirm', connected: true, examples: ['收到示例客户 5 万定金'] },
  // 查询类（已有）
  { id: 'delivery.query', module: '交期', label: '交期汇总（逾期/临近）', kind: 'query', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['哪些订单出货逾期了'] },
  { id: 'paper_order.query', module: '订纸', label: '查订纸工单', kind: 'query', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['查一下订纸工单'] },
  { id: 'invoice.query', module: '发票', label: '待确认发票统计', kind: 'query', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['进项发票待确认有几张'] },
  { id: 'finance.query', module: '财务', label: '应收应付/利润查询', kind: 'query', permission: 'admin', confirmTier: 'direct', connected: true, examples: ['逾期应收有多少'] },
  { id: 'tax_rebate.query', module: '退税', label: '退税待申报查询', kind: 'query', permission: 'admin', confirmTier: 'direct', connected: true, examples: ['退税待申报还有多少'] },
  { id: 'quote.estimate', module: '报价', label: '快速估价', kind: 'query', permission: 'admin', confirmTier: 'direct', connected: true, examples: ['星际卡牌 2000 套美金估价'] },
  { id: 'navigate', module: '导航', label: '打开任意页面', kind: 'navigate', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['打开进项发票'] },
  // 待接通（后续批次）
  { id: 'subcontract.update', module: '拆单', label: '拆单分配调整', kind: 'update', permission: 'staff', confirmTier: 'diff_confirm', connected: false, examples: ['把卡牌拆单改给另一家供应商'] },
  { id: 'shipment.update', module: '发货', label: '发货批次修改', kind: 'update', permission: 'staff', confirmTier: 'diff_confirm', connected: false, examples: ['把上一批发货运单号改成…'] },
  { id: 'invoice.confirm', module: '发票', label: '发票确认/匹配', kind: 'update', permission: 'admin', confirmTier: 'admin_confirm', connected: false, examples: ['确认纸张那张发票'] },
  { id: 'customer.update', module: '客户供应商', label: '客户/供应商增改归档', kind: 'update', permission: 'staff', confirmTier: 'diff_confirm', connected: false, examples: ['把示例客户联系人改成…'] },
  { id: 'dictionary.update', module: '字典', label: '字典/设置维护', kind: 'update', permission: 'admin', confirmTier: 'admin_confirm', connected: false, examples: ['新增一个纸型'] },
  { id: 'file.manage', module: '文件单证', label: '订单文件/出口单证生成', kind: 'generate', permission: 'staff', confirmTier: 'diff_confirm', connected: false, examples: ['生成这个订单的出口单证'] },
  { id: 'paper_order.create', module: '订纸', label: '新建订纸工单', kind: 'create', permission: 'staff', confirmTier: 'diff_confirm', connected: false, examples: ['给这个订单订纸'] },
] as const

export function findAiAction(id: string): AiActionDef | null {
  return AI_ACTION_REGISTRY.find((a) => a.id === id) ?? null
}

/** 权限门：staff 不能通过 AI 绕过 admin 动作；返回拒绝原因或 null */
export function aiActionPermissionDenial(action: AiActionDef, isAdmin: boolean): string | null {
  if (action.permission === 'admin' && !isAdmin) {
    return `「${action.label}」仅管理员可用，我不能为你操作。`
  }
  return null
}

export type AiCoverageGroup = { module: string; connected: AiActionDef[]; pending: AiActionDef[] }

export function aiCoverage(): AiCoverageGroup[] {
  const groups = new Map<string, AiCoverageGroup>()
  for (const action of AI_ACTION_REGISTRY) {
    const g = groups.get(action.module) ?? { module: action.module, connected: [], pending: [] }
    ;(action.connected ? g.connected : g.pending).push(action)
    groups.set(action.module, g)
  }
  return [...groups.values()]
}

export function isCoverageQuestion(text: string): boolean {
  return /你能做什么|能做什么|有什么功能|覆盖|能操控|可以做什么|功能清单/.test(text)
}

// ─── 相对日期解析（Asia/Shanghai 的 today 由服务端传入） ─────────────────────

function pad(n: number): string {
  return String(n).padStart(2, '0')
}
function fmt(y: number, m: number, d: number): string {
  return `${y}-${pad(m)}-${pad(d)}`
}
function addDays(today: string, delta: number): string {
  const base = new Date(`${today}T00:00:00Z`)
  base.setUTCDate(base.getUTCDate() + delta)
  return base.toISOString().slice(0, 10)
}
const WEEKDAY: Record<string, number> = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 }

/**
 * 解析单个目标日期：ISO、明天/后天、本周X/下周X/周X、月底/下个月底、X月X日。
 * today 为 Asia/Shanghai 的 YYYY-MM-DD；解析不了返回 null（不猜）。
 */
export function parseTargetDate(text: string, today: string): string | null {
  const iso = text.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/)
  if (iso) {
    const [, y, m, d] = iso
    const date = fmt(Number(y), Number(m), Number(d))
    // 真实日期校验
    const check = new Date(`${date}T00:00:00Z`)
    return check.toISOString().slice(0, 10) === date ? date : null
  }
  if (/大后天/.test(text)) return addDays(today, 3)
  if (/后天/.test(text)) return addDays(today, 2)
  if (/明天|明日/.test(text)) return addDays(today, 1)
  if (/今天|今日/.test(text)) return today

  const [ty, tm] = today.split('-').map(Number)
  if (/下个?月末|下个?月底/.test(text)) {
    const last = new Date(Date.UTC(ty, tm + 1, 0))
    return last.toISOString().slice(0, 10)
  }
  if (/本月末|本月底|月末|月底/.test(text)) {
    const last = new Date(Date.UTC(ty, tm, 0))
    return last.toISOString().slice(0, 10)
  }
  const md = text.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/)
  if (md) {
    let year = ty
    let date = fmt(year, Number(md[1]), Number(md[2]))
    if (date < today) {
      year += 1
      date = fmt(year, Number(md[1]), Number(md[2]))
    }
    const check = new Date(`${date}T00:00:00Z`)
    return check.toISOString().slice(0, 10) === date ? date : null
  }
  const wd = text.match(/(下下周|下周|下星期|本周|这周|本星期|周|星期)\s*([一二三四五六日天])/)
  if (wd) {
    const target = WEEKDAY[wd[2]]
    const todayDow = new Date(`${today}T00:00:00Z`).getUTCDay()
    let delta = (target - todayDow + 7) % 7
    if (/下下周/.test(wd[1])) delta += 14
    else if (/下周|下星期/.test(wd[1])) delta = delta === 0 ? 7 : delta + (delta <= 7 - ((todayDow + 6) % 7) - 1 ? 7 : 0) + (todayDow === 0 ? 0 : 0)
    // 下周X = 下一个自然周（周一起）的周X；本周X/周X = 本周该日（已过则顺延下周）
    if (/下周|下星期/.test(wd[1]) && !/下下周/.test(wd[1])) {
      const daysToNextMonday = ((8 - todayDow) % 7) || 7
      const offsetFromMonday = (target + 6) % 7
      delta = daysToNextMonday + offsetFromMonday
    }
    if (delta === 0 && !/本周|这周|本星期/.test(wd[1])) delta = 7
    return addDays(today, delta)
  }
  return null
}

// ─── 订单修改解析 ────────────────────────────────────────────────────────────

export type OrderModification = {
  expectedShipDate?: string | null
  totalSets?: number
  title?: string
  notes?: string
  poNumber?: string
  /** 部件规格：卡牌尺寸 / 盒子外尺寸（草稿订单才允许落库） */
  componentSpec?: { componentType: 'card' | 'box'; sizeMm: string }
}

const MODIFY_RE = /改成|改为|改到|修改|调整|变更|换成|设为|更新为|改一下|改/

export function isOrderModificationIntent(text: string): boolean {
  if (/推进|状态/.test(text) && !/出货|套数|标题|备注|尺寸/.test(text)) return false
  if (!MODIFY_RE.test(text)) return false
  return /预计出货|出货日|交货|交期|套数|标题|备注|PO|订单号备注|卡牌|盒子|尺寸/.test(text)
}

/** 解析订单修改指令；解析不出任何字段返回 null（不猜） */
export function parseOrderModification(text: string, today: string): OrderModification | null {
  const mod: OrderModification = {}

  if (/预计出货|出货日|交货|交期/.test(text)) {
    if (/清空|删掉|去掉/.test(text)) mod.expectedShipDate = null
    else {
      const date = parseTargetDate(text, today)
      if (date) mod.expectedShipDate = date
    }
  }

  const setsMatch = text.match(/套数\s*(?:改成|改为|调整为|换成|设为|改到)?\s*(\d[\d,]*)\s*套?/)
    ?? text.match(/(?:改成|改为|调整为|换成)\s*(\d[\d,]*)\s*套/)
  if (setsMatch && /套/.test(text)) {
    const n = Number(setsMatch[1].replace(/,/g, ''))
    if (Number.isInteger(n) && n > 0 && n <= 10_000_000) mod.totalSets = n
  }

  const titleMatch = text.match(/标题\s*(?:改成|改为|换成|设为)\s*[「『“"]?([^」』”"，,。；;]+)/)
  if (titleMatch) mod.title = titleMatch[1].trim().slice(0, 200)

  const notesMatch = text.match(/备注\s*(?:改成|改为|换成|设为|加上|添加|加)\s*[：:]?\s*[「『“"]?([^」』”"]+?)[」』”"]?\s*$/)
  if (notesMatch) mod.notes = notesMatch[1].trim().slice(0, 2000)

  const poMatch = text.match(/PO\s*(?:号|号码)?\s*(?:改成|改为|换成|设为)\s*([A-Za-z0-9][A-Za-z0-9\-_]*)/i)
  if (poMatch) mod.poNumber = poMatch[1].slice(0, 64)

  const cardSize = text.match(/卡牌[^，。；;]*?(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)/)
  if (cardSize) {
    mod.componentSpec = { componentType: 'card', sizeMm: `${cardSize[1]} x ${cardSize[2]}` }
  } else {
    const boxSize = text.match(/盒子[^，。；;]*?(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)/)
    if (boxSize) {
      mod.componentSpec = {
        componentType: 'box',
        sizeMm: `${boxSize[1]}x${boxSize[2]}x${boxSize[3]}`,
      }
    }
  }

  return Object.keys(mod).length > 0 ? mod : null
}

// ─── 刀线生成解析 ────────────────────────────────────────────────────────────

export type DielineRequest =
  | {
      kind: 'card'
      templateId: 'card'
      params: { widthMm: number; heightMm: number; radiusMm: number; bleedMm: number; safeMm: number }
      defaultsUsed: string[]
    }
  | {
      kind: 'tuck_end'
      templateId: 'tuck_end'
      params: {
        lengthMm: number
        widthMm: number
        heightMm: number
        thicknessMm: number
        glueFlapMm: number
        tongueMm: number
        tuckStyle: 'straight' | 'reverse'
      }
      defaultsUsed: string[]
    }
  | { kind: 'clarify'; question: string }
  | null

export function isDielineGenerateIntent(text: string): boolean {
  return /刀线|刀模/.test(text) && /生成|做|出|画|来一|给我/.test(text) && !/有刀模吗|查刀模|打开/.test(text)
}

/**
 * 解析刀线生成指令。两维尺寸默认卡牌（63×88 这类标准卡尺寸语境）；
 * 三维尺寸必须带盒型词（盒/反插/顺插）才生成双插盒，否则追问类型，不乱猜。
 */
export function parseDielineRequest(text: string): DielineRequest {
  if (!isDielineGenerateIntent(text)) return null
  const dims = text.match(
    /(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)(?:\s*[×xX*]\s*(\d+(?:\.\d+)?))?/,
  )
  const radiusMatch = text.match(/圆角\s*R?\s*(\d+(?:\.\d+)?)|R\s*(\d+(?:\.\d+)?)/i)
  const bleedMatch = text.match(/出血\s*(\d+(?:\.\d+)?)/)

  if (!dims) {
    return { kind: 'clarify', question: '要生成多大的刀线？例如「生成一个 63×88 的卡牌刀线」或「生成 66×91×22.5 反插卡牌盒刀线」。' }
  }
  const a = Number(dims[1])
  const b = Number(dims[2])
  const c = dims[3] ? Number(dims[3]) : null
  if (!(a > 0 && b > 0) || a > 2000 || b > 2000 || (c !== null && !(c > 0 && c <= 2000))) {
    return { kind: 'clarify', question: '尺寸看起来不合理（单位 mm），请核对后再说一次。' }
  }

  if (c !== null) {
    if (!/盒|反插|顺插|双插/.test(text)) {
      return {
        kind: 'clarify',
        question: `三维尺寸 ${a}×${b}×${c} 是哪种盒？目前自然语言可生成双插盒（顺插/反插），例如「生成 ${a}×${b}×${c} 反插卡牌盒刀线」；其他盒型请在刀线工具里选模板。`,
      }
    }
    const tuckStyle = /顺插/.test(text) ? 'straight' : 'reverse'
    const defaultsUsed: string[] = []
    if (!/顺插|反插/.test(text)) defaultsUsed.push('插法默认反插')
    defaultsUsed.push('粘口 14mm、插舌 17.6mm、纸厚 0.5mm 为默认工艺值，量产前待工艺确认')
    return {
      kind: 'tuck_end',
      templateId: 'tuck_end',
      params: {
        lengthMm: a,
        widthMm: b,
        heightMm: c,
        thicknessMm: 0.5,
        glueFlapMm: 14,
        tongueMm: 17.6,
        tuckStyle,
      },
      defaultsUsed,
    }
  }

  if (/盒/.test(text)) {
    return {
      kind: 'clarify',
      question: `盒子刀线需要长×宽×高三维尺寸，例如「生成 66×91×22.5 反插卡牌盒刀线」；${a}×${b} 两维我先按卡牌理解可以吗？`,
    }
  }
  const defaultsUsed: string[] = []
  const radiusMm = radiusMatch ? Number(radiusMatch[1] ?? radiusMatch[2]) : 3
  if (!radiusMatch) defaultsUsed.push('圆角默认 R3')
  const bleedMm = bleedMatch ? Number(bleedMatch[1]) : 3
  if (!bleedMatch) defaultsUsed.push('出血默认 3mm')
  defaultsUsed.push('安全区默认内缩 3mm')
  return {
    kind: 'card',
    templateId: 'card',
    params: { widthMm: a, heightMm: b, radiusMm, bleedMm, safeMm: 3 },
    defaultsUsed,
  }
}

// ─── 保存刀线到订单部件的匹配 ────────────────────────────────────────────────

export type BomItemLike = {
  id: string
  type: string
  alias?: string | null
  productName?: string | null
  productGroup?: string | null
  values?: Record<string, unknown> | null
  productSets?: number | null
}

export type ComponentMatch =
  | { ok: true; item: BomItemLike }
  | { ok: false; reason: string }

/**
 * 按模板类型 + 游戏名提示匹配订单 BOM 部件。
 * 匹配不唯一（多游戏/多同类部件）时拒绝并说明，绝不猜——按游戏/部件分离存放。
 */
export function matchOrderComponent(
  items: readonly BomItemLike[],
  templateId: 'card' | 'tuck_end',
  gameHint?: string | null,
): ComponentMatch {
  const wantType = templateId === 'card' ? 'card' : 'box'
  let candidates = items.filter((it) => it.type === wantType)
  const typeLabel = wantType === 'card' ? '卡牌' : '盒子'
  if (candidates.length === 0) {
    return { ok: false, reason: `该订单没有${typeLabel}部件，无法保存刀线到部件` }
  }
  if (gameHint) {
    const hint = gameHint.trim()
    const named = candidates.filter(
      (it) => it.productName?.includes(hint) || hint.includes(it.productName ?? ' '),
    )
    if (named.length > 0) candidates = named
  }
  if (candidates.length > 1) {
    const names = candidates
      .map((it) => `${it.productName ?? '未命名游戏'}·${it.alias ?? typeLabel}`)
      .join('、')
    return {
      ok: false,
      reason: `订单里有多个${typeLabel}部件（${names}），请指明游戏名再保存，避免存错部件`,
    }
  }
  return { ok: true, item: candidates[0] }
}

/** 从指令里抽游戏名提示：「给游戏 A 盒子生成刀线」「星港拓荒者的卡牌刀线」 */
export function extractGameHint(text: string): string | null {
  const m = text.match(/给\s*(.+?)\s*(?:的)?\s*(?:盒子|卡牌|刀线)/)
  if (!m) return null
  const hint = m[1].replace(/生成|做|出/g, '').trim()
  return hint.length >= 1 && hint.length <= 40 ? hint : null
}
