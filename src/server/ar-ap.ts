import 'server-only'

import { z } from 'zod'

import {
  agingBucket,
  buildStatement,
  dueDate,
  invoiceDifferences,
  isValidDateOnly,
  overdueDays,
  summarizeByParty,
  validateAllocations,
  type AllocationInput,
  type AllocationTargetInfo,
  type OpenItem,
  type PartySummary,
  type Statement,
} from '@/lib/ar-ap'
import { currencyCodeSchema } from '@/lib/db-audit-batch1'
import { query, withTransaction } from '@/lib/db'
import { manualExchangeRateSnapshot } from '@/lib/exchange-rate-snapshot'
import { getExchangeRateAsOf, listExchangeRates } from '@/server/quote-profit'
import { recordEntityAudit } from './entity-audit'

/**
 * 应收应付对账服务端编排。全部入口仅管理员（路由/页面层校验，
 * 本模块函数不做权限判断，调用方必须先 getAdminUser）。
 *
 * 口径：
 * - 应收默认订单总金额全额（非取消、非草稿）；basis=customs 时取出口单证
 *   已出金额（各批次报关单草稿总价之和），未出单证的订单该口径下为 0 并标注。
 * - 应付子合同金额优先；供应商无子合同时用供应商进项发票价税合计兜底。
 *   进项发票只作对账参考，不与子合同重复计入应付余额。
 * - 已收/已付 = 核销到单据的金额（未核销的收付款在对账单差异中列出）。
 * - 核销服务端校验：币种一致、合计不超付款总额、单据累计不超单据金额，
 *   超额拒绝；保存时锁单据行防并发超额核销。
 */

export type ReceivableBasis = 'order' | 'customs'

const toCents = (v: string | number | null) =>
  v === null ? null : Math.round(Number(v) * 100)

export function todayShanghai(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date())
}

type AllocSum = { target_id: string; cents: string }

async function allocationSums(): Promise<{
  order: Map<string, number>
  sub: Map<string, number>
  invoice: Map<string, number>
}> {
  const [o, s, i] = await Promise.all([
    query<AllocSum>(
      `SELECT a.order_id AS target_id, SUM(a.amount_cents)::text AS cents
       FROM erp.payment_allocations a JOIN erp.payments p ON p.id = a.payment_id
       WHERE a.order_id IS NOT NULL AND p.deleted_at IS NULL GROUP BY a.order_id`,
    ),
    query<AllocSum>(
      `SELECT a.sub_contract_id AS target_id, SUM(a.amount_cents)::text AS cents
       FROM erp.payment_allocations a JOIN erp.payments p ON p.id = a.payment_id
       WHERE a.sub_contract_id IS NOT NULL AND p.deleted_at IS NULL
       GROUP BY a.sub_contract_id`,
    ),
    query<AllocSum>(
      `SELECT a.incoming_invoice_id AS target_id, SUM(a.amount_cents)::text AS cents
       FROM erp.payment_allocations a JOIN erp.payments p ON p.id = a.payment_id
       WHERE a.incoming_invoice_id IS NOT NULL AND p.deleted_at IS NULL
       GROUP BY a.incoming_invoice_id`,
    ),
  ])
  const toMap = (rows: AllocSum[]) => new Map(rows.map((r) => [r.target_id, Number(r.cents)]))
  return { order: toMap(o.rows), sub: toMap(s.rows), invoice: toMap(i.rows) }
}

export type ArApData = {
  today: string
  /** 对账警告：全量取数后汇总与 DB 聚合不一致时提示（不再截断少算） */
  dataWarnings: string[]
  basis: ReceivableBasis
  receivableItems: OpenItem[]
  payableItems: OpenItem[]
  receivableSummary: PartySummary[]
  payableSummary: PartySummary[]
  /** 供应商发票对账参考（人民币分） */
  supplierInvoiceRefs: Array<{
    supplierId: string
    supplierName: string
    invoicedCents: number
    paidToInvoicesCents: number
    paidToSubContractsCents: number
    invoicedUnpaidCents: number
    paidUninvoicedCents: number
    warnings: string[]
  }>
  customers: Array<{ id: string; name: string; termsDays: number }>
  suppliers: Array<{ id: string; name: string; termsDays: number }>
  rates: Array<{ currency: string; rateToCny: number; rateDate: string }>
  payments: PaymentRecord[]
  /** 可核销单据（录入收付款时下拉选择，含草稿订单收定金） */
  allocatable: {
    orders: Array<{ id: string; label: string; customerId: string; currency: string; balanceCents: number }>
    subContracts: Array<{ id: string; label: string; supplierId: string; currency: string; balanceCents: number }>
    invoices: Array<{ id: string; label: string; supplierId: string; currency: string; balanceCents: number }>
  }
}

export type PaymentRecord = {
  id: string
  direction: 'in' | 'out'
  customerId: string | null
  supplierId: string | null
  partyName: string
  amountCents: number
  currency: string
  rateToCny: number | null
  amountCnyCents: number | null
  paidOn: string
  method: string
  referenceNo: string | null
  note: string | null
  allocatedCents: number
  unallocatedCents: number
  deletedAt: string | null
  allocations: Array<{
    targetKind: 'order' | 'sub_contract' | 'incoming_invoice'
    targetId: string
    label: string
    amountCents: number
  }>
}

