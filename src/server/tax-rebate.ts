import 'server-only'

import { z } from 'zod'

import { containsLikePattern } from '@/lib/like-pattern'
import { currencyCodeSchema } from '@/lib/db-audit-batch1'
import { query, withTransaction } from '@/lib/db'
import {
  estimateRebateCents,
  exportCnyCents,
  matchHsRate,
  rebateUrgency,
  summarizeByMonth,
  validateRebateRecord,
  REBATE_STATUS_LABELS,
  type RebateMonthSummary,
  type RebateStatus,
  type RebateUrgency,
} from '@/lib/tax-rebate'
import { todayShanghai } from '@/server/ar-ap'
import { getExchangeRateAsOf, listExchangeRates } from '@/server/quote-profit'
import { recordEntityAudit } from './entity-audit'

/**
 * 出口退税跟踪服务端编排。全部入口仅管理员（路由/页面层校验，
 * 本模块函数不做权限判断，调用方必须先 getAdminUser）。
 *
 * 口径：应退为估算 = min(关联专票可抵扣税额, 出口折人民币 × 退税率)，
 * 以税务机关核定为准；到账独立列示，不计入订单利润/应收。
 * 保存时服务端重算折人民币/可抵扣/估算，不信任客户端计算值；
 * 专票按分配税额关联，同一税额不得在多条记录间重复抵扣。
 */

export class TaxRebateValidationError extends Error {
  errors: string[]
  constructor(errors: string[]) {
    super(errors.join('；'))
    this.errors = errors
  }
}

const dateOrNull = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .nullable()
  .optional()
  .transform((v) => v ?? null)
const textOrNull = z
  .string()
  .max(500)
  .nullable()
  .optional()
  .transform((v) => (v?.trim() ? v.trim() : null))

export const createRebateSchema = z.object({
  declarationId: z.string().uuid(),
})

export const updateRebateSchema = z.object({
  customsNo: textOrNull,
  exportDate: dateOrNull,
  contractNo: textOrNull,
  hsCode: textOrNull,
  exportAmountCents: z.number().int().min(0).nullable().optional().transform((v) => v ?? null),
  currency: currencyCodeSchema,
  rateToCny: z.number().positive().max(1000).nullable().optional().transform((v) => v ?? null),
  rebateRate: z.number().min(0).max(1).nullable().optional().transform((v) => v ?? null),
  status: z.enum(['pending', 'declared', 'reviewed', 'received', 'exception']),
  declaredOn: dateOrNull,
  reviewedOn: dateOrNull,
  receivedOn: dateOrNull,
  receivedAmountCents: z.number().int().nullable().optional().transform((v) => v ?? null),
  agentFeeCents: z.number().int().min(0).default(0),
  note: textOrNull,
  invoiceLinks: z
    .array(
      z.object({
        invoiceId: z.string().uuid(),
        allocatedTaxCents: z.number().int(),
      }),
    )
    .max(100)
    .default([]),
})
export type UpdateRebateInput = z.infer<typeof updateRebateSchema>

export const rebateSettingsSchema = z
  .object({
    defaultRebateRate: z.number().min(0).max(1),
    warnDays: z.number().int().min(1).max(365),
    overdueDays: z.number().int().min(2).max(730),
  })
  .refine((v) => v.warnDays < v.overdueDays, { message: '标黄天数须小于标红天数' })

export const rebateRateSchema = z.object({
  hsCode: z.string().regex(/^\d{4,13}$/, 'HS 编码须为 4–13 位数字'),
  productName: textOrNull,
  rebateRate: z.number().min(0).max(1),
  note: textOrNull,
})

// ─── 类型 ────────────────────────────────────────────────────────────────────

export type RebateSettings = {
  defaultRebateRate: number
  warnDays: number
  overdueDays: number
}

export type RebateRateRow = {
  id: string
  hsCode: string
  productName: string | null
  rebateRate: number
  note: string | null
}

export type RebateInvoiceLink = {
  invoiceId: string
  invoiceNumber: string
  sellerName: string
  invoiceDate: string
  taxCents: number
  allocatedTaxCents: number
}

export type RebateRecord = {
  id: string
  declarationId: string
  shipmentId: string
  shipmentCode: string
  orderId: string
  orderCode: string
  orderTitle: string
  customerName: string
  customsNo: string | null
  exportDate: string | null
  contractNo: string | null
  hsCode: string | null
  exportAmountCents: number | null
  currency: string
  rateToCny: number | null
  exportCnyCents: number | null
  rebateRate: number | null
  rebateRateSource: string | null
  deductibleTaxCents: number
  estimatedRebateCents: number | null
  status: RebateStatus
  declaredOn: string | null
  reviewedOn: string | null
  receivedOn: string | null
  receivedAmountCents: number | null
  agentFeeCents: number
  note: string | null
  paymentId: string | null
  deletedAt: string | null
  links: RebateInvoiceLink[]
  urgency: RebateUrgency
  daysSinceExport: number | null
  warnings: string[]
}

export type RebateCandidate = {
  declarationId: string
  shipmentCode: string
  orderCode: string
  orderTitle: string
  customerName: string
  contractNo: string | null
  documentDate: string | null
  shipDate: string | null
  currency: string
  totalAmountCents: number | null
  hsCodes: string[]
}

export type RebateInvoiceOption = {
  id: string
  invoiceNumber: string
  sellerName: string
  invoiceDate: string
  taxCents: number
  /** 尚未分配到其他退税记录的税额（带符号，红字为负） */
  remainingTaxCents: number
  orderId: string | null
  shipmentId: string | null
}

export type TaxRebateData = {
  today: string
  settings: RebateSettings
  rates: RebateRateRow[]
  records: RebateRecord[]
  deletedRecords: Array<{ id: string; orderCode: string; customsNo: string | null; status: RebateStatus }>
  candidates: RebateCandidate[]
  invoices: RebateInvoiceOption[]
  months: RebateMonthSummary[]
  exchangeRates: Array<{ currency: string; rateToCny: number; rateDate: string }>
}

