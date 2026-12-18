import 'server-only'

import { createHash } from 'node:crypto'
import { inflateRawSync } from 'node:zlib'

import {
  IMPORT_ENTITY_LABELS,
  IMPORT_FIELDS,
  IMPORT_MAX_COLS,
  IMPORT_MAX_ROWS,
  buildFailureCsv,
  decodeTextBytes,
  decodeXmlEntities,
  detectEntity,
  importPermissionDenial,
  looksLikeInvoiceText,
  mapHeaders,
  parseCsv,
  parseImportAmountCents,
  parseSpreadsheetMl,
  validateImportBatch,
  validateImportFile,
  validateImportRows,
  type ImportEntity,
  type ImportRowResult,
} from '@/lib/assistant-file-import'
import { query } from '@/lib/db'
import { invoiceImageImportDenial } from '@/lib/incoming-invoice-image'
import type { ParsedIncomingInvoice } from '@/lib/incoming-invoice-parse'
import { logServerError } from '@/lib/server-errors'
import type { SmartParseResult } from '@/lib/smart-order-entry'

import { savePayment } from './ar-ap'
import { getCurrentUser } from './auth'
import { createCustomer } from './customers'
import {
  classifyParsedInvoice,
  DuplicateInvoiceError,
  findDuplicateInvoice,
  InvoiceValidationError,
  parseUploadedInvoice,
  parseUploadedInvoiceImage,
  saveIncomingInvoice,
  type ParseUploadResult,
} from './incoming-invoices'
import { extractPdfTextLines } from './incoming-invoice-pdf'
import { createOrder } from './orders'
import { parseSmartOrderEntry } from './smart-order-entry'
import { createSupplier } from './suppliers'
import { ORDER_FILE_CATEGORY_LABELS, type OrderFileCategory } from '@/lib/order-files'
import {
  categoryFromText,
  resolveScopeFromText,
  scopeOptionsFromBom,
  type BomComponentLike,
} from '@/lib/order-file-scope'
import { uploadOrderFiles } from './order-files'
import { withAuditContext } from './entity-audit'
import type { SupplierCategory } from './supplier-meta'

/**
 * AI 助手文件导入服务端：上传只解析出预览（绝不写库），用户确认后才执行。
 * 分流：电子发票 PDF → 进项发票待确认队列；合同/订单文本 → 智能录入草稿；
 * Excel/CSV → 表头映射到客户/供应商/收付款/订单，逐行校验后批量导入。
 * xlsx/docx 用自研 ZIP+XML 解析（无新依赖），带解压炸弹上限。
 */

export type ImportUploadFile = {
  fileName: string
  mimeType: string
  buffer: Uint8Array
}

export type ImportPreviewItem = {
  fileName: string
  sizeBytes: number
  sha256: string
  route: 'invoice' | 'order_draft' | 'table' | 'order_file' | 'error'
  message: string
  warnings: string[]
  invoice: {
    invoiceNumber: string | null
    sellerName: string | null
    invoiceDate: string | null
    totalCents: number | null
    suggestedType: 'supplier' | 'expense'
    matchedSupplierName: string | null
    duplicate: boolean
    buyerAbnormal: boolean
    buyerReasons: string[]
    missingCore: string[]
    permissionDenied: string | null
    /** pdf_text = 电子发票 PDF；ai_image = 图片 AI 提取（字段逐项标注来源） */
    extractionEngine: 'pdf_text' | 'ai_image'
    fieldSources: Record<string, string>
    /** 图片提取的完整解析结果，确认时回传（服务端按文件哈希+校验复核，不重复调用模型） */
    parsed: ParsedIncomingInvoice | null
  } | null
  draft: SmartParseResult | null
  orderFile: {
    orderId: string
    orderCode: string
    category: OrderFileCategory
    categoryLabel: string
    componentId: string | null
    scopeLabel: string
  } | null
  table: {
    entity: ImportEntity
    entityLabel: string
    headers: string[]
    mapping: Record<string, number>
    rowCount: number
    sampleRows: string[][]
    rows: ImportRowResult[]
    errorRowNos: number[]
    duplicateRowNos: number[]
    dbDuplicateRowNos: number[]
    unmappedRequired: string[]
    permissionDenied: string | null
  } | null
}

export type ImportConfirmItem = {
  sha256: string
  action: 'invoice' | 'table' | 'order_file'
  entity?: ImportEntity
  mapping?: Record<string, number>
  skipRowNos?: number[]
  buyerTitleAck?: boolean
  /** 图片发票：隐私确认（图片发送给视觉模型）+ 预览提取结果回传 */
  aiPrivacyAck?: boolean
  invoiceParsed?: ParsedIncomingInvoice
  orderId?: string
  componentId?: string | null
  category?: OrderFileCategory
}

export type ImportConfirmResultItem = {
  fileName: string
  ok: boolean
  message: string
  imported: number
  skipped: number
  failed: number
  rowResults: Array<{ rowNo: number; ok: boolean; message: string }>
  failureCsv: string | null
  links: Array<{ href: string; label: string }>
}

function sha256(buffer: Uint8Array): string {
  return createHash('sha256').update(buffer).digest('hex')
}

function todayShanghai(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' })
}