export async function loadArAp(basis: ReceivableBasis = 'order'): Promise<ArApData> {
  const today = todayShanghai()
  const [rates, customers, suppliers, orders, customs, subs, invoices, allocs, payments] =
    await Promise.all([
      listExchangeRates(),
      query<{ id: string; name: string; payment_terms_days: number }>(
        `SELECT id, name, payment_terms_days FROM erp.customers ORDER BY name`,
      ),
      query<{ id: string; name: string; payment_terms_days: number }>(
        `SELECT id, name, payment_terms_days FROM erp.suppliers WHERE active ORDER BY name`,
      ),
      query<{
        id: string; code: string; title: string; status: string
        customer_id: string; customer_name: string; terms: number
        currency: string; total_amount: string | null
        expected_ship_date: string | null; created_at: string
      }>(
        `SELECT o.id, o.code, o.title, o.status::text, o.customer_id,
                c.name AS customer_name, c.payment_terms_days AS terms,
                o.currency, o.total_amount::text, o.expected_ship_date::text,
                o.created_at::date::text AS created_at
         FROM erp.orders o JOIN erp.customers c ON c.id = o.customer_id
         WHERE o.status NOT IN ('cancelled', 'merged')
         ORDER BY o.created_at DESC, o.id DESC`,
      ),
      query<{ order_id: string; currency: string; cents: string }>(
        `SELECT d.order_id, d.currency, SUM(d.total_amount_cents)::text AS cents
         FROM erp.customs_declarations d
         WHERE d.total_amount_cents IS NOT NULL
         GROUP BY d.order_id, d.currency`,
      ),
      query<{
        id: string; code: string; order_code: string; status: string
        supplier_id: string; supplier_name: string; terms: number
        currency: string; amount: string | null
        expected_delivery: string | null; delivered_at: string | null
        created_at: string
      }>(
        `SELECT sc.id, sc.code, o.code AS order_code, sc.status::text,
                sc.supplier_id, sup.name AS supplier_name,
                sup.payment_terms_days AS terms, sc.currency, sc.amount::text,
                sc.expected_delivery::text, sc.delivered_at::date::text AS delivered_at,
                sc.created_at::date::text AS created_at
         FROM erp.sub_contracts sc
         JOIN erp.suppliers sup ON sup.id = sc.supplier_id
         JOIN erp.orders o ON o.id = sc.order_id
         WHERE sc.status <> 'cancelled'
         ORDER BY sc.created_at DESC, sc.id DESC`,
      ),
      query<{
        id: string; invoice_number: string; supplier_id: string
        supplier_name: string; terms: number; total_cents: string
        invoice_date: string; invoice_kind: string
      }>(
        `SELECT i.id, i.invoice_number, i.supplier_id, sup.name AS supplier_name,
                sup.payment_terms_days AS terms, i.total_cents::text,
                i.invoice_date::text, i.invoice_kind
         FROM erp.incoming_invoices i
         JOIN erp.suppliers sup ON sup.id = i.supplier_id
         WHERE i.invoice_type = 'supplier' AND i.status = 'confirmed'
           AND i.deleted_at IS NULL AND i.supplier_id IS NOT NULL
         ORDER BY i.invoice_date DESC, i.id DESC`,
      ),
      allocationSums(),
      listPayments(),
    ])

  // 第 6 批：不再 LIMIT 截断单据/收付款（旧口径超 1000/500 静默少算旧单据，
  // 仅黄条提示）。汇总由全量明细聚合，并与 DB 侧聚合对账，不一致才告警。
  const paymentRows = payments

  const customsByOrder = new Map<string, { currency: string; cents: number }>()
  for (const c of customs.rows) {
    const prev = customsByOrder.get(c.order_id)
    if (!prev || prev.currency === c.currency) {
      customsByOrder.set(c.order_id, {
        currency: c.currency,
        cents: (prev?.cents ?? 0) + Number(c.cents),
      })
    }
  }

  const receivableItems: OpenItem[] = orders.rows
    .filter((o) => o.status !== 'draft')
    .map((o) => {
      const warnings: string[] = []
      const orderCents = toCents(o.total_amount)
      let totalCents = orderCents ?? 0
      let currency = o.currency
      let basisLabel = '订单总金额全额'
      if (basis === 'customs') {
        const c = customsByOrder.get(o.id)
        totalCents = c?.cents ?? 0
        currency = c?.currency ?? o.currency
        basisLabel = '出口单证已出金额（各批次报关单总价之和）'
        if (!c) warnings.push('尚无出口单证，该口径下应收为 0')
        else if (orderCents !== null && c.currency === o.currency && c.cents !== orderCents) {
          warnings.push(
            `单证金额与订单金额不一致：单证 ${(c.cents / 100).toFixed(2)} / 订单 ${(orderCents / 100).toFixed(2)} ${o.currency}`,
          )
        }
      }
      if (orderCents === null) warnings.push('订单金额未填写')
      const allocatedCents = allocs.order.get(o.id) ?? 0
      const balanceCents = totalCents - allocatedCents
      if (balanceCents < 0) warnings.push('已核销超过应收金额（超收或口径切换），请核对')
      const due = dueDate(o.expected_ship_date, o.terms)
      if (!o.expected_ship_date && balanceCents > 0) {
        warnings.push('未填预计出货日，无法计算到期日')
      }
      return {
        kind: 'order' as const,
        id: o.id,
        code: o.code,
        title: o.title,
        partyId: o.customer_id,
        partyName: o.customer_name,
        currency,
        totalCents,
        allocatedCents,
        balanceCents,
        baseDate: o.expected_ship_date,
        dueDate: due,
        overdueDays: overdueDays(due, today),
        bucket: agingBucket(due, today),
        status: o.status,
        basis: basisLabel,
        warnings,
      }
    })

  const suppliersWithSubs = new Set(subs.rows.map((s) => s.supplier_id))
  const payableItems: OpenItem[] = []
  for (const sc of subs.rows) {
    const warnings: string[] = []
    const totalCents = toCents(sc.amount) ?? 0
    if (sc.amount === null) warnings.push('子合同金额未填写')
    const allocatedCents = allocs.sub.get(sc.id) ?? 0
    const balanceCents = totalCents - allocatedCents
    if (balanceCents < 0) warnings.push('已核销超过子合同金额（超付），请核对')
    const baseDate = sc.expected_delivery ?? sc.delivered_at
    const due = dueDate(baseDate, sc.terms)
    if (!baseDate && balanceCents > 0) warnings.push('未填子合同交付日，无法计算到期日')
    payableItems.push({
      kind: 'sub_contract',
      id: sc.id,
      code: sc.code,
      title: `订单 ${sc.order_code}`,
      partyId: sc.supplier_id,
      partyName: sc.supplier_name,
      currency: sc.currency,
      totalCents,
      allocatedCents,
      balanceCents,
      baseDate,
      dueDate: due,
      overdueDays: overdueDays(due, today),
      bucket: agingBucket(due, today),
      status: sc.status,
      basis: '子合同金额（含税口径）',
      warnings,
    })
  }
  // 无子合同的供应商：进项发票兜底为应付（与利润测算口径一致）
  for (const inv of invoices.rows) {
    if (suppliersWithSubs.has(inv.supplier_id)) continue
    const totalCents = Number(inv.total_cents)
    const allocatedCents = allocs.invoice.get(inv.id) ?? 0
    const due = dueDate(inv.invoice_date, inv.terms)
    payableItems.push({
      kind: 'incoming_invoice',
      id: inv.id,
      code: inv.invoice_number,
      title: inv.invoice_kind === 'special' ? '增值税专用发票' : '进项发票',
      partyId: inv.supplier_id,
      partyName: inv.supplier_name,
      currency: 'CNY',
      totalCents,
      allocatedCents,
      balanceCents: totalCents - allocatedCents,
      baseDate: inv.invoice_date,
      dueDate: due,
      overdueDays: overdueDays(due, today),
      bucket: agingBucket(due, today),
      status: 'confirmed',
      basis: '进项发票价税合计（无子合同时兜底）',
      warnings: [],
    })
  }

  // 供应商发票对账参考
  const refMap = new Map<string, ArApData['supplierInvoiceRefs'][number]>()
  for (const inv of invoices.rows) {
    const r =
      refMap.get(inv.supplier_id) ??
      {
        supplierId: inv.supplier_id,
        supplierName: inv.supplier_name,
        invoicedCents: 0,
        paidToInvoicesCents: 0,
        paidToSubContractsCents: 0,
        invoicedUnpaidCents: 0,
        paidUninvoicedCents: 0,
        warnings: [],
      }
    r.invoicedCents += Number(inv.total_cents)
    r.paidToInvoicesCents += allocs.invoice.get(inv.id) ?? 0
    refMap.set(inv.supplier_id, r)
  }
  for (const sc of subs.rows) {
    const r = refMap.get(sc.supplier_id)
    if (r) r.paidToSubContractsCents += allocs.sub.get(sc.id) ?? 0
  }
  const supplierInvoiceRefs = [...refMap.values()].map((r) => {
    const d = invoiceDifferences(r)
    return { ...r, ...d }
  })

  const receivableSummary = summarizeByParty(receivableItems)
  const payableSummary = summarizeByParty(payableItems)
  const dataWarnings: string[] = []
  {
    const agg = await query<{ kind: string; cents: string; cnt: string }>(
      `SELECT 'order' AS kind, COALESCE(SUM(ROUND(total_amount*100)),0)::text AS cents, COUNT(*)::text AS cnt
         FROM erp.orders WHERE status NOT IN ('cancelled','merged','draft') AND total_amount IS NOT NULL
       UNION ALL
       SELECT 'sub', COALESCE(SUM(ROUND(amount*100)),0)::text, COUNT(*)::text
         FROM erp.sub_contracts WHERE status <> 'cancelled' AND amount IS NOT NULL`,
    )
    const byKind = new Map(agg.rows.map((r) => [r.kind, Number(r.cents)]))
    if (basis === 'order') {
      const itemTotal = receivableItems.reduce((sum, i) => sum + i.totalCents, 0)
      if (itemTotal !== (byKind.get('order') ?? 0)) {
        dataWarnings.push('应收汇总与数据库聚合不一致，请刷新后核对（可能有并发修改）')
      }
    }
    const subTotal = payableItems
      .filter((i) => i.kind === 'sub_contract')
      .reduce((sum, i) => sum + i.totalCents, 0)
    if (subTotal !== (byKind.get('sub') ?? 0)) {
      dataWarnings.push('应付（子合同）汇总与数据库聚合不一致，请刷新后核对（可能有并发修改）')
    }
  }

  return {
    today,
    dataWarnings,
    basis,
    receivableItems,
    payableItems,
    receivableSummary,
    payableSummary,
    supplierInvoiceRefs,
    customers: customers.rows.map((c) => ({ id: c.id, name: c.name, termsDays: c.payment_terms_days })),
    suppliers: suppliers.rows.map((s) => ({ id: s.id, name: s.name, termsDays: s.payment_terms_days })),
    rates,
    payments: paymentRows,
    allocatable: {
      orders: orders.rows
        .filter((o) => o.total_amount !== null)
        .map((o) => ({
          id: o.id,
          label: `${o.code} ${o.title}（${o.customer_name}）`,
          customerId: o.customer_id,
          currency: o.currency,
          balanceCents: (toCents(o.total_amount) ?? 0) - (allocs.order.get(o.id) ?? 0),
        })),
      subContracts: subs.rows
        .filter((s) => s.amount !== null)
        .map((s) => ({
          id: s.id,
          label: `${s.code}（${s.supplier_name} / 订单 ${s.order_code}）`,
          supplierId: s.supplier_id,
          currency: s.currency,
          balanceCents: (toCents(s.amount) ?? 0) - (allocs.sub.get(s.id) ?? 0),
        })),
      invoices: invoices.rows.map((i) => ({
        id: i.id,
        label: `发票 ${i.invoice_number}（${i.supplier_name}）`,
        supplierId: i.supplier_id,
        currency: 'CNY',
        balanceCents: Number(i.total_cents) - (allocs.invoice.get(i.id) ?? 0),
      })),
    },
  }
}

