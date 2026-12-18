/**
 * 订单行 + 部件投影（DB 审计第 7 批）纯函数。
 *
 * orders.components JSONB 仍是写入事实源/下单快照；erp.order_lines /
 * erp.order_components 是可重建投影（迁移 0053 的
 * erp.rebuild_order_projection 与本模块同口径），供按游戏统计、AI 历史
 * 引用、整商品外发按 product_id 认领，不再靠 productName 字符串互引。
 *
 * 口径统一（审计指出套数曾有 MAX/第一个/MIN 三种读法）：
 *  - 一行 = 一个 productGroup；无分组散件自成一行（product_id 为空）；
 *  - sets = 组内正数 productSets 的最大值，组内不一致标 setsConflict
 *    （保存路径已有组内一致性校验拦截新数据，冲突只来自历史存量）；
 *    组内无 productSets 时 sets=1；
 *  - 部件 quantity（总件数）= perSetQuantity（单套用量）× sets；
 *  - lineAmount 只在整单只有一行且订单总金额有值时等于总金额，
 *    多行订单不分摊猜价，留空。
 */
import { resolveComponentKind } from './component-kind'
import { normalizeProductName } from './product-identity'

export type ProjectionItemInput = {
  id?: string | null
  type?: string | null
  kindCode?: string | null
  alias?: string | null
  values?: Record<string, unknown> | null
  quantity?: number | null
  productGroup?: string | null
  productName?: string | null
  productSets?: number | null
  supplierId?: string | null
}

export type ProjectedComponent = {
  componentId: string
  type: string
  kindCode: string
  alias: string | null
  perSetQuantity: number
  quantity: number
  values: Record<string, unknown>
  supplierId: string | null
  sortOrder: number
}

export type ProjectedOrderLine = {
  productGroup: string
  productName: string | null
  normalizedName: string | null
  productId: string | null
  sets: number
  setsConflict: boolean
  lineAmount: number | null
  sortOrder: number
  components: ProjectedComponent[]
}

