import 'server-only'

import { createHash } from 'node:crypto'

import { z } from 'zod'

import { query, withTransaction } from '@/lib/db'
import {
  parseIncomingInvoiceText,
  type IncomingInvoiceType,
  type InvoiceKind,
  type ParsedIncomingInvoice,
} from '@/lib/incoming-invoice-parse'
import {
  checkBuyerTitle,
  DEFAULT_COMPANY_NAME,
  validateInvoiceSave,
  type BuyerTitleCheck,
  type CompanyIdentity,
} from '@/lib/incoming-invoice-validate'
import {
  defaultClassification,
  rankOrderCandidates,
  type IncomingInvoiceStatus,
  type OrderCandidateInput,
  type OrderMatchResult,
} from '@/lib/incoming-invoice-match'
import {
  detectInvoiceImageKind,
  validateInvoiceImageFile,
  INVOICE_IMAGE_MIME,
} from '@/lib/incoming-invoice-image'
import { extractPdfTextLines } from '@/server/incoming-invoice-pdf'
import { extractInvoiceFromImage } from '@/server/incoming-invoice-image'
import { recordEntityAudit } from './entity-audit'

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
  duplicate: {
    id: string
    invoiceNumber: string
    deleted: boolean
    /** number = 发票号码重复；hash = 同一附件文件重复上传 */
    basis: 'number' | 'hash'
  } | null
  /** 原附件（PDF/图片）的 sha256，保存时回传校验附件与解析数据一致 */
  pdfSha256: string
  /** 提取方式与逐字段来源：PDF 文字层规则解析 / 图片 AI 提取（逐字段标注） */
  extraction?: {
    engine: 'pdf_text' | 'ai_image'
    model: string | null
    fieldSources: Record<string, string>
  }
  company: CompanyIdentity
  buyerCheck: BuyerTitleCheck
}

export function pdfSha256(buffer: Uint8Array): string {
  return createHash('sha256').update(buffer).digest('hex')
}

/** 本公司抬头：读出口单证设置（卖方名称/统一社会信用代码），未维护时用默认名称。 */
export async function getCompanyIdentity(): Promise<CompanyIdentity> {
  try {
    const r = await query<{ seller_name: string | null; seller_uscc: string | null }>(
      'SELECT seller_name, seller_uscc FROM erp.customs_settings WHERE id = 1',
    )
    const row = r.rows[0]
    return {
      name: row?.seller_name?.trim() || DEFAULT_COMPANY_NAME,
      taxNo: row?.seller_uscc?.trim() || null,
    }
  } catch {
    return { name: DEFAULT_COMPANY_NAME, taxNo: null }
  }
}

function todayShanghai(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' })
}

export class InvoiceValidationError extends Error {
  code = 'VALIDATION' as const
  errors: string[]
  constructor(errors: string[]) {
    super(errors.join('；'))
    this.errors = errors
  }
}

function assertPdf(buffer: Uint8Array) {
  if (buffer.byteLength === 0) throw new Error('文件为空（0 字节），请重新选择文件上传')
  if (buffer.byteLength > MAX_PDF_BYTES) throw new Error('PDF 超过 10MB 上限')
  const head = Buffer.from(buffer.subarray(0, 5)).toString('latin1')
  if (head !== '%PDF-') throw new Error('只支持 PDF 文件')
}

/**
 * 发票附件校验：电子发票 PDF 或 JPG/PNG/WebP 图片（魔数核对）。
 * 返回附件 MIME 与是否图片；图片附件保存后一律 pending 待确认。
 */
