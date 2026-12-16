import 'server-only'

import { createHash, randomUUID } from 'node:crypto'

import type { PoolClient } from 'pg'

import { query, withTransaction } from '@/lib/db'
import { containsLikePattern } from '@/lib/like-pattern'
import {
  ORDER_FILE_CATEGORY_LABELS,
  ORDER_FILE_MAX_BATCH,
  isOrderFileCategory,
  missingRequiredCategories,
  normalizeFileNameKey,
  orderNeedsFiles,
  parseRequiredCategories,
  planNextVersion,
  promotionAfterDelete,
  sanitizeFileName,
  validateFileSignature,
  validateOrderFileMeta,
  type OrderFileCategory,
} from '@/lib/order-files'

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
  productName: string | null
  componentId: string | null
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
  product_name: string | null
  component_id: string | null
  component_label: string | null
  file_name: string
  mime_type: string
  size_bytes: string
  sha256: string
  source_order_id: string | null
  source_order_code: string | null
  source_file_id: string | null
  note: string | null
  uploaded_by_name: string | null
  deleted_at: string | null
  created_at: string
}

const SELECT_FILE = `
  SELECT f.id, f.order_id, o.code AS order_code, o.title AS order_title,
         c.name AS customer_name, f.version_group_id, f.version, f.is_current,
         f.category, f.product_name, f.component_id, f.component_label,
         f.file_name, f.mime_type, f.size_bytes::text AS size_bytes, f.sha256,
         f.source_order_id, so.code AS source_order_code, f.source_file_id,
         f.note, u.username AS uploaded_by_name,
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
    productName: r.product_name,
    componentId: r.component_id,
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
    uploadedByName: r.uploaded_by_name,
    deletedAt: r.deleted_at,
    createdAt: r.created_at,
  }
}

async function audit(
  client: PoolClient,
  fileId: string,
  orderId: string,
  action: string,
  actorId: string | null,
  summary: string,
) {
  await client.query(
    `INSERT INTO erp.order_file_audit (order_file_id, order_id, action, actor_id, summary)
     VALUES ($1, $2, $3, $4, $5)`,
    [fileId, orderId, action, actorId, summary],
  )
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
  return { requiredCategories: ['artwork', 'die'], persisted: false }
}

export async function updateOrderFileSettings(
  required: OrderFileCategory[],
  actorId: string,
): Promise<void> {
  const clean = [...new Set(required.filter(isOrderFileCategory))]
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
}

export async function uploadOrderFiles(input: {
  orderId: string
  category: OrderFileCategory
  productName?: string | null
  componentId?: string | null
  componentLabel?: string | null
  note?: string | null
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
    const order = await client.query<{ id: string }>(
      'SELECT id FROM erp.orders WHERE id = $1 FOR UPDATE',
      [input.orderId],
    )
    if (!order.rows[0]) throw new OrderFileError('订单不存在', 404)

    const results: UploadResult[] = []
    for (const f of prepared) {
      // 同订单同类别同名同商品/配件范围 = 同一版本链
      const existing = await client.query<{
        id: string
        version_group_id: string
        version: number
        sha256: string
        is_current: boolean
      }>(
        `SELECT id, version_group_id, version, sha256, is_current
         FROM erp.order_files
         WHERE order_id = $1 AND category = $2 AND deleted_at IS NULL
           AND lower(regexp_replace(file_name, '\\s+', ' ', 'g')) = $3
           AND COALESCE(product_name, '') = COALESCE($4, '')
           AND COALESCE(component_id, '') = COALESCE($5, '')
         ORDER BY version`,
        [
          input.orderId,
          input.category,
          normalizeFileNameKey(f.fileName),
          input.productName ?? null,
          input.componentId ?? null,
        ],
      )
      const plan = planNextVersion(
        existing.rows.map((r) => ({
          version: r.version,
          sha256: r.sha256,
          isCurrent: r.is_current,
        })),
        f.sha256,
      )
      if (plan.action === 'duplicate') {
        const cur = existing.rows.find((r) => r.is_current)!
        results.push({ fileName: f.fileName, id: cur.id, version: cur.version, duplicate: true })
        continue
      }
      const groupId =
        plan.action === 'new_group' ? randomUUID() : existing.rows[0].version_group_id
      if (plan.action === 'new_version') {
        await client.query(
          'UPDATE erp.order_files SET is_current = false WHERE version_group_id = $1 AND deleted_at IS NULL',
          [groupId],
        )
      }
      const ins = await client.query<{ id: string }>(
        `INSERT INTO erp.order_files
           (order_id, version_group_id, version, is_current, category, product_name,
            component_id, component_label, file_name, mime_type, size_bytes, sha256,
            content, note, uploaded_by)
         VALUES ($1,$2,$3,true,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         RETURNING id`,
        [
          input.orderId,
          groupId,
          plan.version,
          input.category,
          input.productName ?? null,
          input.componentId ?? null,
          input.componentLabel ?? null,
          f.fileName,
          f.mimeType,
          f.buffer.byteLength,
          f.sha256,
          Buffer.from(f.buffer),
          input.note ?? null,
          input.actorId,
        ],
      )
      await audit(
        client,
        ins.rows[0].id,
        input.orderId,
        'upload',
        input.actorId,
        `上传${ORDER_FILE_CATEGORY_LABELS[input.category]}「${f.fileName}」v${plan.version}`,
      )
      results.push({ fileName: f.fileName, id: ins.rows[0].id, version: plan.version, duplicate: false })
    }
    return results
  })
}

// ─── 下载（登录可用，引用行解析到实体字节）──────────────────────────────────

export async function downloadOrderFile(
  fileId: string,
): Promise<{ buffer: Buffer; fileName: string; mimeType: string } | null> {
  let currentId: string | null = fileId
  // 引用链至多跟随 10 跳，防环
  for (let hop = 0; hop < 10 && currentId; hop++) {
    const r: { rows: Array<{ content: Buffer | null; source_file_id: string | null; file_name: string; mime_type: string; deleted_at: string | null }> } =
      await query(
        `SELECT content, source_file_id, file_name, mime_type, deleted_at::text AS deleted_at
         FROM erp.order_files WHERE id = $1`,
        [currentId],
      )
    const row = r.rows[0]
    if (!row || row.deleted_at) return null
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
    deleted_at: string | null
  }>(
    `SELECT id, order_id, version_group_id, version, is_current, file_name,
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
  })
}

