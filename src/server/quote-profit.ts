import 'server-only'

import { z } from 'zod'

import { query, withTransaction } from '@/lib/db'
import { currencyCodeSchema } from '@/lib/db-audit-batch1'
import {
  computeOrderProfit,
  estimateQuote,
  type ExchangeRate,
  type HistoryCostRef,
  type MoneyLine,
  type ProfitReportRow,
  type QuoteEstimate,
} from '@/lib/quote-profit'
import {
  pickExchangeRateAsOf,
  type ExchangeRateSnapshot,
} from '@/lib/exchange-rate-snapshot'
import { normalizeProductName } from '@/lib/smart-order-entry'
import { formatShanghaiDate } from '@/lib/exchange-rate-sync'
import { recordEntityAudit } from './entity-audit'
import { quoteComponentsToOrderInput } from '@/lib/quote-convert'
import { insertOrderInTx } from './order-create-core'

/**
 * 报价成本与利润测算服务端编排。全部入口仅管理员（路由/页面层校验，
 * 本模块函数不做权限判断，调用方必须先 getAdminUser）。
 *
 * 成本口径：
 * - 生产成本：子合同金额（非取消、金额非空）优先；有关联供应商进项发票时
 *   发票仅参考不重复计。无子合同金额时用关联供应商进项发票价税合计。
 * - 运费保费：出口单证运费+保费+杂费（单证币种）。
 * - 费用发票：关联订单的费用类进项发票价税合计（人民币）。
 * - 手动成本：order_manual_costs。
 * 订纸工单无金额字段，不计入成本（纸张成本含在子合同/发票里时才体现）。
 */

export async function listExchangeRates(): Promise<ExchangeRate[]> {
  const r = await query<{
    currency: string
    rate_to_cny: string
    rate_date: string
    note: string | null
  }>(
    `SELECT DISTINCT ON (currency) currency, rate_to_cny::text, rate_date::text, note
     FROM erp.exchange_rates ORDER BY currency, rate_date DESC`,
  )
  return r.rows.map((row) => ({
    currency: row.currency,
    rateToCny: Number(row.rate_to_cny),
    rateDate: row.rate_date,
    note: row.note ?? null,
  }))
}

/**
 * 按业务日期取汇率快照（第 5 批）：rate_date <= 业务日期的最近一条。
 * 补录历史单据不再冻结今天的汇率；业务日期前无汇率返回 null 不静默拿未来值。
 */
export async function getExchangeRateAsOf(
  currency: string,
  businessDate: string,
): Promise<ExchangeRateSnapshot | null> {
  if (currency === 'CNY') return pickExchangeRateAsOf([], currency, businessDate)
  const r = await query<{
    currency: string
    rate_to_cny: string
    rate_date: string
    note: string | null
  }>(
    `SELECT currency, rate_to_cny::text, rate_date::text, note
       FROM erp.exchange_rates
      WHERE currency = $1 AND rate_date <= $2::date
      ORDER BY rate_date DESC
      LIMIT 1`,
    [currency, businessDate],
  )
  return pickExchangeRateAsOf(
    r.rows.map((row) => ({
      currency: row.currency,
      rateToCny: Number(row.rate_to_cny),
      rateDate: row.rate_date,
      note: row.note ?? null,
    })),
    currency,
    businessDate,
  )
}

export const exchangeRateSchema = z.object({
  currency: currencyCodeSchema,
  rateToCny: z.number().positive().max(1000),
  rateDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  note: z.string().trim().max(200).optional().nullable(),
})

export async function upsertExchangeRate(
  input: z.infer<typeof exchangeRateSchema>,
  userId: string,
): Promise<void> {
  await query(
    `INSERT INTO erp.exchange_rates (currency, rate_to_cny, rate_date, note, created_by)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (currency, rate_date)
     DO UPDATE SET rate_to_cny = EXCLUDED.rate_to_cny, note = EXCLUDED.note`,
    [input.currency, input.rateToCny, input.rateDate, input.note ?? null, userId],
  )
}

