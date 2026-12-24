import 'server-only'

import type { PoolClient } from 'pg'

import { query } from '@/lib/db'
import {
  buildOrderProjection,
  summarizeOrderLines,
  type OrderLineStatRow,
  type ProjectionItemInput,
} from '@/lib/order-projection'
import { normalizeProductName } from '@/lib/product-identity'
import { logServerError } from '@/lib/server-errors'

import { requireUser } from './auth'

/**
 * 订单行投影服务端编排（DB 审计第 7 批，迁移 0053）。
 * JSONB 仍是事实源；投影由 DB 触发器同事务重建，保存路径在商品库
 * 学习后再显式同步一次（新商品先学习、后匹配 product_id）。
 * 迁移未跑（表/函数不存在）时降级：同步跳过、读取回退 JSON 投影，
 * 不阻断建单与查询；部署顺序仍应迁移先于代码。
 */

export type OrderProductLine = {
  id: string | null
  productId: string | null
  productName: string | null
  productGroup: string
  sets: number
  setsConflict: boolean
  lineAmount: number | null
  componentIds: string[]
  /** projection=读投影表；json-fallback=投影缺失/未迁移时按 JSON 现算 */
  source: 'projection' | 'json-fallback'
}

async function projectionAvailable(
  runner: { query: (sql: string) => Promise<{ rows: Array<{ ok: boolean }> }> },
): Promise<boolean> {
  const r = await runner.query(
    `SELECT to_regclass('erp.order_lines') IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM pg_proc p
          JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'erp' AND p.proname = 'rebuild_order_projection'
        ) AS ok`,
  )
  return r.rows[0]?.ok === true
}

/** 事务内同步单张订单投影；迁移未跑时跳过（先查存在性，不毒化事务）。 */
export async function syncOrderProjectionInTx(
  client: PoolClient,
  orderId: string,
): Promise<void> {
  if (!(await projectionAvailable(client))) return
  await client.query(`SELECT erp.rebuild_order_projection($1)`, [orderId])
}

/** 读订单商品行：优先投影表；无投影行（未迁移/未回填）降级 JSON 现算。 */
export async function listOrderProductLines(
  orderId: string,
  fallback: { items: ProjectionItemInput[]; totalAmount: number | null },
): Promise<OrderProductLine[]> {
  try {
    if (await projectionAvailable({ query })) {
      const r = await query<{
        id: string
        product_id: string | null
        product_name: string | null
        product_group: string
        sets: number
        sets_conflict: boolean
        line_amount: string | null
        component_ids: string[]
      }>(
        `SELECT l.id, l.product_id, l.product_name, l.product_group, l.sets,
                l.sets_conflict, l.line_amount::text AS line_amount,
                COALESCE(array_agg(c.component_id ORDER BY c.sort_order)
                  FILTER (WHERE c.id IS NOT NULL), '{}') AS component_ids
         FROM erp.order_lines l
         LEFT JOIN erp.order_components c ON c.order_line_id = l.id
         WHERE l.order_id = $1
         GROUP BY l.id
         ORDER BY l.sort_order`,
        [orderId],
      )
      if (r.rows.length > 0) {
        return r.rows.map((row) => ({
          id: row.id,
          productId: row.product_id,
          productName: row.product_name,
          productGroup: row.product_group,
          sets: row.sets,
          setsConflict: row.sets_conflict,
          lineAmount: row.line_amount === null ? null : Number(row.line_amount),
          componentIds: row.component_ids ?? [],
          source: 'projection' as const,
        }))
      }
    }
  } catch (e) {
    logServerError('listOrderProductLines（投影不可用，降级 JSON）', e)
  }
  return buildOrderProjection(fallback.items, {
    totalAmount: fallback.totalAmount,
  }).map((line) => ({
    id: null,
    productId: line.productId,
    productName: line.productName,
    productGroup: line.productGroup,
    sets: line.sets,
    setsConflict: line.setsConflict,
    lineAmount: line.lineAmount,
    componentIds: line.components.map((c) => c.componentId),
    source: 'json-fallback' as const,
  }))
}

/**
 * AI 历史定向查单（商品名路径）：优先按投影 product_id/归一化名命中
 * 订单（改名后旧名经别名已在回填时落 product_id，仍可认领）；
 * 投影未迁移时返回 null，调用方回退 JSON EXISTS 查询。
 */