// ─── 返单带出引用 ───────────────────────────────────────────────────────────

export type CarryCandidate = {
  id: string
  category: OrderFileCategory
  fileName: string
  version: number
  productName: string | null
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
    version: number
    category: string
    product_name: string | null
    component_id: string | null
    component_label: string | null
    file_name: string
    mime_type: string
    size_bytes: string
    sha256: string
  }>(
    `SELECT id, order_id, version, category, product_name, component_id, component_label,
            file_name, mime_type, size_bytes::text AS size_bytes, sha256
     FROM erp.order_files
     WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL AND is_current`,
    [ids],
  )
  if (src.rows.length !== ids.length) {
    throw new OrderFileError('带入文件中有不存在、已删除或非当前版的文件，请刷新后重试', 422)
  }
  if (input.sourceOrderId && src.rows.some((r) => r.order_id !== input.sourceOrderId)) {
    throw new OrderFileError('带入文件不属于来源订单', 422)
  }
  let attached = 0
  for (const r of src.rows) {
    const ins = await client.query<{ id: string }>(
      `INSERT INTO erp.order_files
         (order_id, version_group_id, version, is_current, category, product_name,
          component_id, component_label, file_name, mime_type, size_bytes, sha256,
          content, source_order_id, source_file_id, note, uploaded_by)
       VALUES ($1,$2,$3,true,$4,$5,$6,$7,$8,$9,$10,$11,NULL,$12,$13,$14,$15)
       RETURNING id`,
      [
        input.newOrderId,
        randomUUID(),
        r.version,
        r.category,
        r.product_name,
        r.component_id,
        r.component_label,
        r.file_name,
        r.mime_type,
        Number(r.size_bytes),
        r.sha256,
        r.order_id,
        r.id,
        '返单带入引用（未复制文件字节）',
        input.actorId,
      ],
    )
    await audit(
      client,
      ins.rows[0].id,
      input.newOrderId,
      'carry_reference',
      input.actorId,
      `返单带入「${r.file_name}」v${r.version} 引用`,
    )
    attached++
  }
  return attached
}

// ─── 缺文件提醒 ─────────────────────────────────────────────────────────────

export type MissingFileOrder = {
  orderId: string
  orderCode: string
  title: string
  customerName: string
  status: string
  missing: OrderFileCategory[]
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
    present: string[] | null
  }>(
    `SELECT o.id, o.code, o.title, c.name AS customer_name, o.status::text AS status,
            COALESCE(array_agg(DISTINCT f.category) FILTER (WHERE f.id IS NOT NULL), '{}') AS present
     FROM erp.orders o
     JOIN erp.customers c ON c.id = o.customer_id
     LEFT JOIN erp.order_files f
       ON f.order_id = o.id AND f.is_current AND f.deleted_at IS NULL
     WHERE o.status NOT IN ('draft', 'cancelled', 'closed', 'order_archived')
     GROUP BY o.id, o.code, o.title, c.name, o.status, o.created_at
     ORDER BY o.created_at DESC
     LIMIT 500`,
  )
  const out: MissingFileOrder[] = []
  for (const row of r.rows) {
    if (!orderNeedsFiles(row.status)) continue
    const missing = missingRequiredCategories(row.present ?? [], settings.requiredCategories)
    if (missing.length > 0) {
      out.push({
        orderId: row.id,
        orderCode: row.code,
        title: row.title,
        customerName: row.customer_name,
        status: row.status,
        missing,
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
    const files = await listOrderFiles(orderId, { currentOnly: true })
    return missingRequiredCategories(
      files.map((f) => f.category),
      settings.requiredCategories,
    )
  } catch {
    return []
  }
}