type OrderRow = {
  id: string
  code: string
  title: string
  status: string
  customer_id: string
  customer_name: string
  currency: string
  total_amount: string | null
  created_at: string
  components: { items?: Array<{ productName?: string | null; productSets?: number | null }> } | null
}

export type OrderProfitDetail = ProfitReportRow & {
  status: string
  customerId: string
  costs: MoneyLine[]
  manualCosts: Array<{
    id: string
    category: string
    label: string
    amountCents: number
    currency: string
  }>
}

export type ProfitFilters = { month?: string; customerId?: string; keyword?: string }

const toCents = (v: string | number | null) =>
  v === null ? null : Math.round(Number(v) * 100)

export async function listOrderProfits(
  filters: ProfitFilters = {},
): Promise<OrderProfitDetail[]> {
  const [rates, orders] = await Promise.all([
    listExchangeRates(),
    query<OrderRow>(
      `SELECT o.id, o.code, o.title, o.status::text, o.customer_id,
              c.name AS customer_name, o.currency, o.total_amount::text,
              o.created_at, o.components
       FROM erp.orders o JOIN erp.customers c ON c.id = o.customer_id
       WHERE o.status <> 'cancelled'
       ORDER BY o.created_at DESC LIMIT 500`,
    ),
  ])
  const ids = orders.rows.map((o) => o.id)
  if (ids.length === 0) return []

  const [subs, invoices, customs, manuals] = await Promise.all([
    query<{ order_id: string; code: string; amount: string; currency: string; supplier_name: string }>(
      `SELECT sc.order_id, sc.code, sc.amount::text, sc.currency, sup.name AS supplier_name
       FROM erp.sub_contracts sc JOIN erp.suppliers sup ON sup.id = sc.supplier_id
       WHERE sc.order_id = ANY($1) AND sc.status <> 'cancelled' AND sc.amount IS NOT NULL`,
      [ids],
    ),
    query<{
      order_id: string
      invoice_number: string
      invoice_type: string
      expense_category: string | null
      total_cents: string
      seller_name: string
    }>(
      `SELECT order_id, invoice_number, invoice_type, expense_category,
              total_cents::text, seller_name
       FROM erp.incoming_invoices
       WHERE order_id = ANY($1) AND status = 'confirmed' AND deleted_at IS NULL`,
      [ids],
    ),
    query<{
      order_id: string
      currency: string
      freight_cents: string | null
      insurance_cents: string | null
      misc_cents: string | null
    }>(
      `SELECT s.order_id, d.currency, d.freight_cents::text,
              d.insurance_cents::text, d.misc_cents::text
       FROM erp.customs_declarations d
       JOIN erp.shipments s ON s.id = d.shipment_id
       WHERE s.order_id = ANY($1)`,
      [ids],
    ),
    query<{
      id: string
      order_id: string
      category: string
      label: string
      amount_cents: string
      currency: string
    }>(
      `SELECT id, order_id, category, label, amount_cents::text, currency
       FROM erp.order_manual_costs WHERE order_id = ANY($1) ORDER BY created_at`,
      [ids],
    ),
  ])

  const group = <T extends { order_id: string }>(rows: T[]) => {
    const m = new Map<string, T[]>()
    for (const row of rows) m.set(row.order_id, [...(m.get(row.order_id) ?? []), row])
    return m
  }
  const subBy = group(subs.rows)
  const invBy = group(invoices.rows)
  const cusBy = group(customs.rows)
  const manBy = group(manuals.rows)

  const details: OrderProfitDetail[] = orders.rows.map((o) => {
    const costs: MoneyLine[] = []
    const orderSubs = subBy.get(o.id) ?? []
    const orderInvs = invBy.get(o.id) ?? []
    const supplierInvs = orderInvs.filter((i) => i.invoice_type === 'supplier')
    const expenseInvs = orderInvs.filter((i) => i.invoice_type === 'expense')

    for (const sc of orderSubs) {
      costs.push({
        category: '生产成本',
        label: `子合同 ${sc.code}（${sc.supplier_name}）`,
        currency: sc.currency,
        amountCents: toCents(sc.amount) ?? 0,
        basis: '子合同金额（供应商含税口径）',
        counted: true,
      })
    }
    for (const inv of supplierInvs) {
      costs.push({
        category: '生产成本',
        label: `供应商发票 ${inv.invoice_number}（${inv.seller_name}）`,
        currency: 'CNY',
        amountCents: Number(inv.total_cents),
        basis:
          orderSubs.length > 0
            ? '价税合计；已有子合同成本，仅参考不重复计'
            : '价税合计（无子合同金额时计入生产成本）',
        counted: orderSubs.length === 0,
      })
    }
    let freightTotal = 0
    for (const d of cusBy.get(o.id) ?? []) {
      const cents =
        Number(d.freight_cents ?? 0) + Number(d.insurance_cents ?? 0) + Number(d.misc_cents ?? 0)
      if (cents !== 0) {
        freightTotal += cents
        costs.push({
          category: '运费保费',
          label: '出口单证运费+保费+杂费',
          currency: d.currency,
          amountCents: cents,
          basis: '报关单草稿费用（成交方式构成）',
          counted: true,
        })
      }
    }
    for (const inv of expenseInvs) {
      costs.push({
        category: '费用发票',
        label: `${inv.expense_category ?? '费用'}发票 ${inv.invoice_number}`,
        currency: 'CNY',
        amountCents: Number(inv.total_cents),
        basis: '费用类进项发票价税合计',
        counted: true,
      })
    }
    const manualCosts = (manBy.get(o.id) ?? []).map((m) => ({
      id: m.id,
      category: m.category,
      label: m.label,
      amountCents: Number(m.amount_cents),
      currency: m.currency,
    }))
    for (const m of manualCosts) {
      costs.push({
        category: '手动成本',
        label: `${m.category}：${m.label}`,
        currency: m.currency,
        amountCents: m.amountCents,
        basis: '手动录入成本项',
        counted: true,
      })
    }

    const missingCategories: string[] = []
    if (orderSubs.length === 0 && supplierInvs.length === 0) missingCategories.push('生产成本')
    if (freightTotal === 0) missingCategories.push('运费保费')

    const gameNames = [
      ...new Set(
        (o.components?.items ?? [])
          .map((it) => it.productName?.trim())
          .filter((v): v is string => !!v),
      ),
    ]
    const created = new Date(o.created_at)
    return {
      orderId: o.id,
      orderCode: o.code,
      orderTitle: o.title,
      customerName: o.customer_name,
      customerId: o.customer_id,
      status: o.status,
      gameNames,
      month: `${created.getFullYear()}-${String(created.getMonth() + 1).padStart(2, '0')}`,
      costs,
      manualCosts,
      profit: computeOrderProfit({
        revenueCurrency: o.currency,
        revenueCents: toCents(o.total_amount),
        costs,
        missingCategories,
        rates,
      }),
    }
  })

  return details.filter((d) => {
    if (filters.month && d.month !== filters.month) return false
    if (filters.customerId && d.customerId !== filters.customerId) return false
    if (filters.keyword) {
      const hay = `${d.orderCode} ${d.orderTitle} ${d.customerName} ${d.gameNames.join(' ')}`.toLowerCase()
      if (!hay.includes(filters.keyword.toLowerCase())) return false
    }
    return true
  })
}