export type RebateFilters = {
  status?: RebateStatus | null
  month?: string | null // YYYY-MM
  keyword?: string | null
}

async function loadSettings(): Promise<RebateSettings> {
  const r = await query<{
    default_rebate_rate: string
    warn_days: number
    overdue_days: number
  }>(`SELECT default_rebate_rate::text, warn_days, overdue_days
      FROM erp.tax_rebate_settings WHERE id = 1`)
  const row = r.rows[0]
  if (!row) return { defaultRebateRate: 0.13, warnDays: 30, overdueDays: 90 }
  return {
    defaultRebateRate: Number(row.default_rebate_rate),
    warnDays: row.warn_days,
    overdueDays: row.overdue_days,
  }
}

async function loadRates(): Promise<RebateRateRow[]> {
  const r = await query<{
    id: string; hs_code: string; product_name: string | null
    rebate_rate: string; note: string | null
  }>(`SELECT id, hs_code, product_name, rebate_rate::text, note
      FROM erp.tax_rebate_rates ORDER BY hs_code`)
  return r.rows.map((row) => ({
    id: row.id,
    hsCode: row.hs_code,
    productName: row.product_name,
    rebateRate: Number(row.rebate_rate),
    note: row.note,
  }))
}

type RecordRow = {
  id: string; customs_declaration_id: string; shipment_id: string; shipment_code: string
  order_id: string; order_code: string; order_title: string; customer_name: string
  customs_no: string | null; export_date: string | null; contract_no: string | null
  hs_code: string | null; export_amount_cents: string | null; currency: string
  rate_to_cny: string | null; export_cny_cents: string | null
  rebate_rate: string | null; rebate_rate_source: string | null
  deductible_tax_cents: string; estimated_rebate_cents: string | null
  status: RebateStatus; declared_on: string | null; reviewed_on: string | null
  received_on: string | null; received_amount_cents: string | null
  agent_fee_cents: string; note: string | null; payment_id: string | null
  deleted_at: string | null
}

const RECORD_SELECT = `
  SELECT r.id, r.customs_declaration_id, r.shipment_id, s.code AS shipment_code,
         r.order_id, o.code AS order_code, o.title AS order_title,
         c.name AS customer_name, r.customs_no, r.export_date::text AS export_date,
         r.contract_no, r.hs_code, r.export_amount_cents::text, r.currency,
         r.rate_to_cny::text, r.export_cny_cents::text, r.rebate_rate::text,
         r.rebate_rate_source, r.deductible_tax_cents::text,
         r.estimated_rebate_cents::text, r.status, r.declared_on::text AS declared_on,
         r.reviewed_on::text AS reviewed_on, r.received_on::text AS received_on,
         r.received_amount_cents::text, r.agent_fee_cents::text, r.note,
         r.payment_id, r.deleted_at::text AS deleted_at
  FROM erp.tax_rebate_records r
  JOIN erp.shipments s ON s.id = r.shipment_id
  JOIN erp.orders o ON o.id = r.order_id
  JOIN erp.customers c ON c.id = o.customer_id`

function recordWarnings(r: Omit<RebateRecord, 'warnings' | 'urgency' | 'daysSinceExport'>): string[] {
  const w: string[] = []
  if (!r.customsNo) w.push('报关单号未填（可后填）')
  if (!r.exportDate) w.push('出口日期未填，无法计算待申报逾期')
  if (r.exportAmountCents === null) w.push('出口金额未填，无法估算应退')
  else if (r.currency !== 'CNY' && r.rateToCny === null) {
    w.push(`缺 ${r.currency} 汇率快照，无法折人民币估算（请先维护汇率或手填快照）`)
  }
  if (r.rebateRate === null) w.push('退税率未填，无法估算应退')
  if (r.links.length === 0) w.push('尚未关联进项专票，可抵扣税额为 0，暂无应退估算')
  if (
    r.status === 'received' &&
    r.estimatedRebateCents !== null &&
    r.receivedAmountCents !== null &&
    r.receivedAmountCents !== r.estimatedRebateCents
  ) {
    w.push(
      `实际到账与估算差 ¥${((r.receivedAmountCents - r.estimatedRebateCents) / 100).toFixed(2)}（以税务机关核定为准）`,
    )
  }
  return w
}