// ─── ZIP 读取（xlsx/docx 容器，防解压炸弹） ──────────────────────────────────

const ZIP_MAX_ENTRIES = 200
const ZIP_MAX_UNCOMPRESSED = 50 * 1024 * 1024

export function unzipEntries(buffer: Uint8Array): Map<string, Uint8Array> {
  const buf = Buffer.from(buffer)
  // 找 End of Central Directory
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65536); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('文件不是有效的 Office 文档（ZIP 结构损坏）')
  const count = buf.readUInt16LE(eocd + 10)
  if (count > ZIP_MAX_ENTRIES) throw new Error('Office 文档内文件过多，已拒绝解析')
  let offset = buf.readUInt32LE(eocd + 16)
  const entries = new Map<string, Uint8Array>()
  let totalUncompressed = 0
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) throw new Error('Office 文档结构损坏')
    const method = buf.readUInt16LE(offset + 10)
    const compressedSize = buf.readUInt32LE(offset + 20)
    const uncompressedSize = buf.readUInt32LE(offset + 24)
    const nameLen = buf.readUInt16LE(offset + 28)
    const extraLen = buf.readUInt16LE(offset + 30)
    const commentLen = buf.readUInt16LE(offset + 32)
    const localOffset = buf.readUInt32LE(offset + 42)
    const name = buf.subarray(offset + 46, offset + 46 + nameLen).toString('utf8')
    totalUncompressed += uncompressedSize
    if (totalUncompressed > ZIP_MAX_UNCOMPRESSED) {
      throw new Error('Office 文档解压后超过 50MB 上限，已拒绝解析')
    }
    if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('Office 文档结构损坏')
    const localNameLen = buf.readUInt16LE(localOffset + 26)
    const localExtraLen = buf.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const compressed = buf.subarray(dataStart, dataStart + compressedSize)
    let data: Uint8Array
    if (method === 0) data = new Uint8Array(compressed)
    else if (method === 8) data = inflateRawSync(compressed, { maxOutputLength: ZIP_MAX_UNCOMPRESSED })
    else throw new Error(`Office 文档压缩方式 ${method} 不支持`)
    if (data.byteLength !== uncompressedSize && uncompressedSize !== 0xffffffff) {
      // 大小不一致仍以实际解压为准，不阻断
    }
    entries.set(name, data)
    offset += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

function xmlText(entries: Map<string, Uint8Array>, name: string): string | null {
  const data = entries.get(name)
  return data ? new TextDecoder().decode(data) : null
}

/** docx → 纯文本（段落换行，表格单元格以制表符分隔）。 */
export function extractDocxText(buffer: Uint8Array): string {
  const entries = unzipEntries(buffer)
  const xml = xmlText(entries, 'word/document.xml')
  if (!xml) throw new Error('Word 文档缺少正文（word/document.xml），无法解析')
  const text = xml
    .replace(/<w:tab\b[^>]*\/>/g, '\t')
    .replace(/<\/w:tc>/g, '\t')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<\/w:tr>/g, '\n')
    .replace(/<[^>]+>/g, '')
  return decodeXmlEntities(text)
    .split('\n')
    .map((l) => l.replace(/\t+$/g, '').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? ''
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

/** xlsx → 第一个工作表二维表（共享字符串/内联字符串/数字/布尔）。 */
export function extractXlsxRows(buffer: Uint8Array): string[][] {
  const entries = unzipEntries(buffer)
  const shared: string[] = []
  const sharedXml = xmlText(entries, 'xl/sharedStrings.xml')
  if (sharedXml) {
    for (const m of sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
      const parts = [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) =>
        decodeXmlEntities(t[1]),
      )
      shared.push(parts.join(''))
    }
  }
  const sheetNames = [...entries.keys()]
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    .sort()
  if (sheetNames.length === 0) throw new Error('Excel 文件缺少工作表，无法解析')
  const sheetXml = xmlText(entries, sheetNames[0])!
  const rows: string[][] = []
  for (const rm of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>|<row\b[^>]*\/>/g)) {
    const inner = rm[1] ?? ''
    const cells: string[] = []
    for (const cm of inner.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/g)) {
      const attrs = cm[1] ?? cm[3] ?? ''
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1]
      const col = ref ? columnIndex(ref) : cells.length
      while (cells.length < col) cells.push('')
      const type = /\bt="([^"]+)"/.exec(attrs)?.[1]
      const body = cm[2] ?? ''
      let value = ''
      if (type === 'inlineStr') {
        value = [...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)]
          .map((t) => decodeXmlEntities(t[1]))
          .join('')
      } else {
        const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? ''
        if (type === 's') value = shared[Number(v)] ?? ''
        else if (type === 'b') value = v === '1' ? 'TRUE' : 'FALSE'
        else value = decodeXmlEntities(v)
      }
      cells[col] = value
    }
    if (cells.some((c) => c.trim() !== '')) rows.push(cells)
  }
  return rows
}

