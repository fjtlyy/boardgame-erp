/**
 * 发票图片（JPG/PNG/WebP）AI 提取的纯逻辑：图片类型魔数校验 +
 * 视觉模型结构化输出的容错归一。服务端与界面共用，可单测。
 *
 * 原则：模型只做提取，归一层逐字段校验——格式不对/无把握的字段
 * 一律留空并警告，绝不编造；金额勾稽不平只警告标红，最终由
 * 服务端保存校验（validateInvoiceSave）拦截，人工修正后才能保存。
 * 本地 OCR 兜底不引入：中文发票 OCR 需重依赖（引擎+语言包体积大、
 * 准确率仍需人工核对），视觉模型已覆盖；未配置模型时明确报错引导。
 */

import {
  centsToYuan,
  moneyToCents,
  type InvoiceKind,
  type ParsedIncomingInvoice,
  type ParsedInvoiceLine,
} from './incoming-invoice-parse'
import { isValidInvoiceNumber, isValidTaxNo } from './incoming-invoice-validate'
import { fileExtension } from './order-files'

export const MAX_INVOICE_IMAGE_BYTES = 10 * 1024 * 1024

export type InvoiceImageKind = 'jpeg' | 'png' | 'webp'

export const INVOICE_IMAGE_MIME: Record<InvoiceImageKind, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
}

const EXT_KIND: Record<string, InvoiceImageKind> = {
  jpg: 'jpeg',
  jpeg: 'jpeg',
  png: 'png',
  webp: 'webp',
}

const GENERIC_MIMES = new Set(['', 'application/octet-stream', 'binary/octet-stream'])

/** 按魔数识别图片类型；不是 JPG/PNG/WebP 返回 null。 */
export function detectInvoiceImageKind(head: Uint8Array): InvoiceImageKind | null {
  const startsWith = (bytes: number[], offset = 0) =>
    bytes.every((b, i) => head[offset + i] === b)
  const ascii = (s: string, offset = 0) =>
    startsWith([...s].map((c) => c.charCodeAt(0)), offset)
  if (startsWith([0xff, 0xd8, 0xff])) return 'jpeg'
  if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png'
  if (ascii('RIFF') && ascii('WEBP', 8)) return 'webp'
  return null
}

export function isInvoiceImageFileName(fileName: string): boolean {
  return fileExtension(fileName) in EXT_KIND
}

/**
 * 发票图片校验：扩展名、MIME、魔数三者一致才放行，防改扩展名混入。
 * GIF/BMP/HEIC/TIFF 等明确拒绝并引导转 JPG/PNG/WebP 或电子发票 PDF。
 */
export function validateInvoiceImageFile(input: {
  fileName: string
  mimeType: string
  sizeBytes: number
  head: Uint8Array
}): { ok: true; kind: InvoiceImageKind; mimeType: string } | { ok: false; error: string } {
  const name = input.fileName.trim()
  if (!name) return { ok: false, error: '文件名为空' }
  if (!Number.isFinite(input.sizeBytes) || input.sizeBytes <= 0) {
    return { ok: false, error: `文件「${name}」为空文件` }
  }
  if (input.sizeBytes > MAX_INVOICE_IMAGE_BYTES) {
    return {
      ok: false,
      error: `发票图片「${name}」${(input.sizeBytes / 1024 / 1024).toFixed(1)}MB，超过上限 10MB；请压缩或裁剪后再传`,
    }
  }
  const extension = fileExtension(name)
  const extKind = EXT_KIND[extension]
  if (!extKind) {
    return {
      ok: false,
      error: `文件「${name}」不是支持的发票图片格式；图片发票只支持 JPG/PNG/WebP，GIF/BMP/HEIC 等请先转换，或改传电子发票 PDF`,
    }
  }
  const magicKind = detectInvoiceImageKind(input.head)
  if (!magicKind) {
    return { ok: false, error: `文件「${name}」文件头不是 JPG/PNG/WebP 图片，已拒绝` }
  }
  if (magicKind !== extKind) {
    return {
      ok: false,
      error: `文件「${name}」扩展名 .${extension} 与实际图片格式 ${magicKind} 不一致，已拒绝`,
    }
  }
  const mime = (input.mimeType ?? '').trim().toLowerCase().split(';')[0].trim()
  if (!GENERIC_MIMES.has(mime) && mime !== INVOICE_IMAGE_MIME[magicKind]) {
    return {
      ok: false,
      error: `文件「${name}」扩展名 .${extension} 与类型 ${mime} 不一致，已拒绝`,
    }
  }
  return { ok: true, kind: magicKind, mimeType: INVOICE_IMAGE_MIME[magicKind] }
}

