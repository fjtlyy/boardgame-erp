import { componentSummary, type SmartParseResult } from './smart-order-entry'

/**
 * 手机端一问一答聊天：纯逻辑层（可单测）。
 * 聊天页复用控制台助手意图/解析；建单草稿先展示订单信息卡，
 * 用户点授权式确认卡「允许」后才由服务端保存，拒绝即取消。
 * 本模块不落库、不执行写操作。
 */

export const MOBILE_CHAT_HISTORY_KEY = 'erp-mobile-chat-history'
export const MOBILE_CHAT_MAX_TURNS = 30
/** 手机端草稿交接给完整版新建订单页的 sessionStorage 键（与桌面端 AssistantPanel / NewOrderForm 共用） */
export const AI_ORDER_DRAFT_STORAGE_KEY = 'erp-ai-order-draft'
export const MOBILE_DRAFT_EDIT_HREF = '/orders/new?aiDraft=1'

/** 按用户 ID 隔离本机聊天记录，避免同机切换账号时泄漏上一账号的财务查询结果 */
export function mobileChatHistoryKey(userId: string): string {
  return `${MOBILE_CHAT_HISTORY_KEY}:${userId}`
}

export const MOBILE_CHAT_CHIPS = [
  '查一下上个月未发货的订单',
  '哪些订单出货逾期了',
  '逾期应收有多少',
  '退税待申报还有多少',
  '进项发票待确认有几张',
] as const

export const MOBILE_CHAT_STAFF_CHIPS = [
  '查一下上个月未发货的订单',
  '哪些订单出货逾期了',
  '临近出货的订单有哪些',
  '生产中的订单',
  '进项发票待确认有几张',
] as const

/** 按角色返回可用快捷提问词（非管理员隐藏仅管理员可见的财务/退税示例） */
export function mobileChatChips(isAdmin: boolean): readonly string[] {
  return isAdmin ? MOBILE_CHAT_CHIPS : MOBILE_CHAT_STAFF_CHIPS
}

/** 授权确认卡状态机：pending 可允许/拒绝；saving 防重复提交；saved/rejected 终态 */
export type ConfirmState = 'pending' | 'saving' | 'saved' | 'rejected' | 'failed'

export function canConfirm(state: ConfirmState): boolean {
  return state === 'pending' || state === 'failed'
}

export function nextConfirmState(
  state: ConfirmState,
  action: 'allow' | 'reject' | 'saved' | 'failed',
): ConfirmState {
  if (action === 'allow') return canConfirm(state) ? 'saving' : state
  if (action === 'reject') return state === 'pending' || state === 'failed' ? 'rejected' : state
  if (action === 'saved') return state === 'saving' ? 'saved' : state
  return state === 'saving' ? 'failed' : state
}

export type DraftCardProduct = {
  name: string
  sets: number
  components: string[]
}

export type DraftCard = {
  customerLabel: string
  title: string
  products: DraftCardProduct[]
  totalSets: number
  amountLabel: string | null
  expectedShipDate: string | null
  poNumber: string | null
  /** 缺失必填项：非空时确认卡禁用允许，引导去完整版补齐 */
  missing: string[]
  warnings: string[]
  sources: string[]
}

export function buildDraftCard(draft: SmartParseResult): DraftCard {
  const f = draft.fields
  const products = (draft.products?.length ? draft.products : draft.product ? [draft.product] : []).map(
    (p) => ({
      name: p.name?.trim() || f.title?.trim() || '未命名商品',
      sets: p.sets,
      components: p.components.map((c) => componentSummary(c)),
    }),
  )
  const missing: string[] = []
  if (!f.customerId) missing.push(f.customerNameHint ? `客户「${f.customerNameHint}」未匹配到已有客户` : '客户未识别')
  if (!f.title?.trim() && !products[0]?.name) missing.push('订单标题/商品名缺失')
  if (products.length === 0 || products.every((p) => p.components.length === 0)) missing.push('配件规格缺失')
  if (products.some((p) => !Number.isInteger(p.sets) || p.sets < 1)) missing.push('套数待填写')
  return {
    customerLabel: f.customerNameHint ?? (f.customerId ? '已匹配客户' : '未识别'),
    title: f.title?.trim() || products[0]?.name || '未命名订单',
    products,
    totalSets: products.reduce((n, p) => n + (p.sets || 0), 0),
    amountLabel:
      f.totalAmount != null ? `${f.currency ?? '币种待确认'} ${f.totalAmount.toLocaleString()}` : null,
    expectedShipDate: f.expectedShipDate,
    poNumber: f.poNumber,
    missing,
    warnings: draft.warnings,
    sources: Object.entries(draft.sources).map(([k, v]) => `${k}：${v}`),
  }
}

