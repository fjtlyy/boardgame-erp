'use server'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { query, withTransaction } from '@/lib/db'
import { canTransitionSample, SAMPLE_STATUSES, SAMPLE_TYPES, type SampleStatus } from '@/lib/sample-order'
import { normalizeProductName } from '@/lib/product-identity'
import { diffSampleData, sampleRevisionKindFor, type SampleChange } from '@/lib/sample-order-chain'
import { requireUser } from './auth'
import { recordEntityAudit } from './entity-audit'

export type SampleOrder = {
  id:string; code:string; customerId:string|null; customerName:string; orderId:string|null; orderCode:string|null
  gameName:string; componentName:string|null; quantity:number; sampleType:string; feeCents:number|null
  currency:string; dueDate:string|null; status:SampleStatus; artworkFileId:string|null; sampleFileId:string|null
  convertedOrderId:string|null; remark:string|null; createdAt:string; specText:string|null; components:unknown[]; currentRevision:number; confirmedRevision:number|null; confirmedAt:string|null
}
const COLS = `s.id,s.code,s.customer_id,s.customer_name,s.order_id,o.code AS order_code,s.game_name,s.component_name,
 s.quantity,s.sample_type,s.fee_cents,s.currency,s.due_date,s.status,s.artwork_file_id,s.sample_file_id,
 s.converted_order_id,s.remark,s.created_at,s.spec_text,s.components,
 COALESCE(s.current_revision,1) AS current_revision,s.confirmed_revision,s.confirmed_at`
function mapRow(r:Record<string,unknown>):SampleOrder{
  return { id:String(r.id),code:String(r.code),customerId:(r.customer_id as string)||null,customerName:String(r.customer_name),
    orderId:(r.order_id as string)||null,orderCode:(r.order_code as string)||null,gameName:String(r.game_name),
    componentName:(r.component_name as string)||null,quantity:Number(r.quantity),sampleType:String(r.sample_type),
    feeCents:r.fee_cents==null?null:Number(r.fee_cents),currency:String(r.currency),dueDate:(r.due_date as string)||null,
    status:r.status as SampleStatus,artworkFileId:(r.artwork_file_id as string)||null,sampleFileId:(r.sample_file_id as string)||null,
    convertedOrderId:(r.converted_order_id as string)||null,remark:(r.remark as string)||null,createdAt:String(r.created_at),specText:(r.spec_text as string)||null,
    components:Array.isArray(r.components)?r.components:[],currentRevision:Number(r.current_revision??1),
    confirmedRevision:r.confirmed_revision==null?null:Number(r.confirmed_revision),confirmedAt:(r.confirmed_at as string)||null }
}
export async function listSampleOrders(filter:{status?:string;q?:string;orderId?:string}={}):Promise<SampleOrder[]>{
  await requireUser()
  const where:string[]=[];const params:unknown[]=[]
  if(filter.status){params.push(filter.status);where.push(`s.status=$${params.length}`)}
  if(filter.orderId){params.push(filter.orderId);where.push(`s.order_id=$${params.length}`)}
  if(filter.q){params.push(`%${filter.q}%`);where.push(`(s.code ILIKE $${params.length} OR s.customer_name ILIKE $${params.length} OR s.game_name ILIKE $${params.length})`)}
  try{
    const {rows}=await query(`SELECT ${COLS} FROM erp.sample_orders s LEFT JOIN erp.orders o ON o.id=s.order_id
      ${where.length?`WHERE ${where.join(' AND ')}`:''} ORDER BY s.created_at DESC LIMIT 200`,params)
    return rows.map(mapRow)
  }catch(e){ const c=(e as {code?:string}).code; if(c==='42P01') return [];
    if(c==='42703'){ const {rows}=await query(`SELECT ${COLS.replace(/,s\.spec_text[\s\S]*$/,'')} FROM erp.sample_orders s LEFT JOIN erp.orders o ON o.id=s.order_id ${where.length?`WHERE ${where.join(' AND ')}`:''} ORDER BY s.created_at DESC LIMIT 200`,params); return rows.map(mapRow) } throw e }
}

type Client = { query:(sql:string,params?:unknown[])=>Promise<{rows:Array<Record<string,unknown>>}> }
async function hasColumn(client:Client,table:string,col:string){ const r=await client.query(
  `SELECT 1 FROM information_schema.columns WHERE table_schema='erp' AND table_name=$1 AND column_name=$2`,[table,col]); return !!r.rows[0] }
