/**
 * 订单文件管理纯逻辑：类别、类型白名单、大小上限、版本规划、缺文件判定。
 * 服务端与界面共用；服务端保存时必须复核，不信任客户端校验结果。
 */

import { isTerminalOrderStatus } from './order-status-workflow'

export const ORDER_FILE_CATEGORIES = [
  'die',
  'artwork',
  'sample_photo',
  'customer_confirm',
  'contract',
  'other',
] as const

export type OrderFileCategory = (typeof ORDER_FILE_CATEGORIES)[number]

export const ORDER_FILE_CATEGORY_LABELS: Record<OrderFileCategory, string> = {
  die: '刀模',
  artwork: '印刷稿件',
  sample_photo: '打样稿件',
  customer_confirm: '客户确认',
  contract: '合同',
  other: '其他',
}

export function visibleUploadCategories(filter:'all'|OrderFileCategory):OrderFileCategory[]{return filter==='all'?[...ORDER_FILE_CATEGORIES]:[filter]}
/** 必备文稿只有印刷稿件（用户规则）：刀模/合同/打样/客户确认/其他都不算必备，不触发缺失提示。 */
export const REQUIRED_FILE_CATEGORIES: OrderFileCategory[] = ['artwork']

/** 旧设置里存的刀模等一律忽略，必备口径恒为印刷稿件。 */
export function normalizeRequiredCategories(required?: readonly string[] | null): OrderFileCategory[] {
  void required
  return [...REQUIRED_FILE_CATEGORIES]
}

export function isOrderFileCategory(value: unknown): value is OrderFileCategory {
  return typeof value === 'string' && (ORDER_FILE_CATEGORIES as readonly string[]).includes(value)
}

/** 单文件上限 50MB：图稿（AI/PSD）体积大；存 bytea，超限明确报错不截断。 */
export const ORDER_FILE_MAX_BYTES = 50 * 1024 * 1024

/** 一次上传文件数上限，防误拖整个文件夹把请求打爆。 */
export const ORDER_FILE_MAX_BATCH = 20

/**
 * 扩展名白名单 → 允许的 MIME。
 * 设计软件文件浏览器常报空或 application/octet-stream，故通用 MIME 放行；
 * 明确报了别的类型（如 .pdf 报 image/png）视为可疑拒绝。
 */
const EXTENSION_MIMES: Record<string, readonly string[]> = {
  pdf: ['application/pdf'],
  ai: ['application/pdf', 'application/illustrator', 'application/postscript'],
  eps: ['application/postscript', 'image/x-eps'],
  psd: ['image/vnd.adobe.photoshop', 'application/octet-stream'],
  indd: ['application/x-indesign', 'application/octet-stream'],
  cdr: ['application/coreldraw', 'application/octet-stream'],
  png: ['image/png'],
  jpg: ['image/jpeg'],
  jpeg: ['image/jpeg'],
  gif: ['image/gif'],
  webp: ['image/webp'],
  svg: ['image/svg+xml'],
  tif: ['image/tiff'],
  tiff: ['image/tiff'],
  bmp: ['image/bmp'],
  zip: ['application/zip', 'application/x-zip-compressed'],
  rar: ['application/vnd.rar', 'application/x-rar-compressed'],
  '7z': ['application/x-7z-compressed'],
  doc: ['application/msword'],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  xls: ['application/vnd.ms-excel'],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  txt: ['text/plain'],
  csv: ['text/csv', 'text/plain'],
  dxf: ['application/dxf', 'image/vnd.dxf', 'text/plain'],
  json: ['application/json', 'text/json', 'text/plain'],
}

const GENERIC_MIMES = new Set(['', 'application/octet-stream', 'binary/octet-stream'])

export const ORDER_FILE_ACCEPT = Object.keys(EXTENSION_MIMES)
  .map((ext) => `.${ext}`)
  .join(',')

export function fileExtension(fileName: string): string {
  const base = fileName.trim().toLowerCase()
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return ''
  return base.slice(dot + 1)
}

/** 规范化文件名：去路径、控制字符与首尾空白，保留原名展示。 */
export function sanitizeFileName(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? ''
  return base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 255)
}

/** 版本链匹配键：同名（大小写/空白归一）视为同一文件的后续版本。 */
export function normalizeFileNameKey(fileName: string): string {
  return sanitizeFileName(fileName).toLowerCase().replace(/\s+/g, ' ')
}

export type OrderFileValidation =
  | { ok: true; extension: string; mimeType: string }
  | { ok: false; error: string }