export async function listPayments(includeDeleted = true): Promise<PaymentRecord[]> {
  const r = await query<{
    id: string; direction: 'in' | 'out'
    customer_id: string | null; supplier_id: string | null
    party_name: string; amount_cents: string; currency: string
    rate_to_cny: string | null; amount_cny_cents: string | null
    paid_on: string; method: string; reference_no: string | null
    note: string | null; deleted_at: string | null
  }>(
    `SELECT p.id, p.direction, p.customer_id, p.supplier_id,
            COALESCE(c.name, sup.name, '') AS party_name,
            p.amount_cents::text, p.currency, p.rate_to_cny::text,
            p.amount_cny_cents::text, p.paid_on::text, p.method,
            p.reference_no, p.note, p.deleted_at::text
     FROM erp.payments p
     LEFT JOIN erp.customers c ON c.id = p.customer_id
     LEFT JOIN erp.suppliers sup ON sup.id = p.supplier_id
     ${includeDeleted ? '' : 'WHERE p.deleted_at IS NULL'}
     ORDER BY p.paid_on DESC, p.created_at DESC, p.id DESC`,
  )
  if (r.rows.length === 0) return []
  const allocRows = await query<{
    payment_id: string
    order_id: string | null; sub_contract_id: string | null
    incoming_invoice_id: string | null; amount_cents: string; label: string
  }>(
    `SELECT a.payment_id, a.order_id, a.sub_contract_id, a.incoming_invoice_id,
            a.amount_cents::text,
            COALESCE(o.code, sc.code, '发票 ' || i.invoice_number, '') AS label
     FROM erp.payment_allocations a
     LEFT JOIN erp.orders o ON o.id = a.order_id
     LEFT JOIN erp.sub_contracts sc ON sc.id = a.sub_contract_id
     LEFT JOIN erp.incoming_invoices i ON i.id = a.incoming_invoice_id
     WHERE a.payment_id = ANY($1)`,
    [r.rows.map((x) => x.id)],
  )
  const byPayment = new Map<string, PaymentRecord['allocations']>()
  for (const a of allocRows.rows) {
    const kind = a.order_id
      ? ('order' as const)
      : a.sub_contract_id
        ? ('sub_contract' as const)
        : ('incoming_invoice' as const)
    const targetId = (a.order_id ?? a.sub_contract_id ?? a.incoming_invoice_id) as string
    byPayment.set(a.payment_id, [
      ...(byPayment.get(a.payment_id) ?? []),
      { targetKind: kind, targetId, label: a.label, amountCents: Number(a.amount_cents) },
    ])
  }
  return r.rows.map((p) => {
    const allocations = byPayment.get(p.id) ?? []
    const allocatedCents = allocations.reduce((s, a) => s + a.amountCents, 0)
    return {
      id: p.id,
      direction: p.direction,
      customerId: p.customer_id,
      supplierId: p.supplier_id,
      partyName: p.party_name,
      amountCents: Number(p.amount_cents),
      currency: p.currency,
      rateToCny: p.rate_to_cny === null ? null : Number(p.rate_to_cny),
      amountCnyCents: p.amount_cny_cents === null ? null : Number(p.amount_cny_cents),
      paidOn: p.paid_on,
      method: p.method,
      referenceNo: p.reference_no,
      note: p.note,
      allocatedCents,
      unallocatedCents: Number(p.amount_cents) - allocatedCents,
      deletedAt: p.deleted_at,
      allocations,
    }
  })
}