export async function loadTaxRebates(filters: RebateFilters = {}): Promise<TaxRebateData> {
  const today = todayShanghai()
  const conditions: string[] = ['r.deleted_at IS NULL']
  const params: unknown[] = []
  if (filters.status) {
    params.push(filters.status)
    conditions.push(`r.status = $${params.length}`)
  }
  if (filters.month && /^\d{4}-\d{2}$/.test(filters.month)) {
    params.push(filters.month)
    conditions.push(`to_char(r.export_date, 'YYYY-MM') = $${params.length}`)
  }
  if (filters.keyword?.trim()) {
    params.push(containsLikePattern(filters.keyword.trim()))
    const p = `$${params.length}`
    conditions.push(
      `(r.customs_no ILIKE ${p} ESCAPE '\\' OR r.contract_no ILIKE ${p} ESCAPE '\\'
        OR o.code ILIKE ${p} ESCAPE '\\' OR o.title ILIKE ${p} ESCAPE '\\'
        OR c.name ILIKE ${p} ESCAPE '\\' OR s.code ILIKE ${p} ESCAPE '\\')`,
    )
  }

  const [settings, rates, exchangeRates, recordsRes, deletedRes, candidatesRes, invoicesRes] =
    await Promise.all([
      loadSettings(),
      loadRates(),
      listExchangeRates(),
      query<RecordRow>(
        `${RECORD_SELECT} WHERE ${conditions.join(' AND ')}
         ORDER BY r.export_date DESC NULLS LAST, r.created_at DESC LIMIT 1000`,
        params,
      ),
      query<{ id: string; order_code: string; customs_no: string | null; status: RebateStatus }>(
        `SELECT r.id, o.code AS order_code, r.customs_no, r.status
         FROM erp.tax_rebate_records r JOIN erp.orders o ON o.id = r.order_id
         WHERE r.deleted_at IS NOT NULL ORDER BY r.deleted_at DESC LIMIT 50`,
      ),
      query<{
        declaration_id: string; shipment_code: string; order_code: string
        order_title: string; customer_name: string; contract_no: string | null
        document_date: string | null; ship_date: string | null; currency: string
        total_amount_cents: string | null; hs_codes: string[] | null
      }>(
        `SELECT d.id AS declaration_id, s.code AS shipment_code, o.code AS order_code,
                o.title AS order_title, c.name AS customer_name, d.contract_no,
                d.document_date::text AS document_date, s.ship_date::text AS ship_date,
                d.currency, d.total_amount_cents::text,
                (SELECT array_agg(DISTINCT l.hs_code) FROM erp.customs_declaration_lines l
                  WHERE l.declaration_id = d.id AND l.hs_code IS NOT NULL AND btrim(l.hs_code) <> '')
                  AS hs_codes
         FROM erp.customs_declarations d
         JOIN erp.shipments s ON s.id = d.shipment_id
         JOIN erp.orders o ON o.id = d.order_id
         JOIN erp.customers c ON c.id = o.customer_id
         WHERE NOT EXISTS (
           SELECT 1 FROM erp.tax_rebate_records r
           WHERE r.customs_declaration_id = d.id AND r.deleted_at IS NULL)
         ORDER BY d.document_date DESC NULLS LAST, d.created_at DESC LIMIT 200`,
      ),
      query<{
        id: string; invoice_number: string; seller_name: string; invoice_date: string
        tax_cents: string; allocated_cents: string
        order_id: string | null; shipment_id: string | null
      }>(
        `SELECT i.id, i.invoice_number, i.seller_name, i.invoice_date::text AS invoice_date,
                i.tax_cents::text,
                COALESCE((SELECT SUM(l.allocated_tax_cents)
                          FROM erp.tax_rebate_invoice_links l
                          JOIN erp.tax_rebate_records r ON r.id = l.record_id
                          WHERE l.incoming_invoice_id = i.id AND r.deleted_at IS NULL), 0)::text
                  AS allocated_cents,
                i.order_id, i.shipment_id
         FROM erp.incoming_invoices i
         WHERE i.invoice_kind = 'special' AND i.status = 'confirmed' AND i.deleted_at IS NULL
         ORDER BY i.invoice_date DESC LIMIT 500`,
      ),
    ])

  const recordIds = recordsRes.rows.map((r) => r.id)
  const linksByRecord = new Map<string, RebateInvoiceLink[]>()
  if (recordIds.length > 0) {
    const linksRes = await query<{
      record_id: string; invoice_id: string; invoice_number: string
      seller_name: string; invoice_date: string; tax_cents: string
      allocated_tax_cents: string
    }>(
      `SELECT l.record_id, i.id AS invoice_id, i.invoice_number, i.seller_name,
              i.invoice_date::text AS invoice_date, i.tax_cents::text,
              l.allocated_tax_cents::text
       FROM erp.tax_rebate_invoice_links l
       JOIN erp.incoming_invoices i ON i.id = l.incoming_invoice_id
       WHERE l.record_id = ANY($1::uuid[]) ORDER BY i.invoice_date`,
      [recordIds],
    )
    for (const l of linksRes.rows) {
      const arr = linksByRecord.get(l.record_id) ?? []
      arr.push({
        invoiceId: l.invoice_id,
        invoiceNumber: l.invoice_number,
        sellerName: l.seller_name,
        invoiceDate: l.invoice_date,
        taxCents: Number(l.tax_cents),
        allocatedTaxCents: Number(l.allocated_tax_cents),
      })
      linksByRecord.set(l.record_id, arr)
    }
  }

  const records: RebateRecord[] = recordsRes.rows.map((row) => {
    const base: Omit<RebateRecord, 'warnings' | 'urgency' | 'daysSinceExport'> = {
      id: row.id,
      declarationId: row.customs_declaration_id,
      shipmentId: row.shipment_id,
      shipmentCode: row.shipment_code,
      orderId: row.order_id,
      orderCode: row.order_code,
      orderTitle: row.order_title,
      customerName: row.customer_name,
      customsNo: row.customs_no,
      exportDate: row.export_date,
      contractNo: row.contract_no,
      hsCode: row.hs_code,
      exportAmountCents: row.export_amount_cents === null ? null : Number(row.export_amount_cents),
      currency: row.currency,
      rateToCny: row.rate_to_cny === null ? null : Number(row.rate_to_cny),
      exportCnyCents: row.export_cny_cents === null ? null : Number(row.export_cny_cents),
      rebateRate: row.rebate_rate === null ? null : Number(row.rebate_rate),
      rebateRateSource: row.rebate_rate_source,
      deductibleTaxCents: Number(row.deductible_tax_cents),
      estimatedRebateCents:
        row.estimated_rebate_cents === null ? null : Number(row.estimated_rebate_cents),
      status: row.status,
      declaredOn: row.declared_on,
      reviewedOn: row.reviewed_on,
      receivedOn: row.received_on,
      receivedAmountCents:
        row.received_amount_cents === null ? null : Number(row.received_amount_cents),
      agentFeeCents: Number(row.agent_fee_cents),
      note: row.note,
      paymentId: row.payment_id,
      deletedAt: row.deleted_at,
      links: linksByRecord.get(row.id) ?? [],
    }
    const urg = rebateUrgency({
      status: base.status,
      exportDate: base.exportDate,
      today,
      warnDays: settings.warnDays,
      overdueDays: settings.overdueDays,
    })
    return { ...base, urgency: urg.level, daysSinceExport: urg.days, warnings: recordWarnings(base) }
  })

  return {
    today,
    settings,
    rates,
    records,
    deletedRecords: deletedRes.rows.map((r) => ({
      id: r.id, orderCode: r.order_code, customsNo: r.customs_no, status: r.status,
    })),
    candidates: candidatesRes.rows.map((r) => ({
      declarationId: r.declaration_id,
      shipmentCode: r.shipment_code,
      orderCode: r.order_code,
      orderTitle: r.order_title,
      customerName: r.customer_name,
      contractNo: r.contract_no,
      documentDate: r.document_date,
      shipDate: r.ship_date,
      currency: r.currency,
      totalAmountCents: r.total_amount_cents === null ? null : Number(r.total_amount_cents),
      hsCodes: r.hs_codes ?? [],
    })),
    invoices: invoicesRes.rows.map((r) => ({
      id: r.id,
      invoiceNumber: r.invoice_number,
      sellerName: r.seller_name,
      invoiceDate: r.invoice_date,
      taxCents: Number(r.tax_cents),
      remainingTaxCents: Number(r.tax_cents) - Number(r.allocated_cents),
      orderId: r.order_id,
      shipmentId: r.shipment_id,
    })),
    months: summarizeByMonth(records),
    exchangeRates,
  }
}

