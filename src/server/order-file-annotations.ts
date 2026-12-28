import 'server-only'
import { query, withTransaction } from '@/lib/db'
import { validateAnnotationInput, type FileAnnotation } from '@/lib/file-annotations'
import { OrderFileError } from './order-files'
import { sanitizeDbText } from '@/lib/text-sanitize'

type Row = { id:string;order_file_id:string;version:number;page:number;rect_x:number|null;rect_y:number|null;rect_w:number|null;rect_h:number|null;source:string;diff_kind:string|null;body:string;status:string;archived_at:string|null;created_by_name:string|null;created_at:string;resolved_at:string|null }
const toAnn = (r: Row): FileAnnotation => ({
  id:r.id, orderFileId:r.order_file_id, version:r.version, page:r.page,
  rect: r.rect_x==null?null:{x:r.rect_x,y:r.rect_y!,w:r.rect_w!,h:r.rect_h!},
  source: r.source==='ai'?'ai':'manual', diffKind:r.diff_kind, body:r.body,
  status: r.status==='resolved'?'resolved':'open', archivedAt:r.archived_at,
  createdByName:r.created_by_name, createdAt:r.created_at, resolvedAt:r.resolved_at,
})
async function fileHead(fileId:string){
  const r=await query<{id:string;order_id:string;version_group_id:string;version:number;file_name:string;diff_summary:unknown}>(
    'SELECT id,order_id,version_group_id,version,file_name,diff_summary FROM erp.order_files WHERE id=$1 AND deleted_at IS NULL',[fileId])
  if(!r.rows[0]) throw new OrderFileError('文件不存在',404)
  return r.rows[0]
}
async function auditAnn(client:Parameters<Parameters<typeof withTransaction>[0]>[0],fileId:string,orderId:string,action:string,actorId:string,summary:string){
  await client.query('INSERT INTO erp.order_file_audit (order_file_id,order_id,action,actor_id,summary) VALUES ($1,$2,$3,$4,$5)',[fileId,orderId,action,actorId,summary])
}
/** 当前版 + 同组上一版批注（下一版对照未解决），附上一版文件与自动差异 */
export async function listFileAnnotations(fileId:string){
  const f=await fileHead(fileId)
  const prev=await query<{id:string;version:number}>(
    'SELECT id,version FROM erp.order_files WHERE version_group_id=$1 AND version<$2 AND deleted_at IS NULL ORDER BY version DESC LIMIT 1',
    [f.version_group_id,f.version])
  let annotations:FileAnnotation[]=[]
  try{
    const r=await query<Row>(
      `SELECT a.*,u.username AS created_by_name,a.created_at::text AS created_at,a.resolved_at::text AS resolved_at,a.archived_at::text AS archived_at
       FROM erp.order_file_annotations a LEFT JOIN erp.users u ON u.id=a.created_by
       WHERE a.version_group_id=$1 AND a.version<=$2 ORDER BY a.created_at`,[f.version_group_id,f.version])
    annotations=r.rows.map(toAnn)
  }catch{ /* 迁移 0068 未跑时降级为空，界面提示 */ }
  return { version:f.version, previous:prev.rows[0]??null, diffSummary:f.diff_summary, annotations }
}
export async function createFileAnnotation(fileId:string,input:{page?:unknown;rect?:unknown;body?:unknown},actorId:string){
  const v=validateAnnotationInput(input); if(!v.ok) throw new OrderFileError(v.error)
  return withTransaction(async(client)=>{
    const f=await fileHead(fileId)
    const ins=await client.query<{id:string}>(
      `INSERT INTO erp.order_file_annotations (order_file_id,order_id,version_group_id,version,page,rect_x,rect_y,rect_w,rect_h,source,body,created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'manual',$10,$11) RETURNING id`,
      [fileId,f.order_id,f.version_group_id,f.version,v.value.page,v.value.rect.x,v.value.rect.y,v.value.rect.w,v.value.rect.h,sanitizeDbText(v.value.body),actorId])
    await auditAnn(client,fileId,f.order_id,'annotate',actorId,`手动批注「${f.file_name}」v${f.version} 第${v.value.page}页：${sanitizeDbText(v.value.body).slice(0,80)}`)
    return {id:ins.rows[0].id}
  })
}
export async function setAnnotationStatus(fileId:string,annotationId:string,resolved:boolean,actorId:string){
  return withTransaction(async(client)=>{
    const f=await fileHead(fileId)
    const r=await client.query<{body:string;version:number}>(
      `UPDATE erp.order_file_annotations SET status=$3,resolved_by=$4,resolved_at=CASE WHEN $3='resolved' THEN now() ELSE NULL END,updated_at=now()
       WHERE id=$1 AND version_group_id=$2 RETURNING body,version`,
      [annotationId,f.version_group_id,resolved?'resolved':'open',resolved?actorId:null])
    if(!r.rows[0]) throw new OrderFileError('批注不存在',404)
    await auditAnn(client,fileId,f.order_id,resolved?'resolve_annotation':'reopen_annotation',actorId,
      `${resolved?'解决':'重开'}批注 v${r.rows[0].version}：${r.rows[0].body.slice(0,80)}`)
  })
}
