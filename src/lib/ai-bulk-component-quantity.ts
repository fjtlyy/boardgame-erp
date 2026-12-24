import { resolveComponentKind, type ComponentKindCode } from './component-kind'

/**
 * AI 批量改部件每套数量（纯逻辑，可单测）。
 *
 * 用户原句：「示例客户 所有订单旗下，卡牌 150 张的全部改成 151 张。」
 * 旧解析只认单订单字段（出货日/套数/标题/备注/尺寸），这类
 * 「客户全部订单 + 部件类型 + 旧值 → 新值」的条件批量句落到
 * 「没识别到要改的字段」。本模块负责听懂句式与算命中清单；
 * 真正写库走服务端整批事务 + 管理员确认卡，确认前绝不落库。
 */

export type BulkQuantityKind = Extract<ComponentKindCode, 'card' | 'box' | 'manual'>

export const BULK_KIND_LABELS: Record<BulkQuantityKind, string> = {
  card: '卡牌',
  box: '盒子',
  manual: '说明书',
}

export const BULK_KIND_UNITS: Record<BulkQuantityKind, string> = {
  card: '张',
  box: '个',
  manual: '本',
}

export type BulkComponentQuantityRequest = {
  /** 客户名提示（原文抽取，服务端再精确匹配；null=靠页面上下文单订单） */
  customerHint: string | null
  /** 订单号提示（单订单句式） */
  orderCodeHint: string | null
  componentKind: BulkQuantityKind
  oldQuantity: number
  newQuantity: number
}

const KIND_WORDS: Array<{ kind: BulkQuantityKind; words: string }> = [
  { kind: 'card', words: '卡牌|卡片|牌组|卡组' },
  { kind: 'manual', words: '说明书|规则书|规则册|手册' },
  { kind: 'box', words: '盒子|外盒|彩盒' },
]

const UNIT = '(?:张|个|本|份|件)?'
const CHANGE = '(?:全部|都|统一|一律)?\\s*(?:改成|改为|调整为|换成|设为|改到|改)'

function validQty(n: number): boolean {
  return Number.isInteger(n) && n > 0 && n <= 100_000
}

/** 从句首抽客户名：「示例客户 所有订单旗下」「把 示例客户 订单里」 */
function extractCustomerHint(text: string): string | null {
  const m =
    text.match(/^(.+?)\s*(?:的)?\s*(?:所有|全部)?\s*订单\s*(?:旗下|下|里|中|内)?/) ??
    text.match(/(?:把|将)\s*(.+?)\s*(?:的)?\s*(?:所有|全部)?\s*订单/)
  if (!m) return null
  const hint = m[1]
    .replace(/^(?:请|帮我|麻烦|把|将)\s*/, '')
    .replace(/(?:所有|全部|旗下|名下)$/, '')
    .trim()
  if (!hint || /^(?:这|该|当前|这个|此|它)/.test(hint)) return null
  // 含改动词/数字的不是客户名（避免把整句吞成客户）
  if (/改|卡牌|盒子|说明书|\d/.test(hint)) return null
  return hint.slice(0, 80)
}

/**
 * 解析批量改每套数量句式；解析不出返回 null（不猜）。
 * 支持：
 * - 「示例客户 所有订单旗下，卡牌 150 张的全部改成 151 张」
 * - 「卡牌150张全部改151」
 * - 「把 示例客户 订单里 150 张的卡牌改成 151 张」
 * - 「说明书 1 本全部改成 2 本」「盒子 1 个统一改为 2 个」
 */
export function parseBulkComponentQuantity(
  text: string,
): BulkComponentQuantityRequest | null {
  const t = text.normalize('NFKC').trim()
  if (!/改/.test(t)) return null
  for (const { kind, words } of KIND_WORDS) {
    const patterns = [
      // 卡牌 150 张的全部改成 151 张
      new RegExp(
        `(?:${words})\\s*(\\d[\\d,]*)\\s*${UNIT}\\s*的?\\s*${CHANGE}\\s*(\\d[\\d,]*)\\s*${UNIT}`,
      ),
      // 150 张的卡牌改成 151 张
      new RegExp(
        `(\\d[\\d,]*)\\s*${UNIT}\\s*的\\s*(?:${words})\\s*${CHANGE}\\s*(\\d[\\d,]*)\\s*${UNIT}`,
      ),
    ]
    for (const re of patterns) {
      const m = t.match(re)
      if (!m) continue
      const oldQuantity = Number(m[1].replace(/,/g, ''))
      const newQuantity = Number(m[2].replace(/,/g, ''))
      if (!validQty(oldQuantity) || !validQty(newQuantity)) return null
      if (oldQuantity === newQuantity) return null
      const orderCode = t.match(/\b([A-Za-z]{2,}-?\d{4}-?\d{2,})\b/)
      return {
        customerHint: extractCustomerHint(t),
        orderCodeHint: orderCode ? orderCode[1].toUpperCase() : null,
        componentKind: kind,
        oldQuantity,
        newQuantity,
      }
    }
  }
  return null
}

