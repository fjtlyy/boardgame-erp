import 'server-only'

import { z } from 'zod'

import { query, withTransaction } from '@/lib/db'
import {
  parseIncomingInvoiceText,
  type IncomingInvoiceType,
  type ParsedIncomingInvoice,
} from '@/lib/incoming-invoice-parse'
import {
  defaultClassification,
  rankOrderCandidates,
  statusOnSave,
  type IncomingInvoiceStatus,
  type OrderCandidateInput,
  type OrderMatchResult,
} from '@/lib/incoming-invoice-match'
import { extractPdfTextLines } from '@/server/incoming-invoice-pdf'

export const EXPENSE_CATEGORIES = [
  '办公用品',
  '运费物流',
  '差旅交通',
  '服务费',
  '房租水电',
  '设备耗材',
  '其他',
] as const

export const MAX_PDF_BYTES = 10 * 1024 * 1024

export type MatchedSupplier = {
  id: string
  code: string
  name: string
  /** tax_no = 税号匹配（优先）；name = 名称精确匹配（兜底） */
  matchBasis: 'tax_no' | 'name'
}

export type ParseUploadResult = {
  parsed: ParsedIncomingInvoice
  suggestedType: IncomingInvoiceType
  /** 默认落库状态：供应商发票 confirmed，费用发票 pending 待管理员确认 */
  defaultStatus: IncomingInvoiceStatus
  matchedSupplier: MatchedSupplier | null
  /** 供应商参与订单的候选（已排序）与自动匹配结果；未匹配供应商时为空 */
  orderMatch: OrderMatchResult
  duplicate: { id: string; invoiceNumber: string } | null
}

function assertPdf(buffer: Uint8Array) {
  if (buffer.byteLength === 0) throw new Error('文件为空')
  if (buffer.byteLength > MAX_PDF_BYTES) throw new Error('PDF 超过 10MB 上限')
  const head = Buffer.from(buffer.subarray(0, 5)).toString('latin1')
  if (head !== '%PDF-') throw new Error('只支持 PDF 文件')
}

/** 销方匹配供应商：税号优先，名称精确匹配兜底（去空格/全半角括号差异）。 */
async function matchSupplier(parsed: ParsedIncomingInvoice): Promise<MatchedSupplier | null> {
  if (parsed.sellerTaxNo) {
    const r = await query<{ id: string; code: string; name: string }>(
      `SELECT id, code::text AS code, name FROM erp.suppliers
       WHERE tax_registration_no IS NOT NULL
         AND upper(btrim(tax_registration_no)) = upper(btrim($1))
       LIMIT 1`,
      [parsed.sellerTaxNo],
    )
    if (r.rows[0]) return { ...r.rows[0], matchBasis: 'tax_no' }
  }
  if (parsed.sellerName) {
    const normalize = (v: string) => v.replace(/[\s　]/g, '').replace(/（/g, '(').replace(/）/g, ')')
    const r = await query<{ id: string; code: string; name: string }>(
      `SELECT id, code::text AS code, name FROM erp.suppliers
       WHERE replace(replace(replace(name, ' ', ''), '（', '('), '）', ')') = $1
       LIMIT 2`,
      [normalize(parsed.sellerName)],
    )
    // 名称匹配只在唯一命中时才算，避免同名误配
    if (r.rows.length === 1) return { ...r.rows[0], matchBasis: 'name' }
  }
  return null
}

/**
 * 候选订单：该供应商经子合同参与的订单（供应商与订单的实际关联路径）。
 * 排除已取消订单/子合同，限量 50 条，只查匹配所需字段。
 */
