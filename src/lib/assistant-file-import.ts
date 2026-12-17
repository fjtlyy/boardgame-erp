/**
* AI 助手文件导入纯逻辑：类型校验、CSV/SpreadsheetML 解析、表头映射、
* 实体识别、行校验与去重键。服务端与界面共用；保存时服务端必须复核，
* 不信任客户端预览结果。表格映射规则优先，不把表格内容发给模型。
*/
import { fileExtension, validateFileSignature} from './order-files'

export const IMPORT_MAX_FILES = 10
export const IMPORT_MAX_FILE_BYTES = 10 * 1024 * 1024
export const IMPORT_MAX_TOTAL_BYTES = 30 * 1024 * 1024
export const IMPORT_MAX_ROWS = 1000
export const IMPORT_MAX_COLS = 50

export const IMPORT_ACCEPT = '.pdf,.jpg,.jpeg,.png,.webp,.xlsx,.xls,.csv,.docx,.txt,.md,.ai,.eps,.psd,.indd,.cdr,.zip'

const EXTENSION_MIMES: Record<string, readonly string[]> = {
pdf: ['application/pdf'],
jpg: ['image/jpeg'],
jpeg: ['image/jpeg'],
png: ['image/png'],
webp: ['image/webp'],
xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
xls: ['application/vnd.ms-excel', 'application/xml', 'text/xml'],
csv: ['text/csv', 'text/plain', 'application/csv'],
docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
txt: ['text/plain'],
md: ['text/plain', 'text/markdown'],
ai: ['application/pdf', 'application/illustrator', 'application/postscript'],
eps: ['application/postscript', 'image/x-eps'],
psd: ['image/vnd.adobe.photoshop'],
indd: ['application/x-indesign'],
cdr: ['application/coreldraw'],
zip: ['application/zip', 'application/x-zip-compressed'],
}
const GENERIC_MIMES = new Set(['', 'application/octet-stream', 'binary/octet-stream'])
const UNSUPPORTED_IMAGE_EXTS = new Set(['gif', 'bmp', 'tif', 'tiff', 'heic', 'svg'])

export type ImportFileKind = 'pdf' | 'image' | 'xlsx' | 'xls' | 'csv' | 'docx' | 'text' | 'order_file'

export function validateImportFile(input: {
fileName: string
mimeType: string
sizeBytes: number
head: Uint8Array
}): { ok: true; kind: ImportFileKind; extension: string} | { ok: false; error: string} {
const name = input.fileName.trim()
if (!name) return { ok: false, error: '文件名为空'}
if (!Number.isFinite(input.sizeBytes) || input.sizeBytes <= 0) {
return { ok: false, error: `文件「${name}」为空文件`}
}
if (input.sizeBytes > IMPORT_MAX_FILE_BYTES) {
return {
ok: false,
error: `文件「${name}」${(input.sizeBytes / 1024 / 1024).toFixed(1)}MB，超过单文件上限 10MB；请拆分后再传`,
}
}
const extension = fileExtension(name)
if (UNSUPPORTED_IMAGE_EXTS.has(extension)) {
return {
ok: false,
error: `文件「${name}」图片格式.${extension} 不支持；发票图片 AI 提取只支持 JPG/PNG/WebP，请转换后再传，或改传电子发票 PDF`,
}
}
const allowed = EXTENSION_MIMES[extension]
if (!allowed) {
return {
ok: false,
error: `文件「${name}」类型.${extension || '(无扩展名)'} 不支持；支持 PDF、发票图片(JPG/PNG/WebP)、Excel(.xlsx/.xls)、CSV、Word(.docx)、纯文本`,
}
}
const mime = (input.mimeType?? '').trim().toLowerCase().split(';')[0].trim()
if (!GENERIC_MIMES.has(mime) &&!allowed.includes(mime)) {
return { ok: false, error: `文件「${name}」扩展名.${extension} 与类型 ${mime} 不一致，已拒绝`}
}
// 魔数：pdf/xlsx/docx/xls(二进制)核对文件头；文本类核对不是二进制
if (extension === 'xls') {
const headText = new TextDecoder().decode(input.head.slice(0, 256)).trimStart()
const isXml = headText.startsWith('<?xml') || headText.startsWith('<Workbook')
if (!isXml &&!validateFileSignature('xls', input.head)) {
return { ok: false, error: `文件「${name}」文件头与.xls 不符，已拒绝`}
}
} else if (['pdf', 'xlsx', 'docx', 'jpg', 'jpeg', 'png', 'webp', 'ai', 'eps', 'psd', 'zip'].includes(extension)) {
if (!validateFileSignature(extension, input.head)) {
return { ok: false, error: `文件「${name}」文件头与.${extension} 不符，已拒绝`}
}
} else if (!['indd', 'cdr'].includes(extension)) {
if (input.head.slice(0, 1024).includes(0)) {
return { ok: false, error: `文件「${name}」含二进制内容，不是纯文本/CSV，已拒绝`}
}
}
const kind: ImportFileKind = ['ai', 'eps', 'psd', 'indd', 'cdr', 'zip'].includes(extension)
? 'order_file'
: extension === 'txt' || extension === 'md'
? 'text'
: ['jpg', 'jpeg', 'png', 'webp'].includes(extension)
? 'image'
: (extension as ImportFileKind)
return { ok: true, kind, extension}
}

