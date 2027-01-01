/**
 * 通用实体审计纯逻辑（DB 审计第 3 批，迁移 0049）。
 *
 * 只做 diff / 敏感字段掩码剔除 / 大 JSON 截断摘要 / 展示格式化，
 * 不碰 DB 与网络，可单测；服务端写入与查询在 src/server/entity-audit.ts。
 *
 * 原则：
 * - before/after 只存变更字段，不存整行快照（省空间、列表速览）；
 * - 密码/哈希/密钥类字段值一律剔除（只留字段名证明"改过"）；
 * - 税号/银行账号/电话类掩码保留尾 4 位（能核对是不是同一号码，不泄露全号）；
 * - 大 JSON（如订单 components BOM）序列化超阈值时存摘要
 *   （截断标记 + 字节数 + 哈希 + 条目数），不把整份 BOM 复制进审计表爆表；
 *   套数等关键量由调用方另存摘要字段（如 componentsSummary）保证可见。
 */

export type AuditSource = 'manual' | 'ai' | 'import' | 'system'

export type AuditAction =
  | 'create'
  | 'update'
  | 'delete'
  | 'restore'
  | 'status'
  | 'confirm'
  | 'archive'
  | 'assign'
  | 'rename'
  | 'rollback'
  | 'convert'

export type AuditEntityType =
  | 'order'
  | 'sub_contract'
  | 'shipment'
  | 'payment'
  | 'incoming_invoice'
  | 'tax_rebate'
  | 'tax_rebate_settings'
  | 'tax_rebate_rate'
  | 'customer'
  | 'supplier'
  | 'product'
  | 'dictionary'
  | 'order_file'
  | 'quote'
  | 'paper_order'
  | 'sample_order'
  | 'user'
  | 'agent_token'
  | 'order_component'
  | 'order_product'

export const AUDIT_SOURCE_LABELS: Record<AuditSource, string> = {
  manual: '人工',
  ai: 'AI',
  import: '文件导入',
  system: '系统自动',
}

export const AUDIT_ACTION_LABELS: Record<AuditAction, string> = {
  create: '新建',
  update: '修改',
  delete: '删除',
  restore: '恢复',
  status: '状态变更',
  confirm: '确认',
  archive: '归档/停用',
  assign: '指派',
  rename: '重命名',
  rollback: '回滚版本',
  convert: '转订单',
}

export const AUDIT_ENTITY_LABELS: Record<AuditEntityType, string> = {
  order: '订单',
  sub_contract: '子合同',
  shipment: '发货批次',
  payment: '收付款',
  incoming_invoice: '进项发票',
  tax_rebate: '退税记录',
  tax_rebate_settings: '退税设置',
  tax_rebate_rate: '退税率',
  customer: '客户',
  supplier: '供应商',
  product: '商品库',
  dictionary: '字典',
  order_file: '订单文件',
  quote: '报价',
  paper_order: '订纸工单',
  sample_order: '打样单',
  user: '账号',
  agent_token: '智能体接入',
  order_component: '订单部件',
  order_product: '订单商品',
}

/** 单字段序列化超过此字符数即截断为摘要（BOM/明细类大 JSON） */
export const AUDIT_VALUE_MAX_CHARS = 8000

const REDACTED = '[已剔除]'

/** 值绝不进审计的字段（密码/哈希/密钥/文件字节等） */
const DROP_KEY_RE =
  /password|passwd|secret|token|api[_-]?key|hash$|_hash|source_pdf|content_bytes|^content$/i

/** 掩码保留尾 4 位的字段（税号/银行账号/电话） */
const MASK_KEY_RE =
  /tax_registration_no|tax_no|taxregistrationno|taxno|bank_account|account_no|bankaccount|accountno|phone|mobile/i

function maskTail4(value: unknown): unknown {
  if (value === null || value === undefined) return null
  const s = String(value)
  if (s.length <= 4) return '****'
  return `****${s.slice(-4)}`
}

/** FNV-1a 64 位哈希（十六进制），给截断摘要做内容指纹，不引 crypto 依赖 */
export function auditValueHash(text: string): string {
  let hash = BigInt('0xcbf29ce484222325')
  const prime = BigInt('0x100000001b3')
  const mask = BigInt('0xffffffffffffffff')
  for (let i = 0; i < text.length; i++) {
    hash ^= BigInt(text.charCodeAt(i))
    hash = (hash * prime) & mask
  }
  return hash.toString(16).padStart(16, '0')
}

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'bigint') return JSON.stringify(value.toString())
  if (value instanceof Date) return JSON.stringify(value.toISOString())
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

/**
 * 单字段值入审计前的净化：敏感剔除/掩码（递归处理嵌套对象与数组），
 * 大 JSON 截断为摘要。undefined 归一为 null。
 */
export function sanitizeAuditValue(field: string, value: unknown): unknown {
  return sanitizeValue(field, value, true)
}