// ─── 收付款保存 / 编辑 / 软删除 ──────────────────────────────────────────────

export const paymentSchema = z.object({
  direction: z.enum(['in', 'out']),
  customerId: z.string().uuid().optional().nullable(),
  supplierId: z.string().uuid().optional().nullable(),
  amountCents: z.number().int().positive().max(100_000_000_00),
  currency: currencyCodeSchema,
  rateToCny: z.number().positive().max(1000).optional().nullable(),
  paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  method: z.string().trim().min(1).max(30).default('银行转账'),
  referenceNo: z.string().trim().max(100).optional().nullable(),
  note: z.string().trim().max(500).optional().nullable(),
  allocations: z
    .array(
      z.object({
        targetKind: z.enum(['order', 'sub_contract', 'incoming_invoice']),
        targetId: z.string().uuid(),
        amountCents: z.number().int().positive(),
      }),
    )
    .max(50)
    .default([]),
})

export type PaymentInput = z.infer<typeof paymentSchema>

export class ArApValidationError extends Error {
  errors: string[]
  constructor(errors: string[]) {
    super(errors.join('；'))
    this.errors = errors
  }
}

type Client = Parameters<Parameters<typeof withTransaction>[0]>[0]

function paymentAuditFields(input: {
  direction: string; customerId?: string | null; supplierId?: string | null
  amountCents: number; currency: string; rateToCny?: number | string | null
  amountCnyCents?: number | string | null; paidOn: string; method: string
  exchangeRateDate?: string | null; exchangeRateSource?: string | null
  referenceNo?: string | null; note?: string | null
  allocations: Array<{ targetKind: string; targetId: string; amountCents: number }>
}): Record<string, unknown> {
  return {
    direction: input.direction,
    customerId: input.customerId ?? null,
    supplierId: input.supplierId ?? null,
    amountCents: input.amountCents,
    currency: input.currency,
    rateToCny: input.rateToCny === null || input.rateToCny === undefined ? null : Number(input.rateToCny),
    amountCnyCents:
      input.amountCnyCents === null || input.amountCnyCents === undefined
        ? null
        : Number(input.amountCnyCents),
    paidOn: input.paidOn,
    exchangeRateDate: input.exchangeRateDate ?? null,
    exchangeRateSource: input.exchangeRateSource ?? null,
    method: input.method,
    referenceNo: input.referenceNo ?? null,
    note: input.note ?? null,
    allocations: input.allocations,
  }
}

function singleOrderAllocationId(
  allocations: Array<{ targetKind: string; targetId: string }>,
): string | null {
  const orderAllocs = allocations.filter((a) => a.targetKind === 'order')
  return orderAllocs.length === 1 ? orderAllocs[0].targetId : null
}