export type MobileOrderInput = {
  customerId: string
  title: string
  poNumber: string | null
  currency: string
  totalAmount: number | null
  expectedShipDate: string | null
  notes: string
  components: Array<{
    type: string
    alias: string | null
    values: Record<string, unknown>
    productGroup: string
    productName: string | null
    productSets: number
  }>
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** 幂等标记写进订单备注，服务端据此防重复确认建单 */
export function mobileChatMarker(idempotencyKey: string): string {
  return `[手机聊天确认:${idempotencyKey}]`
}

export function isValidIdempotencyKey(key: unknown): key is string {
  return typeof key === 'string' && UUID_RE.test(key)
}

/**
 * 草稿转建单入参（客户端展示与服务端保存共用同一校验）。
 * 草稿来自客户端回传不可信：逐字段校验，金额/套数不合法直接拒绝；
 * 服务端 createOrder 还会再做完整 BOM 与权限校验。
 */
export function draftToOrderInput(
  draft: SmartParseResult,
  idempotencyKey: string,
): { ok: true; input: MobileOrderInput } | { ok: false; errors: string[] } {
  const card = buildDraftCard(draft)
  const errors = [...card.missing]
  if (!isValidIdempotencyKey(idempotencyKey)) errors.push('确认标识不合法，请重新生成草稿')
  const f = draft.fields
  if (f.customerId && !UUID_RE.test(f.customerId)) errors.push('客户标识不合法')
  if (f.totalAmount != null && (!Number.isFinite(f.totalAmount) || f.totalAmount < 0)) {
    errors.push('金额不合法')
  }
  if (errors.length) return { ok: false, errors }
  const products = draft.products?.length ? draft.products : draft.product ? [draft.product] : []
  return {
    ok: true,
    input: {
      customerId: f.customerId!,
      title: card.title.slice(0, 200),
      poNumber: f.poNumber?.slice(0, 64) ?? null,
      currency: (f.currency ?? '币种待确认').slice(0, 3).toUpperCase(),
      totalAmount: f.totalAmount,
      expectedShipDate: f.expectedShipDate,
      notes: `手机聊天一问一答确认建单 ${mobileChatMarker(idempotencyKey)}`,
      components: products.flatMap((p, pi) =>
        p.components.map((c) => ({
          type: c.type,
          alias: c.alias ?? null,
          values: { ...c.values },
          productGroup: `mobile-${pi}`,
          productName: p.name,
          productSets: p.sets,
        })),
      ),
    },
  }
}

/** 历史会话本机保存：只留最近 N 轮，损坏数据降级为空 */
export function trimChatHistory<T>(turns: T[], max = MOBILE_CHAT_MAX_TURNS): T[] {
  return turns.length <= max ? turns : turns.slice(turns.length - max)
}

export function parseChatHistory<T>(raw: string | null): T[] {
  if (!raw) return []
  try {
    const v = JSON.parse(raw) as unknown
    return Array.isArray(v) ? trimChatHistory(v as T[]) : []
  } catch {
    return []
  }
}

/** 手机端助手请求错误文案：区分登录过期/参数/服务/网络，不再笼统“连接失败” */
export function assistantErrorMessage(status: number | null, code?: string | null, requestId?: string | null): string {
  if (status === 401 || code === 'UNAUTHORIZED') return '登录已过期，请重新登录后再发送。'
  if (status === 400 || code === 'BAD_REQUEST') return '发送内容不合法或上下文过大，请缩短后重试。'
  if (status != null && status >= 500) return `服务器处理失败${requestId ? `（编号 ${requestId}）` : ''}，请重试。`
  if (status != null) return `请求失败（${status}），请重试。`
  return '网络连接中断，已保留输入，请检查 Wi-Fi 后点发送重试。'
}

/** 流式连接失败时是否降级普通 JSON 重试一次（401/400 不重试） */
export function shouldFallbackFromStream(status: number | null): boolean {
  return status == null || status >= 500
}