/** 全数据快照：所有字段+配件规格+稿件文件名版本，链条每一环可还原当时数据 */
async function snapshotOf(client:Client, row:Record<string,unknown>):Promise<Record<string,unknown>>{
  const fileMeta=async(fid:unknown)=>{ if(!fid) return null
    try{ const f=await client.query(`SELECT file_name,version,version_status,sha256 FROM erp.order_files WHERE id=$1`,[fid])
      const r=f.rows[0]; return r?{id:fid,fileName:r.file_name,version:r.version,versionStatus:r.version_status,sha256:r.sha256}:fid
    }catch{ return fid } }
  return { customerName:row.customer_name, gameName:row.game_name, componentName:row.component_name??null,
    quantity:Number(row.quantity), sampleType:row.sample_type, feeCents:row.fee_cents==null?null:Number(row.fee_cents),
    currency:row.currency, dueDate:row.due_date?String(row.due_date).slice(0,10):null, status:row.status,
    artworkFileId:row.artwork_file_id??null, sampleFileId:row.sample_file_id??null,
    artworkFileName:await fileMeta(row.artwork_file_id), sampleFileName:await fileMeta(row.sample_file_id),
    remark:row.remark??null, specText:row.spec_text??null,
    components:Array.isArray(row.components)?row.components:[], convertedOrderId:row.converted_order_id??null }
}
/** 写一环链条并推进 current_revision；0066 未迁移时预检降级不毒化事务 */
async function insertRevision(client:Client, input:{sampleId:string;kind:string;reason?:string|null;changes:SampleChange[];snapshot:Record<string,unknown>;actorId:string;actorName?:string|null}):Promise<number|null>{
  const reg=await client.query(`SELECT to_regclass('erp.sample_order_revisions') AS r`)
  if(!reg.rows[0]?.r) return null
  const {rows}=await client.query(
    `UPDATE erp.sample_orders SET current_revision=COALESCE(current_revision,1)+1 WHERE id=$1 RETURNING current_revision`,[input.sampleId])
  const no=Number(rows[0].current_revision)
  await client.query(`INSERT INTO erp.sample_order_revisions(sample_order_id,revision_no,kind,reason,changes,snapshot,actor_id,actor_name)
    VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8)`,
    [input.sampleId,no,input.kind,input.reason||null,JSON.stringify(input.changes),JSON.stringify(input.snapshot),input.actorId,input.actorName||null])
  return no
}
export type SampleRevision={revisionNo:number;kind:string;reason:string|null;changes:SampleChange[];snapshot:Record<string,unknown>;actorName:string|null;createdAt:string}
export async function listSampleRevisions(id:string):Promise<SampleRevision[]>{
  await requireUser()
  try{
    const {rows}=await query(`SELECT r.revision_no,r.kind,r.reason,r.changes,r.snapshot,COALESCE(r.actor_name,u.name) AS actor_name,r.created_at
      FROM erp.sample_order_revisions r LEFT JOIN erp.users u ON u.id=r.actor_id WHERE r.sample_order_id=$1 ORDER BY r.revision_no`,[id])
    return rows.map(r=>({revisionNo:Number(r.revision_no),kind:String(r.kind),reason:(r.reason as string)||null,
      changes:Array.isArray(r.changes)?r.changes as SampleChange[]:[],snapshot:(r.snapshot??{}) as Record<string,unknown>,
      actorName:(r.actor_name as string)||null,createdAt:String(r.created_at)}))
  }catch(e){ const c=(e as {code?:string}).code; if(c==='42P01'||c==='42703') return []; throw e }
}
/** 编辑打样单全数据：每次保存记前后值+原因+操作人；客户确认后锁定，退回修改再改 */
export async function updateSampleOrder(id:string,input:unknown){
  const user=await requireUser()
  const v=CreateSchema.partial().extend({reason:z.string().trim().min(1,'请填写变更原因').max(500),
    components:z.array(z.record(z.string(),z.unknown())).max(100).optional()}).parse(input)
  return withTransaction(async(client)=>{
    const {rows}=await client.query(`SELECT * FROM erp.sample_orders WHERE id=$1 FOR UPDATE`,[id])
    const cur=rows[0]; if(!cur) throw new Error('打样单不存在')
    if(cur.status==='confirmed') throw new Error('客户已确认，数据锁定；如需调整先「退回修改」')
    if(cur.status==='void') throw new Error('已作废打样单不可修改')
    const before=await snapshotOf(client,cur)
    const next={...cur,
      customer_name:v.customerName??cur.customer_name, game_name:v.gameName??cur.game_name,
      component_name:v.componentName!==undefined?v.componentName:cur.component_name,
      quantity:v.quantity??cur.quantity, sample_type:v.sampleType??cur.sample_type,
      fee_cents:v.fee!==undefined?(v.fee==null?null:Math.round(v.fee*100)):cur.fee_cents,
      currency:(v.currency??cur.currency).toUpperCase(), due_date:v.dueDate!==undefined?v.dueDate:cur.due_date,
      artwork_file_id:v.artworkFileId!==undefined?v.artworkFileId:cur.artwork_file_id,
      sample_file_id:v.sampleFileId!==undefined?v.sampleFileId:cur.sample_file_id,
      remark:v.remark!==undefined?v.remark:cur.remark, spec_text:v.specText!==undefined?v.specText:cur.spec_text,
      components:v.components??cur.components}
    const after=await snapshotOf(client,next)
    const changes=diffSampleData(before,after)
    if(!changes.length) return {ok:true,changed:false}
    await client.query(`UPDATE erp.sample_orders SET customer_name=$2,game_name=$3,component_name=$4,quantity=$5,sample_type=$6,
      fee_cents=$7,currency=$8,due_date=$9,artwork_file_id=$10,sample_file_id=$11,remark=$12,spec_text=$13,components=$14::jsonb WHERE id=$1`,
      [id,next.customer_name,next.game_name,next.component_name,next.quantity,next.sample_type,next.fee_cents,next.currency,
       next.due_date,next.artwork_file_id,next.sample_file_id,next.remark,next.spec_text,JSON.stringify(next.components)])
    const rev=await insertRevision(client,{sampleId:id,kind:sampleRevisionKindFor(changes),reason:v.reason,changes,snapshot:after,actorId:user.id,actorName:(user as {name?:string}).name})
    await recordEntityAudit(client,{entityType:'sample_order',entityId:id,entityLabel:cur.code,action:'update',actorId:user.id,orderId:cur.order_id,customerId:cur.customer_id,before,after})
    revalidatePath('/sample-orders'); return {ok:true,changed:true,revisionNo:rev,changes}
  })
}