export function validateImportBatch(
files: Array<{ fileName: string; sizeBytes: number}>,
): string | null {
if (files.length === 0) return '没有选择文件'
if (files.length > IMPORT_MAX_FILES) return `一次最多上传 ${IMPORT_MAX_FILES} 个文件`
const total = files.reduce((s, f) => s + f.sizeBytes, 0)
if (total > IMPORT_MAX_TOTAL_BYTES) {
return `文件总大小 ${(total / 1024 / 1024).toFixed(1)}MB，超过总上限 30MB；请分批上传`
}
return null
}

/** PDF 文本是否为电子发票（分流到进项发票），否则按合同/订单文本处理。 */
export function looksLikeInvoiceText(text: string): boolean {
const t = text.replace(/\s+/g, '')
const hits = [
/发票号码/.test(t),
/增值税(专用|普通)?发票/.test(t),
/价税合计/.test(t),
/开票日期/.test(t),
/销方|销售方/.test(t) && /购方|购买方/.test(t),
].filter(Boolean).length
return hits >= 2
}

// ─── CSV / 文本表格 ──────────────────────────────────────────────────────────

export function decodeTextBytes(buffer: Uint8Array): string {
const utf8 = new TextDecoder('utf-8').decode(buffer)
// UTF-8 解出大量替换符时多半是 GBK 编码的中文 CSV，换 gb18030 重解
const bad = (utf8.match(/�/g)?? []).length
if (bad > 2) {
try {
return new TextDecoder('gb18030').decode(buffer)
} catch {
return utf8
}
}
return utf8
}

export function parseCsv(text: string): string[][] {
const src = text.replace(/^﻿/, '')
const firstLine = src.split(/\r?\n/, 1)[0]?? ''
const delimiter = ['\t', ';', ','].sort(
(a, b) => firstLine.split(b).length - firstLine.split(a).length,
)[0]
const rows: string[][] = []
let row: string[] = []
let cell = ''
let inQuotes = false
for (let i = 0; i < src.length; i++) {
const ch = src[i]
if (inQuotes) {
if (ch === '"') {
if (src[i + 1] === '"') {
cell += '"'
i++
} else inQuotes = false
} else cell += ch
} else if (ch === '"') {
inQuotes = true
} else if (ch === delimiter) {
row.push(cell)
cell = ''
} else if (ch === '\n' || ch === '\r') {
if (ch === '\r' && src[i + 1] === '\n') i++
row.push(cell)
cell = ''
rows.push(row)
row = []
} else cell += ch
}
if (cell!== '' || row.length > 0) {
row.push(cell)
rows.push(row)
}
return rows.filter((r) => r.some((c) => c.trim()!== ''))
}

/** Excel 2003 SpreadsheetML(.xls XML) 解析：取第一个 Worksheet 的行。 */
export function parseSpreadsheetMl(xml: string): string[][] {
const rows: string[][] = []
const rowRe = /<Row\b[^>]*>([\s\S]*?)<\/Row>/g
let rm: RegExpExecArray | null
while ((rm = rowRe.exec(xml))!== null) {
const cells: string[] = []
const cellRe = /<Cell\b([^>]*)>([\s\S]*?)<\/Cell>|<Cell\b([^>]*)\/>/g
let cm: RegExpExecArray | null
while ((cm = cellRe.exec(rm[1]))!== null) {
const attrs = cm[1]?? cm[3]?? ''
const indexMatch = /ss:Index="(\d+)"/.exec(attrs)
if (indexMatch) {
const target = Number(indexMatch[1]) - 1
while (cells.length < target) cells.push('')
}
const inner = cm[2]?? ''
const data = /<Data\b[^>]*>([\s\S]*?)<\/Data>/.exec(inner)
cells.push(data? decodeXmlEntities(data[1].replace(/<[^>]+>/g, '')): '')
}
if (cells.some((c) => c.trim()!== '')) rows.push(cells)
}
return rows
}