export async function findHistoryOrderIdsByProductNames(
  customerId: string | null | undefined,
  names: string[],
  limit: number,
): Promise<string[] | null> {
  const normalized = [...new Set(names.map(normalizeProductName).filter(Boolean))].slice(0, 20)
  if (normalized.length === 0) return []
  try {
    if (!(await projectionAvailable({ query }))) return null
  } catch (e) {
    logServerError('findHistoryOrderIdsByProductNames（投影不可用，降级 JSON）', e)
    return null
  }
  const params: unknown[] = []
  const P = (v: unknown) => {
    params.push(v)
    return `$${params.length}`
  }
  const conds = normalized.map((n) => {
    const exact = P(n)
    const like = P(`%${n.replace(/[\\%_]/g, '\\$&')}%`)
    return `(l.normalized_name = ${exact}
      OR l.normalized_name LIKE ${like} ESCAPE '\\'
      OR ${exact} LIKE '%' || l.normalized_name || '%'
      OR l.product_id IN (
        SELECT p.id FROM erp.products p
        WHERE erp.normalize_product_name(p.name) = ${exact}
           OR p.id IN (
             SELECT COALESCE(pp.merged_into_id, pp.id) FROM erp.aliases a
             JOIN erp.products pp
               ON pp.normalized_name = erp.normalize_product_name(a.target)
             WHERE a.kind = 'product'
               AND erp.normalize_product_name(a.alias::text) = ${exact}
           )
      ))`
  })
  const customerCond = customerId ? `AND o.customer_id = ${P(customerId)}` : ''
  const r = await query<{ id: string }>(
    `SELECT o.id
     FROM erp.orders o
     WHERE EXISTS (
       SELECT 1 FROM erp.order_lines l
       WHERE l.order_id = o.id AND l.normalized_name IS NOT NULL
         AND (${conds.join(' OR ')})
     ) ${customerCond}
     ORDER BY (o.customer_id = ${P(customerId ?? null)}) DESC,
              o.created_at DESC, o.id DESC
     LIMIT ${Math.max(1, Math.min(500, Math.floor(limit)))}`,
    params,
  )
  return r.rows.map((row) => row.id)
}