async function loadTargets(
  client: Client,
  input: PaymentInput,
  excludePaymentId: string | null,
): Promise<Map<string, AllocationTargetInfo>> {
  const targets = new Map<string, AllocationTargetInfo>()
  const errors: string[] = []
  // 按 id 排序加锁，降低并发核销死锁概率
  const allocs = [...input.allocations].sort((a, b) => a.targetId.localeCompare(b.targetId))
  for (const a of allocs) {
    const key = `${a.targetKind}:${a.targetId}`
    if (a.targetKind === 'order') {
      if (input.direction !== 'in') errors.push('付款不能核销到订单')
      const r = await client.query(
        `SELECT o.code, o.customer_id, o.currency, o.total_amount::text AS amt,
                o.status::text AS status
         FROM erp.orders o WHERE o.id = $1 FOR UPDATE`,
        [a.targetId],
      )
      const row = r.rows[0]
      if (!row) continue
      if (row.customer_id !== input.customerId) errors.push(`订单 ${row.code} 不属于所选客户`)
      if (row.status === 'cancelled') errors.push(`订单 ${row.code} 已取消，不能核销`)
      if (row.amt === null) errors.push(`订单 ${row.code} 金额未填写，不能核销`)
      const others = await client.query(
        `SELECT COALESCE(SUM(al.amount_cents),0)::text AS cents
         FROM erp.payment_allocations al JOIN erp.payments p ON p.id = al.payment_id
         WHERE al.order_id = $1 AND p.deleted_at IS NULL
           AND ($2::uuid IS NULL OR p.id <> $2)`,
        [a.targetId, excludePaymentId],
      )
      targets.set(key, {
        kind: 'order', id: a.targetId, label: `订单 ${row.code}`,
        currency: row.currency, totalCents: toCents(row.amt) ?? 0,
        allocatedByOthersCents: Number(others.rows[0].cents),
      })
    } else if (a.targetKind === 'sub_contract') {
      if (input.direction !== 'out') errors.push('收款不能核销到子合同')
      const r = await client.query(
        `SELECT sc.code, sc.supplier_id, sc.currency, sc.amount::text AS amt,
                sc.status::text AS status
         FROM erp.sub_contracts sc WHERE sc.id = $1 FOR UPDATE`,
        [a.targetId],
      )
      const row = r.rows[0]
      if (!row) continue
      if (row.supplier_id !== input.supplierId) errors.push(`子合同 ${row.code} 不属于所选供应商`)
      if (row.status === 'cancelled') errors.push(`子合同 ${row.code} 已取消，不能核销`)
      if (row.amt === null) errors.push(`子合同 ${row.code} 金额未填写，不能核销`)
      const others = await client.query(
        `SELECT COALESCE(SUM(al.amount_cents),0)::text AS cents
         FROM erp.payment_allocations al JOIN erp.payments p ON p.id = al.payment_id
         WHERE al.sub_contract_id = $1 AND p.deleted_at IS NULL
           AND ($2::uuid IS NULL OR p.id <> $2)`,
        [a.targetId, excludePaymentId],
      )
      targets.set(key, {
        kind: 'sub_contract', id: a.targetId, label: `子合同 ${row.code}`,
        currency: row.currency, totalCents: toCents(row.amt) ?? 0,
        allocatedByOthersCents: Number(others.rows[0].cents),
      })
    } else {
      if (input.direction !== 'out') errors.push('收款不能核销到进项发票')
      const r = await client.query(
        `SELECT i.invoice_number, i.supplier_id, i.total_cents::text AS cents,
                i.status, i.deleted_at
         FROM erp.incoming_invoices i WHERE i.id = $1 FOR UPDATE`,
        [a.targetId],
      )
      const row = r.rows[0]
      if (!row) continue
      if (row.supplier_id !== input.supplierId) {
        errors.push(`发票 ${row.invoice_number} 未关联所选供应商，不能核销`)
      }
      if (row.status !== 'confirmed' || row.deleted_at) {
        errors.push(`发票 ${row.invoice_number} 未确认或已删除，不能核销`)
      }
      const others = await client.query(
        `SELECT COALESCE(SUM(al.amount_cents),0)::text AS cents
         FROM erp.payment_allocations al JOIN erp.payments p ON p.id = al.payment_id
         WHERE al.incoming_invoice_id = $1 AND p.deleted_at IS NULL
           AND ($2::uuid IS NULL OR p.id <> $2)`,
        [a.targetId, excludePaymentId],
      )
      targets.set(key, {
        kind: 'incoming_invoice', id: a.targetId, label: `发票 ${row.invoice_number}`,
        currency: 'CNY', totalCents: Number(row.cents),
        allocatedByOthersCents: Number(others.rows[0].cents),
      })
    }
  }
  if (errors.length > 0) throw new ArApValidationError(errors)
  return targets
}

type PrevRateSnapshot = {
  rateToCny: number | null
  exchangeRateDate: string | null
  exchangeRateSource: string | null
  currency: string
  paidOn: string
}

/**
 * 汇率快照解析（第 5 批）：按收付日期取汇率，不再冻结最新汇率。
 * 编辑时汇率/币种/日期未变则保留旧快照日期与来源，不改写历史口径。
 */
async function resolveRate(
  input: PaymentInput,
  prev?: PrevRateSnapshot | null,
): Promise<{
  rateToCny: number | null
  amountCnyCents: number | null
  exchangeRateDate: string | null
  exchangeRateSource: string | null
}> {
  const unchanged =
    prev != null &&
    prev.currency === input.currency &&
    prev.paidOn === input.paidOn &&
    prev.rateToCny !== null &&
    input.rateToCny != null &&
    Math.abs(prev.rateToCny - input.rateToCny) < 1e-9
  if (unchanged) {
    return {
      rateToCny: prev.rateToCny,
      amountCnyCents: Math.round(input.amountCents * (prev.rateToCny as number)),
      exchangeRateDate: prev.exchangeRateDate,
      exchangeRateSource: prev.exchangeRateSource,
    }
  }
  const snapshot =
    input.currency !== 'CNY' && input.rateToCny
      ? manualExchangeRateSnapshot(input.rateToCny, input.paidOn)
      : await getExchangeRateAsOf(input.currency, input.paidOn)
  return {
    rateToCny: snapshot?.rateToCny ?? null,
    amountCnyCents: snapshot ? Math.round(input.amountCents * snapshot.rateToCny) : null,
    exchangeRateDate: snapshot?.exchangeRateDate ?? null,
    exchangeRateSource: snapshot?.exchangeRateSource ?? null,
  }
}

function validatePartyAndDate(input: PaymentInput): void {
  const errors: string[] = []
  if (input.direction === 'in' && (!input.customerId || input.supplierId)) {
    errors.push('收款必须选择客户且不能挂供应商')
  }
  if (input.direction === 'out' && (!input.supplierId || input.customerId)) {
    errors.push('付款必须选择供应商且不能挂客户')
  }
  if (!isValidDateOnly(input.paidOn)) errors.push('收付日期不合法')
  else if (input.paidOn > todayShanghai()) errors.push('收付日期不能是未来日期')
  if (errors.length > 0) throw new ArApValidationError(errors)
}