function assertInvoiceAttachment(
  buffer: Uint8Array,
  fileName: string,
  mimeType?: string | null,
): { mimeType: string; isImage: boolean } {
  if (buffer.byteLength === 0) throw new Error('文件为空（0 字节），请重新选择文件上传')
  if (buffer.byteLength > MAX_PDF_BYTES) throw new Error('发票附件超过 10MB 上限')
  const head = Buffer.from(buffer.subarray(0, 5)).toString('latin1')
  if (head === '%PDF-') return { mimeType: 'application/pdf', isImage: false }
  const check = validateInvoiceImageFile({
    fileName,
    mimeType: mimeType ?? '',
    sizeBytes: buffer.byteLength,
    head: buffer.slice(0, 1024),
  })
  if (!check.ok) throw new Error(check.error)
  return { mimeType: check.mimeType, isImage: true }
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

/** 发票号码或附件哈希任一命中即视为重复（防同一图片换号重录）。 */
export async function findDuplicateInvoice(
  invoiceNumber: string | null,
  attachmentSha256: string,
): Promise<ParseUploadResult['duplicate']> {
  const r = await query<{
    id: string
    invoice_number: string
    deleted: boolean
    by_number: boolean
  }>(
    `SELECT id, invoice_number, (deleted_at IS NOT NULL) AS deleted,
            (invoice_number = $1) AS by_number
     FROM erp.incoming_invoices
     WHERE ($1::text IS NOT NULL AND invoice_number = $1)
        OR source_pdf_sha256 = $2
     ORDER BY by_number DESC
     LIMIT 1`,
    [invoiceNumber, attachmentSha256],
  )
  const row = r.rows[0]
  if (!row) return null
  return {
    id: row.id,
    invoiceNumber: row.invoice_number,
    deleted: row.deleted,
    basis: row.by_number ? 'number' : 'hash',
  }
}

/** 解析结果统一后处理：匹配供应商/自动匹配订单/查重/抬头校验（PDF 与图片共用）。 */
async function buildParseResult(
  parsed: ParsedIncomingInvoice,
  buffer: Uint8Array,
  extraction: ParseUploadResult['extraction'],
): Promise<ParseUploadResult> {
  const matchedSupplier = await matchSupplier(parsed)
  const classification = defaultClassification(Boolean(matchedSupplier))

  const orderMatch: OrderMatchResult = matchedSupplier
    ? rankOrderCandidates(await findOrderCandidates(matchedSupplier.id), {
        totalCents: parsed.totalCents,
        invoiceDate: parsed.invoiceDate,
      })
    : { candidates: [], autoMatched: null, confidence: null, basis: null }

  const hash = pdfSha256(buffer)
  const duplicate = await findDuplicateInvoice(parsed.invoiceNumber, hash)
  if (duplicate?.basis === 'hash') {
    parsed.warnings.push(
      `同一附件文件已录入（发票号码 ${duplicate.invoiceNumber}），保存会被拒绝（防重复）`,
    )
  }

  const company = await getCompanyIdentity()
  return {
    parsed,
    suggestedType: classification.type,
    // 图片 AI 提取一律 pending：核对保存后仍须管理员在台账确认，绝不自动确认
    defaultStatus: extraction?.engine === 'ai_image' ? 'pending' : classification.status,
    matchedSupplier,
    orderMatch,
    duplicate,
    pdfSha256: hash,
    extraction,
    company,
    buyerCheck: checkBuyerTitle(parsed.buyerName, parsed.buyerTaxNo, company),
  }
}

/** 上传解析（不落库）：PDF 文字层 → 解析 → 匹配/查重。 */
export async function parseUploadedInvoice(buffer: Uint8Array): Promise<ParseUploadResult> {
  assertPdf(buffer)
  const text = await extractPdfTextLines(buffer)
  const parsed = parseIncomingInvoiceText(text)
  return buildParseResult(parsed, buffer, {
    engine: 'pdf_text',
    model: null,
    fieldSources: {},
  })
}

/**
 * 发票图片 AI 提取（不落库）：魔数校验 → 视觉模型结构化抽取 →
 * 容错归一 → 与 PDF 相同的匹配/分类/查重/抬头校验。
 * 调用方须先校验管理员权限与隐私确认；未配置视觉模型明确报错。
 */
export async function parseUploadedInvoiceImage(
  buffer: Uint8Array,
  meta: { fileName: string; mimeType: string },
): Promise<ParseUploadResult> {
  const check = validateInvoiceImageFile({
    fileName: meta.fileName,
    mimeType: meta.mimeType,
    sizeBytes: buffer.byteLength,
    head: buffer.slice(0, 1024),
  })
  if (!check.ok) throw new Error(check.error)
  const { parsed, fieldSources, model } = await extractInvoiceFromImage(buffer, check.mimeType)
  return buildParseResult(parsed, buffer, {
    engine: 'ai_image',
    model,
    fieldSources,
  })
}

/** 按解析结果重新分类匹配（助手确认导入时服务端复核，不信任预览回传的匹配）。 */
export async function classifyParsedInvoice(parsed: ParsedIncomingInvoice): Promise<{
  suggestedType: IncomingInvoiceType
  matchedSupplier: MatchedSupplier | null
  orderMatch: OrderMatchResult
}> {
  const matchedSupplier = await matchSupplier(parsed)
  const classification = defaultClassification(Boolean(matchedSupplier))
  const orderMatch: OrderMatchResult = matchedSupplier
    ? rankOrderCandidates(await findOrderCandidates(matchedSupplier.id), {
        totalCents: parsed.totalCents,
        invoiceDate: parsed.invoiceDate,
      })
    : { candidates: [], autoMatched: null, confidence: null, basis: null }
  return { suggestedType: classification.type, matchedSupplier, orderMatch }
}

const lineSchema = z.object({
  itemName: z.string().trim().min(1),
  spec: z.string().trim().nullable().optional(),
  unit: z.string().trim().nullable().optional(),
  quantity: z.number().nullable().optional(), // 红字发票数量为负
  unitPrice: z.number().nonnegative().nullable().optional(),
  taxRate: z.number().min(0).max(1),
  taxExempt: z.boolean().optional(),
  amountCents: z.number().int(),
  taxCents: z.number().int(),
})

export const saveIncomingInvoiceSchema = z.object({
  invoiceNumber: z.string().trim().min(1),
  invoiceType: z.enum(['supplier', 'expense']),
  invoiceKind: z.enum(['special', 'ordinary', 'unknown']).default('unknown'),
  buyerTitleAck: z.boolean().optional(),
  pdfSha256: z.string().regex(/^[0-9a-f]{64}$/).nullable().optional(),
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

type PreparedSave = ReturnType<typeof validateInvoiceSave>

async function prepareSave(input: SaveIncomingInvoiceInput): Promise<PreparedSave> {
  const company = await getCompanyIdentity()
  const v = validateInvoiceSave(input, company, todayShanghai())
  if (v.errors.length > 0) throw new InvoiceValidationError(v.errors)
  return v
}

async function insertLines(
  client: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
  invoiceId: string,
  lines: SaveIncomingInvoiceInput['lines'],
) {
  for (const [i, line] of lines.entries()) {
    await client.query(
      `INSERT INTO erp.incoming_invoice_lines (
         invoice_id, line_no, item_name, spec, unit, quantity, unit_price,
         tax_rate, tax_exempt, amount_cents, tax_cents
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [invoiceId, i + 1, line.itemName, line.spec || null, line.unit || null,
       line.quantity ?? null, line.unitPrice ?? null, line.taxRate,
       line.taxExempt ?? false, line.amountCents, line.taxCents],
    )
  }
}

async function audit(
  client: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
  invoiceId: string, action: string, actorId: string, summary: string,
) {
  await client.query(
    'INSERT INTO erp.incoming_invoice_audit (invoice_id, action, actor_id, summary) VALUES ($1,$2,$3,$4)',
    [invoiceId, action, actorId, summary],
  )
}

function invoiceAuditFields(input: {
  invoiceNumber: string; invoiceType: string; invoiceKind: string; status: string
  sellerName: string; sellerTaxNo?: string | null; buyerName?: string | null
  buyerTaxNo?: string | null; invoiceDate: string; amountCents: number
  taxCents: number; totalCents: number; expenseCategory?: string | null
  supplierId?: string | null; orderId?: string | null; shipmentId?: string | null
  remark?: string | null; lines: unknown[]
}): Record<string, unknown> {
  return {
    invoiceNumber: input.invoiceNumber,
    invoiceType: input.invoiceType,
    invoiceKind: input.invoiceKind,
    status: input.status,
    sellerName: input.sellerName,
    sellerTaxNo: input.sellerTaxNo ?? null,
    buyerName: input.buyerName ?? null,
    buyerTaxNo: input.buyerTaxNo ?? null,
    invoiceDate: input.invoiceDate,
    amountCents: input.amountCents,
    taxCents: input.taxCents,
    totalCents: input.totalCents,
    expenseCategory: input.expenseCategory ?? null,
    supplierId: input.supplierId ?? null,
    orderId: input.orderId ?? null,
    shipmentId: input.shipmentId ?? null,
    remark: input.remark ?? null,
    lineCount: input.lines.length,
    // 明细行统一键形（缺失归一 null），避免 before(DB 行)/after(输入) 键缺失造成伪 diff
    lines: (input.lines as Array<Record<string, unknown>>).map((l) => ({
      itemName: l.itemName ?? null,
      spec: l.spec ?? null,
      unit: l.unit ?? null,
      quantity: l.quantity ?? null,
      unitPrice: l.unitPrice ?? null,
      taxRate: l.taxRate ?? null,
      taxExempt: l.taxExempt ?? false,
      amountCents: l.amountCents ?? null,
      taxCents: l.taxCents ?? null,
    })),
  }
}

/**
 * 核对保存（调用方须先校验管理员权限）。服务端重跑勾稽/抬头/日期等校验；
 * 附件哈希与解析时不一致拒绝保存。费用发票 pending；供应商发票未关联
 * 供应商 pending，关联后 confirmed。
 */
export async function saveIncomingInvoice(
  input: SaveIncomingInvoiceInput,
  pdf: { buffer: Uint8Array; fileName: string; mimeType?: string | null },
  createdBy: string,
  options?: { forcePending?: boolean; sourceLabel?: string },
): Promise<{ id: string; status: string }> {
  const attachment = assertInvoiceAttachment(pdf.buffer, pdf.fileName, pdf.mimeType)
  const hash = pdfSha256(pdf.buffer)
  if (input.pdfSha256 && input.pdfSha256 !== hash) {
    throw new InvoiceValidationError(['附件与解析的文件不一致（哈希校验失败），请重新上传核对'])
  }
  const v = await prepareSave(input)
  // 助手文件导入自动入队、图片 AI 提取：一律 pending 待管理员在台账核对确认，
  // AI 提取结果绝不自动确认；原图附件与哈希一并保存可预览/查重
  const status = options?.forcePending || attachment.isImage ? 'pending' : v.status
  try {
    return await withTransaction(async (client) => {
      const head = await client.query<{ id: string }>(
        `INSERT INTO erp.incoming_invoices (
           invoice_number, invoice_type, invoice_kind, status, seller_name, seller_tax_no,
           buyer_name, buyer_tax_no, buyer_title_abnormal, buyer_title_ack,
           is_red_letter, invoice_date, amount_cents, tax_cents, total_cents,
           expense_category, supplier_id, order_id, shipment_id,
           remark, source_file_name, source_pdf, source_pdf_size, source_pdf_sha256,
           source_mime_type, source_kind, created_by, updated_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$27)
         RETURNING id`,
        [
          input.invoiceNumber, input.invoiceType, input.invoiceKind, status,
          input.sellerName, input.sellerTaxNo || null,
          input.buyerName || null, input.buyerTaxNo || null,
          v.buyerCheck.abnormal, Boolean(input.buyerTitleAck), v.isRedLetter,
          input.invoiceDate, input.amountCents, input.taxCents, input.totalCents,
          input.invoiceType === 'expense' ? input.expenseCategory || '其他' : null,
          v.associations.supplierId, v.associations.orderId, v.associations.shipmentId,
          input.remark || null, pdf.fileName, Buffer.from(pdf.buffer),
          pdf.buffer.byteLength, hash, attachment.mimeType,
          attachment.isImage ? 'image_ai' : 'manual', createdBy,
        ],
      )
      const id = head.rows[0].id
      await insertLines(client, id, input.lines)
      await audit(client, id, 'create', createdBy,
        `${options?.sourceLabel ?? (attachment.isImage ? '图片AI提取录入' : '录入')}${input.invoiceType === 'expense' ? '费用' : '供应商'}发票，状态 ${status}` +
        (v.buyerCheck.abnormal ? `；抬头异常已确认（${v.buyerCheck.reasons.join('；')}）` : ''))
      await recordEntityAudit(client, {
        entityType: 'incoming_invoice',
        entityId: id,
        entityLabel: `发票 ${input.invoiceNumber}`,
        action: 'create',
        actorId: createdBy,
        orderId: v.associations.orderId,
        before: null,
        after: invoiceAuditFields({
          ...input,
          status,
          supplierId: v.associations.supplierId,
          orderId: v.associations.orderId,
          shipmentId: v.associations.shipmentId,
        }),
      })
      return { id, status }
    })
  } catch (e) {
    if (typeof e === 'object' && e !== null && 'code' in e &&
        (e as { code?: string }).code === '23505') {
      throw new DuplicateInvoiceError(input.invoiceNumber)
    }
    throw e
  }
}

export type IncomingInvoiceDetail = SaveIncomingInvoiceInput & {
  id: string
  status: string
  buyerTitleAbnormal: boolean
  isRedLetter: boolean
  deleted: boolean
  lines: (SaveIncomingInvoiceInput['lines'][number] & { spec: string | null; unit: string | null })[]
}

/** 编辑预填：头 + 明细（管理员编辑用）。 */
export async function getIncomingInvoiceDetail(id: string): Promise<IncomingInvoiceDetail | null> {
  const r = await query<Record<string, unknown>>(
    `SELECT id, invoice_number, invoice_type, invoice_kind, status, seller_name,
            seller_tax_no, buyer_name, buyer_tax_no, buyer_title_abnormal,
            buyer_title_ack, is_red_letter, invoice_date::text AS invoice_date,
            amount_cents::text, tax_cents::text, total_cents::text,
            expense_category, supplier_id, order_id, shipment_id, remark,
            (deleted_at IS NOT NULL) AS deleted
     FROM erp.incoming_invoices WHERE id = $1 LIMIT 1`,
    [id],
  )
  const h = r.rows[0]
  if (!h) return null
  const lr = await query<Record<string, unknown>>(
    `SELECT item_name, spec, unit, quantity::text, unit_price::text,
            tax_rate::text, tax_exempt, amount_cents::text, tax_cents::text
     FROM erp.incoming_invoice_lines WHERE invoice_id = $1 ORDER BY line_no`,
    [id],
  )
  return {
    id: h.id as string,
    invoiceNumber: h.invoice_number as string,
    invoiceType: h.invoice_type as IncomingInvoiceType,
    invoiceKind: h.invoice_kind as InvoiceKind,
    buyerTitleAck: Boolean(h.buyer_title_ack),
    status: h.status as string,
    sellerName: h.seller_name as string,
    sellerTaxNo: (h.seller_tax_no as string) ?? null,
    buyerName: (h.buyer_name as string) ?? null,
    buyerTaxNo: (h.buyer_tax_no as string) ?? null,
    buyerTitleAbnormal: Boolean(h.buyer_title_abnormal),
    isRedLetter: Boolean(h.is_red_letter),
    deleted: Boolean(h.deleted),
    invoiceDate: h.invoice_date as string,
    amountCents: Number(h.amount_cents),
    taxCents: Number(h.tax_cents),
    totalCents: Number(h.total_cents),
    expenseCategory: (h.expense_category as string) ?? null,
    supplierId: (h.supplier_id as string) ?? null,
    orderId: (h.order_id as string) ?? null,
    shipmentId: (h.shipment_id as string) ?? null,
    remark: (h.remark as string) ?? null,
    lines: lr.rows.map((l) => ({
      itemName: l.item_name as string,
      spec: (l.spec as string) ?? null,
      unit: (l.unit as string) ?? null,
      quantity: l.quantity !== null ? Number(l.quantity) : null,
      unitPrice: l.unit_price !== null ? Number(l.unit_price) : null,
      taxRate: Number(l.tax_rate),
      taxExempt: Boolean(l.tax_exempt),
      amountCents: Number(l.amount_cents),
      taxCents: Number(l.tax_cents),
    })),
  }
}

function diffSummary(before: IncomingInvoiceDetail, input: SaveIncomingInvoiceInput): string {
  const parts: string[] = []
  const cmp = (label: string, a: unknown, b: unknown) => {
    if (String(a ?? '') !== String(b ?? '')) parts.push(`${label}：${a ?? '空'} → ${b ?? '空'}`)
  }
  cmp('发票号码', before.invoiceNumber, input.invoiceNumber)
  cmp('类型', before.invoiceType, input.invoiceType)
  cmp('种类', before.invoiceKind, input.invoiceKind)
  cmp('销方', before.sellerName, input.sellerName)
  cmp('购方', before.buyerName, input.buyerName)
  cmp('开票日期', before.invoiceDate, input.invoiceDate)
  cmp('价税合计(分)', before.totalCents, input.totalCents)
  cmp('费用类别', before.expenseCategory, input.expenseCategory)
  cmp('关联供应商', before.supplierId, input.supplierId)
  cmp('关联订单', before.orderId, input.orderId)
  if (before.lines.length !== input.lines.length) {
    parts.push(`明细行数：${before.lines.length} → ${input.lines.length}`)
  }
  return parts.length ? parts.join('；') : '无关键字段变化（明细/备注等）'
}

/** 管理员编辑已保存发票：重跑全部校验，状态按规则重算，写审计摘要。 */
export async function updateIncomingInvoice(
  id: string,
  input: SaveIncomingInvoiceInput,
  updatedBy: string,
): Promise<{ status: string } | null> {
  const before = await getIncomingInvoiceDetail(id)
  if (!before || before.deleted) return null
  const v = await prepareSave(input)
  try {
    return await withTransaction(async (client) => {
      const headLock = await client.query<{ id: string }>(
        `SELECT id FROM erp.incoming_invoices WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
        [id],
      )
      if (!headLock.rows[0]) return null
      // 已有核销/退税关联时复核（第 5 批）：调低总额/税额、改供应商、
      // 改种类/状态不得使既有核销或抵扣超限失效
      const usage = await client.query<{ paid: string; linked_tax: string }>(
        `SELECT
           COALESCE((SELECT SUM(al.amount_cents) FROM erp.payment_allocations al
                     JOIN erp.payments p ON p.id = al.payment_id
                     WHERE al.incoming_invoice_id = $1 AND p.deleted_at IS NULL), 0)::text AS paid,
           COALESCE((SELECT SUM(ABS(l.allocated_tax_cents)) FROM erp.tax_rebate_invoice_links l
                     JOIN erp.tax_rebate_records r ON r.id = l.record_id
                     WHERE l.incoming_invoice_id = $1 AND r.deleted_at IS NULL), 0)::text AS linked_tax`,
        [id],
      )
      const paidCents = Number(usage.rows[0].paid)
      const linkedTaxCents = Number(usage.rows[0].linked_tax)
      if (paidCents > 0) {
        if (Math.abs(input.totalCents) < paidCents) {
          throw new Error(
            `发票价税合计不能低于已核销付款 ${(paidCents / 100).toFixed(2)}，请先调整核销`,
          )
        }
        if ((v.associations.supplierId ?? null) !== (before.supplierId ?? null)) {
          throw new Error('该发票已有付款核销，不能更换关联供应商；请先调整核销')
        }
      }
      if (linkedTaxCents > 0) {
        if (input.invoiceKind !== 'special' || v.status !== 'confirmed') {
          throw new Error('该发票已关联退税抵扣，不能改种类或状态；请先解除退税关联')
        }
        if (Math.abs(input.taxCents) < linkedTaxCents) {
          throw new Error(
            `发票税额不能低于已分配抵扣税额 ${(linkedTaxCents / 100).toFixed(2)}，请先调整退税关联`,
          )
        }
      }
      const r = await client.query(
        `UPDATE erp.incoming_invoices SET
           invoice_number=$2, invoice_type=$3, invoice_kind=$4, status=$5,
           seller_name=$6, seller_tax_no=$7, buyer_name=$8, buyer_tax_no=$9,
           buyer_title_abnormal=$10, buyer_title_ack=$11, is_red_letter=$12,
           invoice_date=$13, amount_cents=$14, tax_cents=$15, total_cents=$16,
           expense_category=$17, supplier_id=$18, order_id=$19, shipment_id=$20,
           remark=$21, updated_by=$22
         WHERE id=$1 AND deleted_at IS NULL`,
        [id, input.invoiceNumber, input.invoiceType, input.invoiceKind, v.status,
         input.sellerName, input.sellerTaxNo || null, input.buyerName || null,
         input.buyerTaxNo || null, v.buyerCheck.abnormal, Boolean(input.buyerTitleAck),
         v.isRedLetter, input.invoiceDate, input.amountCents, input.taxCents,
         input.totalCents,
         input.invoiceType === 'expense' ? input.expenseCategory || '其他' : null,
         v.associations.supplierId, v.associations.orderId, v.associations.shipmentId,
         input.remark || null, updatedBy],
      )
      if ((r.rowCount ?? 0) === 0) return null
      await client.query('DELETE FROM erp.incoming_invoice_lines WHERE invoice_id = $1', [id])
      await insertLines(client, id, input.lines)
      await audit(client, id, 'update', updatedBy, diffSummary(before, input))
      await recordEntityAudit(client, {
        entityType: 'incoming_invoice',
        entityId: id,
        entityLabel: `发票 ${input.invoiceNumber}`,
        action: 'update',
        actorId: updatedBy,
        orderId: v.associations.orderId ?? before.orderId,
        before: invoiceAuditFields(before),
        after: invoiceAuditFields({
          ...input,
          status: v.status,
          supplierId: v.associations.supplierId,
          orderId: v.associations.orderId,
          shipmentId: v.associations.shipmentId,
        }),
      })
      return { status: v.status }
    })
  } catch (e) {
    if (typeof e === 'object' && e !== null && 'code' in e &&
        (e as { code?: string }).code === '23505') {
      throw new DuplicateInvoiceError(input.invoiceNumber)
    }
    throw e
  }
}

export type IncomingInvoiceListItem = {
  id: string
  invoiceNumber: string
  invoiceType: IncomingInvoiceType
  invoiceKind: InvoiceKind
  buyerTitleAbnormal: boolean
  isRedLetter: boolean
  deleted: boolean
  status: string
  sellerName: string
  sellerTaxNo: string | null
  invoiceDate: string
  amountCents: number
  taxCents: number
  totalCents: number
  expenseCategory: string | null
  supplierName: string | null
  /** 原附件 MIME：application/pdf 或 image/jpeg|png|webp（图片 AI 提取） */
  sourceMimeType: string | null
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
  includeDeleted?: boolean
}

export async function listIncomingInvoices(filters: IncomingInvoiceFilters): Promise<{
  items: IncomingInvoiceListItem[]
  summary: {
    count: number; amountCents: number; taxCents: number; totalCents: number
    /** 可抵扣税额：仅增值税专用发票税额 */
    deductibleTaxCents: number
    /** 种类未补录（unknown）张数，其税额未计入可抵扣 */
    unknownKindCount: number
  }
}> {
  const where: string[] = filters.includeDeleted ? ['i.deleted_at IS NOT NULL'] : ['i.deleted_at IS NULL']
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
    params.push(`%${filters.keyword.replace(/[%_\\]/g, '\\$&')}%`)
    where.push(
      `(i.invoice_number ILIKE $${params.length} OR i.seller_name ILIKE $${params.length})`,
    )
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''

  const r = await query<{
    id: string
    invoice_number: string
    invoice_type: IncomingInvoiceType
    invoice_kind: InvoiceKind
    buyer_title_abnormal: boolean
    is_red_letter: boolean
    deleted: boolean
    status: string
    seller_name: string
    seller_tax_no: string | null
    invoice_date: string
    amount_cents: string
    tax_cents: string
    total_cents: string
    expense_category: string | null
    supplier_name: string | null
    source_mime_type: string | null
    order_code: string | null
    shipment_code: string | null
    has_pdf: boolean
    created_at: string
  }>(
    `SELECT i.id, i.invoice_number, i.invoice_type, i.invoice_kind, i.buyer_title_abnormal,
            i.is_red_letter, (i.deleted_at IS NOT NULL) AS deleted, i.status, i.seller_name,
            i.source_mime_type,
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
    invoiceKind: row.invoice_kind,
    buyerTitleAbnormal: row.buyer_title_abnormal,
    isRedLetter: row.is_red_letter,
    deleted: row.deleted,
    status: row.status,
    sellerName: row.seller_name,
    sellerTaxNo: row.seller_tax_no,
    invoiceDate: row.invoice_date,
    amountCents: Number(row.amount_cents),
    taxCents: Number(row.tax_cents),
    totalCents: Number(row.total_cents),
    expenseCategory: row.expense_category,
    supplierName: row.supplier_name,
    sourceMimeType: row.source_mime_type,
    orderCode: row.order_code,
    shipmentCode: row.shipment_code,
    hasPdf: row.has_pdf,
    createdAt: row.created_at,
  }))

  const sum = await query<{
    count: string; amount: string; tax: string; total: string
    deductible: string; unknown_kind: string
  }>(
    `SELECT count(*)::text AS count,
            coalesce(sum(i.amount_cents),0)::text AS amount,
            coalesce(sum(i.tax_cents),0)::text AS tax,
            coalesce(sum(i.total_cents),0)::text AS total,
            coalesce(sum(i.tax_cents) FILTER (WHERE i.invoice_kind = 'special'),0)::text AS deductible,
            count(*) FILTER (WHERE i.invoice_kind = 'unknown')::text AS unknown_kind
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
      deductibleTaxCents: Number(sum.rows[0].deductible),
      unknownKindCount: Number(sum.rows[0].unknown_kind),
    },
  }
}