export function isBulkComponentQuantityIntent(text: string): boolean {
  return parseBulkComponentQuantity(text) !== null
}

// ─── 命中清单（纯函数，服务端喂真实订单，测试喂合成订单） ───────────────────

export type BulkOrderItem = {
  id?: string | null
  type?: string | null
  kindCode?: string | null
  alias?: string | null
  values?: Record<string, unknown> | null
  quantity?: number | null
  productGroup?: string | null
  productName?: string | null
  productSets?: number | null
}

export type BulkOrderInput = {
  id: string
  code: string
  title: string
  status: string
  customerId: string
  customerName: string
  totalSets: number
  items: BulkOrderItem[]
}

export type BulkQuantityHit = {
  orderId: string
  orderCode: string
  orderTitle: string
  status: string
  componentId: string
  productName: string | null
  alias: string | null
  sets: number
  oldQuantity: number
  newQuantity: number
  oldTotal: number
  newTotal: number
}

/** 终态不改：取消/归档/关闭是历史记录，批量改只动未取消未归档订单 */
export const BULK_EXCLUDED_STATUSES = new Set(['cancelled', 'order_archived', 'closed', 'merged'])

function perSetQuantityOf(it: BulkOrderItem): number | null {
  const raw =
    typeof it.values?.quantity === 'number'
      ? it.values.quantity
      : typeof it.quantity === 'number'
        ? it.quantity
        : null
  return raw !== null && Number.isFinite(raw) && raw > 0 ? raw : null
}

function setsOf(order: BulkOrderInput, item: BulkOrderItem): number {
  const group = item.productGroup?.trim()
  const siblings = group
    ? order.items.filter((it) => it.productGroup?.trim() === group)
    : [item]
  const positives = siblings
    .map((it) => it.productSets)
    .filter((v): v is number => typeof v === 'number' && v > 0)
  if (positives.length > 0) return Math.max(...positives)
  return order.totalSets > 0 ? order.totalSets : 1
}

export function findBulkQuantityHits(
  orders: BulkOrderInput[],
  req: Pick<BulkComponentQuantityRequest, 'componentKind' | 'oldQuantity' | 'newQuantity'>,
): { hits: BulkQuantityHit[]; excludedTerminal: number } {
  const hits: BulkQuantityHit[] = []
  let excludedTerminal = 0
  for (const order of orders) {
    const matching = order.items.filter(
      (it) =>
        resolveComponentKind(it).kindCode === req.componentKind &&
        perSetQuantityOf(it) === req.oldQuantity,
    )
    if (matching.length === 0) continue
    if (BULK_EXCLUDED_STATUSES.has(order.status)) {
      excludedTerminal += matching.length
      continue
    }
    for (const it of matching) {
      const sets = setsOf(order, it)
      hits.push({
        orderId: order.id,
        orderCode: order.code,
        orderTitle: order.title,
        status: order.status,
        componentId: it.id ?? '',
        productName: it.productName?.trim() || null,
        alias: it.alias?.trim() || null,
        sets,
        oldQuantity: req.oldQuantity,
        newQuantity: req.newQuantity,
        oldTotal: req.oldQuantity * sets,
        newTotal: req.newQuantity * sets,
      })
    }
  }
  return { hits, excludedTerminal }
}

/** 无命中时给纠正依据：该客户现有该部件每套数量分布 */
export function quantityDistribution(
  orders: BulkOrderInput[],
  kind: BulkQuantityKind,
): Array<{ quantity: number; componentCount: number; orderCount: number }> {
  const byQty = new Map<number, { components: number; orders: Set<string> }>()
  for (const order of orders) {
    if (BULK_EXCLUDED_STATUSES.has(order.status)) continue
    for (const it of order.items) {
      if (resolveComponentKind(it).kindCode !== kind) continue
      const q = perSetQuantityOf(it)
      if (q === null) continue
      const cur = byQty.get(q) ?? { components: 0, orders: new Set<string>() }
      cur.components += 1
      cur.orders.add(order.id)
      byQty.set(q, cur)
    }
  }
  return [...byQty.entries()]
    .map(([quantity, v]) => ({
      quantity,
      componentCount: v.components,
      orderCount: v.orders.size,
    }))
    .sort((a, b) => a.quantity - b.quantity)
}

/**
 * 每套数量变化时子合同已分配件数跟随：分配存的是件数（套数×每套量），
 * 只改每套量不改分配，导出套数=floor(分配/新每套量)会被算小/算大。
 * 分配整除旧每套量时按套数缩放；有余数（部分分配）按比例取整并保留余数信息由调用方提示。
 */
export function scaleAllocatedPieces(
  allocatedPieces: number,
  oldPerSet: number,
  newPerSet: number,
): number {
  if (oldPerSet <= 0 || newPerSet <= 0 || allocatedPieces <= 0) return allocatedPieces
  const sets = Math.floor(allocatedPieces / oldPerSet)
  const remainder = allocatedPieces - sets * oldPerSet
  return sets * newPerSet + Math.round((remainder / oldPerSet) * newPerSet)
}