export async function savePayment(
  input: PaymentInput,
  userId: string,
  existingId?: string,
): Promise<{ id: string }> {
  validatePartyAndDate(input)
  return withTransaction(async (client) => {
    let beforePayment: Record<string, unknown> | null = null
    let prevRate: PrevRateSnapshot | null = null
    if (existingId) {
      const cur = await client.query(
        `SELECT id, direction, customer_id, supplier_id, amount_cents::text AS amount_cents,
                currency, rate_to_cny::text AS rate_to_cny,
                exchange_rate_date::text AS exchange_rate_date, exchange_rate_source,
                amount_cny_cents::text AS amount_cny_cents, paid_on::text AS paid_on,
                method, reference_no, note, deleted_at
         FROM erp.payments WHERE id = $1 FOR UPDATE`,
        [existingId],
      )
      if (!cur.rows[0]) throw new ArApValidationError(['收付款记录不存在'])
      if (cur.rows[0].deleted_at) {
        throw new ArApValidationError(['已删除的收付款不能编辑，请先恢复'])
      }
      const beforeAllocs = await client.query<{
        order_id: string | null; sub_contract_id: string | null
        incoming_invoice_id: string | null; amount_cents: string
      }>(
        `SELECT order_id, sub_contract_id, incoming_invoice_id, amount_cents::text
         FROM erp.payment_allocations WHERE payment_id = $1`,
        [existingId],
      )
      const row = cur.rows[0]
      prevRate = {
        rateToCny: row.rate_to_cny === null ? null : Number(row.rate_to_cny),
        exchangeRateDate: row.exchange_rate_date ?? null,
        exchangeRateSource: row.exchange_rate_source ?? null,
        currency: row.currency,
        paidOn: row.paid_on,
      }
      beforePayment = paymentAuditFields({
        direction: row.direction,
        customerId: row.customer_id,
        supplierId: row.supplier_id,
        amountCents: Number(row.amount_cents),
        currency: row.currency,
        rateToCny: row.rate_to_cny,
        exchangeRateDate: row.exchange_rate_date ?? null,
        exchangeRateSource: row.exchange_rate_source ?? null,
        amountCnyCents: row.amount_cny_cents,
        paidOn: row.paid_on,
        method: row.method,
        referenceNo: row.reference_no,
        note: row.note,
        allocations: beforeAllocs.rows.map((a) => ({
          targetKind: a.order_id ? 'order' : a.sub_contract_id ? 'sub_contract' : 'incoming_invoice',
          targetId: (a.order_id ?? a.sub_contract_id ?? a.incoming_invoice_id) as string,
          amountCents: Number(a.amount_cents),
        })),
      })
    }
    const { rateToCny, amountCnyCents, exchangeRateDate, exchangeRateSource } =
      await resolveRate(input, prevRate)
    const targets = await loadTargets(client, input, existingId ?? null)
    const errors = validateAllocations({
      paymentAmountCents: input.amountCents,
      paymentCurrency: input.currency,
      allocations: input.allocations as AllocationInput[],
      targets,
    })
    if (errors.length > 0) throw new ArApValidationError(errors)

    let id = existingId
    if (existingId) {
      await client.query(
        `UPDATE erp.payments SET direction=$2, customer_id=$3, supplier_id=$4,
           amount_cents=$5, currency=$6, rate_to_cny=$7, amount_cny_cents=$8,
           paid_on=$9, method=$10, reference_no=$11, note=$12, updated_by=$13,
           exchange_rate_date=$14, exchange_rate_source=$15
         WHERE id=$1`,
        [
          existingId, input.direction, input.customerId ?? null, input.supplierId ?? null,
          input.amountCents, input.currency, rateToCny, amountCnyCents,
          input.paidOn, input.method, input.referenceNo ?? null, input.note ?? null, userId,
          exchangeRateDate, exchangeRateSource,
        ],
      )
      await client.query(`DELETE FROM erp.payment_allocations WHERE payment_id = $1`, [existingId])
    } else {
      const r = await client.query(
        `INSERT INTO erp.payments
           (direction, customer_id, supplier_id, amount_cents, currency,
            rate_to_cny, amount_cny_cents, paid_on, method, reference_no, note,
            created_by, updated_by, exchange_rate_date, exchange_rate_source)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,$13,$14) RETURNING id`,
        [
          input.direction, input.customerId ?? null, input.supplierId ?? null,
          input.amountCents, input.currency, rateToCny, amountCnyCents,
          input.paidOn, input.method, input.referenceNo ?? null, input.note ?? null, userId,
          exchangeRateDate, exchangeRateSource,
        ],
      )
      id = r.rows[0].id as string
    }
    for (const a of input.allocations) {
      await client.query(
        `INSERT INTO erp.payment_allocations
           (payment_id, order_id, sub_contract_id, incoming_invoice_id, amount_cents)
         VALUES ($1,$2,$3,$4,$5)`,
        [
          id,
          a.targetKind === 'order' ? a.targetId : null,
          a.targetKind === 'sub_contract' ? a.targetId : null,
          a.targetKind === 'incoming_invoice' ? a.targetId : null,
          a.amountCents,
        ],
      )
    }
    const allocSum = input.allocations.reduce((s, a) => s + a.amountCents, 0)
    await client.query(
      `INSERT INTO erp.payment_audit (payment_id, action, actor_id, summary)
       VALUES ($1,$2,$3,$4)`,
      [
        id,
        existingId ? 'update' : 'create',
        userId,
        `${input.direction === 'in' ? '收款' : '付款'} ${input.currency} ${(input.amountCents / 100).toFixed(2)}` +
          `（${input.paidOn} ${input.method}），核销 ${input.allocations.length} 笔` +
          `合计 ${(allocSum / 100).toFixed(2)}，未核销 ${((input.amountCents - allocSum) / 100).toFixed(2)}`,
      ],
    )
    await recordEntityAudit(client, {
      entityType: 'payment',
      entityId: id as string,
      entityLabel: `${input.direction === 'in' ? '收款' : '付款'} ${input.currency} ${(input.amountCents / 100).toFixed(2)}`,
      action: existingId ? 'update' : 'create',
      actorId: userId,
      orderId: singleOrderAllocationId(input.allocations),
      customerId: input.customerId ?? null,
      before: beforePayment,
      after: paymentAuditFields({ ...input, rateToCny, amountCnyCents, exchangeRateDate, exchangeRateSource }),
    })
    return { id: id as string }
  })
}