/** 图片发票提取的权限/隐私确认门槛（服务端复核，界面明示）。 */
export function invoiceImageImportDenial(isAdmin: boolean, privacyAck: boolean): string | null {
  if (!isAdmin) return '发票图片 AI 提取仅管理员可用（图片会发送给已配置的视觉模型识别）'
  if (!privacyAck) {
    return '未确认隐私提示：发票图片（含税号、金额等信息）将发送给已配置的视觉模型提取，请确认后再上传'
  }
  return null
}

export const INVOICE_IMAGE_PRIVACY_NOTICE =
  '发票图片将发送给已配置的视觉模型（LLM）自动提取，图片中包含购销方名称、税号、金额等信息。提取结果只进待确认核对，不会自动确认。确定上传识别？'

// ─── 模型输出容错归一 ────────────────────────────────────────────────────────

type Rec = Record<string, unknown>

function asRecord(v: unknown): Rec | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Rec) : null
}

function pick(obj: Rec, aliases: string[]): unknown {
  for (const key of aliases) {
    if (obj[key] !== undefined && obj[key] !== null && obj[key] !== '') return obj[key]
  }
  return undefined
}

function asText(v: unknown): string | null {
  if (typeof v === 'string') {
    const s = v.trim()
    return s && !/^(null|none|未知|未识别|无|-)$/i.test(s) ? s : null
  }
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return null
}

/** 元金额（数字或带 ¥/千分位的字符串）→ 整数分；无法解析返回 null 不编造。 */
function asMoneyCents(v: unknown): number | null {
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || Math.abs(v) > 1e9) return null
    return Math.round(v * 100)
  }
  if (typeof v === 'string') {
    const cents = moneyToCents(v.replace(/元/g, ''))
    return Number.isNaN(cents) ? null : cents
  }
  return null
}

function asCentsInt(v: unknown): number | null {
  if (typeof v === 'number' && Number.isInteger(v) && Math.abs(v) <= 1e11) return v
  if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return Number(v.trim())
  return null
}

function asNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string') {
    const n = Number(v.replace(/[,，\s]/g, ''))
    return Number.isFinite(n) && v.trim() !== '' ? n : null
  }
  return null
}

