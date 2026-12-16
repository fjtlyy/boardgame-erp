/**
 * 合同附件页纯逻辑：可附加图片判定、选择校验、标题与分组。
 * 服务端保存时必须复核，不信任客户端勾选结果。
 *
 * 本批只支持图片附件（PNG/JPEG/GIF/WebP/BMP）进入合同打印流；
 * PDF 附件需要把外部 PDF 页面合并进打印输出，浏览器打印流做不到，
 * 故明确拒绝并引导先转成图片或单独随附。SVG 因可含脚本不作附件。
 */

export const CONTRACT_ATTACHMENT_MAX_COUNT = 20
/** 单图上限 20MB：订单文件本身上限 50MB，打印流里过大的图会让浏览器卡死。 */
export const CONTRACT_ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024
export const CONTRACT_ATTACHMENT_TITLE_MAX = 120

const ATTACHABLE_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/bmp',
])

export function isAttachableImage(mimeType: string): boolean {
  return ATTACHABLE_IMAGE_MIMES.has((mimeType ?? '').trim().toLowerCase())
}

export type ContractAttachmentCandidate = {
  fileId: string
  fileName: string
  mimeType: string
  sizeBytes: number
  category: string
  categoryLabel: string
  productName: string | null
  componentLabel: string | null
  version: number
  isCurrent: boolean
}

export type ContractAttachmentSelectionItem = {
  fileId: string
  title: string
}

export type ContractAttachmentSaved = ContractAttachmentSelectionItem & {
  sortOrder: number
  /** 保存时引用的文件版本快照；与当前版不一致时界面提示 */
  fileVersion: number
  fileName: string
  mimeType: string
  sizeBytes: number
  categoryLabel: string
  productName: string | null
  componentLabel: string | null
  /** 引用版本是否仍为当前版（false = 已有新版或已回滚） */
  isCurrentVersion: boolean
  /** 引用文件是否已被软删除（打印时跳过并警告） */
  fileDeleted: boolean
  /** 该版本链当前版本号（界面版本提示用） */
  currentVersion?: number
}

/** 分组键：优先配件，其次商品，最后类别。卡牌图/盒子图/说明书图自然分开。 */
export function attachmentGroupLabel(
  c: Pick<ContractAttachmentCandidate, 'componentLabel' | 'productName' | 'categoryLabel'>,
): string {
  if (c.componentLabel) return c.productName ? `${c.productName} · ${c.componentLabel}` : c.componentLabel
  if (c.productName) return c.productName
  return c.categoryLabel
}

export function groupCandidates<T extends ContractAttachmentCandidate>(
  candidates: readonly T[],
): Array<{ label: string; items: T[] }> {
  const groups = new Map<string, T[]>()
  for (const c of candidates) {
    const label = attachmentGroupLabel(c)
    const list = groups.get(label) ?? []
    list.push(c)
    groups.set(label, list)
  }
  return [...groups.entries()].map(([label, items]) => ({ label, items }))
}

/** 默认标题：附件N：配件/商品/类别。用户可改，保存时服务端清洗。 */
export function defaultAttachmentTitle(
  index: number,
  c: Pick<ContractAttachmentCandidate, 'componentLabel' | 'productName' | 'categoryLabel'>,
): string {
  const what = c.componentLabel ?? c.productName ?? c.categoryLabel
  return `附件${index + 1}：${what}`
}

export function sanitizeAttachmentTitle(raw: string, fallback: string): string {
  const cleaned = (raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, CONTRACT_ATTACHMENT_TITLE_MAX)
  return cleaned || fallback
}

export type SelectionValidation =
  | { ok: true; items: Array<ContractAttachmentSelectionItem & { sortOrder: number }> }
  | { ok: false; error: string }

/**
 * 校验选择：数量上限、去重、每个文件必须在候选集（同订单当前版图片）内、
 * 类型与大小复核。candidates 为服务端查出的可附加集，客户端传的 id 不在其中即拒绝。
 */
export function validateAttachmentSelection(
  selection: readonly ContractAttachmentSelectionItem[],
  candidates: readonly ContractAttachmentCandidate[],
): SelectionValidation {
  if (selection.length > CONTRACT_ATTACHMENT_MAX_COUNT) {
    return {
      ok: false,
      error: `合同附件最多 ${CONTRACT_ATTACHMENT_MAX_COUNT} 张，当前选了 ${selection.length} 张`,
    }
  }
  const byId = new Map(candidates.map((c) => [c.fileId, c]))
  const seen = new Set<string>()
  const items: Array<ContractAttachmentSelectionItem & { sortOrder: number }> = []
  for (const [index, item] of selection.entries()) {
    if (seen.has(item.fileId)) {
      return { ok: false, error: '同一张图片不能重复附加' }
    }
    seen.add(item.fileId)
    const candidate = byId.get(item.fileId)
    if (!candidate) {
      return {
        ok: false,
        error: '所选图片不在本订单当前版图片中（可能已删除、已更新版本或不属于本订单），请刷新后重选',
      }
    }
    if (!isAttachableImage(candidate.mimeType)) {
      return {
        ok: false,
        error: `文件「${candidate.fileName}」不是可附加图片（仅 PNG/JPEG/GIF/WebP/BMP；PDF 请先转图片或单独随附）`,
      }
    }
    if (candidate.sizeBytes > CONTRACT_ATTACHMENT_MAX_BYTES) {
      return {
        ok: false,
        error: `图片「${candidate.fileName}」超过单图上限 ${CONTRACT_ATTACHMENT_MAX_BYTES / 1024 / 1024}MB，请压缩后再附加`,
      }
    }
    items.push({
      fileId: item.fileId,
      title: sanitizeAttachmentTitle(item.title, defaultAttachmentTitle(index, candidate)),
      sortOrder: index,
    })
  }
  return { ok: true, items }
}

/** 已保存附件的版本提示：引用版与当前版不一致或文件已删时给出人话。 */
export function attachmentVersionNotice(
  saved: Pick<ContractAttachmentSaved, 'fileVersion' | 'isCurrentVersion' | 'fileDeleted'>,
  currentVersion: number | null,
): string | null {
  if (saved.fileDeleted) return `引用文件 v${saved.fileVersion} 已被删除，打印时将跳过`
  if (!saved.isCurrentVersion) {
    return currentVersion
      ? `引用的是 v${saved.fileVersion}，当前版已是 v${currentVersion}；重新勾选保存可换新版`
      : `引用的是 v${saved.fileVersion}，已不是当前版`
  }
  return null
}