export function decodeXmlEntities(s: string): string {
return s
.replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
.replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
.replace(/&lt;/g, '<')
.replace(/&gt;/g, '>')
.replace(/&quot;/g, '"')
.replace(/&apos;/g, "'")
.replace(/&amp;/g, '&')
}

// ─── 实体与字段映射 ──────────────────────────────────────────────────────────

export type ImportEntity = 'customer' | 'supplier' | 'payment' | 'order'

export const IMPORT_ENTITY_LABELS: Record<ImportEntity, string> = {
customer: '客户',
supplier: '供应商',
payment: '收付款',
order: '订单',
}

export type ImportFieldDef = {
key: string
label: string
required?: boolean
aliases: string[]
}

export const IMPORT_FIELDS: Record<ImportEntity, ImportFieldDef[]> = {
customer: [
{ key: 'code', label: '客户编码', required: true, aliases: ['客户编码', '编码', 'code', 'customer code', '编号']},
{ key: 'name', label: '客户名称', required: true, aliases: ['客户名称', '客户名', '客户', '名称', 'name', 'customer', 'company']},
{ key: 'contactPerson', label: '联系人', aliases: ['联系人', 'contact', 'contact person']},
{ key: 'phone', label: '电话', aliases: ['电话', '手机', 'phone', 'tel', 'mobile']},
{ key: 'email', label: '邮箱', aliases: ['邮箱', '邮件', 'email', 'e-mail']},
{ key: 'country', label: '国家', aliases: ['国家', 'country']},
{ key: 'notes', label: '备注', aliases: ['备注', 'notes', 'remark']},
],
supplier: [
{ key: 'code', label: '供应商编码', required: true, aliases: ['供应商编码', '编码', 'code', 'supplier code', '编号']},
{ key: 'name', label: '供应商名称', required: true, aliases: ['供应商名称', '供应商名', '供应商', '名称', 'name', 'supplier', 'company']},
{ key: 'category', label: '类别', aliases: ['类别', '分类', 'category', '类型']},
{ key: 'taxRegistrationNo', label: '税号', aliases: ['税号', '统一社会信用代码', '纳税人识别号', 'tax no', 'tax']},
{ key: 'contactPerson', label: '联系人', aliases: ['联系人', 'contact', 'contact person']},
{ key: 'phone', label: '电话', aliases: ['电话', '手机', 'phone', 'tel', 'mobile']},
{ key: 'email', label: '邮箱', aliases: ['邮箱', '邮件', 'email', 'e-mail']},
{ key: 'country', label: '国家', aliases: ['国家', 'country']},
{ key: 'rating', label: '评分(1-5)', aliases: ['评分', 'rating']},
{ key: 'notes', label: '备注', aliases: ['备注', 'notes', 'remark']},
],
payment: [
{ key: 'direction', label: '方向(收款/付款)', required: true, aliases: ['方向', '收付', '类型', 'direction', '收款付款']},
{ key: 'partyName', label: '客户/供应商', required: true, aliases: ['客户', '供应商', '对方', '往来单位', '客户供应商', 'party', 'customer', 'supplier']},
{ key: 'amount', label: '金额', required: true, aliases: ['金额', '收付金额', 'amount', 'money']},
{ key: 'currency', label: '币种', aliases: ['币种', '货币', 'currency']},
{ key: 'paidOn', label: '收付日期', required: true, aliases: ['收付日期', '日期', '付款日期', '收款日期', 'date', 'paid on']},
{ key: 'method', label: '方式', aliases: ['方式', '付款方式', '收款方式', 'method']},
{ key: 'referenceNo', label: '单号/流水号', aliases: ['单号', '流水号', '参考号', 'reference', 'ref']},
{ key: 'note', label: '备注', aliases: ['备注', 'note', 'remark']},
],
order: [
{ key: 'customerName', label: '客户', required: true, aliases: ['客户', '客户名称', 'customer']},
{ key: 'productName', label: '游戏/产品名称', required: true, aliases: ['游戏名称', '产品名称', '游戏', '产品', '品名', 'product', 'game']},
{ key: 'sets', label: '套数', required: true, aliases: ['套数', '数量', 'sets', 'quantity', 'qty']},
{ key: 'amount', label: '金额', aliases: ['金额', '总金额', 'amount', 'total']},
{ key: 'currency', label: '币种', aliases: ['币种', '货币', 'currency']},
{ key: 'expectedShipDate', label: '预计出货日', aliases: ['预计出货日', '交货日期', '出货日期', '交期', 'ship date', 'delivery']},
{ key: 'poNumber', label: 'PO号', aliases: ['po号', 'po', '订单号', '客户订单号']},
{ key: 'specText', label: '规格说明', aliases: ['规格', '规格说明', 'spec', 'description']},
{ key: 'notes', label: '备注', aliases: ['备注', 'notes', 'remark']},
],
}

