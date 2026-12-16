import 'server-only'

import { z } from 'zod'

import {
  validateAttachmentSelection,
  type ContractAttachmentCandidate,
  type ContractAttachmentSaved,
} from '@/lib/contract-attachments'
import { query, withTransaction } from '@/lib/db'
import { ORDER_FILE_CATEGORY_LABELS, isOrderFileCategory } from '@/lib/order-files'

/**
 * 合同附件页服务端：候选图片（本订单当前版图片文件）、已保存选择、保存复核。
 * 权限在 API 层：查看登录可用，保存仅管理员（与单证生成一致）。
 * 迁移 0036 未跑时读取降级为空并标注 migrated=false，保存明确报错。
 */

export type ContractAttachmentsView = {
  /** 单证记录是否存在（未生成六单证时不能保存附件选择） */
  declarationExists: boolean
  /** 迁移 0036 是否已跑 */
  migrated: boolean
  candidates: ContractAttachmentCandidate[]
  saved: ContractAttachmentSaved[]
}

export const saveContractAttachmentsSchema = z.object({
  items: z
    .array(
      z.object({
        fileId: z.string().uuid(),
        title: z.string().max(200).default(''),
      }),
    )
    .max(50),
})

type CandidateRow = {
  id: string
  file_name: string
  mime_type: string
  size_bytes: string
  category: string
  product_name: string | null
  component_label: string | null
  version: number
  is_current: boolean
}

type SavedRow = CandidateRow & {
  sort_order: number
  title: string
  file_version: number
  deleted_at: string | null
  current_version: number | null
}

function categoryLabel(category: string): string {
  return isOrderFileCategory(category) ? ORDER_FILE_CATEGORY_LABELS[category] : category
}

function isMissingTable(e: unknown): boolean {
  return (e as { code?: unknown })?.code === '42P01'
}

async function loadDeclarationOrder(
  shipmentId: string,
): Promise<{ declarationId: string; orderId: string } | null> {
  const r = await query<{ id: string; order_id: string }>(
    `SELECT id, order_id FROM erp.customs_declarations WHERE shipment_id = $1`,
    [shipmentId],
  )
  const row = r.rows[0]
  return row ? { declarationId: row.id, orderId: row.order_id } : null
}

async function loadOrderId(shipmentId: string): Promise<string | null> {
  const r = await query<{ order_id: string }>(
    `SELECT order_id FROM erp.shipments WHERE id = $1`,
    [shipmentId],
  )
  return r.rows[0]?.order_id ?? null
}

/** 候选：本订单当前版、未删除的图片文件（图稿/打样照片/客户确认等，含配件关联）。 */
async function loadCandidates(orderId: string): Promise<ContractAttachmentCandidate[]> {
  const r = await query<CandidateRow>(
    `SELECT id, file_name, mime_type, size_bytes::text, category,
            product_name, component_label, version, is_current
     FROM erp.order_files
     WHERE order_id = $1 AND is_current AND deleted_at IS NULL
       AND mime_type IN ('image/png','image/jpeg','image/gif','image/webp','image/bmp')
     ORDER BY component_label NULLS LAST, product_name NULLS LAST, category, file_name`,
    [orderId],
  )
  return r.rows.map((row) => ({
    fileId: row.id,
    fileName: row.file_name,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    category: row.category,
    categoryLabel: categoryLabel(row.category),
    productName: row.product_name,
    componentLabel: row.component_label,
    version: row.version,
    isCurrent: row.is_current,
  }))
}

async function loadSaved(declarationId: string): Promise<ContractAttachmentSaved[]> {
  const r = await query<SavedRow>(
    `SELECT a.sort_order, a.title, a.file_version,
            f.id, f.file_name, f.mime_type, f.size_bytes::text, f.category,
            f.product_name, f.component_label, f.version, f.is_current,
            f.deleted_at::text AS deleted_at,
            (SELECT max(v.version) FROM erp.order_files v
              WHERE v.version_group_id = f.version_group_id AND v.is_current
                AND v.deleted_at IS NULL) AS current_version
     FROM erp.customs_declaration_attachments a
     JOIN erp.order_files f ON f.id = a.order_file_id
     WHERE a.declaration_id = $1
     ORDER BY a.sort_order`,
    [declarationId],
  )
  return r.rows.map((row) => ({
    fileId: row.id,
    title: row.title,
    sortOrder: row.sort_order,
    fileVersion: row.file_version,
    fileName: row.file_name,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    categoryLabel: categoryLabel(row.category),
    productName: row.product_name,
    componentLabel: row.component_label,
    isCurrentVersion: row.is_current && !row.deleted_at,
    fileDeleted: Boolean(row.deleted_at),
    // currentVersion 供界面版本提示，经 saved 透传
    ...(row.current_version !== null ? { currentVersion: row.current_version } : {}),
  })) as ContractAttachmentSaved[]
}

export async function getContractAttachments(
  shipmentId: string,
): Promise<ContractAttachmentsView | null> {
  const orderId = await loadOrderId(shipmentId)
  if (!orderId) return null
  const declaration = await loadDeclarationOrder(shipmentId)
  let candidates: ContractAttachmentCandidate[] = []
  try {
    candidates = await loadCandidates(orderId)
  } catch (e) {
    if (!isMissingTable(e)) throw e
  }
  let saved: ContractAttachmentSaved[] = []
  let migrated = true
  if (declaration) {
    try {
      saved = await loadSaved(declaration.declarationId)
    } catch (e) {
      if (!isMissingTable(e)) throw e
      migrated = false
    }
  }
  return {
    declarationExists: Boolean(declaration),
    migrated,
    candidates,
    saved,
  }
}

/**
 * 保存附件选择（整组替换）：服务端按候选集复核类型/大小/归属，
 * 标题清洗、排序按提交顺序。返回保存后视图。
 */
export async function saveContractAttachments(
  shipmentId: string,
  items: Array<{ fileId: string; title: string }>,
  actorId: string,
): Promise<ContractAttachmentsView> {
  const declaration = await loadDeclarationOrder(shipmentId)
  if (!declaration) {
    throw new Error('尚未生成出口单证，请先生成六单证数据再选合同附件')
  }
  const candidates = await loadCandidates(declaration.orderId)
  const validation = validateAttachmentSelection(items, candidates)
  if (!validation.ok) throw new Error(validation.error)
  const versionById = new Map(candidates.map((c) => [c.fileId, c.version]))
  try {
    await withTransaction(async (client) => {
      await client.query(
        `DELETE FROM erp.customs_declaration_attachments WHERE declaration_id = $1`,
        [declaration.declarationId],
      )
      for (const item of validation.items) {
        await client.query(
          `INSERT INTO erp.customs_declaration_attachments
             (declaration_id, order_file_id, sort_order, title, file_version, created_by)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            declaration.declarationId,
            item.fileId,
            item.sortOrder,
            item.title,
            versionById.get(item.fileId) ?? 1,
            actorId,
          ],
        )
      }
    })
  } catch (e) {
    if (isMissingTable(e)) {
      throw new Error('合同附件表还没迁移（需先跑迁移 0036），暂时无法保存')
    }
    throw e
  }
  const view = await getContractAttachments(shipmentId)
  if (!view) throw new Error('发货批次不存在')
  return view
}

/** 打印用：已保存且文件未删的附件，按序返回。迁移未跑返回空。 */
export async function getContractAttachmentsForPrint(
  shipmentId: string,
): Promise<ContractAttachmentSaved[]> {
  const view = await getContractAttachments(shipmentId).catch(() => null)
  if (!view) return []
  return view.saved.filter((s) => !s.fileDeleted)
}