/** 表格文件 → 二维表（xlsx/xls/csv）。二进制 .xls 明确引导另存。 */
export function extractTableRows(kind: string, buffer: Uint8Array): string[][] {
  if (kind === 'xlsx') return extractXlsxRows(buffer)
  if (kind === 'csv') return parseCsv(decodeTextBytes(buffer))
  if (kind === 'xls') {
    const text = decodeTextBytes(buffer)
    if (text.trimStart().startsWith('<?xml') || text.includes('<Workbook')) {
      return parseSpreadsheetMl(text)
    }
    throw new Error(
      '旧版二进制 .xls 暂不支持直接解析，请在 Excel 里另存为 .xlsx 或 .csv 后再上传',
    )
  }
  throw new Error('该文件不是表格')
}

// ─── 预览 ────────────────────────────────────────────────────────────────────

async function dbDuplicateRowNos(
  entity: ImportEntity,
  rows: ImportRowResult[],
): Promise<number[]> {
  const dup: number[] = []
  try {
    if (entity === 'customer' || entity === 'supplier') {
      const table = entity === 'customer' ? 'erp.customers' : 'erp.suppliers'
      const codes = rows.map((r) => r.values.code).filter(Boolean)
      if (codes.length === 0) return dup
      const r = await query<{ code: string }>(
        `SELECT code FROM ${table} WHERE lower(code) = ANY($1::text[])`,
        [codes.map((c) => c.toLowerCase())],
      )
      const existing = new Set(r.rows.map((x) => x.code.toLowerCase()))
      for (const row of rows) {
        if (row.values.code && existing.has(row.values.code.toLowerCase())) dup.push(row.rowNo)
      }
    } else if (entity === 'payment') {
      const refs = rows.map((r) => r.values.referenceNo).filter(Boolean)
      if (refs.length === 0) return dup
      const r = await query<{ reference_no: string }>(
        `SELECT reference_no FROM erp.payments
         WHERE deleted_at IS NULL AND lower(reference_no) = ANY($1::text[])`,
        [refs.map((c) => c.toLowerCase())],
      )
      const existing = new Set(r.rows.map((x) => x.reference_no.toLowerCase()))
      for (const row of rows) {
        if (row.values.referenceNo && existing.has(row.values.referenceNo.toLowerCase())) {
          dup.push(row.rowNo)
        }
      }
    } else if (entity === 'order') {
      const pos = rows.map((r) => r.values.poNumber).filter(Boolean)
      if (pos.length === 0) return dup
      const r = await query<{ po_number: string }>(
        `SELECT po_number FROM erp.orders WHERE lower(po_number) = ANY($1::text[])`,
        [pos.map((c) => c.toLowerCase())],
      )
      const existing = new Set(r.rows.map((x) => x.po_number.toLowerCase()))
      for (const row of rows) {
        if (row.values.poNumber && existing.has(row.values.poNumber.toLowerCase())) {
          dup.push(row.rowNo)
        }
      }
    }
  } catch (e) {
    logServerError('assistant import db duplicate check', e)
  }
  return dup
}

function buildTablePreview(
  grid: string[][],
  isAdmin: boolean,
  entityOverride?: ImportEntity,
  mappingOverride?: Record<string, number>,
): ImportPreviewItem['table'] {
  if (grid.length === 0) throw new Error('表格为空，没有可导入的行')
  const headers = grid[0].slice(0, IMPORT_MAX_COLS).map((h) => h.trim())
  const dataRows = grid.slice(1, 1 + IMPORT_MAX_ROWS)
  const detected = detectEntity(headers)
  const entity = entityOverride ?? detected.entity
  const mapping = mappingOverride ?? (entityOverride ? mapHeaders(entity, headers) : detected.mapping)
  const rows = validateImportRows(entity, dataRows, mapping, todayShanghai())
  return {
    entity,
    entityLabel: IMPORT_ENTITY_LABELS[entity],
    headers,
    mapping,
    rowCount: dataRows.length,
    sampleRows: dataRows.slice(0, 5),
    rows,
    errorRowNos: rows.filter((r) => r.errors.length > 0).map((r) => r.rowNo),
    duplicateRowNos: rows.filter((r) => r.duplicateInFile).map((r) => r.rowNo),
    dbDuplicateRowNos: [],
    unmappedRequired: IMPORT_FIELDS[entity]
      .filter((f) => f.required && mapping[f.key] === undefined)
      .map((f) => f.label),
    permissionDenied: importPermissionDenial(entity, isAdmin),
  }
}


function invoicePreviewItem(
  base: ImportPreviewItem,
  result: ParseUploadResult,
  isAdmin: boolean,
): ImportPreviewItem {
  const p = result.parsed
  const missingCore = [
    !p.invoiceNumber && '发票号码',
    !p.invoiceDate && '开票日期',
    !p.sellerName && '销方名称',
    p.amountCents === null && '合计金额',
    p.taxCents === null && '合计税额',
    p.totalCents === null && '价税合计',
    p.lines.length === 0 && '明细行',
  ].filter(Boolean) as string[]
  const isImage = result.extraction?.engine === 'ai_image'
  return {
    ...base,
    route: 'invoice',
    message: isImage
      ? `AI 已从发票图片提取（${result.suggestedType === 'supplier' ? '供应商发票' : '费用发票'}），字段均为 AI 提取请核对；确认后进入待确认队列，不会自动确认。`
      : `识别为电子发票（${result.suggestedType === 'supplier' ? '供应商发票' : '费用发票'}），确认后进入进项发票待确认队列，管理员在台账核对后确认。`,
    warnings: p.warnings,
    invoice: {
      invoiceNumber: p.invoiceNumber,
      sellerName: p.sellerName,
      invoiceDate: p.invoiceDate,
      totalCents: p.totalCents,
      suggestedType: result.suggestedType,
      matchedSupplierName: result.matchedSupplier?.name ?? null,
      duplicate: Boolean(result.duplicate),
      buyerAbnormal: result.buyerCheck.abnormal,
      buyerReasons: result.buyerCheck.reasons,
      missingCore,
      permissionDenied: importPermissionDenial('invoice', isAdmin),
      extractionEngine: result.extraction?.engine ?? 'pdf_text',
      fieldSources: result.extraction?.fieldSources ?? {},
      parsed: isImage ? p : null,
    },
  }
}