/** 导入写权限：与现有页面一致（客户/供应商/订单登录可建，收付款/发票仅管理员）。 */
export function importPermissionDenial(
target: ImportEntity | 'invoice',
isAdmin: boolean,
): string | null {
if ((target === 'payment' || target === 'invoice') &&!isAdmin) {
return target === 'payment'
? '收付款导入仅管理员可执行，请用管理员账号登录后再导入'
: '进项发票导入仅管理员可执行，请用管理员账号登录后再导入'
}
return null
}

function normalizeHeader(h: string): string {
return h.trim().toLowerCase().replace(/[\s_：:（）()\[\]]/g, '')
}

/** 表头 → 字段映射（列下标），规则匹配别名；一列只映射一个字段。 */
export function mapHeaders(
entity: ImportEntity,
headers: string[],
): Record<string, number> {
const mapping: Record<string, number> = {}
const usedCols = new Set<number>()
const normalized = headers.map(normalizeHeader)
for (const field of IMPORT_FIELDS[entity]) {
const aliases = field.aliases.map(normalizeHeader)
// 先精确匹配别名，再包含匹配，避免「客户编码」被「客户」抢走
let col = normalized.findIndex((h, i) =>!usedCols.has(i) && aliases.includes(h))
if (col < 0) {
col = normalized.findIndex(
(h, i) =>!usedCols.has(i) && h!== '' && aliases.some((a) => h.includes(a) && a.length >= 2),
)
}
if (col >= 0) {
mapping[field.key] = col
usedCols.add(col)
}
}
return mapping
}

/** 按表头识别最可能的实体：必填字段命中数优先，总命中次之。 */
export function detectEntity(headers: string[]): {
entity: ImportEntity
mapping: Record<string, number>
scores: Record<ImportEntity, number>
} {
const entities = Object.keys(IMPORT_FIELDS) as ImportEntity[]
const scores = {} as Record<ImportEntity, number>
let best: ImportEntity = 'customer'
let bestMapping: Record<string, number> = {}
let bestScore = -1
for (const entity of entities) {
const mapping = mapHeaders(entity, headers)
const requiredHit = IMPORT_FIELDS[entity].filter(
(f) => f.required && mapping[f.key]!== undefined,
).length
const requiredTotal = IMPORT_FIELDS[entity].filter((f) => f.required).length
const score = requiredHit * 10 - (requiredTotal - requiredHit) * 5 + Object.keys(mapping).length
scores[entity] = score
if (score > bestScore) {
bestScore = score
best = entity
bestMapping = mapping
}
}
return { entity: best, mapping: bestMapping, scores}
}

// ─── 行校验 ──────────────────────────────────────────────────────────────────

export type ImportRowResult = {
/** 表格行号（1 起，含表头行） */
rowNo: number
values: Record<string, string>
errors: string[]
/** 文件内重复标记 */
duplicateInFile: boolean
}

const SUPPLIER_CATEGORY_ALIASES: Record<string, string> = {
印刷: 'printing', 印刷厂: 'printing', printing: 'printing',
塑胶: 'plastic', 吸塑: 'plastic', plastic: 'plastic',
木制品: 'wood', 木: 'wood', wood: 'wood',
金属: 'metal', 铁盒: 'metal', metal: 'metal',
纸品: 'paper', 纸: 'paper', paper: 'paper',
组装: 'assembly', 包装: 'assembly', assembly: 'assembly',
物流: 'logistics', logistics: 'logistics',
其他: 'other', other: 'other',
}

