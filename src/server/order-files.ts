import 'server-only'

import { createHash, randomUUID } from 'node:crypto'

import type { PoolClient } from 'pg'

import { query, withTransaction } from '@/lib/db'
import { recordEntityAudit } from './entity-audit'
import { buildDiff, aiSummarizeDiff, type DiffItem } from './print-file-diff'
import { sanitizeDbJsonValue, sanitizeDbText, sanitizeDbTextOrNull } from '@/lib/text-sanitize'
import { deleteStored, fileStoreDir, maxFileBytes, moveStoredWithinNas, nasMaxFileBytes, planNasRelPath, readFromStore, readStored, writeToStore, type StoredKind } from './order-file-storage'
import { Readable } from 'node:stream'
import { containsLikePattern } from '@/lib/like-pattern'
import {
  ORDER_FILE_CATEGORY_LABELS,
  ORDER_FILE_MAX_BATCH,
  isAiFileName,
  isOrderFileCategory,
  isPdfCompatibleHead,
  normalizeFileNameKey,
  normalizeRequiredCategories,
  orderNeedsFiles,
  parseRequiredCategories,
  pickDiffBaseline, planMergeIntoChain, planNextVersion, planSharedLinks,
  promotionAfterDelete,
  sanitizeFileName,
  validateFileSignature,
  validateOrderFileMeta,
  type OrderFileCategory,
} from '@/lib/order-files'
import { planHistoricalArtworkCarry } from '@/lib/order-file-carry'
import {
  mapCarryScope,
  missingComponentLabels,
  scopeOptionsFromBom,
  type BomComponentLike,
  type OrderFileScopeOption,
} from '@/lib/order-file-scope'
import {
  canManagePrintExemption,
  checkMarkPrintExemption,
  planExemptionCarry,
  type PrintExemption,
  type PrintExemptionSource,
} from '@/lib/print-exemption'
import { isTerminalOrderStatus } from '@/lib/order-status-workflow'

export type { PrintExemption }

