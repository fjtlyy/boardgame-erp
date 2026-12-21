import 'server-only'

import { createHash, randomUUID } from 'node:crypto'

import type { PoolClient } from 'pg'

import { query, withTransaction } from '@/lib/db'
import { recordEntityAudit } from './entity-audit'
import { buildDiff, aiSummarizeDiff } from './print-file-diff'
import { deleteStored, fileStoreDir, maxFileBytes, moveStoredWithinNas, nasMaxFileBytes, planNasRelPath, readFromStore, readStored, writeToStore, type StoredKind } from './order-file-storage'
import { Readable } from 'node:stream'
import { containsLikePattern } from '@/lib/like-pattern'
import {
  ORDER_FILE_CATEGORY_LABELS,
  ORDER_FILE_MAX_BATCH,
  isAiFileName,
  isOrderFileCategory,
  isPdfCompatibleHead,
  missingRequiredCategories,
  normalizeFileNameKey,
  orderNeedsFiles,
  parseRequiredCategories,
  planNextVersion, planSharedLinks,
  promotionAfterDelete,
  sanitizeFileName,
  validateFileSignature,
  validateOrderFileMeta,
  type OrderFileCategory,
} from '@/lib/order-files'
import {
  mapCarryScope,
  missingComponentLabels,
  scopeOptionsFromBom,
  type BomComponentLike,
  type OrderFileScopeOption,
} from '@/lib/order-file-scope'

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
  changeNote?: string | null
  externalSourceUrl?: string | null
  externalSourceSha256?: string | null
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
    const productGroup = scope?.productGroup ?? null
    const productName = scope?.productName ?? input.productName ?? null
    const componentType = scope?.componentType ?? null
    const componentLabel = scope?.label ?? null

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
          productName,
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
      const isArtwork = input.category === 'artwork'
      // 印刷稿新版先草稿，不顶生产版；其他类别保持原行为
      if (plan.action === 'new_version' && !isArtwork) {
        await client.query(
          'UPDATE erp.order_files SET is_current = false WHERE version_group_id = $1 AND deleted_at IS NULL',
          [groupId],
        )
      }
      // 差异清单：与当前确认版比对（PDF 确定性检测 + AI 摘要降级）
      let diffSummary: unknown = null; let aiSummary: string | null = null
      if (isArtwork) {
        const cur = existing.rows.find((r) => r.is_current)
        let beforeBuf: Buffer | null = null
        if (cur) {
          const b = await client.query<{ content: Buffer | null }>('SELECT content FROM erp.order_files WHERE id=$1',[cur.id])
          beforeBuf = b.rows[0]?.content ?? null
        }
        const items = await buildDiff(beforeBuf, f.fileName, f.buffer, f.fileName)
        diffSummary = items; aiSummary = await aiSummarizeDiff(items)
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
          input.componentId ?? null,
          componentType,
          componentLabel,
          f.fileName,
          f.mimeType,
          f.buffer.byteLength,
          f.sha256,
          content,
          input.note ?? null,
          input.actorId,
          !isArtwork,
          isArtwork ? 'draft' : 'confirmed',
          input.changeNote ?? input.note ?? null,
          input.externalSourceUrl ?? null,
          input.externalSourceSha256 ?? null,
          storageKind, storagePath,
          diffSummary ? JSON.stringify(diffSummary) : null, aiSummary,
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


// 分片落盘后登记：不把整文件读进内存；大文件差异检测跳过并注明
export async function registerStoredOrderFile(input:{orderId:string;category:OrderFileCategory;productName?:string|null;componentId?:string|null;note?:string|null;fileName:string;mimeType:string;size:number;sha256:string;head:Buffer;storagePath:string;storageKind?:StoredKind;actorId:string}):Promise<UploadResult>{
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
    const productName=scope?.productName??input.productName??null
    const existing=await client.query<{id:string;version_group_id:string;version:number;sha256:string;is_current:boolean}>(
      `SELECT id,version_group_id,version,sha256,is_current FROM erp.order_files WHERE order_id=$1 AND category=$2 AND deleted_at IS NULL AND lower(regexp_replace(file_name,'\s+',' ','g'))=$3 AND COALESCE(product_name,'')=COALESCE($4,'') AND COALESCE(component_id,'')=COALESCE($5,'') ORDER BY version`,
      [input.orderId,input.category,normalizeFileNameKey(fileName),productName,input.componentId??null])
    const plan=planNextVersion(existing.rows.map(r=>({version:r.version,sha256:r.sha256,isCurrent:r.is_current})),input.sha256)
    if(plan.action==='duplicate'){await deleteStored(input.storagePath,storageKind);const cur=existing.rows.find(r=>r.is_current)!;return{fileName,id:cur.id,version:cur.version,duplicate:true}}
    const groupId=plan.action==='new_group'?randomUUID():existing.rows[0].version_group_id
    if(plan.action==='new_version'&&!isArtwork)await client.query('UPDATE erp.order_files SET is_current=false WHERE version_group_id=$1 AND deleted_at IS NULL',[groupId])
    const diff=isArtwork?(isAiFileName(fileName)&&!isPdfCompatibleHead(input.head)?[{kind:'unsupported_ai',label:'AI 非 PDF 兼容版，未做内容差异检测',detail:'此 .ai 未勾选「创建 PDF 兼容文件」，未检测不等于无更改；请另存 PDF 兼容版重新上传，或人工核对'}]:[{kind:'large_file',label:'大文件未做内容差异检测',detail:'分片上传文件超过内存检测阈值，未检测不等于无更改，请人工核对条码/颜色'}]):null
    if(storageKind==='nas'){finalPath=await moveStoredWithinNas(input.storagePath,planNasRelPath({customerName:order.rows[0].customer_name,orderCode:order.rows[0].code,productName,componentLabel:scope?.label??null,category:input.category,version:plan.version,fileName}))}
    const ins=await client.query<{id:string}>(
      `INSERT INTO erp.order_files (order_id,version_group_id,version,is_current,category,product_group,product_name,component_id,component_type,component_label,file_name,mime_type,size_bytes,sha256,content,note,uploaded_by,version_status,change_note,storage_kind,storage_path,diff_summary)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,NULL,$15,$16,$17,$18,$21,$19,$20) RETURNING id`,
      [input.orderId,groupId,plan.version,!isArtwork,input.category,scope?.productGroup??null,productName,input.componentId??null,scope?.componentType??null,scope?.label??null,fileName,meta.mimeType,input.size,input.sha256,input.note??null,input.actorId,isArtwork?'draft':'confirmed',input.note??null,finalPath,diff?JSON.stringify(diff):null,storageKind])
    await audit(client,ins.rows[0].id,input.orderId,'upload',input.actorId,`分片上传${ORDER_FILE_CATEGORY_LABELS[input.category]}「${fileName}」v${plan.version}`)
    return{fileName,id:ins.rows[0].id,version:plan.version,duplicate:false}
  })}catch(e){await deleteStored(finalPath,storageKind);if(finalPath!==input.storagePath)await deleteStored(input.storagePath,storageKind);throw e}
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
  }>(
    `SELECT id, order_id, version, category, product_group, product_name, component_id, component_type, component_label,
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
          content, source_order_id, source_file_id, note, uploaded_by)
       VALUES ($1,$2,$3,true,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NULL,$14,$15,$16,$17)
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
        mapped || !r.component_id ? '返单带入引用（未复制文件字节）' : '返单带入引用（新订单无对应部件，进未归属待指派）',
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

export async function missingComponentLabelsForOrder(
  orderId: string,
  status: string,
): Promise<string[]> {
  if (!orderNeedsFiles(status)) return []
  const settings = await getOrderFileSettings()
  if (settings.requiredCategories.length === 0) return []
  try {
    const [files, order] = await Promise.all([
      listOrderFiles(orderId, { currentOnly: true }),
      query<{ components: { items?: BomComponentLike[] } }>(
        'SELECT components FROM erp.orders WHERE id = $1', [orderId]),
    ])
    return missingComponentLabels(
      scopeOptionsFromBom(order.rows[0]?.components?.items ?? []),
      files, settings.requiredCategories, ORDER_FILE_CATEGORY_LABELS)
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
     WHERE o.status NOT IN ('draft', 'cancelled', 'closed', 'order_archived')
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
  const out: MissingFileOrder[] = []
  for (const row of candidates) {
    const labels = missingComponentLabels(
      scopeOptionsFromBom(row.components?.items ?? []),
      filesByOrder.get(row.id) ?? [],
      settings.requiredCategories,
      ORDER_FILE_CATEGORY_LABELS,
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
    const files = await listOrderFiles(orderId, { currentOnly: true })
    return missingRequiredCategories(
      files.map((f) => f.category),
      settings.requiredCategories,
    )
  } catch {
    return []
  }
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