async function orderDateColumnExists(): Promise<boolean> {
  try {
    const r = await query<{ ok: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'erp' AND table_name = 'orders' AND column_name = 'order_date'
       ) AS ok`,
    )
    return r.rows[0]?.ok === true
  } catch {
    return false
  }
}

function redactStatAmounts(rows: OrderLineStatRow[], isAdmin: boolean): OrderLineStatRow[] {
  if (isAdmin) return rows
  return rows.map((row) => ({
    ...row,
    lineAmountTotal: 0,
    amountByCurrency: {},
    hasMixedCurrency: false,
    amountLineCount: 0,
  }))
}

/**
 * 按游戏统计（订单数/套数/分币种行金额）：
 * - 纵深鉴权（requireUser），非管理员自动脱敏金额字段；
 * - 默认排除已取消订单（includeCancelled 才包含）；
 * - 支持按客户与业务下单日期区间（未跑 0054 时降级 created_at 上海日期）过滤；
 * - 优先投影表按 product_id 聚合（改名不分裂），未迁移回退 JSON 同口径汇总。
 */
export async function listOrderLineStats(opts: {
  customerId?: string | null
  dateFrom?: string | null
  dateTo?: string | null
  includeCancelled?: boolean
  limit?: number
} = {}): Promise<{ rows: OrderLineStatRow[]; source: 'projection' | 'json-fallback' }> {
  const user = await requireUser()
  const isAdmin = user.role === 'admin'
  const limit = Math.max(1, Math.min(500, Math.floor(opts.limit ?? 100)))
  const hasOrderDate = await orderDateColumnExists()
  const dateExpr = hasOrderDate
    ? `COALESCE(o.order_date, (o.created_at AT TIME ZONE 'Asia/Shanghai')::date)`
    : `(o.created_at AT TIME ZONE 'Asia/Shanghai')::date`

  const buildWhere = (params: unknown[]) => {
    const conds: string[] = []
    if (!opts.includeCancelled) {
      conds.push(`o.status::text NOT IN ('cancelled', 'merged')`)
    }
    if (opts.customerId) {
      params.push(opts.customerId)
      conds.push(`o.customer_id = $${params.length}`)
    }
    if (opts.dateFrom) {
      params.push(opts.dateFrom)
      conds.push(`${dateExpr} >= $${params.length}::date`)
    }
    if (opts.dateTo) {
      params.push(opts.dateTo)
      conds.push(`${dateExpr} <= $${params.length}::date`)
    }
    return conds.length ? `WHERE ${conds.join(' AND ')}` : ''
  }

  try {
    if (await projectionAvailable({ query })) {
      const params: unknown[] = []
      const whereSql = buildWhere(params)
      const r = await query<{
        product_id: string | null
        product_name: string | null
        customer_id: string
        customer_name: string
        order_id: string
        sets: number
        line_amount: string | null
        currency: string
      }>(
        `SELECT l.product_id,
                COALESCE(p.name, l.product_name) AS product_name,
                o.customer_id, c.name AS customer_name,
                l.order_id, l.sets, l.line_amount::text AS line_amount,
                o.currency
         FROM erp.order_lines l
         JOIN erp.orders o ON o.id = l.order_id
         JOIN erp.customers c ON c.id = o.customer_id
         LEFT JOIN erp.products p ON p.id = l.product_id
         ${whereSql}`,
        params,
      )
      const rows = summarizeOrderLines(
        r.rows.map((row) => ({
          productId: row.product_id,
          productName: row.product_name,
          customerId: row.customer_id,
          customerName: row.customer_name,
          orderId: row.order_id,
          sets: row.sets,
          lineAmount: row.line_amount === null ? null : Number(row.line_amount),
          currency: row.currency,
        })),
      ).slice(0, limit)
      return { rows: redactStatAmounts(rows, isAdmin), source: 'projection' }
    }
  } catch (e) {
    logServerError('listOrderLineStats（投影不可用，降级 JSON）', e)
  }

  const params: unknown[] = []
  const whereSql = buildWhere(params)
  const r = await query<{
    id: string
    customer_id: string
    customer_name: string
    total_amount: string | null
    currency: string
    components: { items?: ProjectionItemInput[] } | null
  }>(
    `SELECT o.id, o.customer_id, c.name AS customer_name,
            o.total_amount::text AS total_amount, o.currency, o.components
     FROM erp.orders o JOIN erp.customers c ON c.id = o.customer_id
     ${whereSql}`,
    params,
  )
  const lines = r.rows.flatMap((row) =>
    buildOrderProjection(row.components?.items ?? [], {
      totalAmount: row.total_amount === null ? null : Number(row.total_amount),
    }).map((line) => ({
      productId: line.productId,
      productName: line.productName,
      customerId: row.customer_id,
      customerName: row.customer_name,
      orderId: row.id,
      sets: line.sets,
      lineAmount: line.lineAmount,
      currency: row.currency,
    })),
  )
  return {
    rows: redactStatAmounts(summarizeOrderLines(lines).slice(0, limit), isAdmin),
    source: 'json-fallback',
  }
}

export type CustomerOrderStatSummary = {
  customerId: string
  customerName: string
  orderCount: number
  totalSets: number
  shippedSets: number
  amountByCurrency: Record<string, number>
}

/** 按客户统计指定日期区间内的下单单数、总套数、已发套数与分币种金额（仅管理员）。 */
export async function listCustomerOrderStats(opts: {
  customerId?: string | null
  dateFrom?: string | null
  dateTo?: string | null
  includeCancelled?: boolean
} = {}): Promise<CustomerOrderStatSummary[]> {
  const user = await requireUser()
  const isAdmin = user.role === 'admin'
  const hasOrderDate = await orderDateColumnExists()
  const dateExpr = hasOrderDate
    ? `COALESCE(o.order_date, (o.created_at AT TIME ZONE 'Asia/Shanghai')::date)`
    : `(o.created_at AT TIME ZONE 'Asia/Shanghai')::date`

  const params: unknown[] = []
  const conds: string[] = []
  if (!opts.includeCancelled) {
    conds.push(`o.status::text NOT IN ('cancelled', 'merged')`)
  }
  if (opts.customerId) {
    params.push(opts.customerId)
    conds.push(`o.customer_id = $${params.length}`)
  }
  if (opts.dateFrom) {
    params.push(opts.dateFrom)
    conds.push(`${dateExpr} >= $${params.length}::date`)
  }
  if (opts.dateTo) {
    params.push(opts.dateTo)
    conds.push(`${dateExpr} <= $${params.length}::date`)
  }
  const whereSql = conds.length ? `WHERE ${conds.join(' AND ')}` : ''

  const r = await query<{
    customer_id: string
    customer_name: string
    order_count: number
    total_sets: number
    shipped_sets: number
    currency: string
    amount_sum: string | null
  }>(
    `SELECT o.customer_id,
            o.customer_name,
            COUNT(*)::int AS order_count,
            COALESCE(SUM(o.total_sets), 0)::int AS total_sets,
            COALESCE(SUM(o.shipped_sets), 0)::int AS shipped_sets,
            o.currency,
            SUM(o.total_amount)::text AS amount_sum
     FROM erp.v_order_summary o
     ${whereSql}
     GROUP BY o.customer_id, o.customer_name, o.currency`,
    params,
  )

  const map = new Map<string, CustomerOrderStatSummary>()
  for (const row of r.rows) {
    let entry = map.get(row.customer_id)
    if (!entry) {
      entry = {
        customerId: row.customer_id,
        customerName: row.customer_name,
        orderCount: 0,
        totalSets: 0,
        shippedSets: 0,
        amountByCurrency: {},
      }
      map.set(row.customer_id, entry)
    }
    entry.orderCount += row.order_count
    entry.totalSets += row.total_sets
    entry.shippedSets += row.shipped_sets
    if (isAdmin && row.amount_sum !== null) {
      const val = Number(row.amount_sum)
      if (Number.isFinite(val)) {
        const cur = row.currency?.trim().toUpperCase() || 'USD'
        entry.amountByCurrency[cur] = (entry.amountByCurrency[cur] ?? 0) + val
      }
    }
  }

  return [...map.values()].sort((a, b) => b.totalSets - a.totalSets || b.orderCount - a.orderCount)
}