// ─── 报价测算 ────────────────────────────────────────────────────────────────

/**
 * 历史成本参考：同名（归一精确）或标题/商品名包含游戏名的历史订单，
 * 生产成本取子合同金额合计，折人民币后除以该游戏套数得单位成本。
 * 子合同为外币且缺汇率的订单跳过并在 basis 注明不可用（不返回）。
 */
export async function findHistoryCostRefs(gameName: string): Promise<HistoryCostRef[]> {
  const name = gameName.trim()
  if (!name) return []
  const [rates, orders] = await Promise.all([
    listExchangeRates(),
    query<OrderRow>(
      `SELECT o.id, o.code, o.title, o.status::text, o.customer_id,
              c.name AS customer_name, o.currency, o.total_amount::text,
              o.created_at, o.components
       FROM erp.orders o JOIN erp.customers c ON c.id = o.customer_id
       WHERE o.status <> 'cancelled'
       ORDER BY o.created_at DESC LIMIT 500`,
    ),
  ])
  const rateOf = (cur: string) =>
    cur === 'CNY' ? 1 : (rates.find((r) => r.currency === cur)?.rateToCny ?? null)
  const target = normalizeProductName(name)

  const matched = orders.rows
    .map((o) => {
      const items = o.components?.items ?? []
      const setsByGame = new Map<string, number>()
      for (const it of items) {
        if (it.productName && typeof it.productSets === 'number') {
          setsByGame.set(it.productName, Math.max(setsByGame.get(it.productName) ?? 0, it.productSets))
        }
      }
      const exact = [...setsByGame.entries()].find(
        ([g]) => normalizeProductName(g) === target,
      )
      const fuzzy =
        exact ??
        [...setsByGame.entries()].find(([g]) =>
          normalizeProductName(g).includes(target),
        )
      return fuzzy ? { order: o, sets: fuzzy[1], exact: !!exact } : null
    })
    .filter((v): v is NonNullable<typeof v> => !!v && v.sets > 0)
    .slice(0, 10)
  if (matched.length === 0) return []

  const subs = await query<{ order_id: string; amount: string; currency: string }>(
    `SELECT order_id, amount::text, currency FROM erp.sub_contracts
     WHERE order_id = ANY($1) AND status <> 'cancelled' AND amount IS NOT NULL`,
    [matched.map((m) => m.order.id)],
  )
  const refs: HistoryCostRef[] = []
  for (const m of matched) {
    const orderSubs = subs.rows.filter((s) => s.order_id === m.order.id)
    if (orderSubs.length === 0) continue
    let costCny = 0
    let usable = true
    for (const sc of orderSubs) {
      const rate = rateOf(sc.currency)
      if (rate === null) {
        usable = false
        break
      }
      costCny += Math.round((toCents(sc.amount) ?? 0) * rate)
    }
    if (!usable || costCny <= 0) continue
    refs.push({
      orderId: m.order.id,
      orderCode: m.order.code,
      orderTitle: m.order.title,
      customerName: m.order.customer_name,
      orderDate: new Date(m.order.created_at).toISOString().slice(0, 10),
      sets: m.sets,
      productionCostCnyCents: costCny,
      unitCostCnyCents: Math.round(costCny / m.sets),
      basis: `子合同合计折人民币 ÷ ${m.sets} 套${m.exact ? '（同名游戏）' : '（名称相近）'}`,
    })
  }
  return refs
}