async function findOrderCandidates(supplierId: string): Promise<OrderCandidateInput[]> {
  const r = await query<{
    order_id: string
    order_code: string
    order_title: string
    order_status: string
    order_created_at: string
    expected_ship_date: string | null
    subcontract_id: string
    subcontract_code: string
    subcontract_status: string
    amount: string | null
    currency: string
    expected_delivery: string | null
    delivered_at: string | null
  }>(
    `SELECT o.id AS order_id, o.code::text AS order_code, o.title AS order_title,
            o.status::text AS order_status, o.created_at::text AS order_created_at,
            o.expected_ship_date::text AS expected_ship_date,
            sc.id AS subcontract_id, sc.code::text AS subcontract_code,
            sc.status::text AS subcontract_status, sc.amount::text AS amount,
            sc.currency, sc.expected_delivery::text AS expected_delivery,
            sc.delivered_at::text AS delivered_at
     FROM erp.sub_contracts sc
     JOIN erp.orders o ON o.id = sc.order_id
     WHERE sc.supplier_id = $1
       AND sc.status <> 'cancelled'
       AND o.status <> 'cancelled'
     ORDER BY sc.created_at DESC
     LIMIT 50`,
    [supplierId],
  )
  return r.rows.map((row) => ({
    orderId: row.order_id,
    orderCode: row.order_code,
    orderTitle: row.order_title,
    orderStatus: row.order_status,
    orderCreatedAt: row.order_created_at,
    expectedShipDate: row.expected_ship_date,
    subcontractId: row.subcontract_id,
    subcontractCode: row.subcontract_code,
    subcontractStatus: row.subcontract_status,
    subcontractAmountCents:
      row.amount !== null ? Math.round(Number(row.amount) * 100) : null,
    subcontractCurrency: row.currency,
    expectedDelivery: row.expected_delivery,
    deliveredAt: row.delivered_at,
  }))
}

/** 上传解析（不落库）：提取文字层 → 解析 → 匹配供应商/自动匹配订单 → 查重。 */
export async function parseUploadedInvoice(buffer: Uint8Array): Promise<ParseUploadResult> {
  assertPdf(buffer)
  const text = await extractPdfTextLines(buffer)
  const parsed = parseIncomingInvoiceText(text)

  const matchedSupplier = await matchSupplier(parsed)
  const classification = defaultClassification(Boolean(matchedSupplier))

  const orderMatch: OrderMatchResult = matchedSupplier
    ? rankOrderCandidates(await findOrderCandidates(matchedSupplier.id), {
        totalCents: parsed.totalCents,
        invoiceDate: parsed.invoiceDate,
      })
    : { candidates: [], autoMatched: null, confidence: null, basis: null }

  let duplicate: ParseUploadResult['duplicate'] = null
  if (parsed.invoiceNumber) {
    const r = await query<{ id: string; invoice_number: string }>(
      'SELECT id, invoice_number FROM erp.incoming_invoices WHERE invoice_number = $1 LIMIT 1',
      [parsed.invoiceNumber],
    )
    if (r.rows[0]) duplicate = { id: r.rows[0].id, invoiceNumber: r.rows[0].invoice_number }
  }

  return {
    parsed,
    suggestedType: classification.type,
    defaultStatus: classification.status,
    matchedSupplier,
    orderMatch,
    duplicate,
  }
}

const lineSchema = z.object({
  itemName: z.string().trim().min(1),
  spec: z.string().trim().nullable().optional(),
  unit: z.string().trim().nullable().optional(),
  quantity: z.number().positive().nullable().optional(),
  unitPrice: z.number().nonnegative().nullable().optional(),
  taxRate: z.number().min(0).max(1),
  amountCents: z.number().int(),
  taxCents: z.number().int(),
})

export const saveIncomingInvoiceSchema = z.object({
  invoiceNumber: z.string().trim().min(1),
  invoiceType: z.enum(['supplier', 'expense']),
  sellerName: z.string().trim().min(1),
  sellerTaxNo: z.string().trim().nullable().optional(),
  buyerName: z.string().trim().nullable().optional(),
  buyerTaxNo: z.string().trim().nullable().optional(),
  invoiceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amountCents: z.number().int(),
  taxCents: z.number().int(),
  totalCents: z.number().int(),
  expenseCategory: z.string().trim().nullable().optional(),
  supplierId: z.string().uuid().nullable().optional(),
  orderId: z.string().uuid().nullable().optional(),
  shipmentId: z.string().uuid().nullable().optional(),
  remark: z.string().trim().nullable().optional(),
  lines: z.array(lineSchema).min(1),
})

export type SaveIncomingInvoiceInput = z.infer<typeof saveIncomingInvoiceSchema>

export class DuplicateInvoiceError extends Error {
  code = 'DUPLICATE_INVOICE' as const
  constructor(invoiceNumber: string) {
    super(`发票号码 ${invoiceNumber} 已录入，不能重复保存`)
  }
}