export function validateOrderFileMeta(input: {
  fileName: string
  mimeType: string
  sizeBytes: number
  maxBytes?: number
}): OrderFileValidation {
  const name = sanitizeFileName(input.fileName)
  if (!name) return { ok: false, error: '文件名为空' }
  if (!Number.isFinite(input.sizeBytes) || input.sizeBytes <= 0) {
    return { ok: false, error: `文件「${name}」为空文件` }
  }
  const maxBytes=input.maxBytes??ORDER_FILE_MAX_BYTES
  if (input.sizeBytes > maxBytes) {
    return {
      ok: false,
      error: `文件「${name}」${formatFileSize(input.sizeBytes)}，超过单文件上限 ${formatFileSize(maxBytes)}；请压缩或拆分后再传`,
    }
  }
  const extension = fileExtension(name)
  const allowed = EXTENSION_MIMES[extension]
  if (!allowed) {
    return {
      ok: false,
      error: `文件「${name}」类型 .${extension || '(无扩展名)'} 不在白名单（PDF/AI/EPS/PSD/图片/ZIP/Office 文档等）`,
    }
  }
  const mime = (input.mimeType ?? '').trim().toLowerCase().split(';')[0].trim()
  if (!GENERIC_MIMES.has(mime) && !allowed.includes(mime)) {
    return {
      ok: false,
      error: `文件「${name}」扩展名 .${extension} 与类型 ${mime} 不一致，已拒绝`,
    }
  }
  return { ok: true, extension, mimeType: GENERIC_MIMES.has(mime) ? allowed[0] : mime }
}

/**
 * 魔数校验：常见格式核对文件头，防改扩展名混入可执行/脚本内容。
 * 无固定魔数的格式（txt/csv/svg/eps 文本头等）只做弱校验或放行。
 */
export function validateFileSignature(extension: string, head: Uint8Array): boolean {
  const startsWith = (bytes: number[], offset = 0) =>
    bytes.every((b, i) => head[offset + i] === b)
  const ascii = (s: string, offset = 0) =>
    startsWith([...s].map((c) => c.charCodeAt(0)), offset)
  switch (extension) {
    case 'pdf':
      return ascii('%PDF-')
    case 'ai': // PDF 兼容版为 %PDF 容器；非兼容/旧版为 PostScript 头，可存但不能内嵌预览
      return ascii('%PDF-') || ascii('%!PS')
    case 'png':
      return startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    case 'jpg':
    case 'jpeg':
      return startsWith([0xff, 0xd8, 0xff])
    case 'gif':
      return ascii('GIF8')
    case 'webp':
      return ascii('RIFF') && ascii('WEBP', 8)
    case 'bmp':
      return ascii('BM')
    case 'tif':
    case 'tiff':
      return startsWith([0x49, 0x49, 0x2a, 0x00]) || startsWith([0x4d, 0x4d, 0x00, 0x2a])
    case 'psd':
      return ascii('8BPS')
    case 'zip':
    case 'docx':
    case 'xlsx':
      return startsWith([0x50, 0x4b, 0x03, 0x04]) || startsWith([0x50, 0x4b, 0x05, 0x06])
    case 'rar':
      return ascii('Rar!')
    case '7z':
      return startsWith([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])
    case 'doc':
    case 'xls':
      return startsWith([0xd0, 0xcf, 0x11, 0xe0])
    case 'eps':
      return ascii('%!PS')
    case 'svg': {
      const text = new TextDecoder().decode(head.slice(0, 512)).trimStart().toLowerCase()
      return text.startsWith('<svg') || text.startsWith('<?xml')
    }
    default:
      return true
  }
}

/** .ai 文件（Adobe Illustrator）：只有 PDF 兼容版（文件头 %PDF-）能按 PDF 内嵌预览。 */
export function isAiFileName(fileName: string): boolean {
  return fileExtension(fileName) === 'ai'
}

export function isPdfCompatibleHead(head: Uint8Array): boolean {
  return head.length >= 5 && new TextDecoder().decode(head.slice(0, 5)) === '%PDF-'
}

export function isPreviewableImage(mimeType: string): boolean {
  return ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml', 'image/bmp'].includes(
    mimeType,
  )
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '-'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export type ExistingVersionInfo = {
  version: number
  sha256: string
  isCurrent: boolean
}

export type NextVersionPlan =
  | { action: 'new_group'; version: 1 }
  | { action: 'new_version'; version: number }
  | { action: 'duplicate'; version: number }

/**
 * 版本规划：同组已有版本时新上传递增；与当前版哈希完全相同视为重复上传，
 * 不产生新版本（避免同一文件反复传刷版本链）。
 */