/** 组内套数统一口径：正数 productSets 取最大值；不一致标冲突；无值=1。 */
export function unifiedProductSets(values: Array<number | null | undefined>): {
  sets: number
  conflict: boolean
} {
  const positives = [
    ...new Set(
      values.filter(
        (v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0,
      ),
    ),
  ]
  if (positives.length === 0) return { sets: 1, conflict: false }
  return { sets: Math.max(...positives), conflict: positives.length > 1 }
}

function perSetQuantityOf(it: ProjectionItemInput): number {
  const raw =
    typeof it.quantity === 'number'
      ? it.quantity
      : typeof it.values?.quantity === 'number'
        ? (it.values.quantity as number)
        : 0
  return Number.isFinite(raw) && raw > 0 ? raw : 0
}

/**
 * 把订单 BOM items 投影成订单行 + 部件行。
 * productIdByNormalizedName：同客户商品库 归一化名 → product_id（含别名
 * 解析后的映射由服务端/SQL 准备）；查不到留空，不猜、不借其他客户。
 */
export function buildOrderProjection(
  items: ProjectionItemInput[],
  opts: {
    totalAmount?: number | null
    productIdByNormalizedName?: ReadonlyMap<string, string>
  } = {},
): ProjectedOrderLine[] {
  const lines = new Map<string, ProjectedOrderLine & { setsValues: Array<number | null | undefined> }>()
  items.forEach((it, index) => {
    const componentId = it.id?.trim() || `__item_${index}`
    const group = it.productGroup?.trim() || null
    const groupKey = group ?? `__solo__:${componentId}`
    const productName = it.productName?.trim() || null
    let line = lines.get(groupKey)
    if (!line) {
      line = {
        productGroup: groupKey,
        productName,
        normalizedName: productName ? normalizeProductName(productName) : null,
        productId: null,
        sets: 1,
        setsConflict: false,
        lineAmount: null,
        sortOrder: lines.size,
        components: [],
        setsValues: [],
      }
      lines.set(groupKey, line)
    }
    if (!line.productName && productName) {
      line.productName = productName
      line.normalizedName = normalizeProductName(productName)
    }
    line.setsValues.push(it.productSets)
    const values = it.values ?? {}
    const alias =
      it.alias?.trim() ||
      (typeof values.alias === 'string' ? values.alias.trim() : '') ||
      null
    line.components.push({
      componentId,
      type: it.type?.trim() || 'custom',
      kindCode: resolveComponentKind({
        type: it.type,
        kindCode: it.kindCode,
        alias,
        values,
      }).kindCode,
      alias,
      perSetQuantity: perSetQuantityOf(it),
      quantity: 0, // sets 定版后回填
      values,
      supplierId: it.supplierId ?? null,
      sortOrder: line.components.length,
    })
  })

  const out = [...lines.values()]
  for (const line of out) {
    const { sets, conflict } = unifiedProductSets(line.setsValues)
    line.sets = sets
    line.setsConflict = conflict
    for (const c of line.components) c.quantity = c.perSetQuantity * sets
    if (line.normalizedName && opts.productIdByNormalizedName) {
      line.productId = opts.productIdByNormalizedName.get(line.normalizedName) ?? null
    }
    delete (line as { setsValues?: unknown }).setsValues
  }
  if (out.length === 1 && typeof opts.totalAmount === 'number') {
    out[0].lineAmount = opts.totalAmount
  }
  return out
}

export type OrderLineStatRow = {
  productId: string | null
  productName: string | null
  customerId?: string | null
  customerName?: string | null
  orderCount: number
  totalSets: number
  /** 有依据的行金额合计（多行订单行金额为空，不计入；多币种时不推荐直接使用，改看 amountByCurrency） */
  lineAmountTotal: number
  /** 分币种行金额合计（仅统计有依据行） */
  amountByCurrency: Record<string, number>
  /** 是否存在多币种混算 */
  hasMixedCurrency: boolean
  /** 行金额有值的行数 / 总行数，提示金额覆盖率 */
  amountLineCount: number
  lineCount: number
}

/** 按游戏汇总订单行（投影缺失时服务端用 JSON 投影结果走同一汇总）。 */
export function summarizeOrderLines(
  lines: Array<{
    productId: string | null
    productName: string | null
    customerId?: string | null
    customerName?: string | null
    orderId: string
    sets: number
    lineAmount: number | null
    currency?: string | null
  }>,
): OrderLineStatRow[] {
  const byKey = new Map<string, OrderLineStatRow & { orders: Set<string> }>()
  for (const l of lines) {
    const key = l.productId
      ? `id:${l.productId}`
      : `name:${l.customerId ?? ''}:${l.productName ? normalizeProductName(l.productName) : ''}`
    let row = byKey.get(key)
    if (!row) {
      row = {
        productId: l.productId,
        productName: l.productName,
        customerId: l.customerId ?? null,
        customerName: l.customerName ?? null,
        orderCount: 0,
        totalSets: 0,
        lineAmountTotal: 0,
        amountByCurrency: {},
        hasMixedCurrency: false,
        amountLineCount: 0,
        lineCount: 0,
        orders: new Set(),
      }
      byKey.set(key, row)
    }
    row.orders.add(l.orderId)
    row.totalSets += l.sets
    row.lineCount += 1
    if (typeof l.lineAmount === 'number') {
      row.lineAmountTotal += l.lineAmount
      row.amountLineCount += 1
      const cur = l.currency?.trim().toUpperCase() || 'USD'
      row.amountByCurrency[cur] = (row.amountByCurrency[cur] ?? 0) + l.lineAmount
    }
  }
  return [...byKey.values()]
    .map(({ orders, ...row }) => ({
      ...row,
      orderCount: orders.size,
      hasMixedCurrency: Object.keys(row.amountByCurrency).length > 1,
    }))
    .sort((a, b) => b.totalSets - a.totalSets)
}