/** 核对保存（调用方须先校验管理员权限）。供应商发票直接 confirmed；费用发票先 pending 待管理员确认。发票号码唯一，重复抛 DuplicateInvoiceError。 */
export async function saveIncomingInvoice(
  input: SaveIncomingInvoiceInput,
  pdf: { buffer: Uint8Array; fileName: string },
  createdBy: string,
): Promise<{ id: string }> {
  assertPdf(pdf.buffer)
  try {
    return await withTransaction(async (client) => {
      const head = await client.query<{ id: string }>(
        `INSERT INTO erp.incoming_invoices (
           invoice_number, invoice_type, status, seller_name, seller_tax_no,
           buyer_name, buyer_tax_no, invoice_date,
           amount_cents, tax_cents, total_cents,
           expense_category, supplier_id, order_id, shipment_id,
           remark, source_file_name, source_pdf, source_pdf_size, created_by
         ) VALUES ($1,$2,$20,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
         RETURNING id`,
        [
          input.invoiceNumber,
          input.invoiceType,
          input.sellerName,
          input.sellerTaxNo || null,
          input.buyerName || null,
          input.buyerTaxNo || null,
          input.invoiceDate,
          input.amountCents,
          input.taxCents,
          input.totalCents,
          input.invoiceType === 'expense' ? input.expenseCategory || '其他' : null,
          input.supplierId || null,
          input.orderId || null,
          input.shipmentId || null,
          input.remark || null,
          pdf.fileName,
          Buffer.from(pdf.buffer),
          pdf.buffer.byteLength,
          createdBy,
          statusOnSave(input.invoiceType),
        ],
      )
      const id = head.rows[0].id
      for (const [i, line] of input.lines.entries()) {
        await client.query(
          `INSERT INTO erp.incoming_invoice_lines (
             invoice_id, line_no, item_name, spec, unit, quantity, unit_price,
             tax_rate, amount_cents, tax_cents
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            id,
            i + 1,
            line.itemName,
            line.spec || null,
            line.unit || null,
            line.quantity ?? null,
            line.unitPrice ?? null,
            line.taxRate,
            line.amountCents,
            line.taxCents,
          ],
        )
      }
      return { id }
    })
  } catch (e) {
    if (
      typeof e === 'object' &&
      e !== null &&
      'code' in e &&
      (e as { code?: string }).code === '23505'
    ) {
      throw new DuplicateInvoiceError(input.invoiceNumber)
    }
    throw e
  }
}

export type IncomingInvoiceListItem = {
  id: string
  invoiceNumber: string
  invoiceType: IncomingInvoiceType
  status: string
  sellerName: string
  sellerTaxNo: string | null
  invoiceDate: string
  amountCents: number
  taxCents: number
  totalCents: number
  expenseCategory: string | null
  supplierName: string | null
  orderCode: string | null
  shipmentCode: string | null
  hasPdf: boolean
  createdAt: string
}

export type IncomingInvoiceFilters = {
  month?: string // YYYY-MM
  type?: IncomingInvoiceType
  supplierId?: string
  category?: string
  keyword?: string
  status?: IncomingInvoiceStatus
}

export async function listIncomingInvoices(filters: IncomingInvoiceFilters): Promise<{
  items: IncomingInvoiceListItem[]
  summary: { count: number; amountCents: number; taxCents: number; totalCents: number }
}> {
  const where: string[] = []
  const params: unknown[] = []
  const push = (clause: string, value: unknown) => {
    params.push(value)
    where.push(clause.replace('$?', `$${params.length}`))
  }
  if (filters.month && /^\d{4}-\d{2}$/.test(filters.month)) {
    push(`to_char(i.invoice_date, 'YYYY-MM') = $?`, filters.month)
  }
  if (filters.type) push('i.invoice_type = $?', filters.type)
  if (filters.supplierId) push('i.supplier_id = $?', filters.supplierId)
  if (filters.category) push('i.expense_category = $?', filters.category)
  if (filters.status) push('i.status = $?', filters.status)
  if (filters.keyword) {
    params.push(`%${filters.keyword}%`)
    where.push(
      `(i.invoice_number ILIKE $${params.length} OR i.seller_name ILIKE $${params.length})`,
    )
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''

  const r = await query<{
    id: string
    invoice_number: string
    invoice_type: IncomingInvoiceType
    status: string
    seller_name: string
    seller_tax_no: string | null
    invoice_date: string
    amount_cents: string
    tax_cents: string
    total_cents: string
    expense_category: string | null
    supplier_name: string | null
    order_code: string | null
    shipment_code: string | null
    has_pdf: boolean
    created_at: string
  }>(
    `SELECT i.id, i.invoice_number, i.invoice_type, i.status, i.seller_name,
            i.seller_tax_no, i.invoice_date::text AS invoice_date,
            i.amount_cents::text, i.tax_cents::text, i.total_cents::text,
            i.expense_category, s.name AS supplier_name,
            o.code::text AS order_code, sh.code::text AS shipment_code,
            (i.source_pdf IS NOT NULL) AS has_pdf, i.created_at::text
     FROM erp.incoming_invoices i
     LEFT JOIN erp.suppliers s ON s.id = i.supplier_id
     LEFT JOIN erp.orders o ON o.id = i.order_id
     LEFT JOIN erp.shipments sh ON sh.id = i.shipment_id
     ${whereSql}
     ORDER BY i.invoice_date DESC, i.created_at DESC
     LIMIT 500`,
    params,
  )

  const items = r.rows.map((row) => ({
    id: row.id,
    invoiceNumber: row.invoice_number,
    invoiceType: row.invoice_type,
    status: row.status,
    sellerName: row.seller_name,
    sellerTaxNo: row.seller_tax_no,
    invoiceDate: row.invoice_date,
    amountCents: Number(row.amount_cents),
    taxCents: Number(row.tax_cents),
    totalCents: Number(row.total_cents),
    expenseCategory: row.expense_category,
    supplierName: row.supplier_name,
    orderCode: row.order_code,
    shipmentCode: row.shipment_code,
    hasPdf: row.has_pdf,
    createdAt: row.created_at,
  }))

  const sum = await query<{ count: string; amount: string; tax: string; total: string }>(
    `SELECT count(*)::text AS count,
            coalesce(sum(i.amount_cents),0)::text AS amount,
            coalesce(sum(i.tax_cents),0)::text AS tax,
            coalesce(sum(i.total_cents),0)::text AS total
     FROM erp.incoming_invoices i ${whereSql}`,
    params,
  )

  return {
    items,
    summary: {
      count: Number(sum.rows[0].count),
      amountCents: Number(sum.rows[0].amount),
      taxCents: Number(sum.rows[0].tax),
      totalCents: Number(sum.rows[0].total),
    },
  }
}

export async function deleteIncomingInvoice(id: string): Promise<boolean> {
  const r = await query('DELETE FROM erp.incoming_invoices WHERE id = $1', [id])
  return (r.rowCount ?? 0) > 0
}

/** 管理员确认待确认发票：pending → confirmed。返回是否实际更新。 */
export async function confirmIncomingInvoice(id: string): Promise<boolean> {
  const r = await query(
    `UPDATE erp.incoming_invoices SET status = 'confirmed'
     WHERE id = $1 AND status = 'pending'`,
    [id],
  )
  return (r.rowCount ?? 0) > 0
}

export async function getIncomingInvoicePdf(
  id: string,
): Promise<{ buffer: Buffer; fileName: string } | null> {
  const r = await query<{ source_pdf: Buffer | null; source_file_name: string | null }>(
    'SELECT source_pdf, source_file_name FROM erp.incoming_invoices WHERE id = $1 LIMIT 1',
    [id],
  )
  const row = r.rows[0]
  if (!row?.source_pdf) return null
  return { buffer: row.source_pdf, fileName: row.source_file_name || 'invoice.pdf' }
}

/** 核对界面下拉选项：供应商（带税号）、近期订单、近期发货批次。 */
export async function listIncomingInvoiceOptions() {
  const [suppliers, orders, shipments] = await Promise.all([
    query<{ id: string; code: string; name: string; tax_registration_no: string | null }>(
      `SELECT id, code::text AS code, name, tax_registration_no
       FROM erp.suppliers ORDER BY name LIMIT 500`,
    ),
    query<{ id: string; code: string; title: string }>(
      `SELECT id, code::text AS code, title FROM erp.orders
       ORDER BY created_at DESC LIMIT 200`,
    ),
    query<{ id: string; code: string; order_code: string }>(
      `SELECT sh.id, sh.code::text AS code, o.code::text AS order_code
       FROM erp.shipments sh JOIN erp.orders o ON o.id = sh.order_id
       ORDER BY sh.created_at DESC LIMIT 200`,
    ),
  ])
  return { suppliers: suppliers.rows, orders: orders.rows, shipments: shipments.rows }
}