function sanitizeValue(field: string, value: unknown, truncate: boolean): unknown {
  if (value === undefined) return null
  if (DROP_KEY_RE.test(field)) return value === null ? null : REDACTED
  if (MASK_KEY_RE.test(field)) return maskTail4(value)
  const clean = sanitizeNested(value)
  const serialized = stableStringify(clean)
  if (truncate && serialized.length > AUDIT_VALUE_MAX_CHARS) {
    return {
      _truncated: true,
      bytes: serialized.length,
      hash: auditValueHash(serialized),
      itemCount: Array.isArray(clean)
        ? clean.length
        : clean && typeof clean === 'object' && Array.isArray((clean as { items?: unknown }).items)
          ? ((clean as { items: unknown[] }).items.length)
          : null,
      fieldCount:
        clean && typeof clean === 'object' && !Array.isArray(clean)
          ? Object.keys(clean as Record<string, unknown>).length
          : null,
    }
  }
  return clean
}

function sanitizeNested(value: unknown): unknown {
  if (value === undefined) return null
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'bigint') return value.toString()
  if (Array.isArray(value)) return value.map(sanitizeNested)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue
      // 嵌套层只做掩码/剔除，截断在顶层字段统一判定，避免摘要套摘要
      out[k] = sanitizeValue(k, v, false)
    }
    return out
  }
  return value
}

export type AuditDiff = {
  changedFields: string[]
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
}

/**
 * 计算变更字段 diff：只保留值真正变化的字段（深比较，键序无关）。
 * before=null（新建）→ after 存全部字段；after=null（删除）→ before 存全部字段。
 * 数值字符串与数字视为不同（调用方应统一口径，如金额统一传 number 或 string）。
 */
export function diffChangedFields(
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): AuditDiff {
  const keys = new Set<string>([
    ...Object.keys(before ?? {}),
    ...Object.keys(after ?? {}),
  ])
  const changedFields: string[] = []
  const beforeOut: Record<string, unknown> = {}
  const afterOut: Record<string, unknown> = {}
  for (const key of keys) {
    const b = before ? before[key] : undefined
    const a = after ? after[key] : undefined
    const bNorm = b === undefined ? null : b
    const aNorm = a === undefined ? null : a
    // 新建/删除时全部字段都算变更（哪怕值为 null，也要能看出当时填了什么）
    const isCreateOrDelete = before === null || after === null
    if (!isCreateOrDelete && stableStringify(bNorm) === stableStringify(aNorm)) continue
    changedFields.push(key)
    if (before !== null) beforeOut[key] = sanitizeAuditValue(key, bNorm)
    if (after !== null) afterOut[key] = sanitizeAuditValue(key, aNorm)
  }
  return {
    changedFields,
    before: before === null ? null : beforeOut,
    after: after === null ? null : afterOut,
  }
}

/** 审计值展示格式化（页面/AI 回复共用）：截断摘要、对象、长字符串都收敛 */
export function formatAuditValue(value: unknown): string {
  if (value === null || value === undefined) return '空'
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (typeof value === 'number' || typeof value === 'bigint') return String(value)
  if (typeof value === 'string') {
    return value.length > 80 ? `${value.slice(0, 80)}…` : value
  }
  if (Array.isArray(value)) return `[${value.length} 项]`
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>
    if (obj._truncated) {
      const count = obj.itemCount != null ? `${obj.itemCount} 项，` : ''
      return `[大内容已截断：${count}${obj.bytes} 字节，哈希 ${obj.hash}]`
    }
    const text = stableStringify(value)
    return text.length > 120 ? `${text.slice(0, 120)}…` : text
  }
  return String(value)
}

/** before→after 摘要行：`字段：旧值 → 新值`，最多 maxLines 行 */
export function summarizeAuditDiff(
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
  changedFields: string[],
  maxLines = 8,
): string[] {
  const lines: string[] = []
  for (const field of changedFields.slice(0, maxLines)) {
    const b = before ? formatAuditValue(before[field]) : '—'
    const a = after ? formatAuditValue(after[field]) : '—'
    lines.push(`${field}：${b} → ${a}`)
  }
  if (changedFields.length > maxLines) {
    lines.push(`…另有 ${changedFields.length - maxLines} 个字段变更`)
  }
  return lines
}

/**
 * AI 查询意图：「某订单最近谁改了什么」类问法。
 * 只认疑问式审计问法，不截胡「把预计出货改到下周五」类修改指令。
 */
const ORDER_AUDIT_QUESTION_RE =
  /谁改|改了什么|变更(记录|历史)|修改(记录|历史)|操作(记录|历史)|审计(记录|历史|日志)|最近.*(改动|变更|修改)|改动记录/

export function isOrderAuditQuestion(text: string): boolean {
  return ORDER_AUDIT_QUESTION_RE.test(text.trim())
}