export function planNextVersion(
  existing: readonly ExistingVersionInfo[],
  sha256: string,
): NextVersionPlan {
  if (existing.length === 0) return { action: 'new_group', version: 1 }
  const current = existing.find((v) => v.isCurrent)
  if (current && current.sha256 === sha256) {
    return { action: 'duplicate', version: current.version }
  }
  return { action: 'new_version', version: Math.max(...existing.map((v) => v.version)) + 1 }
}

export type ChainVersionLike = {
  version: number
  isCurrent: boolean
  versionStatus?: string | null
  deletedAt?: string | null
}

export type VersionChainSummary = {
  maxVersion: number
  /** 下一次上传新版本的版本号：v2、v3、v4、v5 持续递增 */
  nextVersion: number
  currentVersion: number | null
  /** 高于当前确认版的最新草稿（待确认新版），无则 null */
  latestDraftVersion: number | null
  versionCount: number
}

/** 版本链摘要：当前确认版 / 待确认新草稿 / 下一版本号，界面与服务端共用。 */
export function summarizeVersionChain(versions: readonly ChainVersionLike[]): VersionChainSummary {
  const live = versions.filter((v) => !v.deletedAt)
  const maxVersion = live.length ? Math.max(...live.map((v) => v.version)) : 0
  const current = live.find((v) => v.isCurrent) ?? null
  const drafts = live.filter(
    (v) => v.versionStatus === 'draft' && (!current || v.version > current.version),
  )
  return {
    maxVersion,
    nextVersion: maxVersion + 1,
    currentVersion: current?.version ?? null,
    latestDraftVersion: drafts.length ? Math.max(...drafts.map((v) => v.version)) : null,
    versionCount: live.length,
  }
}

/**
 * 误传独立文件并入目标版本链的编号规划：源链各版按原序接在目标最高版之后，
 * 如目标 v1..v2、源 v1 → 源变 v3；目标再更新仍 v4、v5 递增。
 */
export function planMergeIntoChain(
  targetVersions: readonly number[],
  sourceVersions: readonly number[],
): Array<{ fromVersion: number; toVersion: number }> {
  const base = targetVersions.length ? Math.max(...targetVersions) : 0
  return [...sourceVersions]
    .sort((a, b) => a - b)
    .map((fromVersion, i) => ({ fromVersion, toVersion: base + i + 1 }))
}

/** 新版差异对比基线：优先当前确认版，无确认版时用最高版（草稿链也前后对比）。 */
export function pickDiffBaseline<T extends ChainVersionLike>(versions: readonly T[]): T | null {
  const live = versions.filter((v) => !v.deletedAt)
  if (!live.length) return null
  return live.find((v) => v.isCurrent) ?? live.reduce((a, b) => (b.version > a.version ? b : a))
}

/** 删除当前版后应提升的版本：剩余最高版；无剩余返回 null。 */
export function promotionAfterDelete(
  remaining: readonly ExistingVersionInfo[],
): number | null {
  if (remaining.length === 0) return null
  if (remaining.some((v) => v.isCurrent)) return null
  return Math.max(...remaining.map((v) => v.version))
}

/** 已确认订单缺哪些必备类别（按当前版文件类别判定）。 */
export function missingRequiredCategories(
  presentCategories: readonly string[],
  required: readonly OrderFileCategory[],
): OrderFileCategory[] {
  const present = new Set(presentCategories)
  return normalizeRequiredCategories(required).filter((c) => !present.has(c))
}

/** 订单状态是否需要必备文件提醒：已确认起、未终止（终态含已合并，统一集合）。 */
export function orderNeedsFiles(status: string): boolean {
  return status !== 'draft' && !isTerminalOrderStatus(status)
}

export function parseRequiredCategories(value: unknown): OrderFileCategory[] {
  void value
  return normalizeRequiredCategories()
}

/** 共用文件关联规划：去重、排除自身部件、限量 */
export function planSharedLinks(componentIds:string[],selfComponentId:string|null){
  return [...new Set(componentIds.filter(Boolean))].filter(id=>id!==selfComponentId).slice(0,50)}

/** 合同插图只取产品图/打样/效果图，印刷稿(artwork)永不凑图 */
export function isContractImageCategory(c:string|null|undefined){return c==='sample_photo'||c==='other'}

export function parseRange(header: string | null, size: number): { start: number; end: number } | 'invalid' | null {
  if (!header) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m || (m[1] === '' && m[2] === '')) return 'invalid'
  let start: number, end: number
  if (m[1] === '') { const suffix = Number(m[2]); if (!suffix) return 'invalid'; start = Math.max(0, size - suffix); end = size - 1 }
  else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1) }
  if (start > end || start >= size) return 'invalid'
  return { start, end }
}