const CreateSchema=z.object({
  customerName:z.string().trim().min(1).max(200), gameName:z.string().trim().min(1).max(200),
  componentName:z.string().trim().max(200).optional().nullable(),
  orderId:z.string().uuid().optional().nullable(), quantity:z.coerce.number().int().positive().max(100000).default(1),
  sampleType:z.enum(SAMPLE_TYPES).default('physical'),
  fee:z.coerce.number().min(0).optional().nullable(), currency:z.string().trim().length(3).default('USD'),
  dueDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  artworkFileId:z.string().uuid().optional().nullable(), sampleFileId:z.string().uuid().optional().nullable(),
  remark:z.string().trim().max(1000).optional().nullable(), specText:z.string().trim().max(4000).optional().nullable(),
})
export async function createSampleOrder(input:unknown){
  const user=await requireUser(); const v=CreateSchema.parse(input)
  return withTransaction(async(client)=>{
    let customerId:string|null=null
    const c=await client.query(`SELECT id FROM erp.customers WHERE active=true AND name=$1 LIMIT 1`,[v.customerName])
    customerId=c.rows[0]?.id??null
    let snapshot: unknown[] = []
    if (v.orderId) {
      const o=await client.query(`SELECT components FROM erp.orders WHERE id=$1`,[v.orderId])
      const items=(o.rows[0]?.components?.items??[]) as Array<Record<string,unknown>>
      snapshot=items.filter(it=>!it.productName||normalizeProductName(String(it.productName))===normalizeProductName(v.gameName))
        .map(it=>({accessoryCode:it.type??'other',kindCode:it.kindCode??null,alias:it.alias??null,values:it.values??{},productName:v.gameName}))
    }
    if(!snapshot.length) snapshot=[{accessoryCode:'other',alias:v.componentName||v.gameName,values:{specText:v.specText??null},productName:v.gameName}]
    const {rows}=await client.query(
      `INSERT INTO erp.sample_orders(code,customer_id,customer_name,order_id,game_name,component_name,quantity,sample_type,fee_cents,currency,due_date,artwork_file_id,sample_file_id,remark,spec_text,components,created_by)
       VALUES('SMP-'||to_char(now(),'YYYY')||'-'||lpad(nextval('erp.sample_orders_code_seq')::text,4,'0'),$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16) RETURNING id,code`,
      [customerId,v.customerName,v.orderId||null,v.gameName,v.componentName||null,v.quantity,v.sampleType,
       v.fee==null?null:Math.round(v.fee*100),v.currency.toUpperCase(),v.dueDate||null,v.artworkFileId||null,v.sampleFileId||null,v.remark||null,v.specText||null,JSON.stringify(snapshot),user.id])
    const full=await client.query(`SELECT * FROM erp.sample_orders WHERE id=$1`,[rows[0].id])
    const snap=await snapshotOf(client,full.rows[0])
    if(await hasColumn(client,'sample_orders','original_snapshot'))
      await client.query(`UPDATE erp.sample_orders SET original_snapshot=$2::jsonb,current_revision=0 WHERE id=$1`,[rows[0].id,JSON.stringify(snap)])
    await insertRevision(client,{sampleId:rows[0].id,kind:'created',reason:'原始打样数据',changes:diffSampleData(null,snap),snapshot:snap,actorId:user.id,actorName:(user as {name?:string}).name})
    await recordEntityAudit(client,{entityType:'sample_order',entityId:rows[0].id,entityLabel:rows[0].code,action:'create',actorId:user.id,orderId:v.orderId||null,customerId,after:snap})
    revalidatePath('/sample-orders'); if(v.orderId) revalidatePath(`/orders/${v.orderId}`)
    return {id:rows[0].id as string,code:rows[0].code as string}
  })
}
export async function transitionSampleOrder(id:string,to:SampleStatus,reason?:string){
  const user=await requireUser()
  if(!SAMPLE_STATUSES.includes(to)) throw new Error('状态不合法')
  return withTransaction(async(client)=>{
    const {rows}=await client.query(`SELECT * FROM erp.sample_orders WHERE id=$1 FOR UPDATE`,[id])
    if(!rows[0]) throw new Error('打样单不存在')
    if(!canTransitionSample(rows[0].status,to)) throw new Error(`状态不能从 ${rows[0].status} 转到 ${to}`)
    const beforeSnap=await snapshotOf(client,rows[0])
    await client.query(`UPDATE erp.sample_orders SET status=$2 WHERE id=$1`,[id,to])
    const afterRow=(await client.query(`SELECT * FROM erp.sample_orders WHERE id=$1`,[id])).rows[0]
    const afterSnap=await snapshotOf(client,afterRow)
    const revNo=await insertRevision(client,{sampleId:id,kind:to==='confirmed'?'customer_confirmed':'status',
      reason:reason||(to==='confirmed'?'客户确认最终版':to==='sampling'&&rows[0].status==='confirmed'?'客户要求修改，退回调整':null),
      changes:diffSampleData(beforeSnap,afterSnap),snapshot:afterSnap,actorId:user.id,actorName:(user as {name?:string}).name})
    if(to==='confirmed'){
      if(await hasColumn(client,'sample_orders','confirmed_snapshot'))
        await client.query(`UPDATE erp.sample_orders SET confirmed_snapshot=$2::jsonb,confirmed_revision=$3,confirmed_at=now(),confirmed_by=$4 WHERE id=$1`,
          [id,JSON.stringify(afterSnap),revNo,user.id])
      const sm=afterRow
      if(sm.customer_id && Array.isArray(sm.components) && sm.components.length){
        // 客户确认后成为产品历史来源；新订单带入为快照拷贝，改规格不回写打样单
        await client.query(
          `INSERT INTO erp.products(customer_id,name,normalized_name,components,source_order_id,source_sample_order_id,source_sample_code,last_used_at)
           VALUES($1,$2,$3,$4::jsonb,$5,$6,$7,now())
           ON CONFLICT(customer_id,normalized_name) DO UPDATE SET
             components=CASE WHEN erp.products.manually_maintained THEN erp.products.components ELSE EXCLUDED.components END,
             source_sample_order_id=EXCLUDED.source_sample_order_id, source_sample_code=EXCLUDED.source_sample_code
             last_used_at=now(), updated_at=now()`,
          [sm.customer_id,sm.game_name,normalizeProductName(sm.game_name),JSON.stringify(sm.components),sm.order_id,id,sm.code])
        if(await hasColumn(client,'products','source_sample_revision'))
          await client.query(`UPDATE erp.products SET source_sample_revision=$2 WHERE source_sample_order_id=$1`,[id,revNo])
      }
    }
    await recordEntityAudit(client,{entityType:'sample_order',entityId:id,entityLabel:rows[0].code,action:'update',actorId:user.id,orderId:rows[0].order_id,customerId:rows[0].customer_id,before:{status:rows[0].status},after:{status:to}})
    revalidatePath('/sample-orders'); return {ok:true}
  })
}
/** 客户确认后转正式订单草稿：只生成草稿不自动确认，金额/套数留待人工核对 */
export async function convertSampleToOrderDraft(id:string){
  const user=await requireUser()
  return withTransaction(async(client)=>{
    const {rows}=await client.query(`SELECT * FROM erp.sample_orders WHERE id=$1 FOR UPDATE`,[id])
    const s=rows[0]; if(!s) throw new Error('打样单不存在')
    if(s.status!=='confirmed') throw new Error('只有客户确认的打样单可转正式订单')
    if(s.converted_order_id) return {orderId:s.converted_order_id as string,already:true}
    if(!s.customer_id) throw new Error('客户未匹配系统客户，请先建客户再转单')
    const snap=Array.isArray(s.components)&&s.components.length?s.components:[{accessoryCode:'other',alias:s.component_name||s.game_name,values:{specText:s.spec_text??null}}]
    const components={items:snap.map((c:Record<string,unknown>)=>({id:crypto.randomUUID(),type:c.accessoryCode??'other',kindCode:c.kindCode??undefined,alias:c.alias??null,productName:s.game_name,values:c.values??{},quantity:s.quantity}))}
    const note=`由打样单 ${s.code} 客户确认版（第 ${s.confirmed_revision??s.current_revision??1} 版）转正式订单草稿，套数金额请核对；变更链条见打样单，可追溯原始版`
    const ins=(await hasColumn(client,'orders','source_sample_order_id'))
      ? await client.query(`INSERT INTO erp.orders(customer_id,title,currency,notes,components,created_by,source_sample_order_id,source_sample_code,source_sample_revision) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9) RETURNING id,code`,
          [s.customer_id,`${s.game_name}（打样转单 ${s.code}）`,s.currency,note,JSON.stringify(components),user.id,id,s.code,s.confirmed_revision??s.current_revision??null])
      : await client.query(`INSERT INTO erp.orders(customer_id,title,currency,notes,components,created_by) VALUES($1,$2,$3,$4,$5::jsonb,$6) RETURNING id,code`,
          [s.customer_id,`${s.game_name}（打样转单 ${s.code}）`,s.currency,note,JSON.stringify(components),user.id])
    await client.query(`UPDATE erp.sample_orders SET converted_order_id=$2 WHERE id=$1`,[id,ins.rows[0].id])
    for(const fid of [s.artwork_file_id,s.sample_file_id].filter(Boolean)){
      const f=await client.query(`SELECT * FROM erp.order_files WHERE id=$1`,[fid])
      if(f.rows[0]){const r=f.rows[0]
        await client.query(`INSERT INTO erp.order_files(order_id,version_group_id,version,is_current,category,product_name,component_id,component_type,component_label,file_name,mime_type,size_bytes,sha256,content,source_order_id,source_file_id,note,uploaded_by,version_status)
          VALUES($1,gen_random_uuid(),$2,true,$3,$4,$5,$6,$7,$8,$9,$10,$11,NULL,$12,$13,$14,$15,'confirmed')`,
          [ins.rows[0].id,r.version,r.category,s.game_name,r.component_id,r.component_type,r.component_label,r.file_name,r.mime_type,r.size_bytes,r.sha256,r.order_id,r.id,`打样单 ${s.code} 确认稿件带入`,user.id])
      }
    }
    const convSnap=await snapshotOf(client,{...s,converted_order_id:ins.rows[0].id})
    await insertRevision(client,{sampleId:id,kind:'converted',reason:`转正式订单 ${ins.rows[0].code}，引用客户确认版第 ${s.confirmed_revision??s.current_revision??1} 版`,
      changes:[{field:'convertedOrderId',label:'转正式订单',before:null,after:ins.rows[0].code}],snapshot:convSnap,actorId:user.id,actorName:(user as {name?:string}).name})
    await recordEntityAudit(client,{entityType:'sample_order',entityId:id,entityLabel:s.code,action:'convert',actorId:user.id,customerId:s.customer_id,before:{convertedOrderId:null},after:{convertedOrderId:ins.rows[0].id}})
    revalidatePath('/sample-orders'); revalidatePath('/orders')
    return {orderId:ins.rows[0].id as string,code:ins.rows[0].code as string,already:false}
  })
}
export async function listSampleFileOptions(orderId:string){
  await requireUser()
  const {rows}=await query(`SELECT id,file_name,category,product_name,component_label FROM erp.order_files
    WHERE order_id=$1 AND deleted_at IS NULL AND category IN ('artwork','sample_photo') ORDER BY category,file_name`,[orderId])
  return rows.map(r=>({id:String(r.id),label:`${r.category==='artwork'?'印刷稿件':'打样稿件'} · ${r.file_name}${r.product_name?` · ${r.product_name}`:''}`}))
}