export function parseImportDate(raw: string): string | null {
const s = raw.trim()
if (!s) return null
// Excel 日期序列号（1900 系统，含闰年 bug 修正）
if (/^\d+(\.\d+)?$/.test(s)) {
const serial = Number(s)
if (serial >= 20000 && serial <= 80000) {
const ms = Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000
return new Date(ms).toISOString().slice(0, 10)
}
return null
}
const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s)
if (!m) return null
const [, y, mo, d] = m
const date = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`
const dt = new Date(`${date}T00:00:00Z`)
return Number.isNaN(dt.getTime()) || dt.toISOString().slice(0, 10)!== date? null: date
}

export function parseImportAmountCents(raw: string): number | null {
const s = raw.trim().replace(/[¥$€£,\s]/g, '')
if (!/^-?\d+(\.\d{1,2})?$/.test(s)) return null
return Math.round(Number(s) * 100)
}

function duplicateKey(entity: ImportEntity, v: Record<string, string>): string | null {
switch (entity) {
case 'customer':
case 'supplier':
return v.code? `code:${v.code.toLowerCase()}`: null
case 'payment':
return v.referenceNo
? `ref:${v.direction}:${v.referenceNo.toLowerCase()}`
: `pay:${v.direction}:${v.partyName}:${v.amount}:${v.paidOn}`
case 'order':
return v.poNumber
? `po:${v.customerName}:${v.poNumber.toLowerCase()}`
: `ord:${v.customerName}:${v.productName}:${v.sets}:${v.expectedShipDate?? ''}`
}
}

/**
* 逐行校验并规范化。mapping 为字段→列下标；未映射必填字段时整表报错由调用方处理，
* 这里逐行给出缺失/格式错误。文件内重复行标记 duplicateInFile。
*/
export function validateImportRows(
entity: ImportEntity,
rows: string[][],
mapping: Record<string, number>,
today: string,
): ImportRowResult[] {
const fields = IMPORT_FIELDS[entity]
const seen = new Map<string, number>()
return rows.map((cells, i) => {
const values: Record<string, string> = {}
for (const f of fields) {
const col = mapping[f.key]
values[f.key] = col === undefined? '': (cells[col]?? '').trim()
}
const errors: string[] = []
for (const f of fields) {
if (f.required &&!values[f.key]) errors.push(`缺少${f.label}`)
}
if (values.email &&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)) {
errors.push('邮箱格式不正确')
}
if (entity === 'supplier') {
const cat = values.category
? SUPPLIER_CATEGORY_ALIASES[values.category.trim().toLowerCase()]??
SUPPLIER_CATEGORY_ALIASES[values.category.trim()]
: 'other'
if (!cat) errors.push(`类别「${values.category}」无法识别（印刷/塑胶/木制品/金属/纸品/组装/物流/其他）`)
else values.category = cat
if (values.rating) {
const r = Number(values.rating)
if (!Number.isInteger(r) || r < 1 || r > 5) errors.push('评分应为 1-5 的整数')
}
}
if (entity === 'payment') {
const dir = values.direction
if (/收|in/i.test(dir)) values.direction = 'in'
else if (/付|out/i.test(dir)) values.direction = 'out'
else if (dir) errors.push(`方向「${dir}」无法识别（填收款或付款）`)
const cents = values.amount? parseImportAmountCents(values.amount): null
if (values.amount && (cents === null || cents <= 0)) errors.push('金额应为大于 0 的数字')
const paidOn = values.paidOn? parseImportDate(values.paidOn): null
if (values.paidOn &&!paidOn) errors.push('收付日期格式不正确')
else if (paidOn && paidOn > today) errors.push('收付日期不能是未来日期')
else if (paidOn) values.paidOn = paidOn
values.currency = (values.currency || 'CNY').toUpperCase()
if (!/^[A-Z]{3}$/.test(values.currency)) errors.push('币种应为 3 位字母（如 CNY/USD）')
}
if (entity === 'order') {
const sets = Number(values.sets.replace(/[,，\s套]/g, ''))
if (values.sets && (!Number.isInteger(sets) || sets <= 0)) {
errors.push('套数应为大于 0 的整数')
} else if (values.sets) values.sets = String(sets)
if (values.amount && parseImportAmountCents(values.amount) === null) {
errors.push('金额格式不正确')
}
if (values.expectedShipDate) {
const d = parseImportDate(values.expectedShipDate)
if (!d) errors.push('预计出货日格式不正确')
else values.expectedShipDate = d
}
values.currency = (values.currency || 'CNY').toUpperCase()
if (!/^[A-Z]{3}$/.test(values.currency)) errors.push('币种应为 3 位字母（如 CNY/USD）')
}
const key = duplicateKey(entity, values)
let duplicateInFile = false
if (key) {
if (seen.has(key)) duplicateInFile = true
else seen.set(key, i)
}
return { rowNo: i + 2, values, errors, duplicateInFile}
})
}

/** 失败行下载 CSV（带错误原因），供用户修正后重新导入。 */
export function buildFailureCsv(
headers: string[],
failures: Array<{ cells: string[]; reason: string}>,
): string {
const esc = (s: string) => `"${s.replace(/"/g, '""')}"`
const lines = [[...headers, '失败原因'].map(esc).join(',')]
for (const f of failures) lines.push([...f.cells, f.reason].map(esc).join(','))
return '﻿' + lines.join('\r\n')
}