export async function softDeletePayment(id: string, userId: string, restore = false): Promise<void> {
  await withTransaction(async (client) => {
    const cur = await client.query(
      `SELECT direction, currency, amount_cents::text AS cents, deleted_at,
              customer_id, supplier_id, paid_on::text AS paid_on, method
       FROM erp.payments WHERE id = $1 FOR UPDATE`,
      [id],
    )
    if (!cur.rows[0]) throw new ArApValidationError(['收付款记录不存在'])
    if (!restore && cur.rows[0].deleted_at) throw new ArApValidationError(['该记录已删除'])
    if (restore && !cur.rows[0].deleted_at) throw new ArApValidationError(['该记录未删除'])
    if (restore) {
      // 恢复即重新生效核销：复用保存时的行锁与上限校验，
      // 防删除期间其他款已核销满额后恢复造成超核销
      const allocRows = await client.query<{
        order_id: string | null
        sub_contract_id: string | null
        incoming_invoice_id: string | null
        amount_cents: string
      }>(
        `SELECT order_id, sub_contract_id, incoming_invoice_id, amount_cents::text
         FROM erp.payment_allocations WHERE payment_id = $1`,
        [id],
      )
      const allocations: AllocationInput[] = allocRows.rows.map((a) => ({
        targetKind: a.order_id
          ? ('order' as const)
          : a.sub_contract_id
            ? ('sub_contract' as const)
            : ('incoming_invoice' as const),
        targetId: (a.order_id ?? a.sub_contract_id ?? a.incoming_invoice_id) as string,
        amountCents: Number(a.amount_cents),
      }))
      if (allocations.length > 0) {
        const row = cur.rows[0]
        const input: PaymentInput = {
          direction: row.direction,
          customerId: row.customer_id ?? null,
          supplierId: row.supplier_id ?? null,
          amountCents: Number(row.cents),
          currency: row.currency,
          paidOn: row.paid_on,
          method: row.method,
          allocations,
        }
        const targets = await loadTargets(client, input, id)
        const errors = validateAllocations({
          paymentAmountCents: input.amountCents,
          paymentCurrency: input.currency,
          allocations,
          targets,
        })
        if (errors.length > 0) {
          throw new ArApValidationError([
            `恢复将超过核销上限，已拒绝恢复：${errors.join('；')}`,
          ])
        }
      }
    }
    await client.query(
      restore
        ? `UPDATE erp.payments SET deleted_at = NULL, deleted_by = NULL, updated_by = $2 WHERE id = $1`
        : `UPDATE erp.payments SET deleted_at = now(), deleted_by = $2, updated_by = $2 WHERE id = $1`,
      [id, userId],
    )
    await client.query(
      `INSERT INTO erp.payment_audit (payment_id, action, actor_id, summary) VALUES ($1,$2,$3,$4)`,
      [
        id,
        restore ? 'restore' : 'delete',
        userId,
        `${restore ? '恢复' : '软删除'}${cur.rows[0].direction === 'in' ? '收款' : '付款'} ` +
          `${cur.rows[0].currency} ${(Number(cur.rows[0].cents) / 100).toFixed(2)}（核销随之${restore ? '恢复' : '失效'}）`,
      ],
    )
    const allocOrder = await client.query<{ order_id: string | null }>(
      `SELECT order_id FROM erp.payment_allocations
       WHERE payment_id = $1 AND order_id IS NOT NULL`,
      [id],
    )
    await recordEntityAudit(client, {
      entityType: 'payment',
      entityId: id,
      entityLabel: `${cur.rows[0].direction === 'in' ? '收款' : '付款'} ${cur.rows[0].currency} ${(Number(cur.rows[0].cents) / 100).toFixed(2)}`,
      action: restore ? 'restore' : 'delete',
      actorId: userId,
      orderId: allocOrder.rows.length === 1 ? allocOrder.rows[0].order_id : null,
      customerId: cur.rows[0].customer_id ?? null,
      before: { deleted: Boolean(cur.rows[0].deleted_at) },
      after: { deleted: !restore },
    })
  })
}

export const termsSchema = z.object({
  partyType: z.enum(['customer', 'supplier']),
  partyId: z.string().uuid(),
  termsDays: z.number().int().min(0).max(365),
})

export async function updatePaymentTerms(
  input: z.infer<typeof termsSchema>,
  actorId?: string | null,
): Promise<void> {
  const table = input.partyType === 'customer' ? 'erp.customers' : 'erp.suppliers'
  await withTransaction(async (client) => {
    const cur = await client.query<{ name: string; payment_terms_days: number | null }>(
      `SELECT name, payment_terms_days FROM ${table} WHERE id = $1 FOR UPDATE`,
      [input.partyId],
    )
    if (!cur.rows[0]) throw new ArApValidationError(['往来单位不存在'])
    await client.query(`UPDATE ${table} SET payment_terms_days = $2 WHERE id = $1`, [
      input.partyId,
      input.termsDays,
    ])
    await recordEntityAudit(client, {
      entityType: input.partyType,
      entityId: input.partyId,
      entityLabel: cur.rows[0].name,
      action: 'update',
      actorId: actorId ?? null,
      customerId: input.partyType === 'customer' ? input.partyId : null,
      before: { paymentTermsDays: cur.rows[0].payment_terms_days },
      after: { paymentTermsDays: input.termsDays },
    })
  })
}

// ─── 对账单 ──────────────────────────────────────────────────────────────────