export const estimateSchema = z.object({
  gameName: z.string().trim().min(1).max(200),
  sets: z.number().int().positive().max(10_000_000),
  targetMargin: z.number().min(0).max(0.99),
  quoteCurrency: currencyCodeSchema,
  extraUnitCostCny: z.number().min(0).optional().nullable(),
  manualUnitCostCny: z.number().positive().optional().nullable(),
})

export async function estimateQuoteForGame(
  input: z.infer<typeof estimateSchema>,
): Promise<QuoteEstimate> {
  const [refs, rates] = await Promise.all([
    findHistoryCostRefs(input.gameName),
    listExchangeRates(),
  ])
  const rate =
    input.quoteCurrency === 'CNY'
      ? 1
      : (rates.find((r) => r.currency === input.quoteCurrency)?.rateToCny ?? null)
  return estimateQuote({
    sets: input.sets,
    targetMargin: input.targetMargin,
    quoteCurrency: input.quoteCurrency,
    quoteRateToCny: rate,
    references: refs,
    extraUnitCostCnyCents: input.extraUnitCostCny
      ? Math.round(input.extraUnitCostCny * 100)
      : 0,
    manualUnitCostCnyCents: input.manualUnitCostCny
      ? Math.round(input.manualUnitCostCny * 100)
      : null,
  })
}