/** 软删除（管理员）：保留数据与附件，可恢复，写审计。 */
export async function deleteIncomingInvoice(id: string, actorId: string): Promise<boolean> {
  return withTransaction(async (client) => {
    const cur = await client.query<{
      invoice_number: string; status: string; total_cents: string; order_id: string | null
    }>(
      `SELECT invoice_number, status, total_cents::text AS total_cents, order_id
       FROM erp.incoming_invoices WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
      [id],
    )
    if (!cur.rows[0]) return false
    const usage = await client.query<{ paid: string; linked: string }>(
      `SELECT
         COALESCE((SELECT SUM(al.amount_cents) FROM erp.payment_allocations al
                   JOIN erp.payments p ON p.id = al.payment_id
                   WHERE al.incoming_invoice_id = $1 AND p.deleted_at IS NULL), 0)::text AS paid,
         (SELECT COUNT(*) FROM erp.tax_rebate_invoice_links l
          JOIN erp.tax_rebate_records r ON r.id = l.record_id
          WHERE l.incoming_invoice_id = $1 AND r.deleted_at IS NULL)::text AS linked`,
      [id],
    )
    if (Number(usage.rows[0].paid) > 0 || Number(usage.rows[0].linked) > 0) {
      throw new Error('该发票已有付款核销或退税关联，不能删除；请先调整核销/解除关联')
    }
    await client.query(
      `UPDATE erp.incoming_invoices
       SET deleted_at = now(), deleted_by = $2, updated_by = $2
       WHERE id = $1 AND deleted_at IS NULL`,
      [id, actorId],
    )
    await audit(client, id, 'delete', actorId, `软删除发票 ${cur.rows[0].invoice_number}`)
    await recordEntityAudit(client, {
      entityType: 'incoming_invoice',
      entityId: id,
      entityLabel: `发票 ${cur.rows[0].invoice_number}`,
      action: 'delete',
      actorId,
      orderId: cur.rows[0].order_id,
      before: { deleted: false, status: cur.rows[0].status, totalCents: Number(cur.rows[0].total_cents) },
      after: { deleted: true, status: cur.rows[0].status, totalCents: Number(cur.rows[0].total_cents) },
    })
    return true
  })
}

export async function restoreIncomingInvoice(id: string, actorId: string): Promise<boolean> {
  return withTransaction(async (client) => {
    const cur = await client.query<{
      invoice_number: string; status: string; total_cents: string; order_id: string | null
    }>(
      `SELECT invoice_number, status, total_cents::text AS total_cents, order_id
       FROM erp.incoming_invoices WHERE id = $1 AND deleted_at IS NOT NULL FOR UPDATE`,
      [id],
    )
    if (!cur.rows[0]) return false
    await client.query(
      `UPDATE erp.incoming_invoices
       SET deleted_at = NULL, deleted_by = NULL, updated_by = $2
       WHERE id = $1 AND deleted_at IS NOT NULL`,
      [id, actorId],
    )
    await audit(client, id, 'restore', actorId, `恢复发票 ${cur.rows[0].invoice_number}`)
    await recordEntityAudit(client, {
      entityType: 'incoming_invoice',
      entityId: id,
      entityLabel: `发票 ${cur.rows[0].invoice_number}`,
      action: 'restore',
      actorId,
      orderId: cur.rows[0].order_id,
      before: { deleted: true, status: cur.rows[0].status, totalCents: Number(cur.rows[0].total_cents) },
      after: { deleted: false, status: cur.rows[0].status, totalCents: Number(cur.rows[0].total_cents) },
    })
    return true
  })
}

/**
 * 管理员确认待确认发票：pending → confirmed。
 * 供应商发票未关联供应商时拒绝确认（先编辑关联供应商）。
 */
export async function confirmIncomingInvoice(id: string, actorId: string): Promise<boolean> {
  return withTransaction(async (client) => {
    const cur = await client.query<{
      invoice_type: string; supplier_id: string | null; status: string
      invoice_number: string; order_id: string | null; total_cents: string
    }>(
      `SELECT invoice_type, supplier_id, status, invoice_number, order_id,
              total_cents::text AS total_cents
       FROM erp.incoming_invoices WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
      [id],
    )
    const row = cur.rows[0]
    if (!row || row.status !== 'pending') return false
    if (row.invoice_type === 'supplier' && !row.supplier_id) {
      throw new InvoiceValidationError(['供应商发票未关联供应商，不能确认，请先编辑关联'])
    }
    await client.query(
      `UPDATE erp.incoming_invoices SET status = 'confirmed', updated_by = $2 WHERE id = $1`,
      [id, actorId],
    )
    await audit(client, id, 'confirm', actorId, '确认待确认发票')
    await recordEntityAudit(client, {
      entityType: 'incoming_invoice',
      entityId: id,
      entityLabel: `发票 ${row.invoice_number}`,
      action: 'confirm',
      actorId,
      orderId: row.order_id,
      before: { status: row.status, totalCents: Number(row.total_cents) },
      after: { status: 'confirmed', totalCents: Number(row.total_cents) },
    })
    return true
  })
}

export async function getIncomingInvoicePdf(
  id: string,
): Promise<{ buffer: Buffer; fileName: string; mimeType: string } | null> {
  const r = await query<{
    source_pdf: Buffer | null
    source_file_name: string | null
    source_mime_type: string | null
  }>(
    'SELECT source_pdf, source_file_name, source_mime_type FROM erp.incoming_invoices WHERE id = $1 LIMIT 1',
    [id],
  )
  const row = r.rows[0]
  if (!row?.source_pdf) return null
  // 存量附件无 mime 记录时按魔数兜底识别，识别不出按 PDF
  const imageKind = detectInvoiceImageKind(row.source_pdf.subarray(0, 16))
  const mimeType =
    row.source_mime_type || (imageKind ? INVOICE_IMAGE_MIME[imageKind] : 'application/pdf')
  const ext = mimeType === 'image/jpeg' ? 'jpg' : mimeType.split('/')[1] || 'pdf'
  return {
    buffer: row.source_pdf,
    fileName: row.source_file_name || `invoice.${ext}`,
    mimeType,
  }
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
       WHERE status::text NOT IN ('cancelled', 'merged')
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