// ─── 生成 / 保存 / 删除 ──────────────────────────────────────────────────────

/** 从一份出口单证生成退税跟踪记录（待申报起步，字段带入可改） */
export async function createRebateFromDeclaration(
  declarationId: string,
  userId: string,
): Promise<{ id: string }> {
  const [settings, rates] = await Promise.all([loadSettings(), loadRates()])
  return withTransaction(async (client) => {
    const decl = await client.query<{
      id: string; shipment_id: string; order_id: string; contract_no: string | null
      document_date: string | null; ship_date: string | null; currency: string
      total_amount_cents: string | null
    }>(
      `SELECT d.id, d.shipment_id, d.order_id, d.contract_no,
              d.document_date::text AS document_date, s.ship_date::text AS ship_date,
              d.currency, d.total_amount_cents::text
       FROM erp.customs_declarations d
       JOIN erp.shipments s ON s.id = d.shipment_id
       WHERE d.id = $1 FOR UPDATE OF d`,
      [declarationId],
    )
    const d = decl.rows[0]
    if (!d) throw new TaxRebateValidationError(['出口单证不存在，请先在发货批次生成六单证'])
    const existing = await client.query(
      `SELECT id FROM erp.tax_rebate_records
       WHERE customs_declaration_id = $1 AND deleted_at IS NULL`,
      [declarationId],
    )
    if (existing.rows.length > 0) {
      throw new TaxRebateValidationError(['该批次出口单证已有退税跟踪记录，不能重复生成'])
    }
    const hsRes = await client.query<{ hs_code: string }>(
      `SELECT hs_code FROM erp.customs_declaration_lines
       WHERE declaration_id = $1 AND hs_code IS NOT NULL AND btrim(hs_code) <> ''
       ORDER BY line_no LIMIT 1`,
      [declarationId],
    )
    const hsCode = hsRes.rows[0]?.hs_code?.replace(/\D/g, '') || null
    const matched = matchHsRate(hsCode, rates)
    const rebateRate = matched ? matched.rebateRate : settings.defaultRebateRate
    const rateSource = matched
      ? `HS 维护表（${matched.hsCode}）`
      : '全局默认（请按实际商品税率核对）'
    // 汇率按出口日期取快照（第 5 批），不再冻结生成当下的最新汇率
    const exportDate = d.document_date ?? d.ship_date
    const rateSnapshot = exportDate
      ? await getExchangeRateAsOf(d.currency, exportDate)
      : null
    const rateToCny = rateSnapshot?.rateToCny ?? null
    const amountCents = d.total_amount_cents === null ? null : Number(d.total_amount_cents)
    const cnyCents = exportCnyCents(amountCents, rateToCny)

    const ins = await client.query<{ id: string }>(
      `INSERT INTO erp.tax_rebate_records
         (customs_declaration_id, shipment_id, order_id, export_date, contract_no,
          hs_code, export_amount_cents, currency, rate_to_cny, export_cny_cents,
          rebate_rate, rebate_rate_source, status, created_by, updated_by,
          exchange_rate_date, exchange_rate_source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'pending',$13,$13,$14,$15)
       RETURNING id`,
      [
        d.id, d.shipment_id, d.order_id, exportDate, d.contract_no,
        hsCode, amountCents, d.currency, rateToCny, cnyCents,
        rebateRate, rateSource, userId,
        rateSnapshot?.exchangeRateDate ?? null,
        rateSnapshot?.exchangeRateSource ?? null,
      ],
    )
    const id = ins.rows[0].id
    await client.query(
      `INSERT INTO erp.tax_rebate_audit (record_id, action, actor_id, summary)
       VALUES ($1, 'create', $2, $3)`,
      [id, userId, `由出口单证生成退税记录（退税率来源：${rateSource}）`],
    )
    await recordEntityAudit(client, {
      entityType: 'tax_rebate',
      entityId: id,
      entityLabel: d.contract_no ? `退税 ${d.contract_no}` : '退税记录',
      action: 'create',
      actorId: userId,
      orderId: d.order_id,
      before: null,
      after: {
        status: 'pending',
        contractNo: d.contract_no,
        hsCode,
        exportAmountCents: amountCents,
        currency: d.currency,
        rateToCny,
        exchangeRateDate: rateSnapshot?.exchangeRateDate ?? null,
        exchangeRateSource: rateSnapshot?.exchangeRateSource ?? null,
        exportCnyCents: cnyCents,
        rebateRate,
        rebateRateSource: rateSource,
        shipmentId: d.shipment_id,
      },
    })
    return { id }
  })
}