// ─── 报价记录 ────────────────────────────────────────────────────────────────

export const saveQuoteSchema = z.object({
  customerId: z.string().uuid().optional().nullable(),
  customerName: z.string().trim().max(200).optional().nullable(),
  gameName: z.string().trim().min(1).max(200),
  sets: z.number().int().positive(),
  currency: currencyCodeSchema,
  estimatedUnitCostCents: z.number().int().nonnegative().optional().nullable(),
  quoteUnitPriceCents: z.number().int().nonnegative().optional().nullable(),
  targetMargin: z.number().min(0).max(0.99).optional().nullable(),
  validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  components: z.array(z.record(z.string(), z.unknown())).optional(),
  reference: z.record(z.string(), z.unknown()).optional(),
  notes: z.string().trim().max(1000).optional().nullable(),
})

export type QuoteRecord = {
  id: string
  code: string
  customerId: string | null
  customerName: string | null
  gameName: string
  sets: number
  currency: string
  estimatedUnitCostCents: number | null
  quoteUnitPriceCents: number | null
  quoteTotalCents: number | null
  targetMargin: number | null
  validUntil: string | null
  status: string
  convertedOrderId: string | null
  createdAt: string
}

export async function saveQuote(
  input: z.infer<typeof saveQuoteSchema>,
  userId: string,
): Promise<{ id: string; code: string }> {
  // 报价保存时落汇率快照（第 5 批），事后可复现测算口径
  const rateSnapshot = await getExchangeRateAsOf(
    input.currency,
    formatShanghaiDate(),
  )
  return withTransaction(async (client) => {
  const r = await client.query<{ id: string; code: string }>(
    `INSERT INTO erp.quotes
       (code, customer_id, customer_name, game_name, sets, currency,
        estimated_unit_cost_cents, estimated_total_cost_cents,
        quote_unit_price_cents, quote_total_cents, target_margin,
        valid_until, components, reference, notes, created_by,
        rate_to_cny, exchange_rate_date, exchange_rate_source)
     VALUES ('', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb, $14, $15, $16, $17, $18)
     RETURNING id, code`,
    [
      input.customerId ?? null,
      input.customerName ?? null,
      input.gameName,
      input.sets,
      input.currency,
      input.estimatedUnitCostCents ?? null,
      input.estimatedUnitCostCents != null
        ? input.estimatedUnitCostCents * input.sets
        : null,
      input.quoteUnitPriceCents ?? null,
      input.quoteUnitPriceCents != null ? input.quoteUnitPriceCents * input.sets : null,
      input.targetMargin ?? null,
      input.validUntil ?? null,
      JSON.stringify(input.components ?? []),
      JSON.stringify(input.reference ?? {}),
      input.notes ?? null,
      userId,
      rateSnapshot?.rateToCny ?? null,
      rateSnapshot?.exchangeRateDate ?? null,
      rateSnapshot?.exchangeRateSource ?? null,
    ],
  )
  await recordEntityAudit(client, {
    entityType: 'quote',
    entityId: r.rows[0].id,
    entityLabel: `${r.rows[0].code} ${input.gameName}`,
    action: 'create',
    actorId: userId,
    customerId: input.customerId ?? null,
    before: null,
    after: {
      code: r.rows[0].code,
      customerId: input.customerId ?? null,
      customerName: input.customerName ?? null,
      gameName: input.gameName,
      sets: input.sets,
      currency: input.currency,
      estimatedUnitCostCents: input.estimatedUnitCostCents ?? null,
      quoteUnitPriceCents: input.quoteUnitPriceCents ?? null,
      quoteTotalCents:
        input.quoteUnitPriceCents != null ? input.quoteUnitPriceCents * input.sets : null,
      targetMargin: input.targetMargin ?? null,
      validUntil: input.validUntil ?? null,
      status: 'draft',
      notes: input.notes ?? null,
      rateToCny: rateSnapshot?.rateToCny ?? null,
      exchangeRateDate: rateSnapshot?.exchangeRateDate ?? null,
      exchangeRateSource: rateSnapshot?.exchangeRateSource ?? null,
      components: input.components ?? [],
    },
  })
  return r.rows[0]
  })
}