const ORDER_FILE_INTENT_RE = /文稿|图稿|刀模|打样|客户确认稿|artwork|die[- ]?line/i

async function orderFilePreview(
  base: ImportPreviewItem,
  file: ImportUploadFile,
  contextText: string,
): Promise<ImportPreviewItem> {
  const codeMatch = contextText.match(/ORD[- ]?\d{4}[- ]?\d{3,}/i)
  if (!codeMatch) {
    return {
      ...base,
      message: '识别为订单文稿，但没说清是哪个订单。请在输入框写订单号+游戏名+部件（如「ORD-2026-0001 游戏A 卡牌图稿」）再上传，未写入任何数据。',
    }
  }
  const code = codeMatch[0].replace(/\s+/g, '-').toUpperCase()
  const r = await query<{ id: string; code: string; components: { items?: BomComponentLike[] } }>(
    'SELECT id, code, components FROM erp.orders WHERE upper(code) = $1', [code])
  const order = r.rows[0]
  if (!order) return { ...base, message: `没找到订单 ${code}，请核对订单号后重新上传，未写入任何数据。` }
  const options = scopeOptionsFromBom(order.components?.items ?? [])
  const scope = resolveScopeFromText(contextText, options)
  const category = categoryFromText(contextText)
  return {
    ...base,
    route: 'order_file',
    message: scope
      ? `识别为订单文稿：将归到 ${order.code} · ${scope.productName ?? '游戏'} / ${scope.label}（${ORDER_FILE_CATEGORY_LABELS[category]}），确认后才写入。`
      : `识别为订单文稿：将归到 ${order.code} 的未归属组（没说清游戏/部件，确认后可在订单页指派），类别 ${ORDER_FILE_CATEGORY_LABELS[category]}。`,
    warnings: scope ? [] : ['游戏/部件未识别清楚，已进未归属，不会乱归到某个部件'],
    orderFile: {
      orderId: order.id,
      orderCode: order.code,
      category,
      categoryLabel: ORDER_FILE_CATEGORY_LABELS[category],
      componentId: scope?.componentId ?? null,
      scopeLabel: scope ? `${scope.productName ?? '游戏'} / ${scope.label}` : '未归属',
    },
  }
}

async function previewOne(
  file: ImportUploadFile,
  isAdmin: boolean,
  override?: { entity?: ImportEntity },
  aiPrivacyAck = false,
  contextText = '',
): Promise<ImportPreviewItem> {
  const base: ImportPreviewItem = {
    fileName: file.fileName,
    sizeBytes: file.buffer.byteLength,
    sha256: sha256(file.buffer),
    route: 'error',
    message: '',
    warnings: [],
    invoice: null,
    draft: null,
    orderFile: null,
    table: null,
  }
  const check = validateImportFile({
    fileName: file.fileName,
    mimeType: file.mimeType,
    sizeBytes: file.buffer.byteLength,
    head: file.buffer.slice(0, 1024),
  })
  if (!check.ok) return { ...base, message: check.error }
  try {
    // 设计文稿（AI/PSD 等）或一句话里明说订单文稿 → 按游戏/部件归属预览
    if (check.kind === 'order_file' || ORDER_FILE_INTENT_RE.test(contextText)) {
      return await orderFilePreview(base, file, contextText)
    }
    if (check.kind === 'image') {
      // 图片含税号金额且要发给视觉模型：非管理员/未确认隐私时不调用模型
      const denial = invoiceImageImportDenial(isAdmin, aiPrivacyAck)
      if (denial) return { ...base, message: denial }
      const result = await parseUploadedInvoiceImage(file.buffer, {
        fileName: file.fileName,
        mimeType: file.mimeType,
      })
      return invoicePreviewItem(base, result, isAdmin)
    }
    if (check.kind === 'pdf') {
      const text = await extractPdfTextLines(file.buffer)
      if (looksLikeInvoiceText(text)) {
        const result = await parseUploadedInvoice(file.buffer)
        return invoicePreviewItem(base, result, isAdmin)
      }
      const draft = await parseSmartOrderEntry({ text: text.slice(0, 20_000) })
      return {
        ...base,
        route: 'order_draft',
        message: '识别为合同/订单文本，已生成订单草稿（未保存），点「去确认草稿」核对后手动保存。',
        warnings: draft.warnings,
        draft,
      }
    }
    if (check.kind === 'docx' || check.kind === 'text') {
      const text =
        check.kind === 'docx' ? extractDocxText(file.buffer) : decodeTextBytes(file.buffer)
      if (!text.trim()) throw new Error('文件没有可提取的文本内容')
      // 文本若是带表头的多行表格（制表符/逗号分隔），优先按表格导入
      const grid = parseCsv(text)
      if (grid.length >= 2 && grid[0].length >= 2) {
        const detected = detectEntity(grid[0])
        const requiredHit = IMPORT_FIELDS[detected.entity].filter(
          (f) => f.required && detected.mapping[f.key] !== undefined,
        ).length
        if (requiredHit >= 2) {
          const table = buildTablePreview(grid, isAdmin, override?.entity)
          table!.dbDuplicateRowNos = await dbDuplicateRowNos(table!.entity, table!.rows)
          return {
            ...base,
            route: 'table',
            message: `识别为${table!.entityLabel}表格，共 ${table!.rowCount} 行，确认映射后批量导入。`,
            table,
          }
        }
      }
      const draft = await parseSmartOrderEntry({ text: text.slice(0, 20_000) })
      return {
        ...base,
        route: 'order_draft',
        message: '已按合同/订单文本生成订单草稿（未保存），点「去确认草稿」核对后手动保存。',
        warnings: draft.warnings,
        draft,
      }
    }
    const grid = extractTableRows(check.kind, file.buffer)
    const table = buildTablePreview(grid, isAdmin, override?.entity)
    table!.dbDuplicateRowNos = await dbDuplicateRowNos(table!.entity, table!.rows)
    const warnings: string[] = []
    if (grid.length - 1 > IMPORT_MAX_ROWS) {
      warnings.push(`表格超过 ${IMPORT_MAX_ROWS} 行，本次只预览前 ${IMPORT_MAX_ROWS} 行，请拆分导入`)
    }
    return {
      ...base,
      route: 'table',
      message: `识别为${table!.entityLabel}表格，共 ${table!.rowCount} 行，确认映射后批量导入。`,
      warnings,
      table,
    }
  } catch (e) {
    return { ...base, message: e instanceof Error ? e.message : '解析失败，未写入任何数据' }
  }
}