/** 编辑退税记录：状态流转/勾稽/专票分配全部服务端复核，金额服务端重算 */
export async function updateRebateRecord(
  id: string,
  input: UpdateRebateInput,
  userId: string,
): Promise<{ id: string }> {
  const today = todayShanghai()
  return withTransaction(async (client) => {
    const cur = await client.query<{
      status: RebateStatus; deleted_at: string | null
      rebate_rate: string | null; rebate_rate_source: string | null
      order_id: string; customs_no: string | null; export_date: string | null
      contract_no: string | null; hs_code: string | null
      export_amount_cents: string | null; currency: string
      rate_to_cny: string | null; export_cny_cents: string | null
      exchange_rate_date: string | null; exchange_rate_source: string | null
      deductible_tax_cents: string | null; estimated_rebate_cents: string | null
      declared_on: string | null; reviewed_on: string | null; received_on: string | null
      received_amount_cents: string | null; agent_fee_cents: string; note: string | null
    }>(
      `SELECT status, deleted_at::text AS deleted_at, rebate_rate::text, rebate_rate_source,
              order_id, customs_no, export_date::text AS export_date, contract_no, hs_code,
              export_amount_cents::text, currency, rate_to_cny::text,
              exchange_rate_date::text AS exchange_rate_date, exchange_rate_source,
              export_cny_cents::text, deductible_tax_cents::text,
              estimated_rebate_cents::text, declared_on::text AS declared_on,
              reviewed_on::text AS reviewed_on, received_on::text AS received_on,
              received_amount_cents::text, agent_fee_cents::text, note
       FROM erp.tax_rebate_records WHERE id = $1 FOR UPDATE`,
      [id],
    )
    const prev = cur.rows[0]
    if (!prev) throw new TaxRebateValidationError(['退税记录不存在'])
    if (prev.deleted_at) throw new TaxRebateValidationError(['退税记录已删除，请先恢复再编辑'])

    const errors = validateRebateRecord(
      {
        status: input.status,
        exportDate: input.exportDate,
        declaredOn: input.declaredOn,
        reviewedOn: input.reviewedOn,
        receivedOn: input.receivedOn,
        receivedAmountCents: input.receivedAmountCents,
        agentFeeCents: input.agentFeeCents,
        exportAmountCents: input.exportAmountCents,
        rebateRate: input.rebateRate,
        note: input.note,
      },
      prev.status,
      today,
    )

    // 专票关联校验：仅已确认专票、分配额符号与发票税额一致、累计不超发票税额
    const seen = new Set<string>()
    for (const link of input.invoiceLinks) {
      if (seen.has(link.invoiceId)) errors.push('同一张专票重复关联')
      seen.add(link.invoiceId)
      if (link.allocatedTaxCents === 0) errors.push('专票分配税额不能为 0')
    }
    if (input.invoiceLinks.length > 0) {
      const invRes = await client.query<{
        id: string; invoice_number: string; invoice_kind: string; status: string
        deleted_at: string | null; tax_cents: string; others_cents: string
      }>(
        `SELECT i.id, i.invoice_number, i.invoice_kind, i.status,
                i.deleted_at::text AS deleted_at, i.tax_cents::text,
                COALESCE((SELECT SUM(l.allocated_tax_cents)
                          FROM erp.tax_rebate_invoice_links l
                          JOIN erp.tax_rebate_records r ON r.id = l.record_id
                          WHERE l.incoming_invoice_id = i.id
                            AND r.deleted_at IS NULL AND r.id <> $2), 0)::text AS others_cents
         FROM erp.incoming_invoices i
         WHERE i.id = ANY($1::uuid[]) FOR UPDATE OF i`,
        [input.invoiceLinks.map((l) => l.invoiceId), id],
      )
      const byId = new Map(invRes.rows.map((r) => [r.id, r]))
      for (const link of input.invoiceLinks) {
        const inv = byId.get(link.invoiceId)
        if (!inv) {
          errors.push('关联的进项发票不存在')
          continue
        }
        if (inv.invoice_kind !== 'special' || inv.status !== 'confirmed' || inv.deleted_at) {
          errors.push(
            `发票 ${inv.invoice_number} 不是已确认的增值税专用发票，不能关联抵扣（普票/未确认/已删除不计可抵扣）`,
          )
          continue
        }
        const tax = Number(inv.tax_cents)
        const others = Number(inv.others_cents)
        if (tax === 0) {
          errors.push(`发票 ${inv.invoice_number} 税额为 0，无可抵扣税额`)
        } else if (Math.sign(link.allocatedTaxCents) !== Math.sign(tax)) {
          errors.push(`发票 ${inv.invoice_number} 分配税额符号须与发票税额一致（红字为负）`)
        } else if (Math.abs(others) + Math.abs(link.allocatedTaxCents) > Math.abs(tax)) {
          errors.push(
            `发票 ${inv.invoice_number} 税额 ¥${(tax / 100).toFixed(2)} 已被其他退税记录分配 ` +
              `¥${(others / 100).toFixed(2)}，本次分配将超过发票税额（防重复抵扣）`,
          )
        }
      }
    }

    if (input.customsNo) {
      const dup = await client.query(
        `SELECT id FROM erp.tax_rebate_records
         WHERE customs_no = $1 AND deleted_at IS NULL AND id <> $2`,
        [input.customsNo, id],
      )
      if (dup.rows.length > 0) errors.push(`报关单号 ${input.customsNo} 已被其他退税记录使用`)
    }
    if (errors.length > 0) throw new TaxRebateValidationError(errors)

    const rateToCny = input.currency === 'CNY' ? 1 : input.rateToCny
    // 汇率快照（第 5 批）：汇率/币种/出口日期未变保留旧日期来源；
    // 改动则标手动填写（CNY 固定 1），不冒充维护汇率
    const prevRateToCny = prev.rate_to_cny === null ? null : Number(prev.rate_to_cny)
    const rateUnchanged =
      prev.currency === input.currency &&
      prev.export_date === input.exportDate &&
      prevRateToCny !== null &&
      rateToCny !== null &&
      Math.abs(prevRateToCny - rateToCny) < 1e-9
    const exchangeRateDate = rateUnchanged
      ? prev.exchange_rate_date
      : rateToCny === null
        ? null
        : input.exportDate
    const exchangeRateSource = rateUnchanged
      ? prev.exchange_rate_source
      : rateToCny === null
        ? null
        : input.currency === 'CNY'
          ? 'cny'
          : 'manual'
    const cnyCents = exportCnyCents(input.exportAmountCents, rateToCny)
    const deductible = input.invoiceLinks.reduce((s, l) => s + l.allocatedTaxCents, 0)
    const estimated = estimateRebateCents({
      deductibleTaxCents: deductible,
      exportCnyCents: cnyCents,
      rebateRate: input.rebateRate,
    })

    // 退税率被改动则来源标注改为手动填写，不冒充 HS 维护表/全局默认
    const prevRate = prev.rebate_rate === null ? null : Number(prev.rebate_rate)
    const rateSource =
      input.rebateRate !== prevRate ? '手动填写' : prev.rebate_rate_source
    await client.query(
      `UPDATE erp.tax_rebate_records SET
         customs_no=$2, export_date=$3, contract_no=$4, hs_code=$5,
         export_amount_cents=$6, currency=$7, rate_to_cny=$8, export_cny_cents=$9,
         rebate_rate=$10, rebate_rate_source=$21, deductible_tax_cents=$11,
         estimated_rebate_cents=$12,
         status=$13, declared_on=$14, reviewed_on=$15, received_on=$16,
         received_amount_cents=$17, agent_fee_cents=$18, note=$19, updated_by=$20,
         exchange_rate_date=$22, exchange_rate_source=$23
       WHERE id=$1`,
      [
        id, input.customsNo, input.exportDate, input.contractNo,
        input.hsCode?.replace(/\D/g, '') || null,
        input.exportAmountCents, input.currency, rateToCny, cnyCents,
        input.rebateRate, deductible, estimated, input.status,
        input.declaredOn, input.reviewedOn, input.receivedOn,
        input.receivedAmountCents, input.agentFeeCents, input.note, userId, rateSource,
        exchangeRateDate, exchangeRateSource,
      ],
    )
    const beforeLinks = await client.query<{
      incoming_invoice_id: string; allocated_tax_cents: string
    }>(
      `SELECT incoming_invoice_id, allocated_tax_cents::text
       FROM erp.tax_rebate_invoice_links WHERE record_id = $1 ORDER BY incoming_invoice_id`,
      [id],
    )
    await client.query(`DELETE FROM erp.tax_rebate_invoice_links WHERE record_id = $1`, [id])
    for (const link of input.invoiceLinks) {
      await client.query(
        `INSERT INTO erp.tax_rebate_invoice_links
           (record_id, incoming_invoice_id, allocated_tax_cents) VALUES ($1,$2,$3)`,
        [id, link.invoiceId, link.allocatedTaxCents],
      )
    }
    await client.query(
      `INSERT INTO erp.tax_rebate_audit (record_id, action, actor_id, summary)
       VALUES ($1, 'update', $2, $3)`,
      [
        id, userId,
        prev.status === input.status
          ? `编辑退税记录（${REBATE_STATUS_LABELS[input.status]}，关联专票 ${input.invoiceLinks.length} 张）`
          : `状态 ${REBATE_STATUS_LABELS[prev.status]} → ${REBATE_STATUS_LABELS[input.status]}` +
            `（关联专票 ${input.invoiceLinks.length} 张）`,
      ],
    )
    const num = (v: string | null) => (v === null ? null : Number(v))
    await recordEntityAudit(client, {
      entityType: 'tax_rebate',
      entityId: id,
      entityLabel: input.contractNo ? `退税 ${input.contractNo}` : '退税记录',
      action: prev.status === input.status ? 'update' : 'status',
      actorId: userId,
      orderId: prev.order_id,
      before: {
        status: prev.status,
        customsNo: prev.customs_no,
        exportDate: prev.export_date,
        contractNo: prev.contract_no,
        hsCode: prev.hs_code,
        exportAmountCents: num(prev.export_amount_cents),
        currency: prev.currency,
        rateToCny: num(prev.rate_to_cny),
        exchangeRateDate: prev.exchange_rate_date,
        exchangeRateSource: prev.exchange_rate_source,
        exportCnyCents: num(prev.export_cny_cents),
        rebateRate: num(prev.rebate_rate),
        deductibleTaxCents: num(prev.deductible_tax_cents),
        estimatedRebateCents: num(prev.estimated_rebate_cents),
        declaredOn: prev.declared_on,
        reviewedOn: prev.reviewed_on,
        receivedOn: prev.received_on,
        receivedAmountCents: num(prev.received_amount_cents),
        agentFeeCents: Number(prev.agent_fee_cents),
        note: prev.note,
        invoiceLinks: beforeLinks.rows.map((l) => ({
          invoiceId: l.incoming_invoice_id,
          allocatedTaxCents: Number(l.allocated_tax_cents),
        })),
      },
      after: {
        status: input.status,
        customsNo: input.customsNo,
        exportDate: input.exportDate,
        contractNo: input.contractNo,
        hsCode: input.hsCode?.replace(/\D/g, '') || null,
        exportAmountCents: input.exportAmountCents,
        currency: input.currency,
        rateToCny,
        exchangeRateDate,
        exchangeRateSource,
        exportCnyCents: cnyCents,
        rebateRate: input.rebateRate,
        deductibleTaxCents: deductible,
        estimatedRebateCents: estimated,
        declaredOn: input.declaredOn,
        reviewedOn: input.reviewedOn,
        receivedOn: input.receivedOn,
        receivedAmountCents: input.receivedAmountCents,
        agentFeeCents: input.agentFeeCents,
        note: input.note,
        invoiceLinks: input.invoiceLinks,
      },
    })
    return { id }
  })
}