export async function listQuotes(): Promise<QuoteRecord[]> {
  const r = await query<{
    id: string
    code: string
    customer_id: string | null
    customer_name: string | null
    game_name: string
    sets: number
    currency: string
    estimated_unit_cost_cents: string | null
    quote_unit_price_cents: string | null
    quote_total_cents: string | null
    target_margin: string | null
    valid_until: string | null
    status: string
    converted_order_id: string | null
    created_at: string
  }>(
    `SELECT q.id, q.code, q.customer_id,
            COALESCE(c.name, q.customer_name) AS customer_name,
            q.game_name, q.sets, q.currency,
            q.estimated_unit_cost_cents::text, q.quote_unit_price_cents::text,
            q.quote_total_cents::text, q.target_margin::text,
            q.valid_until::text, q.status, q.converted_order_id, q.created_at
     FROM erp.quotes q LEFT JOIN erp.customers c ON c.id = q.customer_id
     ORDER BY q.created_at DESC LIMIT 200`,
  )
  return r.rows.map((row) => ({
    id: row.id,
    code: row.code,
    customerId: row.customer_id,
    customerName: row.customer_name,
    gameName: row.game_name,
    sets: row.sets,
    currency: row.currency,
    estimatedUnitCostCents:
      row.estimated_unit_cost_cents === null ? null : Number(row.estimated_unit_cost_cents),
    quoteUnitPriceCents:
      row.quote_unit_price_cents === null ? null : Number(row.quote_unit_price_cents),
    quoteTotalCents: row.quote_total_cents === null ? null : Number(row.quote_total_cents),
    targetMargin: row.target_margin === null ? null : Number(row.target_margin),
    validUntil: row.valid_until,
    status: row.status,
    convertedOrderId: row.converted_order_id,
    createdAt: new Date(row.created_at).toISOString().slice(0, 10),
  }))
}

export const quoteStatusSchema = z.object({
  status: z.enum(['draft', 'sent', 'accepted', 'expired']),
})

export async function updateQuoteStatus(
  id: string,
  status: string,
  actorId?: string | null,
): Promise<boolean> {
  return withTransaction(async (client) => {
    const cur = await client.query<{
      code: string; game_name: string; status: string; customer_id: string | null
      sets: number; currency: string; quote_total_cents: string | null
    }>(
      `SELECT code, game_name, status, customer_id, sets, currency,
              quote_total_cents::text AS quote_total_cents
       FROM erp.quotes WHERE id = $1 FOR UPDATE`,
      [id],
    )
    if (!cur.rows[0] || cur.rows[0].status === 'converted') return false
    const r = await client.query(
      `UPDATE erp.quotes SET status = $2 WHERE id = $1 AND status <> 'converted'`,
      [id, status],
    )
    if ((r.rowCount ?? 0) === 0) return false
    await recordEntityAudit(client, {
      entityType: 'quote',
      entityId: id,
      entityLabel: `${cur.rows[0].code} ${cur.rows[0].game_name}`,
      action: 'status',
      actorId: actorId ?? null,
      customerId: cur.rows[0].customer_id,
      before: {
        status: cur.rows[0].status,
        sets: cur.rows[0].sets,
        currency: cur.rows[0].currency,
        quoteTotalCents:
          cur.rows[0].quote_total_cents === null ? null : Number(cur.rows[0].quote_total_cents),
      },
      after: {
        status,
        sets: cur.rows[0].sets,
        currency: cur.rows[0].currency,
        quoteTotalCents:
          cur.rows[0].quote_total_cents === null ? null : Number(cur.rows[0].quote_total_cents),
      },
    })
    return true
  })
}

/**
 * 报价转订单（第 5 批）：走正常建单核心 insertOrderInTx，组件校验、
 * 组内一致性、kindCode 盖章、计划供应商、商品库学习、审计与手工建单
 * 同口径，不再直插 orders 绕过校验。已过期报价拒绝转单。
 */