export async function loadStatement(input: {
  partyType: 'customer' | 'supplier'
  partyId: string
  currency: string
  from: string
  to: string
}): Promise<Statement> {
  const currency = input.currency.toUpperCase()
  const data = await loadArAp('order')
  const differences: string[] = []

  if (input.partyType === 'customer') {
    const party = data.customers.find((c) => c.id === input.partyId)
    if (!party) throw new ArApValidationError(['客户不存在'])
    const orders = await query<{
      code: string; title: string; total_amount: string | null; created_at: string
    }>(
      `SELECT code, title, total_amount::text, created_at::date::text AS created_at
       FROM erp.orders
       WHERE customer_id = $1 AND currency = $2 AND status NOT IN ('cancelled', 'merged', 'draft')
         AND total_amount IS NOT NULL ORDER BY created_at`,
      [input.partyId, currency],
    )
    const pays = data.payments.filter(
      (p) => p.direction === 'in' && p.customerId === input.partyId &&
        p.currency === currency && !p.deletedAt,
    )
    for (const p of pays) {
      if (p.unallocatedCents > 0 && p.paidOn >= input.from && p.paidOn <= input.to) {
        differences.push(
          `收款 ${p.paidOn} ${currency} ${(p.amountCents / 100).toFixed(2)} 有 ${(p.unallocatedCents / 100).toFixed(2)} 未核销到订单`,
        )
      }
    }
    for (const it of data.receivableItems.filter(
      (i) => i.partyId === input.partyId && i.currency === currency && i.balanceCents < 0,
    )) {
      differences.push(`订单 ${it.code} 已核销超过订单金额 ${(-it.balanceCents / 100).toFixed(2)} ${currency}`)
    }
    return buildStatement({
      partyName: party.name,
      direction: 'receivable',
      currency,
      from: input.from,
      to: input.to,
      documents: orders.rows.map((o) => ({
        date: o.created_at,
        label: `订单 ${o.code} ${o.title}`,
        amountCents: toCents(o.total_amount) ?? 0,
        note: '订单总金额全额口径',
      })),
      payments: pays.map((p) => ({
        date: p.paidOn,
        label: `收款 ${p.method}${p.referenceNo ? ` ${p.referenceNo}` : ''}`,
        amountCents: p.amountCents,
        note: p.allocations.map((a) => `核销 ${a.label} ${(a.amountCents / 100).toFixed(2)}`).join('；'),
      })),
      differences,
    })
  }

  const party = data.suppliers.find((s) => s.id === input.partyId)
  if (!party) throw new ArApValidationError(['供应商不存在'])
  const items = data.payableItems.filter(
    (i) => i.partyId === input.partyId && i.currency === currency,
  )
  // 单据日期：子合同创建日 / 发票开票日（baseDate 为交付日口径，对账单需发生日，另查）
  const docDates = new Map<string, string>()
  const subDates = await query<{ id: string; d: string }>(
    `SELECT id, created_at::date::text AS d FROM erp.sub_contracts WHERE supplier_id = $1`,
    [input.partyId],
  )
  for (const r of subDates.rows) docDates.set(r.id, r.d)
  const invDates = await query<{ id: string; d: string }>(
    `SELECT id, invoice_date::text AS d FROM erp.incoming_invoices WHERE supplier_id = $1`,
    [input.partyId],
  )
  for (const r of invDates.rows) docDates.set(r.id, r.d)

  const pays = data.payments.filter(
    (p) => p.direction === 'out' && p.supplierId === input.partyId &&
      p.currency === currency && !p.deletedAt,
  )
  for (const p of pays) {
    if (p.unallocatedCents > 0 && p.paidOn >= input.from && p.paidOn <= input.to) {
      differences.push(
        `付款 ${p.paidOn} ${currency} ${(p.amountCents / 100).toFixed(2)} 有 ${(p.unallocatedCents / 100).toFixed(2)} 未核销到单据`,
      )
    }
  }
  const ref = data.supplierInvoiceRefs.find((r) => r.supplierId === input.partyId)
  if (ref) differences.push(...ref.warnings)
  // 同一订单子合同与发票都被核销：疑似同一笔债务重复核销提示
  const doubleAlloc = await query<{ order_code: string }>(
    `SELECT DISTINCT o.code AS order_code
     FROM erp.payment_allocations a1
     JOIN erp.sub_contracts sc ON sc.id = a1.sub_contract_id AND sc.supplier_id = $1
     JOIN erp.orders o ON o.id = sc.order_id
     JOIN erp.incoming_invoices i ON i.order_id = sc.order_id AND i.supplier_id = $1
     JOIN erp.payment_allocations a2 ON a2.incoming_invoice_id = i.id
     JOIN erp.payments p1 ON p1.id = a1.payment_id AND p1.deleted_at IS NULL
     JOIN erp.payments p2 ON p2.id = a2.payment_id AND p2.deleted_at IS NULL`,
    [input.partyId],
  )
  for (const r of doubleAlloc.rows) {
    differences.push(
      `订单 ${r.order_code} 的子合同与进项发票都被核销过，请确认不是同一笔债务重复核销`,
    )
  }

  return buildStatement({
    partyName: party.name,
    direction: 'payable',
    currency,
    from: input.from,
    to: input.to,
    documents: items.map((it) => ({
      date: docDates.get(it.id) ?? it.baseDate ?? input.from,
      label: `${it.kind === 'sub_contract' ? '子合同' : '进项发票'} ${it.code} ${it.title}`,
      amountCents: it.totalCents,
      note: it.basis,
    })),
    payments: pays.map((p) => ({
      date: p.paidOn,
      label: `付款 ${p.method}${p.referenceNo ? ` ${p.referenceNo}` : ''}`,
      amountCents: p.amountCents,
      note: p.allocations.map((a) => `核销 ${a.label} ${(a.amountCents / 100).toFixed(2)}`).join('；'),
    })),
    differences,
  })
}

// ─── 首页提醒 ────────────────────────────────────────────────────────────────

export type ArApAlerts = {
  overdueReceivableCount: number
  overdueReceivableByCurrency: Record<string, number>
  dueSoonPayableCount: number
  dueSoonPayableByCurrency: Record<string, number>
  overduePayableCount: number
}

/** 逾期应收 + 7 天内到期（含逾期）应付提醒；表未迁移时由调用方捕获降级 */
export async function loadArApAlerts(): Promise<ArApAlerts> {
  const data = await loadArAp('order')
  const overdueAr = data.receivableItems.filter(
    (i) => i.balanceCents > 0 && i.overdueDays !== null && i.overdueDays > 0,
  )
  const dueSoonAp = data.payableItems.filter(
    (i) => i.balanceCents > 0 && i.overdueDays !== null && i.overdueDays >= -7,
  )
  const byCurrency = (items: OpenItem[]) => {
    const m: Record<string, number> = {}
    for (const i of items) m[i.currency] = (m[i.currency] ?? 0) + i.balanceCents
    return m
  }
  return {
    overdueReceivableCount: overdueAr.length,
    overdueReceivableByCurrency: byCurrency(overdueAr),
    dueSoonPayableCount: dueSoonAp.length,
    dueSoonPayableByCurrency: byCurrency(dueSoonAp),
    overduePayableCount: dueSoonAp.filter((i) => (i.overdueDays ?? 0) > 0).length,
  }
}