export async function softDeleteRebateRecord(
  id: string,
  userId: string,
  restore: boolean,
): Promise<void> {
  await withTransaction(async (client) => {
    const cur = await client.query<{
      customs_declaration_id: string; customs_no: string | null; deleted_at: string | null
      order_id: string; status: string; contract_no: string | null
      estimated_rebate_cents: string | null; received_amount_cents: string | null
    }>(
      `SELECT customs_declaration_id, customs_no, deleted_at::text AS deleted_at,
              order_id, status, contract_no, estimated_rebate_cents::text,
              received_amount_cents::text
       FROM erp.tax_rebate_records WHERE id = $1 FOR UPDATE`,
      [id],
    )
    const row = cur.rows[0]
    if (!row) throw new TaxRebateValidationError(['退税记录不存在'])
    if (restore) {
      if (!row.deleted_at) throw new TaxRebateValidationError(['退税记录未删除，无需恢复'])
      const conflict = await client.query(
        `SELECT id FROM erp.tax_rebate_records
         WHERE deleted_at IS NULL AND id <> $2
           AND (customs_declaration_id = $1 OR ($3::text IS NOT NULL AND customs_no = $3))`,
        [row.customs_declaration_id, id, row.customs_no],
      )
      if (conflict.rows.length > 0) {
        throw new TaxRebateValidationError([
          '恢复冲突：该出口单证或报关单号已有未删除的退税记录，请先处理冲突记录',
        ])
      }
      // 恢复即重新生效专票抵扣：复核分配上限，防删除期间税额已被
      // 其他记录分配满后恢复造成重复抵扣（锁发票行防并发）
      const linkRows = await client.query<{
        incoming_invoice_id: string
        allocated_tax_cents: string
      }>(
        `SELECT incoming_invoice_id, allocated_tax_cents::text
         FROM erp.tax_rebate_invoice_links WHERE record_id = $1
         ORDER BY incoming_invoice_id`,
        [id],
      )
      if (linkRows.rows.length > 0) {
        const invRes = await client.query<{
          id: string; invoice_number: string; invoice_kind: string; status: string
          deleted_at: string | null; tax_cents: string; others_cents: string
        }>(
          `SELECT i.id, i.invoice_number, i.invoice_kind, i.status,
                  i.deleted_at::text AS deleted_at, i.tax_cents::text,
                  COALESCE((SELECT SUM(l.allocated_tax_cents)
                            FROM erp.tax_rebate_invoice_links l
                            JOIN erp.tax_rebate_records r ON r.id = l.record_id
                            WHERE l.incoming_invoice_id = i.id
                              AND r.deleted_at IS NULL AND r.id <> $2), 0)::text AS others_cents
           FROM erp.incoming_invoices i
           WHERE i.id = ANY($1::uuid[]) ORDER BY i.id FOR UPDATE OF i`,
          [linkRows.rows.map((l) => l.incoming_invoice_id), id],
        )
        const byId = new Map(invRes.rows.map((r) => [r.id, r]))
        const errors: string[] = []
        for (const link of linkRows.rows) {
          const inv = byId.get(link.incoming_invoice_id)
          const allocated = Number(link.allocated_tax_cents)
          if (!inv) {
            errors.push('关联的进项发票不存在')
            continue
          }
          if (inv.invoice_kind !== 'special' || inv.status !== 'confirmed' || inv.deleted_at) {
            errors.push(
              `发票 ${inv.invoice_number} 不是已确认的增值税专用发票，恢复后不能关联抵扣`,
            )
            continue
          }
          const tax = Number(inv.tax_cents)
          const others = Number(inv.others_cents)
          if (tax === 0 || Math.sign(allocated) !== Math.sign(tax)) {
            errors.push(`发票 ${inv.invoice_number} 分配税额与发票税额不一致`)
          } else if (Math.abs(others) + Math.abs(allocated) > Math.abs(tax)) {
            errors.push(
              `发票 ${inv.invoice_number} 税额 ¥${(tax / 100).toFixed(2)} 已被其他退税记录分配 ` +
                `¥${(others / 100).toFixed(2)}，恢复本记录将超过发票税额（防重复抵扣）`,
            )
          }
        }
        if (errors.length > 0) {
          throw new TaxRebateValidationError([`恢复已拒绝：${errors.join('；')}`])
        }
      }
      await client.query(
        `UPDATE erp.tax_rebate_records SET deleted_at = NULL, deleted_by = NULL, updated_by = $2
         WHERE id = $1`,
        [id, userId],
      )
    } else {
      if (row.deleted_at) throw new TaxRebateValidationError(['退税记录已删除'])
      await client.query(
        `UPDATE erp.tax_rebate_records SET deleted_at = now(), deleted_by = $2, updated_by = $2
         WHERE id = $1`,
        [id, userId],
      )
    }
    await client.query(
      `INSERT INTO erp.tax_rebate_audit (record_id, action, actor_id, summary)
       VALUES ($1, $2, $3, $4)`,
      [id, restore ? 'restore' : 'delete', userId, restore ? '恢复退税记录' : '软删除退税记录'],
    )
    await recordEntityAudit(client, {
      entityType: 'tax_rebate',
      entityId: id,
      entityLabel: row.contract_no ? `退税 ${row.contract_no}` : '退税记录',
      action: restore ? 'restore' : 'delete',
      actorId: userId,
      orderId: row.order_id,
      before: {
        deleted: Boolean(row.deleted_at),
        status: row.status,
        estimatedRebateCents:
          row.estimated_rebate_cents === null ? null : Number(row.estimated_rebate_cents),
        receivedAmountCents:
          row.received_amount_cents === null ? null : Number(row.received_amount_cents),
      },
      after: {
        deleted: !restore,
        status: row.status,
        estimatedRebateCents:
          row.estimated_rebate_cents === null ? null : Number(row.estimated_rebate_cents),
        receivedAmountCents:
          row.received_amount_cents === null ? null : Number(row.received_amount_cents),
      },
    })
  })
}