function asDate(v: unknown): string | null {
  const s = asText(v)
  if (!s) return null
  const m = /(\d{4})\D(\d{1,2})\D(\d{1,2})/.exec(s)
  if (!m) return null
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const dt = new Date(Date.UTC(y, mo - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return null
  }
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

function asTaxNo(v: unknown): string | null {
  const s = asText(v)
  if (!s) return null
  const normalized = s.replace(/[\s-]/g, '').toUpperCase()
  return isValidTaxNo(normalized) ? normalized : null
}

function asKind(v: unknown): InvoiceKind {
  const s = asText(v) ?? ''
  if (s === 'special' || /专用|专票/.test(s)) return 'special'
  if (s === 'ordinary' || /普通|普票/.test(s)) return 'ordinary'
  return 'unknown'
}

/** 税率：0.13 / 13 / "13%" / 免税 都归一为小数；无法识别返回 null。 */
function asTaxRate(v: unknown): { rate: number; exempt: boolean } | null {
  const s = asText(v)
  if (s && /免税|不征税|\*\*\*/.test(s)) return { rate: 0, exempt: true }
  const n = asNumber(typeof v === 'string' ? v.replace('%', '') : v)
  if (n === null || n < 0) return null
  const rate = n > 1 ? n / 100 : n
  return rate <= 1 ? { rate, exempt: false } : null
}

function normalizeLine(raw: unknown, warnings: string[], index: number): ParsedInvoiceLine | null {
  const obj = asRecord(raw)
  if (!obj) {
    warnings.push(`AI 提取第 ${index + 1} 行明细结构异常，已丢弃该行，请手动补录`)
    return null
  }
  const itemName = asText(pick(obj, ['itemName', 'name', 'item_name', '品名', '项目名称', '货物或应税劳务名称']))
  const amountCents =
    asCentsInt(pick(obj, ['amountCents', 'amount_cents'])) ??
    asMoneyCents(pick(obj, ['amount', 'amountYuan', '金额']))
  const taxCents =
    asCentsInt(pick(obj, ['taxCents', 'tax_cents'])) ??
    asMoneyCents(pick(obj, ['tax', 'taxYuan', '税额']))
  if (!itemName || amountCents === null || taxCents === null) {
    warnings.push(`AI 提取第 ${index + 1} 行明细缺少品名/金额/税额，已丢弃该行，请手动补录`)
    return null
  }
  const rate = asTaxRate(pick(obj, ['taxRate', 'tax_rate', 'rate', '税率']))
  if (!rate) warnings.push(`AI 提取第 ${index + 1} 行税率未识别，已暂记 0%，请核对`)
  const taxExempt = rate?.exempt ?? obj.taxExempt === true
  return {
    itemName,
    spec: asText(pick(obj, ['spec', 'specification', '规格型号', '规格'])),
    unit: asText(pick(obj, ['unit', '单位'])),
    quantity: asNumber(pick(obj, ['quantity', 'qty', '数量'])),
    unitPrice: asNumber(pick(obj, ['unitPrice', 'unit_price', 'price', '单价'])),
    taxRate: rate?.rate ?? 0,
    taxExempt,
    amountCents,
    taxCents,
  }
}

export type AiInvoiceExtraction = {
  parsed: ParsedIncomingInvoice
  /** 逐字段来源标注（字段名 → 「AI 提取」），界面核对时展示 */
  fieldSources: Record<string, string>
}

/**
 * 把视觉模型输出归一为 ParsedIncomingInvoice。
 * 容错：字段别名、购销方嵌套对象、金额字符串/数字、税率百分数、
 * data/result/invoice 包裹层；单字段异常只丢弃该字段并警告，
 * 其余部分采纳。关键字段缺失/勾稽不平进 warnings 标红待人工修正。
 */
export function normalizeAiInvoiceExtraction(raw: unknown): AiInvoiceExtraction {
  const warnings: string[] = ['以下字段由 AI 从发票图片提取，请逐项与原图核对后再保存']
  let root = asRecord(raw)
  // 解包常见包裹层
  for (const key of ['data', 'result', 'invoice', 'extraction']) {
    const inner = root ? asRecord(root[key]) : null
    if (inner && !pick(root!, ['invoiceNumber', 'invoice_number', '发票号码'])) {
      root = inner
      break
    }
  }
  if (!root) {
    return {
      parsed: {
        invoiceKind: 'unknown', isRedLetter: false, invoiceNumber: null,
        invoiceDate: null, buyerName: null, buyerTaxNo: null, sellerName: null,
        sellerTaxNo: null, amountCents: null, taxCents: null, totalCents: null,
        remark: null, lines: [],
        warnings: [...warnings, 'AI 未能从图片提取出发票信息，请换清晰图片或手动录入'],
      },
      fieldSources: {},
    }
  }

  const seller = asRecord(pick(root, ['seller', '销方', '销售方'])) ?? {}
  const buyer = asRecord(pick(root, ['buyer', '购方', '购买方'])) ?? {}

  const rawNumber = asText(pick(root, ['invoiceNumber', 'invoice_number', 'number', '发票号码']))
  const invoiceNumber =
    rawNumber && isValidInvoiceNumber(rawNumber.replace(/\s/g, ''))
      ? rawNumber.replace(/\s/g, '')
      : null
  if (rawNumber && !invoiceNumber) {
    warnings.push(`AI 提取发票号码「${rawNumber}」位数异常，已留空，请按原图填写`)
  }

  const sellerTaxRaw = pick(root, ['sellerTaxNo', 'seller_tax_no', '销方税号']) ??
    pick(seller, ['taxNo', 'tax_no', 'taxRegistrationNo', '纳税人识别号', '税号'])
  const buyerTaxRaw = pick(root, ['buyerTaxNo', 'buyer_tax_no', '购方税号']) ??
    pick(buyer, ['taxNo', 'tax_no', 'taxRegistrationNo', '纳税人识别号', '税号'])
  const sellerTaxNo = asTaxNo(sellerTaxRaw)
  const buyerTaxNo = asTaxNo(buyerTaxRaw)
  if (sellerTaxRaw && !sellerTaxNo) warnings.push('AI 提取销方税号格式异常，已留空，请按原图填写')
  if (buyerTaxRaw && !buyerTaxNo) warnings.push('AI 提取购方税号格式异常，已留空，请按原图填写')

  const parsed: ParsedIncomingInvoice = {
    invoiceKind: asKind(pick(root, ['invoiceKind', 'invoice_kind', 'kind', 'type', '发票种类'])),
    isRedLetter: root.isRedLetter === true || root.is_red_letter === true,
    invoiceNumber,
    invoiceDate: asDate(pick(root, ['invoiceDate', 'invoice_date', 'date', '开票日期'])),
    buyerName: asText(pick(root, ['buyerName', 'buyer_name', '购方名称'])) ??
      asText(pick(buyer, ['name', '名称'])),
    buyerTaxNo,
    sellerName: asText(pick(root, ['sellerName', 'seller_name', '销方名称'])) ??
      asText(pick(seller, ['name', '名称'])),
    sellerTaxNo,
    amountCents:
      asCentsInt(pick(root, ['amountCents', 'amount_cents'])) ??
      asMoneyCents(pick(root, ['amount', 'amountYuan', '合计金额', '金额'])),
    taxCents:
      asCentsInt(pick(root, ['taxCents', 'tax_cents'])) ??
      asMoneyCents(pick(root, ['tax', 'taxYuan', '合计税额', '税额'])),
    totalCents:
      asCentsInt(pick(root, ['totalCents', 'total_cents'])) ??
      asMoneyCents(pick(root, ['total', 'totalYuan', '价税合计'])),
    remark: asText(pick(root, ['remark', '备注'])),
    lines: [],
    warnings,
  }

  const rawLines = pick(root, ['lines', 'items', 'details', '明细', '明细行'])
  if (Array.isArray(rawLines)) {
    parsed.lines = rawLines
      .map((l, i) => normalizeLine(l, warnings, i))
      .filter((l): l is ParsedInvoiceLine => l !== null)
  }

  if (parsed.totalCents !== null && parsed.totalCents < 0) parsed.isRedLetter = true
  if (parsed.invoiceKind === 'unknown') {
    warnings.push('AI 未识别发票种类（专票/普票），请在核对时选择')
  }
  const missing = [
    !parsed.invoiceNumber && '发票号码',
    !parsed.invoiceDate && '开票日期',
    !parsed.sellerName && '销方名称',
    parsed.amountCents === null && '合计金额',
    parsed.taxCents === null && '合计税额',
    parsed.totalCents === null && '价税合计',
    parsed.lines.length === 0 && '明细行',
  ].filter(Boolean) as string[]
  if (missing.length > 0) {
    warnings.push(`AI 未提取到：${missing.join('、')}，请按原图手动补齐`)
  }

  // 勾稽校验：不平只警告标红，保存时服务端拦截，绝不自动改数凑平
  const { amountCents, taxCents, totalCents } = parsed
  if (amountCents !== null && taxCents !== null && totalCents !== null &&
      amountCents + taxCents !== totalCents) {
    warnings.push(
      `勾稽不平：金额 ${centsToYuan(amountCents)} + 税额 ${centsToYuan(taxCents)} ≠ 价税合计 ${centsToYuan(totalCents)}，请按原图修正`,
    )
  }
  if (parsed.lines.length > 0) {
    const lineAmount = parsed.lines.reduce((s, l) => s + l.amountCents, 0)
    const lineTax = parsed.lines.reduce((s, l) => s + l.taxCents, 0)
    if (amountCents !== null && lineAmount !== amountCents) {
      warnings.push(
        `明细金额合计 ${centsToYuan(lineAmount)} 与发票合计金额 ${centsToYuan(amountCents)} 不一致，请核对`,
      )
    }
    if (taxCents !== null && lineTax !== taxCents) {
      warnings.push(
        `明细税额合计 ${centsToYuan(lineTax)} 与发票合计税额 ${centsToYuan(taxCents)} 不一致，请核对`,
      )
    }
  }

  const fieldSources: Record<string, string> = {}
  const mark = (key: string, value: unknown) => {
    if (value !== null && value !== undefined && value !== '') fieldSources[key] = 'AI 提取'
  }
  mark('invoiceNumber', parsed.invoiceNumber)
  mark('invoiceDate', parsed.invoiceDate)
  mark('sellerName', parsed.sellerName)
  mark('sellerTaxNo', parsed.sellerTaxNo)
  mark('buyerName', parsed.buyerName)
  mark('buyerTaxNo', parsed.buyerTaxNo)
  if (parsed.invoiceKind !== 'unknown') mark('invoiceKind', parsed.invoiceKind)
  mark('amountCents', parsed.amountCents)
  mark('taxCents', parsed.taxCents)
  mark('totalCents', parsed.totalCents)
  mark('remark', parsed.remark)
  if (parsed.lines.length > 0) mark('lines', parsed.lines.length)

  return { parsed, fieldSources }
}