/** 上传预览：只解析不写库。 */
export async function previewAssistantImport(
  files: ImportUploadFile[],
  overrides?: Array<{ entity?: ImportEntity } | undefined>,
  opts?: { aiPrivacyAck?: boolean; contextText?: string },
): Promise<ImportPreviewItem[]> {
  const user = await getCurrentUser()
  if (!user) throw new Error('UNAUTHORIZED')
  const batchError = validateImportBatch(
    files.map((f) => ({ fileName: f.fileName, sizeBytes: f.buffer.byteLength })),
  )
  if (batchError) throw new Error(batchError)
  const isAdmin = user.role === 'admin'
  const items: ImportPreviewItem[] = []
  for (const [i, file] of files.entries()) items.push(await previewOne(file, isAdmin, overrides?.[i], opts?.aiPrivacyAck, opts?.contextText ?? ''))
  return items
}

// ─── 确认导入 ────────────────────────────────────────────────────────────────

async function auditImport(input: {
  actorId: string
  fileName: string
  sha256: string
  target: string
  rowCount: number
  imported: number
  skipped: number
  failed: number
  summary: string
}): Promise<string | null> {
  try {
    await query(
      `INSERT INTO erp.assistant_file_import_audit
         (actor_id, file_name, file_sha256, target, row_count, imported_count,
          skipped_count, failed_count, summary)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        input.actorId, input.fileName, input.sha256, input.target, input.rowCount,
        input.imported, input.skipped, input.failed, input.summary,
      ],
    )
    return null
  } catch (e) {
    logServerError('assistant import audit', e)
    return '审计记录写入失败（可能迁移 0035 未跑），导入结果本身不受影响'
  }
}

async function findPartyId(
  direction: 'in' | 'out',
  partyName: string,
): Promise<string | null> {
  const table = direction === 'in' ? 'erp.customers' : 'erp.suppliers'
  const r = await query<{ id: string }>(
    `SELECT id FROM ${table}
     WHERE active = true AND (lower(code) = lower($1) OR name = $1)
     LIMIT 2`,
    [partyName],
  )
  return r.rows.length === 1 ? r.rows[0].id : null
}

async function importTableRows(input: {
  entity: ImportEntity
  grid: string[][]
  mapping: Record<string, number>
  skipRowNos: Set<number>
  userId: string
}): Promise<{
  imported: number
  skipped: number
  rowResults: ImportConfirmResultItem['rowResults']
  failures: Array<{ cells: string[]; reason: string }>
}> {
  const { entity, grid, mapping, skipRowNos, userId } = input
  const dataRows = grid.slice(1, 1 + IMPORT_MAX_ROWS)
  const rows = validateImportRows(entity, dataRows, mapping, todayShanghai())
  const dbDup = new Set(await dbDuplicateRowNos(entity, rows))
  const rowResults: ImportConfirmResultItem['rowResults'] = []
  const failures: Array<{ cells: string[]; reason: string }> = []
  let imported = 0
  let skipped = 0
  for (const [i, row] of rows.entries()) {
    const cells = dataRows[i]
    const fail = (reason: string) => {
      rowResults.push({ rowNo: row.rowNo, ok: false, message: reason })
      failures.push({ cells, reason })
    }
    if (skipRowNos.has(row.rowNo)) {
      skipped++
      rowResults.push({ rowNo: row.rowNo, ok: false, message: '已按勾选跳过' })
      continue
    }
    if (row.errors.length > 0) {
      fail(row.errors.join('；'))
      continue
    }
    if (row.duplicateInFile) {
      skipped++
      rowResults.push({ rowNo: row.rowNo, ok: false, message: '文件内重复行，已跳过' })
      continue
    }
    if (dbDup.has(row.rowNo)) {
      skipped++
      rowResults.push({ rowNo: row.rowNo, ok: false, message: '系统中已存在相同记录，已跳过' })
      continue
    }
    const v = row.values
    try {
      if (entity === 'customer') {
        const r = await createCustomer({
          code: v.code, name: v.name,
          contactPerson: v.contactPerson || null, phone: v.phone || null,
          email: v.email || null, country: v.country || null, notes: v.notes || null,
        })
        if (!r.ok) throw new Error(r.errors.map((e) => e.message).join('；'))
        rowResults.push({ rowNo: row.rowNo, ok: true, message: `客户「${v.name}」已导入` })
      } else if (entity === 'supplier') {
        const r = await createSupplier({
          code: v.code, name: v.name,
          category: (v.category || 'other') as SupplierCategory,
          taxRegistrationNo: v.taxRegistrationNo || null,
          contactPerson: v.contactPerson || null, phone: v.phone || null,
          email: v.email || null, country: v.country || null,
          rating: v.rating ? Number(v.rating) : null, notes: v.notes || null,
        })
        if (!r.ok) throw new Error(r.errors.map((e) => e.message).join('；'))
        rowResults.push({ rowNo: row.rowNo, ok: true, message: `供应商「${v.name}」已导入` })
      } else if (entity === 'payment') {
        const direction = v.direction as 'in' | 'out'
        const partyId = await findPartyId(direction, v.partyName)
        if (!partyId) {
          throw new Error(
            `找不到${direction === 'in' ? '客户' : '供应商'}「${v.partyName}」（按编码或名称精确匹配），请先建档或修正名称`,
          )
        }
        await savePayment(
          {
            direction,
            customerId: direction === 'in' ? partyId : null,
            supplierId: direction === 'out' ? partyId : null,
            amountCents: parseImportAmountCents(v.amount)!,
            currency: v.currency,
            paidOn: v.paidOn,
            method: v.method || '银行转账',
            referenceNo: v.referenceNo || null,
            note: v.note || 'AI 助手文件导入',
            allocations: [],
          },
          userId,
        )
        rowResults.push({
          rowNo: row.rowNo, ok: true,
          message: `${direction === 'in' ? '收款' : '付款'} ${v.currency} ${v.amount} 已导入（未核销，去应收应付核销）`,
        })
      } else {
        const customerId = await findPartyId('in', v.customerName)
        if (!customerId) throw new Error(`找不到客户「${v.customerName}」，请先建档或修正名称`)
        const text = [
          `给客户${v.customerName}，创建订单，游戏名称：${v.productName}，${v.sets}套`,
          v.specText,
          v.amount ? `金额 ${v.currency} ${v.amount}` : '',
          v.expectedShipDate ? `预计出货 ${v.expectedShipDate}` : '',
          v.poNumber ? `PO ${v.poNumber}` : '',
        ].filter(Boolean).join('，')
        const draft = await parseSmartOrderEntry({ text, customerId })
        const products = draft.products?.length ? draft.products : draft.product ? [draft.product] : []
        const components = products.flatMap((prod, pi) =>
          prod.components.map((c) => ({
            type: c.type,
            alias: c.alias ?? undefined,
            values: c.values,
            productGroup: `import-${row.rowNo}-${pi}`,
            productName: prod.name ?? v.productName,
            productSets: prod.sets,
          })),
        )
        if (components.length === 0) throw new Error('规格解析不出配件，请改用一句话建单手动确认')
        const r = await createOrder({
          customerId,
          title: v.productName,
          poNumber: v.poNumber || null,
          currency: v.currency,
          totalAmount: v.amount ? Number(v.amount.replace(/,/g, '')) : null,
          expectedShipDate: v.expectedShipDate || null,
          notes: v.notes || 'AI 助手文件导入',
          components,
        })
        if (!r.ok) throw new Error(r.errors.map((e) => e.message).join('；'))
        rowResults.push({ rowNo: row.rowNo, ok: true, message: `订单 ${r.orderCode} 已创建` })
      }
      imported++
    } catch (e) {
      fail(e instanceof Error ? e.message : '导入失败')
    }
  }
  return { imported, skipped, rowResults, failures }
}

/** 确认导入：重新上传同一文件（哈希核对），服务端重新解析校验后才写库。 */
export async function confirmAssistantImport(
  files: ImportUploadFile[],
  items: ImportConfirmItem[],
): Promise<ImportConfirmResultItem[]> {
  const user = await getCurrentUser()
  if (!user) throw new Error('UNAUTHORIZED')
  // 文件导入确认段：实体审计来源标 import（预览段只解析不写库，不包）
  return withAuditContext({ source: 'import', actorId: user.id }, () =>
    confirmAssistantImportInner(files, items, user),
  )
}

async function confirmAssistantImportInner(
  files: ImportUploadFile[],
  items: ImportConfirmItem[],
  user: { id: string; role: string },
): Promise<ImportConfirmResultItem[]> {
  const isAdmin = user.role === 'admin'
  const batchError = validateImportBatch(
    files.map((f) => ({ fileName: f.fileName, sizeBytes: f.buffer.byteLength })),
  )
  if (batchError) throw new Error(batchError)
  const byHash = new Map(files.map((f) => [sha256(f.buffer), f]))
  const results: ImportConfirmResultItem[] = []
  for (const item of items) {
    const file = byHash.get(item.sha256)
    if (!file) {
      results.push({
        fileName: '(未知文件)', ok: false,
        message: '文件哈希与预览不一致，请重新上传预览后再确认',
        imported: 0, skipped: 0, failed: 0, rowResults: [], failureCsv: null, links: [],
      })
      continue
    }
    const check = validateImportFile({
      fileName: file.fileName, mimeType: file.mimeType,
      sizeBytes: file.buffer.byteLength, head: file.buffer.slice(0, 1024),
    })
    if (!check.ok) {
      results.push({
        fileName: file.fileName, ok: false, message: check.error,
        imported: 0, skipped: 0, failed: 1, rowResults: [], failureCsv: null, links: [],
      })
      continue
    }
    try {
      if (item.action === 'order_file') {
        if (!item.orderId || !item.category) throw new Error('缺少订单/类别，请重新上传预览后再确认')
        const [saved] = await uploadOrderFiles({
          orderId: item.orderId,
          category: item.category,
          componentId: item.componentId ?? null,
          files: [{ fileName: file.fileName, mimeType: file.mimeType, buffer: file.buffer }],
          actorId: user.id,
        })
        const auditWarning = await auditImport({
          actorId: user.id, fileName: file.fileName, sha256: item.sha256,
          target: 'order_file', rowCount: 1, imported: 1, skipped: 0, failed: 0,
          summary: `订单文稿 ${file.fileName} v${saved.version}${saved.duplicate ? '（与当前版相同）' : ''}`,
        })
        results.push({
          fileName: file.fileName, ok: true,
          message: saved.duplicate
            ? '与当前版内容相同，未产生新版本。'
            : `文稿已写入订单（v${saved.version}），可在订单详情按游戏/部件查看。${auditWarning ?? ''}`,
          imported: 1, skipped: 0, failed: 0, rowResults: [], failureCsv: null,
          links: [{ href: `/orders/${item.orderId}`, label: '去订单文稿' }],
        })
      } else if (item.action === 'invoice') {
        const denial = importPermissionDenial('invoice', isAdmin)
        if (denial) throw new Error(denial)
        if (check.kind !== 'pdf' && check.kind !== 'image') {
          throw new Error('发票导入只支持 PDF 或 JPG/PNG/WebP 图片')
        }
        const isImage = check.kind === 'image'
        let p: ParsedIncomingInvoice
        let suggestedType: 'supplier' | 'expense'
        let matchedSupplierId: string | null
        let autoMatchedOrderId: string | null
        let attachmentSha256: string
        if (isImage) {
          // 图片确认不重复调用模型：用预览提取结果，服务端按文件哈希绑定+
          // 重新分类匹配+保存校验复核；仍一律 pending 待台账核对确认
          const imageDenial = invoiceImageImportDenial(isAdmin, Boolean(item.aiPrivacyAck))
          if (imageDenial) throw new Error(imageDenial)
          if (!item.invoiceParsed) {
            throw new Error('缺少图片提取结果，请重新上传预览后再确认')
          }
          p = item.invoiceParsed
          attachmentSha256 = item.sha256
          const duplicate = await findDuplicateInvoice(p.invoiceNumber, attachmentSha256)
          if (duplicate) {
            throw new Error(
              duplicate.basis === 'hash'
                ? `同一发票图片已录入（发票号码 ${duplicate.invoiceNumber}），已跳过不重复导入`
                : `发票号码 ${duplicate.invoiceNumber} 已录入，已跳过不重复导入`,
            )
          }
          const classified = await classifyParsedInvoice(p)
          suggestedType = classified.suggestedType
          matchedSupplierId = classified.matchedSupplier?.id ?? null
          autoMatchedOrderId = classified.orderMatch.autoMatched?.orderId ?? null
        } else {
          const parsed = await parseUploadedInvoice(file.buffer)
          if (parsed.duplicate) {
            throw new Error(`发票号码 ${parsed.duplicate.invoiceNumber} 已录入，已跳过不重复导入`)
          }
          p = parsed.parsed
          suggestedType = parsed.suggestedType
          matchedSupplierId = parsed.matchedSupplier?.id ?? null
          autoMatchedOrderId = parsed.orderMatch.autoMatched?.orderId ?? null
          attachmentSha256 = parsed.pdfSha256
        }
        if (!p.invoiceNumber || !p.invoiceDate || !p.sellerName ||
            p.amountCents === null || p.taxCents === null || p.totalCents === null ||
            p.lines.length === 0) {
          throw new Error('发票解析核心字段不全，不能导入，请到进项发票页手动核对录入')
        }
        const saved = await saveIncomingInvoice(
          {
            invoiceNumber: p.invoiceNumber,
            invoiceType: suggestedType,
            invoiceKind: p.invoiceKind,
            buyerTitleAck: Boolean(item.buyerTitleAck),
            pdfSha256: attachmentSha256,
            sellerName: p.sellerName,
            sellerTaxNo: p.sellerTaxNo,
            buyerName: p.buyerName,
            buyerTaxNo: p.buyerTaxNo,
            invoiceDate: p.invoiceDate,
            amountCents: p.amountCents,
            taxCents: p.taxCents,
            totalCents: p.totalCents,
            expenseCategory: suggestedType === 'expense' ? '其他' : null,
            supplierId: matchedSupplierId,
            orderId: autoMatchedOrderId,
            remark: p.remark,
            lines: p.lines,
          },
          { buffer: file.buffer, fileName: file.fileName, mimeType: file.mimeType },
          user.id,
          {
            forcePending: true,
            sourceLabel: isImage ? 'AI 助手图片发票提取' : 'AI 助手文件导入',
          },
        )
        const auditWarning = await auditImport({
          actorId: user.id, fileName: file.fileName, sha256: item.sha256,
          target: 'invoice', rowCount: 1, imported: 1, skipped: 0, failed: 0,
          summary: `发票 ${p.invoiceNumber} 入待确认队列（${saved.status}）`,
        })
        results.push({
          fileName: file.fileName, ok: true,
          message: `发票 ${p.invoiceNumber} 已进入待确认队列，请到进项发票台账核对确认。${auditWarning ?? ''}`,
          imported: 1, skipped: 0, failed: 0, rowResults: [], failureCsv: null,
          links: [{ href: '/incoming-invoices', label: '去进项发票核对' }],
        })
      } else {
        const entity = item.entity
        if (!entity) throw new Error('未指定导入实体')
        const denial = importPermissionDenial(entity, isAdmin)
        if (denial) throw new Error(denial)
        let grid: string[][]
        if (check.kind === 'docx' || check.kind === 'text') {
          const text = check.kind === 'docx'
            ? extractDocxText(file.buffer)
            : decodeTextBytes(file.buffer)
          grid = parseCsv(text)
        } else {
          grid = extractTableRows(check.kind, file.buffer)
        }
        if (grid.length < 2) throw new Error('表格没有数据行')
        const headers = grid[0].slice(0, IMPORT_MAX_COLS).map((h) => h.trim())
        const mapping = item.mapping ?? mapHeaders(entity, headers)
        // 映射合法性复核：列下标在表头范围内、必填字段已映射
        for (const [key, col] of Object.entries(mapping)) {
          if (!IMPORT_FIELDS[entity].some((f) => f.key === key) ||
              !Number.isInteger(col) || col < 0 || col >= headers.length) {
            throw new Error('字段映射不合法，请重新预览')
          }
        }
        const unmapped = IMPORT_FIELDS[entity]
          .filter((f) => f.required && mapping[f.key] === undefined)
          .map((f) => f.label)
        if (unmapped.length > 0) {
          throw new Error(`必填字段未映射：${unmapped.join('、')}，请在预览卡补上映射`)
        }
        const outcome = await importTableRows({
          entity, grid, mapping,
          skipRowNos: new Set(item.skipRowNos ?? []),
          userId: user.id,
        })
        const failed = outcome.failures.length
        const auditWarning = await auditImport({
          actorId: user.id, fileName: file.fileName, sha256: item.sha256,
          target: entity, rowCount: Math.min(grid.length - 1, IMPORT_MAX_ROWS),
          imported: outcome.imported, skipped: outcome.skipped, failed,
          summary: `${IMPORT_ENTITY_LABELS[entity]}导入：成功 ${outcome.imported}，跳过 ${outcome.skipped}，失败 ${failed}`,
        })
        const linkByEntity: Record<ImportEntity, { href: string; label: string }> = {
          customer: { href: '/customers', label: '去客户列表' },
          supplier: { href: '/suppliers', label: '去供应商列表' },
          payment: { href: '/finance', label: '去应收应付核销' },
          order: { href: '/orders', label: '去订单列表' },
        }
        results.push({
          fileName: file.fileName,
          ok: failed === 0,
          message:
            `${IMPORT_ENTITY_LABELS[entity]}导入完成：成功 ${outcome.imported} 行，跳过 ${outcome.skipped} 行，失败 ${failed} 行。` +
            (auditWarning ?? ''),
          imported: outcome.imported, skipped: outcome.skipped, failed,
          rowResults: outcome.rowResults,
          failureCsv: failed > 0 ? buildFailureCsv(headers, outcome.failures) : null,
          links: [linkByEntity[entity]],
        })
      }
    } catch (e) {
      const message =
        e instanceof DuplicateInvoiceError || e instanceof InvoiceValidationError
          ? e.message
          : e instanceof Error
            ? e.message
            : '导入失败，未写入'
      results.push({
        fileName: file.fileName, ok: false, message,
        imported: 0, skipped: 0, failed: 1, rowResults: [], failureCsv: null, links: [],
      })
    }
  }
  return results
}