// ─── 设置与 HS 税率维护 ──────────────────────────────────────────────────────

export async function saveRebateSettings(
  input: z.infer<typeof rebateSettingsSchema>,
  userId: string,
): Promise<void> {
  await withTransaction(async (client) => {
    const cur = await client.query<{
      default_rebate_rate: string; warn_days: number; overdue_days: number
    }>(
      `SELECT default_rebate_rate::text, warn_days, overdue_days
       FROM erp.tax_rebate_settings WHERE id = 1 FOR UPDATE`,
    )
    await client.query(
      `INSERT INTO erp.tax_rebate_settings (id, default_rebate_rate, warn_days, overdue_days, updated_by)
       VALUES (1, $1, $2, $3, $4)
       ON CONFLICT (id) DO UPDATE SET default_rebate_rate = EXCLUDED.default_rebate_rate,
         warn_days = EXCLUDED.warn_days, overdue_days = EXCLUDED.overdue_days,
         updated_by = EXCLUDED.updated_by`,
      [input.defaultRebateRate, input.warnDays, input.overdueDays, userId],
    )
    await recordEntityAudit(client, {
      entityType: 'tax_rebate_settings',
      entityId: null,
      entityLabel: '退税设置',
      action: cur.rows[0] ? 'update' : 'create',
      actorId: userId,
      before: cur.rows[0]
        ? {
            defaultRebateRate: Number(cur.rows[0].default_rebate_rate),
            warnDays: cur.rows[0].warn_days,
            overdueDays: cur.rows[0].overdue_days,
          }
        : null,
      after: {
        defaultRebateRate: input.defaultRebateRate,
        warnDays: input.warnDays,
        overdueDays: input.overdueDays,
      },
    })
  })
}