export class OrderFileError extends Error {
  status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

export type OrderFileRow = {
  id: string
  orderId: string
  orderCode: string
  orderTitle: string
  customerName: string
  versionGroupId: string
  version: number
  isCurrent: boolean
  category: OrderFileCategory
  productGroup: string | null
  productName: string | null
  componentId: string | null
  componentType: string | null
  componentLabel: string | null
  fileName: string
  mimeType: string
  sizeBytes: number
  sha256: string
  isReference: boolean
  sourceOrderId: string | null
  sourceOrderCode: string | null
  sourceFileId: string | null
  note: string | null
  versionStatus: 'draft'|'confirmed'|'void'
  changeNote: string | null
  confirmedBy: string | null
  confirmedAt: string | null
  externalSourceUrl: string | null
  storageKind: string
  diffSummary: Array<{kind:string;label:string;detail:string;page?:number;rect?:{x:number;y:number;w:number;h:number}|null}> | null
  aiChangeSummary: string | null
  uploadedByName: string | null
  deletedAt: string | null
  createdAt: string
}

type DbRow = {
  id: string
  order_id: string
  order_code: string
  order_title: string
  customer_name: string
  version_group_id: string
  version: number
  is_current: boolean
  category: string
  product_group: string | null
  product_name: string | null
  component_id: string | null
  component_type: string | null
  component_label: string | null
  file_name: string
  mime_type: string
  size_bytes: string
  sha256: string
  source_order_id: string | null
  source_order_code: string | null
  source_file_id: string | null
  note: string | null
  version_status: string | null
  change_note: string | null
  confirmed_by: string | null
  confirmed_at: string | null
  external_source_url: string | null
  storage_kind: string | null
  diff_summary: Array<{kind:string;label:string;detail:string}> | null
  ai_change_summary: string | null
  uploaded_by_name: string | null
  deleted_at: string | null
  created_at: string
}

const SELECT_FILE = `
  SELECT f.id, f.order_id, o.code AS order_code, o.title AS order_title,
         c.name AS customer_name, f.version_group_id, f.version, f.is_current,
         f.category, f.product_group, f.product_name, f.component_id, f.component_type, f.component_label,
         f.file_name, f.mime_type, f.size_bytes::text AS size_bytes, f.sha256,
         f.source_order_id, so.code AS source_order_code, f.source_file_id,
         f.note, f.version_status, f.change_note, f.confirmed_by, f.confirmed_at::text AS confirmed_at, f.external_source_url, f.storage_kind, f.diff_summary, f.ai_change_summary, u.username AS uploaded_by_name,
         f.deleted_at::text AS deleted_at, f.created_at::text AS created_at
  FROM erp.order_files f
  JOIN erp.orders o ON o.id = f.order_id
  JOIN erp.customers c ON c.id = o.customer_id
  LEFT JOIN erp.orders so ON so.id = f.source_order_id
  LEFT JOIN erp.users u ON u.id = f.uploaded_by
`

function toRow(r: DbRow): OrderFileRow {
  return {
    id: r.id,
    orderId: r.order_id,
    orderCode: r.order_code,
    orderTitle: r.order_title,
    customerName: r.customer_name,
    versionGroupId: r.version_group_id,
    version: r.version,
    isCurrent: r.is_current,
    category: isOrderFileCategory(r.category) ? r.category : 'other',
    productGroup: r.product_group,
    productName: r.product_name,
    componentId: r.component_id,
    componentType: r.component_type,
    componentLabel: r.component_label,
    fileName: r.file_name,
    mimeType: r.mime_type,
    sizeBytes: Number(r.size_bytes),
    sha256: r.sha256,
    isReference: r.source_file_id != null,
    sourceOrderId: r.source_order_id,
    sourceOrderCode: r.source_order_code,
    sourceFileId: r.source_file_id,
    note: r.note,
    versionStatus: (r.version_status as 'draft'|'confirmed'|'void') ?? 'confirmed',
    changeNote: r.change_note, confirmedBy: r.confirmed_by, confirmedAt: r.confirmed_at,
    externalSourceUrl: r.external_source_url, storageKind: r.storage_kind ?? 'bytea',
    diffSummary: r.diff_summary, aiChangeSummary: r.ai_change_summary,
    uploadedByName: r.uploaded_by_name,
    deletedAt: r.deleted_at,
    createdAt: r.created_at,
  }
}

/** 与迁移 0068 的 order_file_audit_action_check 全集一致，新增动作须同步迁移 */
type OrderFileAuditAction =
  | 'upload' | 'carry_reference' | 'delete' | 'restore' | 'rollback'
  | 'rename' | 'assign' | 'confirm_version' | 'void_version'
  | 'diff_checked' | 'lock_subcontract' | 'link_shared' | 'unlink_shared'
  | 'annotate' | 'resolve_annotation' | 'reopen_annotation'

async function audit(
  client: PoolClient,
  fileId: string,
  orderId: string,
  action: OrderFileAuditAction,
  actorId: string | null,
  summary: string,
) {
  await client.query(
    `INSERT INTO erp.order_file_audit (order_file_id, order_id, action, actor_id, summary)
     VALUES ($1, $2, $3, $4, $5)`,
    [fileId, orderId, action, actorId, sanitizeDbText(summary)],
  )
}


// ─── 部件「无需印刷稿件」确认标记（0075）────────────────────────────────────
// 棋子、素面牛卡盒等本来就不印刷的部件，人工确认后所有缺稿口径统一排除；
// 已有印刷稿的部件不适用；标记后上传印刷稿自动解除（见 clearPrintExemptionInTx）。

type ExemptionRow = {
  component_id: string
  product_name: string | null
  component_label: string | null
  marked_by_name: string | null
  marked_at: string
  source: string
  source_order_code: string | null
}

const EXEMPTION_SELECT = `
  SELECT e.component_id, e.product_name, e.component_label,
         u.username AS marked_by_name, e.marked_at::text AS marked_at,
         e.source, so.code AS source_order_code
  FROM erp.order_component_print_exemptions e
  LEFT JOIN erp.users u ON u.id = e.marked_by
  LEFT JOIN erp.orders so ON so.id = e.source_order_id`

function toExemption(r: ExemptionRow): PrintExemption {
  return {
    componentId: r.component_id,
    productName: r.product_name,
    componentLabel: r.component_label,
    markedByName: r.marked_by_name,
    markedAt: r.marked_at,
    source: (['manual', 'ai', 'copy', 'history', 'merge'].includes(r.source)
      ? r.source
      : 'manual') as PrintExemptionSource,
    sourceOrderCode: r.source_order_code,
  }
}

/** 订单全部「无需印刷稿件」标记（0075 未迁移时降级为空，不拖垮订单页）。 */
export async function listPrintExemptions(orderId: string): Promise<PrintExemption[]> {
  try {
    const r = await query<ExemptionRow>(
      `${EXEMPTION_SELECT} WHERE e.order_id = $1 ORDER BY e.marked_at`,
      [orderId],
    )
    return r.rows.map(toExemption)
  } catch {
    return []
  }
}

async function exemptIdsByOrder(orderIds: string[]): Promise<Map<string, Set<string>>> {
  const map = new Map<string, Set<string>>()
  if (orderIds.length === 0) return map
  try {
    const r = await query<{ order_id: string; component_id: string }>(
      `SELECT order_id, component_id FROM erp.order_component_print_exemptions
       WHERE order_id = ANY($1::uuid[])`,
      [orderIds],
    )
    for (const row of r.rows) {
      const set = map.get(row.order_id) ?? new Set<string>()
      set.add(row.component_id)
      map.set(row.order_id, set)
    }
  } catch {
    // 0075 未迁移：无标记，缺稿口径退回原行为
  }
  return map
}

async function auditPrintExemption(
  client: PoolClient,
  input: {
    orderId: string
    customerId?: string | null
    componentId: string
    label: string
    action: 'confirm' | 'restore' | 'update'
    actorId: string
    before: Record<string, unknown> | null
    after: Record<string, unknown> | null
  },
) {
  await recordEntityAudit(client, {
    entityType: 'order_component',
    entityLabel: input.label,
    action: input.action,
    actorId: input.actorId,
    orderId: input.orderId,
    customerId: input.customerId ?? null,
    before: input.before,
    after: input.after,
  })
}

/**
 * 标记 / 撤销部件「无需印刷稿件」。
 * 权限沿用文稿上传：登录可用（admin/staff），服务端按角色强制校验；
 * 已合并/已取消等终态订单不接受标记（合并后只看保留单）。
 */
export async function setPrintExemption(input: {
  orderId: string
  componentId: string
  exempt: boolean
  actorId: string
  actorRole: string | null | undefined
  source?: PrintExemptionSource
}): Promise<PrintExemption[]> {
  if (!canManagePrintExemption(input.actorRole)) {
    throw new OrderFileError('无权限确认「无需印刷稿件」，请登录后重试', 403)
  }
  return withTransaction(async (client) => {
    const order = await client.query<{
      status: string
      customer_id: string
      components: { items?: BomComponentLike[] }
    }>(
      'SELECT status::text AS status, customer_id, components FROM erp.orders WHERE id = $1 FOR UPDATE',
      [input.orderId],
    )
    const row = order.rows[0]
    if (!row) throw new OrderFileError('订单不存在', 404)
    if (isTerminalOrderStatus(row.status)) {
      throw new OrderFileError(
        row.status === 'merged'
          ? '该订单已合并到其他订单，请在保留订单上确认部件'
          : '该订单已终止，不能再确认部件文稿',
        409,
      )
    }
    const option = scopeOptionsFromBom(row.components?.items ?? []).find(
      (o) => o.componentId === input.componentId,
    )
    if (!option) throw new OrderFileError('所选部件不属于该订单，请刷新后重新选择', 422)
    const label = `${option.productName ?? '未命名游戏'}·${option.label}`
    const existing = await client.query<{ marked_at: string }>(
      `SELECT marked_at::text AS marked_at FROM erp.order_component_print_exemptions
       WHERE order_id = $1 AND component_id = $2`,
      [input.orderId, input.componentId],
    )
    if (input.exempt) {
      const art = await client.query(
        `SELECT 1 FROM erp.order_files
         WHERE order_id = $1 AND component_id = $2 AND category = 'artwork'
           AND is_current AND deleted_at IS NULL LIMIT 1`,
        [input.orderId, input.componentId],
      )
      const check = checkMarkPrintExemption({
        hasCurrentArtwork: art.rows.length > 0,
        alreadyExempt: existing.rows.length > 0,
      })
      if (!check.ok) throw new OrderFileError(check.message, 409)
      await client.query(
        `INSERT INTO erp.order_component_print_exemptions
           (order_id, component_id, product_name, component_label, marked_by, source)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          input.orderId,
          input.componentId,
          option.productName,
          option.label,
          input.actorId,
          input.source ?? 'manual',
        ],
      )
      await auditPrintExemption(client, {
        orderId: input.orderId,
        customerId: row.customer_id,
        componentId: input.componentId,
        label,
        action: 'confirm',
        actorId: input.actorId,
        before: { printExempt: false },
        after: {
          printExempt: true,
          componentId: input.componentId,
          note: '确认该部件无需印刷稿件，不再出现在缺必备印刷稿提醒',
        },
      })
    } else {
      if (existing.rows.length === 0) {
        throw new OrderFileError('该部件没有「无需印刷稿件」标记，无需撤销', 409)
      }
      await client.query(
        `DELETE FROM erp.order_component_print_exemptions
         WHERE order_id = $1 AND component_id = $2`,
        [input.orderId, input.componentId],
      )
      await auditPrintExemption(client, {
        orderId: input.orderId,
        customerId: row.customer_id,
        componentId: input.componentId,
        label,
        action: 'restore',
        actorId: input.actorId,
        before: { printExempt: true, markedAt: existing.rows[0].marked_at },
        after: {
          printExempt: false,
          componentId: input.componentId,
          note: '撤销无需印刷稿确认，恢复需要印刷稿（缺稿提醒恢复）',
        },
      })
    }
    const r = await client.query<ExemptionRow>(
      `${EXEMPTION_SELECT} WHERE e.order_id = $1 ORDER BY e.marked_at`,
      [input.orderId],
    )
    return r.rows.map(toExemption)
  })
}

/**
 * 印刷稿落到已标记部件时自动解除标记（上传/指派/关联/改类别/带入共用）。
 * 理由：上传即证明该部件要印刷；保留标记会在日后删稿时继续掩盖缺稿。
 * 0075 未迁移时干净跳过，不拖垮上传事务。
 */
export async function clearPrintExemptionInTx(
  client: PoolClient,
  input: { orderId: string; componentId: string | null; actorId: string; reason: string },
): Promise<boolean> {
  if (!input.componentId) return false
  const reg = await client.query<{ regclass: string | null }>(
    `SELECT to_regclass('erp.order_component_print_exemptions') AS regclass`,
  )
  if (!reg.rows[0]?.regclass) return false
  const del = await client.query<{ product_name: string | null; component_label: string | null }>(
    `DELETE FROM erp.order_component_print_exemptions
     WHERE order_id = $1 AND component_id = $2
     RETURNING product_name, component_label`,
    [input.orderId, input.componentId],
  )
  if (del.rows.length === 0) return false
  await auditPrintExemption(client, {
    orderId: input.orderId,
    componentId: input.componentId,
    label: `${del.rows[0].product_name ?? '未命名游戏'}·${del.rows[0].component_label ?? '部件'}`,
    action: 'update',
    actorId: input.actorId,
    before: { printExempt: true },
    after: {
      printExempt: false,
      componentId: input.componentId,
      note: `${input.reason}，自动解除「无需印刷稿件」标记`,
    },
  })
  return true
}

async function bomOptionsInTx(client: PoolClient, orderId: string) {
  const r = await client.query<{ components: { items?: BomComponentLike[] } }>(
    'SELECT components FROM erp.orders WHERE id = $1',
    [orderId],
  )
  return scopeOptionsFromBom(r.rows[0]?.components?.items ?? [])
}

/**
 * 复制订单 / 历史带入时把来源标记映射到新订单部件（事务内）。
 * 映射与文稿带入同一规则；目标已有印刷稿/已标记的不带。返回带入条数。
 */
export async function carryPrintExemptionsInTx(
  client: PoolClient,
  input: {
    sourceOrderId: string
    newOrderId: string
    actorId: string
    source: 'copy' | 'history'
  },
): Promise<number> {
  const reg = await client.query<{ regclass: string | null }>(
    `SELECT to_regclass('erp.order_component_print_exemptions') AS regclass`,
  )
  if (!reg.rows[0]?.regclass) return 0
  const src = await client.query<{ component_id: string }>(
    `SELECT component_id FROM erp.order_component_print_exemptions WHERE order_id = $1`,
    [input.sourceOrderId],
  )
  if (src.rows.length === 0) return 0
  const [sourceOptions, targetOptions, targetArt, targetExempt] = await Promise.all([
    bomOptionsInTx(client, input.sourceOrderId),
    bomOptionsInTx(client, input.newOrderId),
    client.query<{ component_id: string }>(
      `SELECT DISTINCT component_id FROM erp.order_files
       WHERE order_id = $1 AND category = 'artwork' AND is_current
         AND deleted_at IS NULL AND component_id IS NOT NULL`,
      [input.newOrderId],
    ),
    client.query<{ component_id: string }>(
      `SELECT component_id FROM erp.order_component_print_exemptions WHERE order_id = $1`,
      [input.newOrderId],
    ),
  ])
  const plan = planExemptionCarry({
    sourceExemptions: src.rows.map((r) => ({ componentId: r.component_id })),
    sourceOptions,
    targetOptions,
    targetComponentIdsWithArtwork: new Set(targetArt.rows.map((r) => r.component_id)),
    targetExemptComponentIds: new Set(targetExempt.rows.map((r) => r.component_id)),
  })
  let carried = 0
  for (const item of plan.carry) {
    const option = targetOptions.find((o) => o.componentId === item.targetComponentId)
    await client.query(
      `INSERT INTO erp.order_component_print_exemptions
         (order_id, component_id, product_name, component_label, marked_by, source, source_order_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (order_id, component_id) DO NOTHING`,
      [
        input.newOrderId,
        item.targetComponentId,
        option?.productName ?? null,
        option?.label ?? null,
        input.actorId,
        input.source,
        input.sourceOrderId,
      ],
    )
    await auditPrintExemption(client, {
      orderId: input.newOrderId,
      componentId: item.targetComponentId,
      label: `${option?.productName ?? '未命名游戏'}·${option?.label ?? '部件'}`,
      action: 'confirm',
      actorId: input.actorId,
      before: { printExempt: false },
      after: {
        printExempt: true,
        componentId: item.targetComponentId,
        sourceOrderId: input.sourceOrderId,
        note: input.source === 'copy' ? '复制订单带入无需印刷稿标记' : '历史订单带入无需印刷稿标记',
      },
    })
    carried++
  }
  return carried
}

// ─── 设置 ───────────────────────────────────────────────────────────────────

export type OrderFileSettings = {
  requiredCategories: OrderFileCategory[]
  /** 设置表未迁移（0032）时为 false，界面提示先跑迁移、当前用默认值 */
  persisted: boolean
}

export async function getOrderFileSettings(): Promise<OrderFileSettings> {
  try {
    const r = await query<{ required_categories: string[] }>(
      'SELECT required_categories FROM erp.order_file_settings WHERE id = 1',
    )
    if (r.rows[0]) {
      return { requiredCategories: parseRequiredCategories(r.rows[0].required_categories), persisted: true }
    }
  } catch {
    // 表未迁移时降级默认值，不拖垮订单页/首页
  }
  return { requiredCategories: ['artwork'], persisted: false }
}

export async function updateOrderFileSettings(
  required: OrderFileCategory[],
  actorId: string,
): Promise<void> {
  const clean = normalizeRequiredCategories(required)
  await query(
    `INSERT INTO erp.order_file_settings (id, required_categories, updated_by)
     VALUES (1, $1::text[], $2)
     ON CONFLICT (id) DO UPDATE
       SET required_categories = EXCLUDED.required_categories, updated_by = EXCLUDED.updated_by`,
    [clean, actorId],
  )
}

// ─── 列表 / 搜索 ────────────────────────────────────────────────────────────

export async function listOrderFiles(
  orderId: string,
  opts: { includeDeleted?: boolean; currentOnly?: boolean } = {},
): Promise<OrderFileRow[]> {
  const r = await query<DbRow>(
    `${SELECT_FILE}
     WHERE f.order_id = $1
       ${opts.includeDeleted ? '' : 'AND f.deleted_at IS NULL'}
       ${opts.currentOnly ? 'AND f.is_current' : ''}
     ORDER BY f.category, lower(f.file_name), f.version DESC`,
    [orderId],
  )
  return r.rows.map(toRow)
}

export async function searchOrderFiles(input: {
  keyword?: string
  category?: string
  currentOnly?: boolean
  limit?: number
}): Promise<OrderFileRow[]> {
  const keyword = (input.keyword ?? '').trim()
  const params: unknown[] = []
  const where: string[] = ['f.deleted_at IS NULL']
  if (input.currentOnly !== false) where.push('f.is_current')
  if (input.category && isOrderFileCategory(input.category)) {
    params.push(input.category)
    where.push(`f.category = $${params.length}`)
  }
  if (keyword) {
    params.push(containsLikePattern(keyword))
    const p = `$${params.length}`
    where.push(
      `(f.file_name ILIKE ${p} ESCAPE '\\' OR o.code ILIKE ${p} ESCAPE '\\'
        OR o.title ILIKE ${p} ESCAPE '\\' OR c.name ILIKE ${p} ESCAPE '\\'
        OR COALESCE(f.product_name, '') ILIKE ${p} ESCAPE '\\'
        OR COALESCE(f.component_label, '') ILIKE ${p} ESCAPE '\\')`,
    )
  }
  params.push(Math.min(Math.max(input.limit ?? 200, 1), 500))
  const r = await query<DbRow>(
    `${SELECT_FILE} WHERE ${where.join(' AND ')}
     ORDER BY f.created_at DESC LIMIT $${params.length}`,
    params,
  )
  return r.rows.map(toRow)
}

const DIFF_MAX_BYTES = 64 * 1024 * 1024
/** 读文件字节做差异检测：bytea 直取，落盘/NAS 流式收集；超限返回 null 明示未检测。 */
async function readFileBytesBounded(
  client: PoolClient,
  fileId: string,
  maxBytes = DIFF_MAX_BYTES,
): Promise<Buffer | null> {
  const r = await client.query<{ content: Buffer | null; storage_kind: string | null; storage_path: string | null; size_bytes: string }>(
    'SELECT content, storage_kind, storage_path, size_bytes::text AS size_bytes FROM erp.order_files WHERE id=$1', [fileId])
  const row = r.rows[0]
  if (!row || Number(row.size_bytes) > maxBytes) return null
  if (row.content) return row.content
  if (!row.storage_path) return null
  const chunks: Buffer[] = []; let total = 0
  for await (const chunk of readStored(row.storage_path, row.storage_kind === 'nas' ? 'nas' : 'disk')) {
    const b = Buffer.from(chunk as Buffer); total += b.length
    if (total > maxBytes) return null
    chunks.push(b)
  }
  return Buffer.concat(chunks)
}


/**
 * 版本对比降级（2026-12-28 事故）：确定性 diff / AI 摘要任何失败都不能
 * 回滚文件保存——文件照常入库，对比区标注 diff_failed 可重试。
 * 返回值入库前再过 sanitizeDbJsonValue 清洗（双保险）。
 */
export async function computeArtworkDiffSafely(
  input: {
    beforeBuf: Uint8Array | null
    beforeName: string
    afterBuf: Uint8Array
    afterName: string
    prefix?: DiffItem | null
  },
  deps: {
    build?: typeof buildDiff
    summarize?: typeof aiSummarizeDiff
  } = {},
): Promise<{ diff: DiffItem[]; aiSummary: string | null; diffFailed: boolean }> {
  try {
    const items = await (deps.build ?? buildDiff)(
      input.beforeBuf, input.beforeName, input.afterBuf, input.afterName)
    const diff = sanitizeDbJsonValue(input.prefix ? [input.prefix, ...items] : items)
    let aiSummary: string | null = null
    try {
      aiSummary = sanitizeDbTextOrNull(await (deps.summarize ?? aiSummarizeDiff)(items))
    } catch { aiSummary = null }
    return { diff, aiSummary, diffFailed: false }
  } catch {
    return {
      diff: [{
        kind: 'diff_failed',
        label: '版本对比失败，文件已保存',
        detail: '自动对比时出错，未对比不等于无更改；文件已正常保存为新版本，可点「重新对比」重试，或人工核对并填写更新说明',
      }],
      aiSummary: null,
      diffFailed: true,
    }
  }
}

// ─── 上传（登录可用）────────────────────────────────────────────────────────

export type UploadFileInput = {
  fileName: string
  mimeType: string
  buffer: Uint8Array
}

export type UploadResult = {
  fileName: string
  id: string
  version: number
  duplicate: boolean
  versionGroupId?: string
  /** 文件已保存但自动版本对比失败（diff_summary 标注 diff_failed，可重试） */
  diffFailed?: boolean
}

export async function uploadOrderFiles(input: {
  orderId: string
  category: OrderFileCategory
  productName?: string | null
  componentId?: string | null
  componentLabel?: string | null
  note?: string | null
  changeNote?: string | null
  externalSourceUrl?: string | null
  externalSourceSha256?: string | null
  /** 指定目标文件：新文件进其版本链作下一版（v2/v3…递增），类别/归属以目标为准 */
  targetFileId?: string | null
  /** 明确作为全新独立文件：即使同名也不进已有版本链 */
  asNewFile?: boolean
  files: UploadFileInput[]
  actorId: string
}): Promise<UploadResult[]> {
  if (!isOrderFileCategory(input.category)) throw new OrderFileError('文件类别不合法')
  if (input.files.length === 0) throw new OrderFileError('没有选择文件')
  if (input.files.length > ORDER_FILE_MAX_BATCH) {
    throw new OrderFileError(`一次最多上传 ${ORDER_FILE_MAX_BATCH} 个文件，请分批上传`)
  }

  // 先全量校验再落库：一批里有一个坏文件整批拒绝，避免半成功难对账
  const prepared = input.files.map((f) => {
    const meta = validateOrderFileMeta({
      fileName: f.fileName,
      mimeType: f.mimeType,
      sizeBytes: f.buffer.byteLength,
      maxBytes: maxFileBytes(),
    })
    if (!meta.ok) throw new OrderFileError(meta.error, 422)
    if (!validateFileSignature(meta.extension, f.buffer.subarray(0, 1024))) {
      throw new OrderFileError(
        `文件「${sanitizeFileName(f.fileName)}」内容与扩展名 .${meta.extension} 不符，已拒绝`,
        422,
      )
    }
    return {
      fileName: sanitizeFileName(f.fileName),
      mimeType: meta.mimeType,
      buffer: f.buffer,
      sha256: createHash('sha256').update(f.buffer).digest('hex'),
    }
  })

  return withTransaction(async (client) => {
    const order = await client.query<{ id: string; components: { items?: BomComponentLike[] } }>(
      'SELECT id, components FROM erp.orders WHERE id = $1 FOR UPDATE',
      [input.orderId],
    )
    if (!order.rows[0]) throw new OrderFileError('订单不存在', 404)
    // 归属以订单 BOM 为准复核：部件必须属于本订单，游戏/标签服务端派生，不信任客户端
    const scopeOptions = scopeOptionsFromBom(order.rows[0].components?.items ?? [])
    let scope: OrderFileScopeOption | null = null
    if (input.componentId) {
      scope = scopeOptions.find((o) => o.componentId === input.componentId) ?? null
      if (!scope) throw new OrderFileError('所选部件不属于该订单，请刷新后重新选择', 422)
    } else if (input.productName) {
      const named = scopeOptions.filter((o) => o.productName === input.productName)
      if (named.length === 0) throw new OrderFileError('所选游戏不属于该订单，请刷新后重新选择', 422)
    }
    let productGroup = scope?.productGroup ?? null
    let productName = scope?.productName ?? input.productName ?? null
    let componentType = scope?.componentType ?? null
    let componentLabel = scope?.label ?? null
    let componentId = input.componentId ?? null
    // 上传新版本：目标文件决定版本链、类别与归属，不靠同名猜
    let targetGroupId: string | null = null
    let targetFileName: string | null = null
    if (input.targetFileId) {
      const t = await client.query<{
        version_group_id: string; category: string; product_group: string | null
        product_name: string | null; component_id: string | null
        component_type: string | null; component_label: string | null; file_name: string
        source_file_id: string | null
      }>(
        `SELECT version_group_id, category, product_group, product_name, component_id,
                component_type, component_label, file_name, source_file_id
         FROM erp.order_files WHERE id=$1 AND order_id=$2 AND deleted_at IS NULL FOR UPDATE`,
        [input.targetFileId, input.orderId],
      )
      const target = t.rows[0]
      if (!target) throw new OrderFileError('目标文件不存在或不属于该订单，请刷新后重试', 404)
      if (target.source_file_id) throw new OrderFileError('目标是共用引用行，请到实体文件处上传新版本', 409)
      if (target.category !== input.category) {
        throw new OrderFileError(
          `目标文件是${ORDER_FILE_CATEGORY_LABELS[isOrderFileCategory(target.category) ? target.category : 'other']}，与上传类别不一致`, 422)
      }
      targetGroupId = target.version_group_id
      targetFileName = target.file_name
      productGroup = target.product_group; productName = target.product_name
      componentId = target.component_id; componentType = target.component_type
      componentLabel = target.component_label
    }

    const results: UploadResult[] = []
    for (const f of prepared) {
      // 指定目标 → 整条版本链；明确新文件 → 不匹配；否则同名同范围自动进链（旧行为）
      const existing = targetGroupId
        ? await client.query<{ id: string; version_group_id: string; version: number; sha256: string; is_current: boolean; version_status: string | null }>(
            `SELECT id, version_group_id, version, sha256, is_current, version_status
             FROM erp.order_files WHERE version_group_id=$1 AND deleted_at IS NULL ORDER BY version`,
            [targetGroupId])
        : input.asNewFile
          ? { rows: [] as Array<{ id: string; version_group_id: string; version: number; sha256: string; is_current: boolean; version_status: string | null }> }
          : await client.query<{ id: string; version_group_id: string; version: number; sha256: string; is_current: boolean; version_status: string | null }>(
              `SELECT id, version_group_id, version, sha256, is_current, version_status
               FROM erp.order_files
               WHERE order_id = $1 AND category = $2 AND deleted_at IS NULL
                 AND lower(regexp_replace(file_name, '\\s+', ' ', 'g')) = $3
                 AND COALESCE(product_name, '') = COALESCE($4, '')
                 AND COALESCE(component_id, '') = COALESCE($5, '')
               ORDER BY version`,
              [input.orderId, input.category, normalizeFileNameKey(f.fileName), productName, componentId],
            )
      const plan = planNextVersion(
        existing.rows.map((r) => ({
          version: r.version,
          sha256: r.sha256,
          isCurrent: r.is_current,
        })),
        f.sha256,
      )
      const groupIdOf = (rows: typeof existing.rows) => rows[0]?.version_group_id
      if (plan.action === 'duplicate') {
        const cur = existing.rows.find((r) => r.is_current)!
        results.push({ fileName: f.fileName, id: cur.id, version: cur.version, duplicate: true, versionGroupId: groupIdOf(existing.rows) })
        continue
      }
      const groupId =
        plan.action === 'new_group' ? randomUUID() : existing.rows[0].version_group_id
      const isArtwork = input.category === 'artwork'
      // 印刷稿新版先草稿，不顶生产版；其他类别保持原行为
      if (plan.action === 'new_version' && !isArtwork) {
        await client.query(
          'UPDATE erp.order_files SET is_current = false WHERE version_group_id = $1 AND deleted_at IS NULL',
          [groupId],
        )
      }
      // 差异清单：与当前确认版比对（PDF 确定性检测 + AI 摘要降级）
      let diffSummary: unknown = null; let aiSummary: string | null = null; let diffFailed = false
      if (isArtwork) {
        // 自动前后对比：基线优先当前确认版，无确认版用最高版（v1草稿→v2 也对比）；对比失败降级不回滚上传
        const baseline = pickDiffBaseline(existing.rows.map((r) => ({ ...r, isCurrent: r.is_current, versionStatus: r.version_status })))
        const beforeBuf = baseline ? await readFileBytesBounded(client, baseline.id) : null
        const computed = await computeArtworkDiffSafely({
          beforeBuf, beforeName: f.fileName, afterBuf: f.buffer, afterName: f.fileName,
          prefix: baseline
            ? { kind: 'version_pair', label: `对比 v${baseline.version}→v${plan.version}`, detail: baseline.is_current ? `与当前确认版 v${baseline.version} 自动对比（AI识别差异蓝框，人工批注黄框）` : `与上一版 v${baseline.version}（未确认）自动对比` }
            : null,
        })
        diffSummary = computed.diff; aiSummary = computed.aiSummary; diffFailed = computed.diffFailed
      }
      // 磁盘存储：配置目录后大文件落盘，旧 bytea 兼容
      let storageKind = 'bytea'; let storagePath: string | null = null; let content: Buffer | null = Buffer.from(f.buffer)
      if (fileStoreDir() && f.buffer.byteLength > 10 * 1024 * 1024) {
        const ext = f.fileName.split('.').pop() ?? ''
        const written = await writeToStore(Readable.from(Buffer.from(f.buffer)), ext)
        if (written.sha256 !== f.sha256) throw new OrderFileError('文件落盘哈希校验失败', 500)
        storageKind = 'disk'; storagePath = written.relPath; content = null
      }
      const ins = await client.query<{ id: string }>(
        `INSERT INTO erp.order_files
           (order_id, version_group_id, version, is_current, category, product_group, product_name,
            component_id, component_type, component_label, file_name, mime_type, size_bytes, sha256,
            content, note, uploaded_by, version_status, change_note, external_source_url,
            external_source_sha256, storage_kind, storage_path, diff_summary, ai_change_summary)
         VALUES ($1,$2,$3,$17,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$18,$19,$20,$21,$22,$23,$24,$25)
         RETURNING id`,
        [
          input.orderId,
          groupId,
          plan.version,
          input.category,
          productGroup,
          productName,
          componentId,
          componentType,
          componentLabel,
          f.fileName,
          f.mimeType,
          f.buffer.byteLength,
          f.sha256,
          content,
          sanitizeDbTextOrNull(input.note),
          input.actorId,
          !isArtwork,
          isArtwork ? 'draft' : 'confirmed',
          sanitizeDbTextOrNull(input.changeNote ?? input.note),
          input.externalSourceUrl ?? null,
          input.externalSourceSha256 ?? null,
          storageKind, storagePath,
          diffSummary ? JSON.stringify(sanitizeDbJsonValue(diffSummary)) : null, sanitizeDbTextOrNull(aiSummary),
        ],
      )
      await audit(
        client,
        ins.rows[0].id,
        input.orderId,
        'upload',
        input.actorId,
        targetGroupId
          ? `上传新版本「${f.fileName}」v${plan.version}（并入「${targetFileName}」版本链）`
          : `上传${ORDER_FILE_CATEGORY_LABELS[input.category]}「${f.fileName}」v${plan.version}${input.asNewFile ? '（独立新文件）' : ''}`,
      )
      if (isArtwork && componentId) {
        await clearPrintExemptionInTx(client, {
          orderId: input.orderId, componentId, actorId: input.actorId,
          reason: '已上传印刷稿件',
        })
      }
      results.push({ fileName: f.fileName, id: ins.rows[0].id, version: plan.version, duplicate: false, versionGroupId: groupId, diffFailed })
    }
    return results
  })
}


// 分片落盘后登记：不把整文件读进内存；大文件差异检测跳过并注明
export async function registerStoredOrderFile(input:{orderId:string;category:OrderFileCategory;productName?:string|null;componentId?:string|null;note?:string|null;fileName:string;mimeType:string;size:number;sha256:string;head:Buffer;storagePath:string;storageKind?:StoredKind;actorId:string;targetFileId?:string|null;asNewFile?:boolean}):Promise<UploadResult>{
  const storageKind=input.storageKind??'disk';let finalPath=input.storagePath
  const meta=validateOrderFileMeta({fileName:input.fileName,mimeType:input.mimeType,sizeBytes:input.size,maxBytes:storageKind==='nas'?nasMaxFileBytes():maxFileBytes()})
  if(!meta.ok){await deleteStored(input.storagePath,storageKind);throw new OrderFileError(meta.error,422)}
  if(!validateFileSignature(meta.extension,input.head)){await deleteStored(input.storagePath,storageKind);throw new OrderFileError(`文件内容与扩展名 .${meta.extension} 不符，已拒绝`,422)}
  const fileName=sanitizeFileName(input.fileName);const isArtwork=input.category==='artwork'
  try{
  return await withTransaction(async(client)=>{
    const order=await client.query<{id:string;code:string;customer_name:string;components:{items?:BomComponentLike[]}}>("SELECT o.id,o.code,c.name AS customer_name,o.components FROM erp.orders o JOIN erp.customers c ON c.id=o.customer_id WHERE o.id=$1 FOR UPDATE OF o",[input.orderId])
    if(!order.rows[0])throw new OrderFileError('订单不存在',404)
    const scopeOptions=scopeOptionsFromBom(order.rows[0].components?.items??[]);let scope:OrderFileScopeOption|null=null
    if(input.componentId){scope=scopeOptions.find(o=>o.componentId===input.componentId)??null;if(!scope)throw new OrderFileError('所选部件不属于该订单',422)}
    else if(input.productName&&scopeOptions.filter(o=>o.productName===input.productName).length===0)throw new OrderFileError('所选游戏不属于该订单',422)
    let productName=scope?.productName??input.productName??null
    let productGroup=scope?.productGroup??null,componentId=input.componentId??null
    let componentType=scope?.componentType??null,componentLabel=scope?.label??null
    // 分片上传新版本：带目标文件 id 进同一版本链，归属以目标为准
    let targetGroupId:string|null=null,targetFileName:string|null=null
    if(input.targetFileId){
      const t=await client.query<{version_group_id:string;category:string;product_group:string|null;product_name:string|null;component_id:string|null;component_type:string|null;component_label:string|null;file_name:string;source_file_id:string|null}>(
        `SELECT version_group_id,category,product_group,product_name,component_id,component_type,component_label,file_name,source_file_id
         FROM erp.order_files WHERE id=$1 AND order_id=$2 AND deleted_at IS NULL FOR UPDATE`,[input.targetFileId,input.orderId])
      const target=t.rows[0]
      if(!target)throw new OrderFileError('目标文件不存在或不属于该订单，请刷新后重试',404)
      if(target.source_file_id)throw new OrderFileError('目标是共用引用行，请到实体文件处上传新版本',409)
      if(target.category!==input.category)throw new OrderFileError('目标文件类别与上传类别不一致',422)
      targetGroupId=target.version_group_id;targetFileName=target.file_name
      productGroup=target.product_group;productName=target.product_name
      componentId=target.component_id;componentType=target.component_type;componentLabel=target.component_label
    }
    type ExistingRow={id:string;version_group_id:string;version:number;sha256:string;is_current:boolean;version_status:string|null}
    const existing=targetGroupId
      ?await client.query<ExistingRow>(`SELECT id,version_group_id,version,sha256,is_current,version_status FROM erp.order_files WHERE version_group_id=$1 AND deleted_at IS NULL ORDER BY version`,[targetGroupId])
      :input.asNewFile
        ?{rows:[] as ExistingRow[]}
        :await client.query<ExistingRow>(
          `SELECT id,version_group_id,version,sha256,is_current,version_status FROM erp.order_files WHERE order_id=$1 AND category=$2 AND deleted_at IS NULL AND lower(regexp_replace(file_name,'\\s+',' ','g'))=$3 AND COALESCE(product_name,'')=COALESCE($4,'') AND COALESCE(component_id,'')=COALESCE($5,'') ORDER BY version`,
          [input.orderId,input.category,normalizeFileNameKey(fileName),productName,componentId])
    const plan=planNextVersion(existing.rows.map(r=>({version:r.version,sha256:r.sha256,isCurrent:r.is_current})),input.sha256)
    if(plan.action==='duplicate'){await deleteStored(input.storagePath,storageKind);const cur=existing.rows.find(r=>r.is_current)!;return{fileName,id:cur.id,version:cur.version,duplicate:true,versionGroupId:cur.version_group_id}}
    const groupId=plan.action==='new_group'?randomUUID():existing.rows[0].version_group_id
    if(plan.action==='new_version'&&!isArtwork)await client.query('UPDATE erp.order_files SET is_current=false WHERE version_group_id=$1 AND deleted_at IS NULL',[groupId])
    // 自动前后对比：≤64MB 分片文件也读回与上一确认版（无则最高版）对比，不再一律跳过
    let diff:unknown=null,aiSummary:string|null=null,diffFailed=false
    if(isArtwork){
      if(isAiFileName(fileName)&&!isPdfCompatibleHead(input.head)){
        diff=[{kind:'unsupported_ai',label:'AI 非 PDF 兼容版，未做内容差异检测',detail:'此 .ai 未勾选「创建 PDF 兼容文件」，未检测不等于无更改；请另存 PDF 兼容版重新上传，或人工核对'}]
      }else{
        const baseline=pickDiffBaseline(existing.rows.map(r=>({...r,isCurrent:r.is_current,versionStatus:r.version_status})))
        const afterBuf=input.size<=DIFF_MAX_BYTES?await readStoredBounded(input.storagePath,storageKind):null
        const beforeBuf=baseline?await readFileBytesBounded(client,baseline.id):null
        if(afterBuf&&(beforeBuf||!baseline)){
          const computed=await computeArtworkDiffSafely({beforeBuf,beforeName:fileName,afterBuf,afterName:fileName,
            prefix:baseline?{kind:'version_pair',label:`对比 v${baseline.version}→v${plan.version}`,detail:baseline.is_current?`与当前确认版 v${baseline.version} 自动对比（AI识别差异蓝框，人工批注黄框）`:`与上一版 v${baseline.version}（未确认）自动对比`}:null})
          diff=computed.diff;aiSummary=computed.aiSummary;diffFailed=computed.diffFailed
        }else{
          diff=[{kind:'large_file',label:'大文件未做内容差异检测',detail:`文件超过 ${Math.round(DIFF_MAX_BYTES/1048576)}MB 自动对比上限，未检测不等于无更改，请人工核对条码/颜色并在对比视图手动批注`}]
        }
      }
    }
    if(storageKind==='nas'){finalPath=await moveStoredWithinNas(input.storagePath,planNasRelPath({customerName:order.rows[0].customer_name,orderCode:order.rows[0].code,productName,componentLabel,category:input.category,version:plan.version,fileName}))}
    const ins=await client.query<{id:string}>(
      `INSERT INTO erp.order_files (order_id,version_group_id,version,is_current,category,product_group,product_name,component_id,component_type,component_label,file_name,mime_type,size_bytes,sha256,content,note,uploaded_by,version_status,change_note,storage_kind,storage_path,diff_summary,ai_change_summary)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,NULL,$15,$16,$17,$18,$21,$19,$20,$22) RETURNING id`,
      [input.orderId,groupId,plan.version,!isArtwork,input.category,productGroup,productName,componentId,componentType,componentLabel,fileName,meta.mimeType,input.size,input.sha256,sanitizeDbTextOrNull(input.note),input.actorId,isArtwork?'draft':'confirmed',sanitizeDbTextOrNull(input.note),finalPath,diff?JSON.stringify(sanitizeDbJsonValue(diff)):null,storageKind,sanitizeDbTextOrNull(aiSummary)])
    await audit(client,ins.rows[0].id,input.orderId,'upload',input.actorId,
      targetGroupId?`分片上传新版本「${fileName}」v${plan.version}（并入「${targetFileName}」版本链）`:`分片上传${ORDER_FILE_CATEGORY_LABELS[input.category]}「${fileName}」v${plan.version}${input.asNewFile?'（独立新文件）':''}`)
    if(isArtwork&&componentId)await clearPrintExemptionInTx(client,{orderId:input.orderId,componentId,actorId:input.actorId,reason:'已上传印刷稿件'})
    return{fileName,id:ins.rows[0].id,version:plan.version,duplicate:false,versionGroupId:groupId,diffFailed}
  })}catch(e){await deleteStored(finalPath,storageKind);if(finalPath!==input.storagePath)await deleteStored(input.storagePath,storageKind);throw e}
}

async function readStoredBounded(relPath:string,kind:StoredKind):Promise<Buffer|null>{
  const chunks:Buffer[]=[];let total=0
  try{
    for await(const chunk of readStored(relPath,kind)){
      const b=Buffer.from(chunk as Buffer);total+=b.length
      if(total>DIFF_MAX_BYTES)return null
      chunks.push(b)
    }
  }catch{return null}
  return Buffer.concat(chunks)
}

// ─── 下载（登录可用，引用行解析到实体字节）──────────────────────────────────

export async function downloadOrderFile(
  fileId: string,
): Promise<{ buffer: Buffer; fileName: string; mimeType: string } | { stream: ReturnType<typeof readFromStore>; storagePath: string; storageKind: StoredKind; fileName: string; mimeType: string; sizeBytes: number } | null> {
  let currentId: string | null = fileId
  // 引用链至多跟随 10 跳，防环
  for (let hop = 0; hop < 10 && currentId; hop++) {
    const r: { rows: Array<{ content: Buffer | null; storage_kind: string | null; storage_path: string | null; size_bytes: string; source_file_id: string | null; file_name: string; mime_type: string; deleted_at: string | null }> } =
      await query(
        `SELECT content, storage_kind, storage_path, size_bytes::text AS size_bytes, source_file_id, file_name, mime_type, deleted_at::text AS deleted_at
         FROM erp.order_files WHERE id = $1`,
        [currentId],
      )
    const row = r.rows[0]
    if (!row || row.deleted_at) return null
    if ((row.storage_kind === 'disk' || row.storage_kind === 'nas') && row.storage_path) {
      const kind=row.storage_kind as StoredKind
      return { stream: readStored(row.storage_path,kind), storagePath: row.storage_path, storageKind: kind, fileName: row.file_name, mimeType: row.mime_type, sizeBytes: Number(row.size_bytes) }
    }
    if (row.content) {
      return { buffer: row.content, fileName: row.file_name, mimeType: row.mime_type }
    }
    currentId = row.source_file_id
  }
  return null
}

// ─── 删除 / 恢复 / 回滚（仅管理员，路由层守卫）──────────────────────────────

async function getFileForUpdate(client: PoolClient, fileId: string) {
  const r = await client.query<{
    id: string
    order_id: string
    version_group_id: string
    version: number
    is_current: boolean
    file_name: string
    category: string
    component_id: string | null
    component_label: string | null
    product_name: string | null
    deleted_at: string | null
  }>(
    `SELECT id, order_id, version_group_id, version, is_current, file_name,
            category, component_id, component_label, product_name,
            deleted_at::text AS deleted_at
     FROM erp.order_files WHERE id = $1 FOR UPDATE`,
    [fileId],
  )
  return r.rows[0] ?? null
}

export async function softDeleteOrderFile(fileId: string, actorId: string): Promise<void> {
  await withTransaction(async (client) => {
    const file = await getFileForUpdate(client, fileId)
    if (!file) throw new OrderFileError('文件不存在', 404)
    if (file.deleted_at) throw new OrderFileError('文件已删除', 409)
    await client.query(
      'UPDATE erp.order_files SET deleted_at = now(), deleted_by = $2, is_current = false WHERE id = $1',
      [fileId, actorId],
    )
    if (file.is_current) {
      const rest = await client.query<{ version: number; is_current: boolean }>(
        `SELECT version, is_current FROM erp.order_files
         WHERE version_group_id = $1 AND deleted_at IS NULL`,
        [file.version_group_id],
      )
      const promote = promotionAfterDelete(
        rest.rows.map((r) => ({ version: r.version, sha256: '', isCurrent: r.is_current })),
      )
      if (promote != null) {
        await client.query(
          `UPDATE erp.order_files SET is_current = true
           WHERE version_group_id = $1 AND version = $2 AND deleted_at IS NULL`,
          [file.version_group_id, promote],
        )
      }
    }
    await audit(client, fileId, file.order_id, 'delete', actorId, `删除「${file.file_name}」v${file.version}`)
    await recordEntityAudit(client, {
      entityType: 'order_file',
      entityId: fileId,
      entityLabel: `${file.file_name} v${file.version}`,
      action: 'delete',
      actorId,
      orderId: file.order_id,
      before: {
        fileName: file.file_name, version: file.version, category: file.category,
        componentId: file.component_id, isCurrent: file.is_current, deleted: false,
      },
      after: {
        fileName: file.file_name, version: file.version, category: file.category,
        componentId: file.component_id, isCurrent: false, deleted: true,
      },
    })
  })
}

export async function restoreOrderFile(fileId: string, actorId: string): Promise<void> {
  await withTransaction(async (client) => {
    const file = await getFileForUpdate(client, fileId)
    if (!file) throw new OrderFileError('文件不存在', 404)
    if (!file.deleted_at) throw new OrderFileError('文件未删除，无需恢复', 409)
    const clash = await client.query(
      `SELECT 1 FROM erp.order_files
       WHERE version_group_id = $1 AND version = $2 AND deleted_at IS NULL`,
      [file.version_group_id, file.version],
    )
    if (clash.rows[0]) {
      throw new OrderFileError(`版本链里已有 v${file.version}，恢复会冲突，请先处理现有版本`, 409)
    }
    const hasCurrent = await client.query(
      `SELECT 1 FROM erp.order_files
       WHERE version_group_id = $1 AND is_current AND deleted_at IS NULL`,
      [file.version_group_id],
    )
    await client.query(
      'UPDATE erp.order_files SET deleted_at = NULL, deleted_by = NULL, is_current = $2 WHERE id = $1',
      [fileId, !hasCurrent.rows[0]],
    )
    await audit(client, fileId, file.order_id, 'restore', actorId, `恢复「${file.file_name}」v${file.version}`)
    await recordEntityAudit(client, {
      entityType: 'order_file',
      entityId: fileId,
      entityLabel: `${file.file_name} v${file.version}`,
      action: 'restore',
      actorId,
      orderId: file.order_id,
      before: {
        fileName: file.file_name, version: file.version, category: file.category,
        componentId: file.component_id, isCurrent: file.is_current, deleted: true,
      },
      after: {
        fileName: file.file_name, version: file.version, category: file.category,
        componentId: file.component_id, isCurrent: !hasCurrent.rows[0], deleted: false,
      },
    })
  })
}

/** 回滚：把指定旧版设为当前版（不删任何版本）。 */
export async function rollbackOrderFile(fileId: string, actorId: string): Promise<void> {
  await withTransaction(async (client) => {
    const file = await getFileForUpdate(client, fileId)
    if (!file) throw new OrderFileError('文件不存在', 404)
    if (file.deleted_at) throw new OrderFileError('已删除文件不能设为当前版，请先恢复', 409)
    if (file.is_current) throw new OrderFileError('该版本已是当前版', 409)
    await client.query(
      'UPDATE erp.order_files SET is_current = false WHERE version_group_id = $1 AND deleted_at IS NULL',
      [file.version_group_id],
    )
    await client.query('UPDATE erp.order_files SET is_current = true WHERE id = $1', [fileId])
    await audit(
      client,
      fileId,
      file.order_id,
      'rollback',
      actorId,
      `回滚「${file.file_name}」到 v${file.version} 为当前版`,
    )
    await recordEntityAudit(client, {
      entityType: 'order_file',
      entityId: fileId,
      entityLabel: `${file.file_name} v${file.version}`,
      action: 'rollback',
      actorId,
      orderId: file.order_id,
      before: { fileName: file.file_name, version: file.version, isCurrent: false },
      after: { fileName: file.file_name, version: file.version, isCurrent: true },
    })
  })
}



// ─── 重命名 / 改类别（整条版本链，AI 总控第三批；登录可用） ─────────────────

/**
 * 把文件整条版本链一起重命名和/或改类别，版本链规则不破坏：
 * 同订单同部件范围同类别下已有同名版本链时拒绝（不自动合并，防误并），
 * 改扩展名时须仍在白名单内。审计记入 order_file_audit。
 */
export async function renameOrRecategorizeOrderFile(input: {
  fileId: string
  newFileName?: string | null
  category?: OrderFileCategory | null
  actorId: string
  expectedBefore?: { fileName: string; category: string; componentId: string | null }
}): Promise<{ fileName: string; category: OrderFileCategory; versions: number }> {
  return withTransaction(async (client) => {
    const head = await client.query<{
      id: string
      order_id: string
      version_group_id: string
      file_name: string
      category: string
      component_id: string | null
      deleted_at: string | null
    }>(
      `SELECT id, order_id, version_group_id, file_name, category, component_id,
              deleted_at::text AS deleted_at
       FROM erp.order_files WHERE id = $1 FOR UPDATE`,
      [input.fileId],
    )
    const file = head.rows[0]
    if (!file) throw new OrderFileError('文件不存在', 404)
    if (file.deleted_at) throw new OrderFileError('文件已删除，请先恢复再修改', 409)
    if (input.expectedBefore) {
      const eb = input.expectedBefore
      if (
        file.file_name !== eb.fileName ||
        file.category !== eb.category ||
        (file.component_id ?? null) !== eb.componentId
      ) {
        throw new OrderFileError('文件在确认卡生成后已被修改，请重新下指令核对最新值', 409)
      }
    }
    const nextName = input.newFileName ? sanitizeFileName(input.newFileName) : file.file_name
    if (!nextName) throw new OrderFileError('新文件名为空')
    const nextCategory: OrderFileCategory =
      input.category ?? (isOrderFileCategory(file.category) ? file.category : 'other')
    if (nextName === file.file_name && nextCategory === file.category) {
      throw new OrderFileError('文件名与类别都没有变化', 409)
    }
    // 改名后扩展名仍须在白名单（防改扩展名绕过上传校验）
    const meta = validateOrderFileMeta({
      fileName: nextName,
      mimeType: '',
      sizeBytes: 1,
    })
    if (!meta.ok) throw new OrderFileError(meta.error, 422)
    // 目标范围已有同类别同名版本链 → 拒绝，不自动合并
    const clash = await client.query(
      `SELECT 1 FROM erp.order_files
       WHERE order_id = $1 AND category = $2 AND deleted_at IS NULL
         AND lower(regexp_replace(file_name, '\\s+', ' ', 'g')) = $3
         AND COALESCE(component_id, '') = COALESCE($4, '')
         AND version_group_id <> $5
       LIMIT 1`,
      [
        file.order_id,
        nextCategory,
        normalizeFileNameKey(nextName),
        file.component_id,
        file.version_group_id,
      ],
    )
    if (clash.rows[0]) {
      throw new OrderFileError(
        `同部件下已有同名文件「${nextName}」（${ORDER_FILE_CATEGORY_LABELS[nextCategory]}），改名/改类别会与它的版本链冲突，已拒绝`,
        409,
      )
    }
    const upd = await client.query(
      `UPDATE erp.order_files SET file_name = $2, category = $3
       WHERE version_group_id = $1 AND deleted_at IS NULL`,
      [file.version_group_id, nextName, nextCategory],
    )
    const changes: string[] = []
    if (nextName !== file.file_name) changes.push(`重命名「${file.file_name}」→「${nextName}」`)
    if (nextCategory !== file.category) {
      changes.push(
        `类别 ${ORDER_FILE_CATEGORY_LABELS[isOrderFileCategory(file.category) ? file.category : 'other']}→${ORDER_FILE_CATEGORY_LABELS[nextCategory]}`,
      )
    }
    await audit(client, file.id, file.order_id, 'rename', input.actorId, changes.join('；'))
    await recordEntityAudit(client, {
      entityType: 'order_file',
      entityId: file.id,
      entityLabel: nextName,
      action: 'rename',
      actorId: input.actorId,
      orderId: file.order_id,
      before: { fileName: file.file_name, category: file.category, componentId: file.component_id },
      after: { fileName: nextName, category: nextCategory, componentId: file.component_id },
    })
    if (nextCategory === 'artwork' && file.component_id) {
      await clearPrintExemptionInTx(client, {
        orderId: file.order_id, componentId: file.component_id, actorId: input.actorId,
        reason: '文件已改为印刷稿件类别',
      })
    }
    return { fileName: nextName, category: nextCategory, versions: upd.rowCount ?? 0 }
  })
}

// ─── 指派 / 重新归属（整条版本链一起移动）──────────────────────────────────

/**
 * 把文件（整条版本链）指派到游戏部件，或 componentId=null 移回未归属/整单。
 * 目标已有同类别同名版本链时合并：版本按创建时间重排，当前版取较新一组的当前版，
 * 不丢任何版本。部件必须属于该订单（服务端按 BOM 复核）。
 */
export async function assignOrderFiles(input: {
  orderId: string
  fileIds: string[]
  componentId: string | null
  actorId: string
}): Promise<{ assigned: number; merged: number }> {
  const ids = [...new Set(input.fileIds)].slice(0, 100)
  if (ids.length === 0) throw new OrderFileError('没有选择文件')
  return withTransaction(async (client) => {
    const order = await client.query<{ components: { items?: BomComponentLike[] } }>(
      'SELECT components FROM erp.orders WHERE id = $1 FOR UPDATE',
      [input.orderId],
    )
    if (!order.rows[0]) throw new OrderFileError('订单不存在', 404)
    const options = scopeOptionsFromBom(order.rows[0].components?.items ?? [])
    const scope = input.componentId
      ? options.find((o) => o.componentId === input.componentId) ?? null
      : null
    if (input.componentId && !scope) {
      throw new OrderFileError('所选部件不属于该订单，请刷新后重新选择', 422)
    }
    const heads = await client.query<{
      version_group_id: string; file_name: string; category: string
      product_group: string | null; product_name: string | null
      component_id: string | null; component_label: string | null
    }>(
      `SELECT DISTINCT version_group_id, file_name, category, product_group,
              product_name, component_id, component_label
       FROM erp.order_files
       WHERE id = ANY($1::uuid[]) AND order_id = $2 AND deleted_at IS NULL`,
      [ids, input.orderId],
    )
    if (heads.rows.length === 0) throw new OrderFileError('文件不存在或不属于该订单', 404)
    let merged = 0
    for (const head of heads.rows) {
      // 目标范围已有同类别同名链 → 合并版本
      const clash = await client.query<{ version_group_id: string }>(
        `SELECT DISTINCT version_group_id FROM erp.order_files
         WHERE order_id = $1 AND category = $2 AND deleted_at IS NULL
           AND lower(regexp_replace(file_name, '\\s+', ' ', 'g')) = $3
           AND COALESCE(component_id, '') = COALESCE($4, '')
           AND version_group_id <> $5`,
        [input.orderId, head.category, normalizeFileNameKey(head.file_name), input.componentId, head.version_group_id],
      )
      const targetGroup = clash.rows[0]?.version_group_id ?? head.version_group_id
      if (clash.rows[0]) {
        merged++
        const versions = await client.query<{ id: string; is_current: boolean; created_at: string }>(
          `SELECT id, is_current, created_at::text AS created_at FROM erp.order_files
           WHERE version_group_id IN ($1, $2) AND deleted_at IS NULL
           ORDER BY created_at, version`,
          [head.version_group_id, targetGroup],
        )
        const currentId =
          versions.rows.filter((v) => v.is_current).sort((a, b) => b.created_at.localeCompare(a.created_at))[0]?.id ??
          versions.rows[versions.rows.length - 1]?.id
        // 先挪到临时负版本号避开唯一索引，再按序重排
        for (const [i, v] of versions.rows.entries()) {
          await client.query('UPDATE erp.order_files SET version = $2, is_current = false WHERE id = $1', [v.id, -(i + 1)])
        }
        for (const [i, v] of versions.rows.entries()) {
          await client.query(
            'UPDATE erp.order_files SET version_group_id = $2, version = $3, is_current = $4 WHERE id = $1',
            [v.id, targetGroup, i + 1, v.id === currentId],
          )
        }
      }
      await client.query(
        `UPDATE erp.order_files
         SET product_group = $2, product_name = $3, component_id = $4,
             component_type = $5, component_label = $6
         WHERE version_group_id = $1`,
        [targetGroup, scope?.productGroup ?? null, scope?.productName ?? null,
         scope?.componentId ?? null, scope?.componentType ?? null, scope?.label ?? null],
      )
      const anyFile = await client.query<{ id: string }>(
        'SELECT id FROM erp.order_files WHERE version_group_id = $1 ORDER BY version DESC LIMIT 1',
        [targetGroup],
      )
      if (anyFile.rows[0]) {
        await audit(client, anyFile.rows[0].id, input.orderId, 'assign', input.actorId,
          scope ? `指派「${head.file_name}」到 ${scope.productName ?? '游戏'}·${scope.label}`
                : `把「${head.file_name}」移回未归属/整单`)
        await recordEntityAudit(client, {
          entityType: 'order_file',
          entityId: anyFile.rows[0].id,
          entityLabel: head.file_name,
          action: 'assign',
          actorId: input.actorId,
          orderId: input.orderId,
          before: {
            fileName: head.file_name,
            category: head.category,
            productGroup: head.product_group,
            productName: head.product_name,
            componentId: head.component_id,
            componentLabel: head.component_label,
          },
          after: {
            fileName: head.file_name,
            category: head.category,
            productGroup: scope?.productGroup ?? null,
            productName: scope?.productName ?? null,
            componentId: scope?.componentId ?? null,
            componentLabel: scope?.label ?? null,
          },
        })
      }
      if (head.category === 'artwork' && scope) {
        await clearPrintExemptionInTx(client, {
          orderId: input.orderId, componentId: scope.componentId, actorId: input.actorId,
          reason: '印刷稿件已指派到该部件',
        })
      }
    }
    return { assigned: heads.rows.length, merged }
  })
}

// ─── 返单带出引用 ───────────────────────────────────────────────────────────

export type CarryCandidate = {
  id: string
  category: OrderFileCategory
  fileName: string
  version: number
  productName: string | null
  componentId: string | null
  componentLabel: string | null
  sizeBytes: number
  sourceOrderCode: string
}

/** 来源订单当前版文件清单（复制订单/游戏名带入时提示可选带入）。 */
export async function listCarryCandidates(sourceOrderId: string): Promise<CarryCandidate[]> {
  try {
    const rows = await listOrderFiles(sourceOrderId, { currentOnly: true })
    return rows.map((r) => ({
      id: r.id,
      category: r.category,
      fileName: r.fileName,
      version: r.version,
      productName: r.productName,
      componentId: r.componentId,
      componentLabel: r.componentLabel,
      sizeBytes: r.sizeBytes,
      sourceOrderCode: r.orderCode,
    }))
  } catch {
    return []
  }
}

/**
 * 在建单事务内把来源文件以引用行带入新订单（不复制字节，独立版本组）。
 * 版本号沿用来源版本，后续上传新版在此基础上递增。
 */
export async function attachCarryReferencesInTx(
  client: PoolClient,
  input: {
    newOrderId: string
    sourceOrderId?: string | null
    fileIds: string[]
    actorId: string
  },
): Promise<number> {
  const ids = [...new Set(input.fileIds)].slice(0, 100)
  if (ids.length === 0) return 0
  const src = await client.query<{
    id: string
    order_id: string
    order_code: string
    version: number
    category: string
    product_group: string | null
    product_name: string | null
    component_id: string | null
    component_type: string | null
    component_label: string | null
    file_name: string
    mime_type: string
    size_bytes: string
    sha256: string
    version_status: string | null
    confirmed_by: string | null
    confirmed_at: string | null
  }>(
    `SELECT f.id, f.order_id, o.code AS order_code, f.version, f.category, f.product_group,
            f.product_name, f.component_id, f.component_type, f.component_label,
            f.file_name, f.mime_type, f.size_bytes::text AS size_bytes, f.sha256,
            f.version_status, f.confirmed_by, f.confirmed_at::text AS confirmed_at
     FROM erp.order_files f JOIN erp.orders o ON o.id = f.order_id
     WHERE f.id = ANY($1::uuid[]) AND f.deleted_at IS NULL
       AND COALESCE(f.version_status, 'confirmed') <> 'void'`,
    [ids],
  )
  if (src.rows.length !== ids.length) {
    throw new OrderFileError('带入文件中有不存在、已删除或已作废的文件，请刷新后重试', 422)
  }
  if (input.sourceOrderId && src.rows.some((r) => r.order_id !== input.sourceOrderId)) {
    throw new OrderFileError('带入文件不属于来源订单', 422)
  }
  // 按游戏+部件对应到新订单 BOM（新订单部件 id 已重新生成，不能照抄来源 id）
  const bomOf = async (orderId: string) => {
    const r = await client.query<{ components: { items?: BomComponentLike[] } }>(
      'SELECT components FROM erp.orders WHERE id = $1', [orderId])
    return scopeOptionsFromBom(r.rows[0]?.components?.items ?? [])
  }
  const targetOptions = await bomOf(input.newOrderId)
  const sourceOptionsCache = new Map<string, OrderFileScopeOption[]>()
  let attached = 0
  for (const r of src.rows) {
    if (!sourceOptionsCache.has(r.order_id)) sourceOptionsCache.set(r.order_id, await bomOf(r.order_id))
    const mapped = mapCarryScope(
      { productName: r.product_name, componentId: r.component_id, componentType: r.component_type, componentLabel: r.component_label },
      sourceOptionsCache.get(r.order_id)!, targetOptions)
    const ins = await client.query<{ id: string }>(
      `INSERT INTO erp.order_files
         (order_id, version_group_id, version, is_current, category, product_group, product_name,
          component_id, component_type, component_label, file_name, mime_type, size_bytes, sha256,
          content, source_order_id, source_file_id, note, uploaded_by,
          version_status, confirmed_by, confirmed_at)
       VALUES ($1,$2,$3,true,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NULL,$14,$15,$16,$17,$18,$19,$20)
       RETURNING id`,
      [
        input.newOrderId,
        randomUUID(),
        r.version,
        r.category,
        mapped?.productGroup ?? null,
        mapped?.productName ?? r.product_name,
        mapped?.componentId ?? null,
        mapped?.componentType ?? r.component_type,
        mapped?.label ?? r.component_label,
        r.file_name,
        r.mime_type,
        Number(r.size_bytes),
        r.sha256,
        r.order_id,
        r.id,
        `历史带入引用：来源 ${r.order_code} v${r.version}${r.version_status === 'confirmed' ? '（客户确认生产版）' : '（草稿版）'}，未复制文件字节${mapped || !r.component_id ? '' : '；新订单无对应部件，进未归属待指派'}`,
        input.actorId,
        r.version_status ?? 'confirmed',
        r.version_status === 'confirmed' ? r.confirmed_by : null,
        r.version_status === 'confirmed' ? r.confirmed_at : null,
      ],
    )
    if (r.category === 'artwork' && mapped) {
      await clearPrintExemptionInTx(client, {
        orderId: input.newOrderId, componentId: mapped.componentId, actorId: input.actorId,
        reason: '已带入印刷稿件',
      })
    }
    await audit(
      client,
      ins.rows[0].id,
      input.newOrderId,
      'carry_reference',
      input.actorId,
      `历史带入「${r.file_name}」来源 ${r.order_code} v${r.version} 引用`,
    )
    attached++
  }
  return attached
}

export type HistoricalCarryResult = {
  attached: number
  /** 目标订单游戏名；无游戏名或无历史时 attached=0，界面据此明示 */
  productNames: string[]
}

/**
 * 同客户同产品历史文稿自动带入（建单事务内 / 已建空草稿补救共用）：
 * 按 BOM 游戏名找该客户其他订单的印刷/打样稿，确认生产版优先，
 * 以引用行带入（字节一份、独立版本组，新订单上传新版不影响旧链）。
 * 已有同名同类文件跳过，可重复调用。
 */
export async function carryHistoricalArtworkInTx(
  client: PoolClient,
  input: {
    orderId: string
    actorId: string
    /** 建单事务内已知客户与游戏名时直传，免重复查刚插入的订单行 */
    customerId?: string
    productNames?: string[]
  },
): Promise<HistoricalCarryResult> {
  let customerId = input.customerId
  let productNames = input.productNames
  if (!customerId || !productNames) {
    const target = await client.query<{
      customer_id: string
      components: { items?: BomComponentLike[] }
    }>('SELECT customer_id, components FROM erp.orders WHERE id = $1', [input.orderId])
    if (!target.rows[0]) throw new OrderFileError('订单不存在', 404)
    customerId = target.rows[0].customer_id
    const items = target.rows[0].components?.items ?? []
    productNames = [
      ...new Set(items.map((it) => it.productName?.trim()).filter(Boolean) as string[]),
    ]
  }
  if (productNames.length === 0) return { attached: 0, productNames }
  const [cand, existing] = await Promise.all([
    client.query<{
      id: string; order_id: string; order_code: string; order_created_at: string
      version_group_id: string; version: number; is_current: boolean
      version_status: string | null; category: string; product_name: string | null
      component_id: string | null; component_type: string | null
      component_label: string | null; file_name: string
    }>(
      `SELECT f.id, f.order_id, o.code AS order_code, o.created_at::text AS order_created_at,
              f.version_group_id, f.version, f.is_current, f.version_status, f.category,
              f.product_name, f.component_id, f.component_type, f.component_label, f.file_name
       FROM erp.order_files f JOIN erp.orders o ON o.id = f.order_id
       WHERE o.customer_id = $1 AND o.id <> $2
         AND o.status::text NOT IN ('cancelled', 'merged')
         AND f.deleted_at IS NULL
         AND f.category IN ('artwork', 'sample_photo')
         AND f.product_name IS NOT NULL
       ORDER BY o.created_at DESC
       LIMIT 500`,
      [customerId, input.orderId],
    ),
    client.query<{
      category: string; product_name: string | null; component_id: string | null
      file_name: string; source_file_id: string | null
    }>(
      `SELECT category, product_name, component_id, file_name, source_file_id
       FROM erp.order_files WHERE order_id = $1 AND deleted_at IS NULL AND is_current`,
      [input.orderId],
    ),
  ])
  const planned = planHistoricalArtworkCarry({
    targetProductNames: productNames,
    candidates: cand.rows.map((r) => ({
      id: r.id, orderId: r.order_id, orderCode: r.order_code,
      orderCreatedAt: r.order_created_at, versionGroupId: r.version_group_id,
      version: r.version, isCurrent: r.is_current, versionStatus: r.version_status,
      category: r.category, productName: r.product_name, componentId: r.component_id,
      componentType: r.component_type, componentLabel: r.component_label,
      fileName: r.file_name,
    })),
    existing: existing.rows.map((r) => ({
      category: r.category, productName: r.product_name, componentId: r.component_id,
      fileName: r.file_name, sourceFileId: r.source_file_id,
    })),
  })
  const attached = planned.length === 0
    ? 0
    : await attachCarryReferencesInTx(client, {
        newOrderId: input.orderId,
        fileIds: planned.map((p) => p.id),
        actorId: input.actorId,
      })
  // 「无需印刷稿件」标记随历史带入：同客户同游戏的旧单标记过（如棋子/素面盒），
  // 新单同部件不再重复报缺稿；已带入印刷稿的部件不带标记（carry 内校验）。
  // 来源单按创建时间倒序，逐单映射，已带到的部件不再被更旧订单覆盖。
  try {
    const srcOrders = await client.query<{ order_id: string }>(
      `SELECT DISTINCT e.order_id, o.created_at
       FROM erp.order_component_print_exemptions e
       JOIN erp.orders o ON o.id = e.order_id
       WHERE o.customer_id = $1 AND o.id <> $2
         AND o.status::text NOT IN ('cancelled', 'merged')
         AND e.product_name = ANY($3::text[])
       ORDER BY o.created_at DESC
       LIMIT 20`,
      [customerId, input.orderId, productNames],
    )
    for (const srcOrder of srcOrders.rows) {
      await carryPrintExemptionsInTx(client, {
        sourceOrderId: srcOrder.order_id,
        newOrderId: input.orderId,
        actorId: input.actorId,
        source: 'history',
      })
    }
  } catch {
    // 0075 未迁移时跳过标记带入，不拖垮文稿带入
  }
  return { attached, productNames }
}

/** 已建空草稿补救入口：登录可用（路由层守卫），事务内带入并审计。 */
export async function carryHistoricalArtwork(
  orderId: string,
  actorId: string,
): Promise<HistoricalCarryResult> {
  return withTransaction((client) =>
    carryHistoricalArtworkInTx(client, { orderId, actorId }),
  )
}

// ─── 缺文件提醒 ─────────────────────────────────────────────────────────────

export async function missingComponentLabelsForOrder(
  orderId: string,
  status: string,
): Promise<string[]> {
  if (!orderNeedsFiles(status)) return []
  const settings = await getOrderFileSettings()
  if (settings.requiredCategories.length === 0) return []
  try {
    const [files, order, exemptions] = await Promise.all([
      listOrderFiles(orderId, { currentOnly: true }),
      query<{ components: { items?: BomComponentLike[] } }>(
        'SELECT components FROM erp.orders WHERE id = $1', [orderId]),
      listPrintExemptions(orderId),
    ])
    return missingComponentLabels(
      scopeOptionsFromBom(order.rows[0]?.components?.items ?? []),
      files, settings.requiredCategories, ORDER_FILE_CATEGORY_LABELS,
      new Set(exemptions.map((e) => e.componentId)))
  } catch {
    return []
  }
}

export type MissingFileOrder = {
  orderId: string
  orderCode: string
  title: string
  customerName: string
  status: string
  missing: OrderFileCategory[]
  missingLabels: string[]
}

export async function listMissingFileOrders(limit = 50): Promise<MissingFileOrder[]> {
  const settings = await getOrderFileSettings()
  if (settings.requiredCategories.length === 0) return []
  const r = await query<{
    id: string
    code: string
    title: string
    customer_name: string
    status: string
    components: { items?: BomComponentLike[] }
  }>(
    `SELECT o.id, o.code, o.title, c.name AS customer_name, o.status::text AS status, o.components
     FROM erp.orders o
     JOIN erp.customers c ON c.id = o.customer_id
     WHERE o.status NOT IN ('draft', 'cancelled', 'closed', 'order_archived', 'merged')
     ORDER BY o.created_at DESC, o.id DESC
     LIMIT 500`,
  )
  const candidates = r.rows.filter((row) => orderNeedsFiles(row.status))
  if (candidates.length === 0) return []
  // 第 6 批批量化：一次查全部候选订单的当前文件（旧实现逐单
  // missingComponentLabelsForOrder = 每单 2~3 次查询，首页串行 N+1）。
  const fileRows = await query<{
    order_id: string
    version_group_id: string
    category: string
    product_group: string | null
    product_name: string | null
    component_id: string | null
    component_type: string | null
    component_label: string | null
  }>(
    `SELECT order_id, version_group_id, category, product_group, product_name,
            component_id, component_type, component_label
     FROM erp.order_files
     WHERE order_id = ANY($1) AND is_current AND deleted_at IS NULL`,
    [candidates.map((c) => c.id)],
  ).catch(() => null)
  if (!fileRows) return [] // 文件表未迁移时不误报全缺文件
  const filesByOrder = new Map<string, Array<{
    versionGroupId: string
    category: OrderFileCategory
    productGroup: string | null
    productName: string | null
    componentId: string | null
    componentType: string | null
    componentLabel: string | null
    isCurrent: boolean
    deletedAt: string | null
  }>>()
  for (const f of fileRows.rows) {
    const arr = filesByOrder.get(f.order_id) ?? []
    arr.push({
      versionGroupId: f.version_group_id,
      category: isOrderFileCategory(f.category) ? f.category : 'other',
      productGroup: f.product_group,
      productName: f.product_name,
      componentId: f.component_id,
      componentType: f.component_type,
      componentLabel: f.component_label,
      isCurrent: true,
      deletedAt: null,
    })
    filesByOrder.set(f.order_id, arr)
  }
  const exemptByOrder = await exemptIdsByOrder(candidates.map((c) => c.id))
  const out: MissingFileOrder[] = []
  for (const row of candidates) {
    const labels = missingComponentLabels(
      scopeOptionsFromBom(row.components?.items ?? []),
      filesByOrder.get(row.id) ?? [],
      settings.requiredCategories,
      ORDER_FILE_CATEGORY_LABELS,
      exemptByOrder.get(row.id),
    )
    if (labels.length > 0) {
      out.push({
        orderId: row.id,
        orderCode: row.code,
        title: row.title,
        customerName: row.customer_name,
        status: row.status,
        missing: settings.requiredCategories.filter((c) => c !== 'contract'),
        missingLabels: labels,
      })
      if (out.length >= limit) break
    }
  }
  return out
}

export async function missingForOrder(
  orderId: string,
  status: string,
): Promise<OrderFileCategory[]> {
  if (!orderNeedsFiles(status)) return []
  const settings = await getOrderFileSettings()
  if (settings.requiredCategories.length === 0) return []
  try {
    const labels = await missingComponentLabelsForOrder(orderId, status)
    return labels.length > 0 ? settings.requiredCategories : []
  } catch {
    return []
  }
}

// ─── 误传独立文件并入版本链（管理员）──────────────────────────────────────

/**
 * 把误传成独立文件（如「说明书 v2.ai」自成 v1）整条链并入目标文件版本链：
 * 源各版按原序接在目标最高版之后重编号（v2、v3…），批注随版本对迁移，
 * 最新并入版自动与目标上一确认版重算差异对比。目标当前确认版保留，
 * 并入的印刷稿仍草稿待确认，确认后才切换生产版。
 */
export async function mergeFileIntoVersionChain(
  fileId: string,
  targetFileId: string,
  actorId: string,
): Promise<{ merged: Array<{ fromVersion: number; toVersion: number }>; targetVersionGroupId: string }> {
  if (fileId === targetFileId) throw new OrderFileError('不能把文件并入它自己')
  return withTransaction(async (client) => {
    const locked = await client.query<{
      id: string; order_id: string; version_group_id: string; version: number
      category: string; component_id: string | null; file_name: string
      source_file_id: string | null; deleted_at: string | null
      product_group: string | null; product_name: string | null
      component_type: string | null; component_label: string | null
    }>(
      `SELECT id, order_id, version_group_id, version, category, component_id, file_name,
              source_file_id, deleted_at::text AS deleted_at, product_group, product_name,
              component_type, component_label
       FROM erp.order_files WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
      [[fileId, targetFileId]],
    )
    const source = locked.rows.find((r) => r.id === fileId)
    const target = locked.rows.find((r) => r.id === targetFileId)
    if (!source || !target) throw new OrderFileError('文件不存在，请刷新后重试', 404)
    if (source.deleted_at || target.deleted_at) throw new OrderFileError('已删除文件不能并入/被并入，请先恢复', 409)
    if (source.order_id !== target.order_id) throw new OrderFileError('只能并入同一订单的文件', 422)
    if (source.version_group_id === target.version_group_id) {
      throw new OrderFileError('两个文件已在同一版本链，无需并入', 409)
    }
    if (source.category !== target.category) {
      throw new OrderFileError('类别不同不能并入同一版本链（印刷稿只能并入印刷稿）', 422)
    }
    if ((source.component_id ?? '') !== (target.component_id ?? '')) {
      throw new OrderFileError('不在同一游戏部件下不能并入，请先指派到同一部件', 422)
    }
    if (source.source_file_id || target.source_file_id) {
      throw new OrderFileError('共用引用行不能并入，请到实体文件处操作', 409)
    }
    const lockTable = await client.query("SELECT to_regclass('erp.subcontract_artwork_locks') AS t")
    if (lockTable.rows[0]?.t) {
      const lockedRows = await client.query(
        'SELECT 1 FROM erp.subcontract_artwork_locks WHERE version_group_id=$1 LIMIT 1',
        [source.version_group_id],
      )
      if (lockedRows.rows[0]) throw new OrderFileError('源文件版本已被子订单锁定，不能并入改号', 409)
    }
    const sourceRows = await client.query<{ id: string; version: number; is_current: boolean; version_status: string | null }>(
      `SELECT id, version, is_current, version_status FROM erp.order_files
       WHERE version_group_id=$1 AND deleted_at IS NULL ORDER BY version FOR UPDATE`,
      [source.version_group_id],
    )
    const targetRows = await client.query<{ id: string; version: number; is_current: boolean; version_status: string | null }>(
      `SELECT id, version, is_current, version_status FROM erp.order_files
       WHERE version_group_id=$1 AND deleted_at IS NULL ORDER BY version FOR UPDATE`,
      [target.version_group_id],
    )
    const plan = planMergeIntoChain(
      targetRows.rows.map((r) => r.version),
      sourceRows.rows.map((r) => r.version),
    )
    const isArtwork = target.category === 'artwork'
    const targetHasCurrent = targetRows.rows.some((r) => r.is_current)
    // 先挪临时负版本号避开唯一索引，再按规划落号
    for (const [i, row] of sourceRows.rows.entries()) {
      await client.query('UPDATE erp.order_files SET version=$2 WHERE id=$1', [row.id, -(i + 1)])
    }
    for (const [i, row] of sourceRows.rows.entries()) {
      const isLatest = i === sourceRows.rows.length - 1
      // 印刷稿：目标确认版保留，并入版草稿待确认；目标无当前版时保留源当前版
      // 其他类别：最新并入版成为当前版（与上传新版行为一致）
      const keepCurrent = isArtwork ? row.is_current && !targetHasCurrent : isLatest
      await client.query(
        `UPDATE erp.order_files
         SET version_group_id=$2, version=$3, is_current=$4,
             product_group=$5, product_name=$6, component_type=$7, component_label=$8
         WHERE id=$1`,
        [row.id, target.version_group_id, plan[i].toVersion, keepCurrent,
         target.product_group, target.product_name, target.component_type, target.component_label],
      )
    }
    if (!isArtwork && targetHasCurrent) {
      await client.query(
        'UPDATE erp.order_files SET is_current=false WHERE version_group_id=$1 AND deleted_at IS NULL AND id <> $2',
        [target.version_group_id, sourceRows.rows[sourceRows.rows.length - 1].id],
      )
    }
    // 人工/AI 批注随版本对迁移：源链批注改挂目标链新版本号，v1→v2 关系不丢
    const annTable = await client.query("SELECT to_regclass('erp.order_file_annotations') AS t")
    if (annTable.rows[0]?.t) {
      // 按文件 id 逐版迁移，避免 v1→v2 后被 v2→v3 的更新二次扫到串版
      for (const [i, row] of sourceRows.rows.entries()) {
        await client.query(
          'UPDATE erp.order_file_annotations SET version_group_id=$2, version=$3 WHERE order_file_id=$1',
          [row.id, target.version_group_id, plan[i].toVersion],
        )
      }
    }
    // 并入后自动前后对比：最新并入版 vs 目标上一确认版（无则目标最高版）
    if (isArtwork) {
      const baseline = pickDiffBaseline(targetRows.rows.map((r) => ({ ...r, isCurrent: r.is_current, versionStatus: r.version_status })))
      const latest = sourceRows.rows[sourceRows.rows.length - 1]
      const latestVersion = plan[plan.length - 1].toVersion
      const afterBuf = await readFileBytesBounded(client, latest.id)
      const beforeBuf = baseline ? await readFileBytesBounded(client, baseline.id) : null
      let diff: unknown; let aiSummary: string | null = null
      if (afterBuf && (beforeBuf || !baseline)) {
        const computed = await computeArtworkDiffSafely({
          beforeBuf, beforeName: source.file_name, afterBuf, afterName: source.file_name,
          prefix: baseline
            ? { kind: 'version_pair', label: `对比 v${baseline.version}→v${latestVersion}`, detail: baseline.is_current ? `并入后与当前确认版 v${baseline.version} 自动对比（AI识别差异蓝框，人工批注黄框）` : `并入后与上一版 v${baseline.version}（未确认）自动对比` }
            : null,
        })
        diff = computed.diff; aiSummary = computed.aiSummary
      } else {
        diff = [{ kind: 'large_file', label: '大文件未做内容差异检测', detail: `并入后文件超过 ${Math.round(DIFF_MAX_BYTES / 1048576)}MB 自动对比上限，未检测不等于无更改，请在对比视图手动批注` }]
      }
      await client.query(
        'UPDATE erp.order_files SET diff_summary=$2, ai_change_summary=$3 WHERE id=$1',
        [latest.id, JSON.stringify(sanitizeDbJsonValue(diff)), sanitizeDbTextOrNull(aiSummary)],
      )
    }
    const summary = `把「${source.file_name}」并入「${target.file_name}」版本链：${plan.map((x) => `v${x.fromVersion}→v${x.toVersion}`).join('、')}`
    await audit(client, sourceRows.rows[sourceRows.rows.length - 1].id, source.order_id, 'assign', actorId, summary)
    await recordEntityAudit(client, {
      entityType: 'order_file',
      entityId: sourceRows.rows[sourceRows.rows.length - 1].id,
      entityLabel: source.file_name,
      action: 'update',
      actorId,
      orderId: source.order_id,
      before: { versionGroupId: source.version_group_id, versions: sourceRows.rows.map((r) => r.version) },
      after: { versionGroupId: target.version_group_id, versions: plan.map((x) => x.toVersion), mergedInto: target.file_name },
    })
    return { merged: plan, targetVersionGroupId: target.version_group_id }
  })
}


/**
 * 重新对比（登录可用）：对比失败（diff_failed）或想刷新差异清单时，
 * 以同版本链上一确认版（无则最高旧版）为基线重算并回写。
 * 对比仍失败也只标注 diff_failed，不抛错、不动文件本身。
 */
export async function recomputeOrderFileDiff(fileId: string, actorId: string) {
  return withTransaction(async (client) => {
    const f = await getFileForUpdate(client, fileId)
    if (!f || f.deleted_at) throw new OrderFileError('文件不存在', 404)
    if (f.category !== 'artwork') throw new OrderFileError('只有印刷稿件有版本对比', 422)
    const chain = await client.query<{ id: string; version: number; is_current: boolean; version_status: string | null }>(
      `SELECT id, version, is_current, version_status FROM erp.order_files
       WHERE version_group_id=$1 AND deleted_at IS NULL AND id<>$2 AND version<$3 ORDER BY version`,
      [f.version_group_id, f.id, f.version])
    const baseline = pickDiffBaseline(chain.rows.map((r) => ({ ...r, isCurrent: r.is_current, versionStatus: r.version_status })))
    const afterBuf = await readFileBytesBounded(client, f.id)
    const beforeBuf = baseline ? await readFileBytesBounded(client, baseline.id) : null
    let diff: unknown; let aiSummary: string | null = null; let diffFailed = false
    if (afterBuf && (beforeBuf || !baseline)) {
      const computed = await computeArtworkDiffSafely({
        beforeBuf, beforeName: f.file_name, afterBuf, afterName: f.file_name,
        prefix: baseline
          ? { kind: 'version_pair', label: `对比 v${baseline.version}→v${f.version}`, detail: baseline.is_current ? `与当前确认版 v${baseline.version} 重新对比` : `与上一版 v${baseline.version}（未确认）重新对比` }
          : null,
      })
      diff = computed.diff; aiSummary = computed.aiSummary; diffFailed = computed.diffFailed
    } else {
      diff = [{ kind: 'large_file', label: '大文件未做内容差异检测', detail: `文件超过 ${Math.round(DIFF_MAX_BYTES / 1048576)}MB 自动对比上限，未检测不等于无更改，请人工核对条码/颜色并在对比视图手动批注` }]
    }
    await client.query(
      'UPDATE erp.order_files SET diff_summary=$2, ai_change_summary=$3 WHERE id=$1',
      [f.id, JSON.stringify(sanitizeDbJsonValue(diff)), sanitizeDbTextOrNull(aiSummary)])
    await audit(client, f.id, f.order_id, 'diff_checked', actorId,
      diffFailed ? `重新对比「${f.file_name}」v${f.version} 仍失败，已标注待重试` : `重新对比「${f.file_name}」v${f.version}`)
    return { diffFailed }
  })
}

// ─── 印刷稿版本确认 / 作废 / 子订单锁定 ─────────────────────────────────────
export async function confirmPrintVersion(fileId:string,input:{confirmedBy:string;evidenceFileId?:string|null;checkedDiff:boolean;changeNote?:string|null},actorId:string){
  if(!input.confirmedBy?.trim())throw new OrderFileError('请填写客户确认人')
  if(!input.checkedDiff)throw new OrderFileError('请先勾选核对差异清单')
  await withTransaction(async(client)=>{
    const f=await getFileForUpdate(client,fileId);if(!f)throw new OrderFileError('文件不存在',404)
    await client.query('UPDATE erp.order_files SET is_current=false WHERE version_group_id=$1 AND deleted_at IS NULL',[f.version_group_id])
    await client.query(`UPDATE erp.order_files SET is_current=true,version_status='confirmed',confirmed_by=$2,confirmed_at=now(),
      confirm_evidence_file_id=$3,change_note=COALESCE($4,change_note),diff_checked_by=$5,diff_checked_at=now() WHERE id=$1 OR source_file_id=$1`,
      [fileId,input.confirmedBy.trim(),input.evidenceFileId??null,input.changeNote??null,actorId])
    const hasAnn=await client.query("SELECT to_regclass('erp.order_file_annotations') AS t")
    if(hasAnn.rows[0]?.t)await client.query('UPDATE erp.order_file_annotations SET archived_at=now() WHERE order_file_id=$1 AND archived_at IS NULL',[fileId])
    await audit(client,fileId,f.order_id,'confirm_version',actorId,`客户确认「${f.file_name}」v${f.version} 为生产版，确认人 ${input.confirmedBy}`)
  })
}
export async function voidPrintVersion(fileId:string,actorId:string){
  await withTransaction(async(client)=>{
    const f=await getFileForUpdate(client,fileId);if(!f)throw new OrderFileError('文件不存在',404)
    if(f.is_current)throw new OrderFileError('当前生产版不能作废，请先确认新版或回滚',409)
    await client.query("UPDATE erp.order_files SET version_status='void' WHERE id=$1 OR source_file_id=$1",[fileId])
    await audit(client,fileId,f.order_id,'void_version',actorId,`作废「${f.file_name}」v${f.version}`)
  })
}
export async function lockArtworkForSubcontract(subContractId:string,actorId:string){
  return withTransaction(async(client)=>{
    const sc=await client.query<{order_id:string}>('SELECT order_id FROM erp.sub_contracts WHERE id=$1',[subContractId])
    if(!sc.rows[0])throw new OrderFileError('子订单不存在',404)
    const files=await client.query<{id:string;version_group_id:string;version:number;sha256:string}>(
      `SELECT id,version_group_id,version,sha256 FROM erp.order_files
       WHERE order_id=$1 AND category='artwork' AND is_current AND version_status='confirmed' AND deleted_at IS NULL`,[sc.rows[0].order_id])
    for(const f of files.rows){
      await client.query(`INSERT INTO erp.subcontract_artwork_locks(sub_contract_id,order_file_id,version_group_id,locked_version,locked_sha256,locked_by)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(sub_contract_id,version_group_id) DO NOTHING`,
        [subContractId,f.id,f.version_group_id,f.version,f.sha256,actorId])
    }
    return {locked:files.rows.length}
  })
}
export async function listSubcontractArtworkLocks(subContractId:string){
  const r=await query<{id:string;order_file_id:string;locked_version:number;file_name:string;current_version:number|null}>(
    `SELECT l.id,l.order_file_id,l.locked_version,f.file_name,
       (SELECT version FROM erp.order_files c WHERE c.version_group_id=l.version_group_id AND c.is_current AND c.deleted_at IS NULL) AS current_version
     FROM erp.subcontract_artwork_locks l JOIN erp.order_files f ON f.id=l.order_file_id WHERE l.sub_contract_id=$1`,[subContractId])
  return r.rows.map(x=>({...x,hasNewer:x.current_version!=null&&x.current_version!==x.locked_version}))
}

// ─── 多游戏共用同一文件：一份字节，引用行多处显示 ───
export async function linkSharedOrderFile(fileId:string,componentIds:string[],actorId:string){
  return withTransaction(async(client)=>{
    const src=await client.query<{id:string;order_id:string;version:number;category:string;file_name:string;mime_type:string;size_bytes:string;sha256:string;component_id:string|null;version_status:string;is_current:boolean;source_file_id:string|null}>(
      `SELECT id,order_id,version,category,file_name,mime_type,size_bytes::text AS size_bytes,sha256,component_id,version_status,is_current,source_file_id FROM erp.order_files WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`,[fileId])
    const f=src.rows[0];if(!f)throw new OrderFileError('文件不存在',404)
    const rootId=f.source_file_id??f.id
    const order=await client.query<{components:{items?:BomComponentLike[]}}>('SELECT components FROM erp.orders WHERE id=$1',[f.order_id])
    const options=scopeOptionsFromBom(order.rows[0]?.components?.items??[])
    let linked=0
    for(const cid of planSharedLinks(componentIds,f.component_id)){
      const opt=options.find(o=>o.componentId===cid);if(!opt)throw new OrderFileError('所选部件不属于该订单',422)
      const dup=await client.query('SELECT id FROM erp.order_files WHERE order_id=$1 AND component_id=$2 AND (id=$3 OR source_file_id=$3) AND deleted_at IS NULL',[f.order_id,cid,rootId])
      if(dup.rows[0])continue
      const ins=await client.query<{id:string}>(
        `INSERT INTO erp.order_files (order_id,version_group_id,version,is_current,category,product_group,product_name,component_id,component_type,component_label,file_name,mime_type,size_bytes,sha256,content,source_order_id,source_file_id,note,uploaded_by,version_status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,NULL,$15,$16,'多游戏共用引用（未复制文件字节）',$17,$18) RETURNING id`,
        [f.order_id,randomUUID(),f.version,f.is_current,f.category,opt.productGroup,opt.productName,opt.componentId,opt.componentType,opt.label,f.file_name,f.mime_type,Number(f.size_bytes),f.sha256,f.order_id,rootId,actorId,f.version_status??'confirmed'])
      await audit(client,ins.rows[0].id,f.order_id,'link_shared',actorId,`共用关联「${f.file_name}」v${f.version} 到 ${opt.productName??''}·${opt.label}`)
      if(f.category==='artwork')await clearPrintExemptionInTx(client,{orderId:f.order_id,componentId:cid,actorId,reason:'印刷稿件已共用关联到该部件'})
      linked++}
    return{linked}})}
export async function unlinkSharedOrderFile(fileId:string,actorId:string){
  return withTransaction(async(client)=>{
    const f=await getFileForUpdate(client,fileId);if(!f)throw new OrderFileError('文件不存在',404)
    const r=await client.query<{source_file_id:string|null}>('SELECT source_file_id FROM erp.order_files WHERE id=$1',[fileId])
    if(!r.rows[0]?.source_file_id)throw new OrderFileError('这是实体文件不是共用引用，取消关联请用删除',409)
    await client.query('UPDATE erp.order_files SET deleted_at=now(),deleted_by=$2,is_current=false WHERE id=$1',[fileId,actorId])
    await audit(client,fileId,f.order_id,'unlink_shared',actorId,`取消共用关联「${f.file_name}」（实体文件保留）`)})}

export { maxFileBytes }