export async function convertQuoteToOrder(
  quoteId: string,
  userId: string,
): Promise<{ orderId: string; orderCode: string }> {
  return withTransaction(async (client) => {
    const qr = await client.query<{
      id: string
      code: string
      customer_id: string | null
      game_name: string
      sets: number
      currency: string
      quote_total_cents: string | null
      components: unknown
      status: string
      converted_order_id: string | null
    }>(`SELECT * FROM erp.quotes WHERE id = $1 FOR UPDATE`, [quoteId])
    const quote = qr.rows[0]
    if (!quote) throw new Error('报价不存在')
    if (quote.converted_order_id) throw new Error('该报价已转订单')
    if (quote.status === 'expired') {
      throw new Error('该报价已过期，请重新报价后再转订单')
    }
    if (!quote.customer_id) throw new Error('报价未关联客户，请先在报价中选择客户再转订单')

    const { components, placeholder } = quoteComponentsToOrderInput(
      quote.components,
      quote.game_name,
      quote.sets,
    )
    const created = await insertOrderInTx(
      client,
      userId,
      {
        customerId: quote.customer_id,
        title: quote.game_name,
        currency: quote.currency,
        totalAmount:
          quote.quote_total_cents === null
            ? null
            : Number(quote.quote_total_cents) / 100,
        notes:
          `由报价 ${quote.code} 转入（${quote.sets} 套）` +
          (placeholder ? '；报价未录配件，已生成占位配件，请补齐规格' : ''),
        components,
      },
      {
        skipLearning: placeholder,
        // 报价规格可能未录背面模式，转草稿后编辑时补选，不猜
        allowMissingCardBackMode: true,
        auditExtra: { fromQuoteCode: quote.code, sets: quote.sets, placeholder },
      },
    )
    if (!created.ok) {
      throw new Error(
        `报价配件不合规，无法转订单：${created.errors.map((e) => e.message).join('；')}`,
      )
    }
    await client.query(
      `UPDATE erp.quotes SET status = 'converted', converted_order_id = $2 WHERE id = $1`,
      [quoteId, created.orderId],
    )
    await recordEntityAudit(client, {
      entityType: 'quote',
      entityId: quoteId,
      entityLabel: `${quote.code} ${quote.game_name}`,
      action: 'convert',
      actorId: userId,
      orderId: created.orderId,
      customerId: quote.customer_id,
      before: {
        status: quote.status,
        convertedOrderId: null,
        sets: quote.sets,
        currency: quote.currency,
        quoteTotalCents:
          quote.quote_total_cents === null ? null : Number(quote.quote_total_cents),
      },
      after: {
        status: 'converted',
        convertedOrderId: created.orderId,
        convertedOrderCode: created.orderCode,
        sets: quote.sets,
        currency: quote.currency,
        quoteTotalCents:
          quote.quote_total_cents === null ? null : Number(quote.quote_total_cents),
        placeholder,
      },
    })
    return { orderId: created.orderId, orderCode: created.orderCode }
  })
}

// ─── 手动成本项 ──────────────────────────────────────────────────────────────

export const manualCostSchema = z.object({
  orderId: z.string().uuid(),
  category: z.string().trim().min(1).max(50),
  label: z.string().trim().min(1).max(200),
  amount: z.number().finite(),
  currency: currencyCodeSchema,
  note: z.string().trim().max(500).optional().nullable(),
})

export async function addManualCost(
  input: z.infer<typeof manualCostSchema>,
  userId: string,
): Promise<void> {
  await query(
    `INSERT INTO erp.order_manual_costs
       (order_id, category, label, amount_cents, currency, note, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      input.orderId,
      input.category,
      input.label,
      Math.round(input.amount * 100),
      input.currency,
      input.note ?? null,
      userId,
    ],
  )
}

export async function deleteManualCost(id: string): Promise<boolean> {
  const r = await query(`DELETE FROM erp.order_manual_costs WHERE id = $1`, [id])
  return (r.rowCount ?? 0) > 0
}