export async function saveRebateRate(
  input: z.infer<typeof rebateRateSchema>,
  userId: string,
): Promise<void> {
  await withTransaction(async (client) => {
    const cur = await client.query<{
      id: string; product_name: string | null; rebate_rate: string; note: string | null
    }>(
      `SELECT id, product_name, rebate_rate::text, note
       FROM erp.tax_rebate_rates WHERE hs_code = $1 FOR UPDATE`,
      [input.hsCode],
    )
    const up = await client.query<{ id: string }>(
      `INSERT INTO erp.tax_rebate_rates (hs_code, product_name, rebate_rate, note, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,$5)
       ON CONFLICT (hs_code) DO UPDATE SET product_name = EXCLUDED.product_name,
         rebate_rate = EXCLUDED.rebate_rate, note = EXCLUDED.note, updated_by = EXCLUDED.updated_by
       RETURNING id`,
      [input.hsCode, input.productName, input.rebateRate, input.note, userId],
    )
    await recordEntityAudit(client, {
      entityType: 'tax_rebate_rate',
      entityId: up.rows[0].id,
      entityLabel: `HS ${input.hsCode} 退税率`,
      action: cur.rows[0] ? 'update' : 'create',
      actorId: userId,
      before: cur.rows[0]
        ? {
            hsCode: input.hsCode,
            productName: cur.rows[0].product_name,
            rebateRate: Number(cur.rows[0].rebate_rate),
            note: cur.rows[0].note,
          }
        : null,
      after: {
        hsCode: input.hsCode,
        productName: input.productName,
        rebateRate: input.rebateRate,
        note: input.note,
      },
    })
  })
}

export async function deleteRebateRate(id: string, actorId?: string | null): Promise<void> {
  await withTransaction(async (client) => {
    const cur = await client.query<{
      hs_code: string; product_name: string | null; rebate_rate: string; note: string | null
    }>(
      `SELECT hs_code, product_name, rebate_rate::text, note
       FROM erp.tax_rebate_rates WHERE id = $1 FOR UPDATE`,
      [id],
    )
    await client.query(`DELETE FROM erp.tax_rebate_rates WHERE id = $1`, [id])
    if (cur.rows[0]) {
      await recordEntityAudit(client, {
        entityType: 'tax_rebate_rate',
        entityId: id,
        entityLabel: `HS ${cur.rows[0].hs_code} 退税率`,
        action: 'delete',
        actorId: actorId ?? null,
        before: {
          hsCode: cur.rows[0].hs_code,
          productName: cur.rows[0].product_name,
          rebateRate: Number(cur.rows[0].rebate_rate),
          note: cur.rows[0].note,
        },
        after: null,
      })
    }
  })
}

// ─── 首页提醒（仅管理员，表未迁移时由首页 catch 降级）──────────────────────────

export type TaxRebateAlerts = {
  warnCount: number
  overdueCount: number
  exceptionCount: number
  warnDays: number
  overdueDays: number
  /** 标黄+标红记录的应退估算合计（分，仅计有估算的） */
  urgentEstimatedCents: number
}

export async function loadTaxRebateAlerts(): Promise<TaxRebateAlerts> {
  const today = todayShanghai()
  const settings = await loadSettings()
  const r = await query<{
    status: RebateStatus; export_date: string | null; estimated_rebate_cents: string | null
  }>(
    `SELECT status, export_date::text AS export_date, estimated_rebate_cents::text
     FROM erp.tax_rebate_records
     WHERE deleted_at IS NULL AND status IN ('pending', 'exception')`,
  )
  let warnCount = 0
  let overdueCount = 0
  let exceptionCount = 0
  let urgentEstimatedCents = 0
  for (const row of r.rows) {
    if (row.status === 'exception') {
      exceptionCount += 1
      continue
    }
    const urg = rebateUrgency({
      status: row.status,
      exportDate: row.export_date,
      today,
      warnDays: settings.warnDays,
      overdueDays: settings.overdueDays,
    })
    if (urg.level === 'warn') warnCount += 1
    if (urg.level === 'overdue') overdueCount += 1
    if (urg.level !== 'none' && row.estimated_rebate_cents !== null) {
      urgentEstimatedCents += Number(row.estimated_rebate_cents)
    }
  }
  return {
    warnCount,
    overdueCount,
    exceptionCount,
    warnDays: settings.warnDays,
    overdueDays: settings.overdueDays,
    urgentEstimatedCents,
  }
}
