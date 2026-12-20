'use server'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { query, withTransaction } from '@/lib/db'
import { canTransitionSample, SAMPLE_STATUSES, SAMPLE_TYPES, type SampleStatus } from '@/lib/sample-order'
import { normalizeProductName } from '@/lib/product-identity'
import { requireUser } from './auth'
import { recordEntityAudit } from './entity-audit'

export type SampleOrder = {
  id:string; code:string; customerId:string|null; customerName:string; orderId:string|null; orderCode:string|null
  gameName:string; componentName:string|null; quantity:number; sampleType:string; feeCents:number|null
  currency:string; dueDate:string|null; status:SampleStatus; artworkFileId:string|null; sampleFileId:string|null
  convertedOrderId:string|null; remark:string|null; createdAt:string
}
const COLS = `s.id,s.code,s.customer_id,s.customer_name,s.order_id,o.code AS order_code,s.game_name,s.component_name,
 s.quantity,s.sample_type,s.fee_cents,s.currency,s.due_date,s.status,s.artwork_file_id,s.sample_file_id,
 s.converted_order_id,s.remark,s.created_at`
function mapRow(r:Record<string,unknown>):SampleOrder{
  return { id:String(r.id),code:String(r.code),customerId:(r.customer_id as string)||null,customerName:String(r.customer_name),
    orderId:(r.order_id as string)||null,orderCode:(r.order_code as string)||null,gameName:String(r.game_name),
    componentName:(r.component_name as string)||null,quantity:Number(r.quantity),sampleType:String(r.sample_type),
    feeCents:r.fee_cents==null?null:Number(r.fee_cents),currency:String(r.currency),dueDate:(r.due_date as string)||null,
    status:r.status as SampleStatus,artworkFileId:(r.artwork_file_id as string)||null,sampleFileId:(r.sample_file_id as string)||null,
    convertedOrderId:(r.converted_order_id as string)||null,remark:(r.remark as string)||null,createdAt:String(r.created_at) }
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
  }catch(e){ if((e as {code?:string}).code==='42P01') return []; throw e }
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
    await recordEntityAudit(client,{entityType:'sample_order',entityId:rows[0].id,entityLabel:rows[0].code,action:'create',actorId:user.id,orderId:v.orderId||null,customerId,after:{...v}})
    revalidatePath('/sample-orders'); if(v.orderId) revalidatePath(`/orders/${v.orderId}`)
    return {id:rows[0].id as string,code:rows[0].code as string}
  })
}
export async function transitionSampleOrder(id:string,to:SampleStatus){
  const user=await requireUser()
  if(!SAMPLE_STATUSES.includes(to)) throw new Error('状态不合法')
  return withTransaction(async(client)=>{
    const {rows}=await client.query(`SELECT status,code,order_id,customer_id FROM erp.sample_orders WHERE id=$1 FOR UPDATE`,[id])
    if(!rows[0]) throw new Error('打样单不存在')
    if(!canTransitionSample(rows[0].status,to)) throw new Error(`状态不能从 ${rows[0].status} 转到 ${to}`)
    await client.query(`UPDATE erp.sample_orders SET status=$2 WHERE id=$1`,[id,to])
    if(to==='confirmed'){
      const full=await client.query(`SELECT * FROM erp.sample_orders WHERE id=$1`,[id]); const sm=full.rows[0]
      if(sm.customer_id && Array.isArray(sm.components) && sm.components.length){
        // 客户确认后成为产品历史来源；新订单带入为快照拷贝，改规格不回写打样单
        await client.query(
          `INSERT INTO erp.products(customer_id,name,normalized_name,components,source_order_id,source_sample_order_id,source_sample_code,last_used_at)
           VALUES($1,$2,$3,$4::jsonb,$5,$6,$7,now())
           ON CONFLICT(customer_id,normalized_name) DO UPDATE SET
             components=CASE WHEN erp.products.manually_maintained THEN erp.products.components ELSE EXCLUDED.components END,
             source_sample_order_id=EXCLUDED.source_sample_order_id, source_sample_code=EXCLUDED.source_sample_code,
             last_used_at=now(), updated_at=now()`,
          [sm.customer_id,sm.game_name,normalizeProductName(sm.game_name),JSON.stringify(sm.components),sm.order_id,id,sm.code])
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
    const ins=await client.query(
      `INSERT INTO erp.orders(customer_id,title,currency,notes,components,created_by) VALUES($1,$2,$3,$4,$5::jsonb,$6) RETURNING id,code`,
      [s.customer_id,`${s.game_name}（打样转单 ${s.code}）`,s.currency,`由打样单 ${s.code} 转正式订单草稿，套数金额请核对`,JSON.stringify(components),user.id])
    await client.query(`UPDATE erp.sample_orders SET converted_order_id=$2 WHERE id=$1`,[id,ins.rows[0].id])
    for(const fid of [s.artwork_file_id,s.sample_file_id].filter(Boolean)){
      const f=await client.query(`SELECT * FROM erp.order_files WHERE id=$1`,[fid])
      if(f.rows[0]){const r=f.rows[0]
        await client.query(`INSERT INTO erp.order_files(order_id,version_group_id,version,is_current,category,product_name,component_id,component_type,component_label,file_name,mime_type,size_bytes,sha256,content,source_order_id,source_file_id,note,uploaded_by,version_status)
          VALUES($1,gen_random_uuid(),$2,true,$3,$4,$5,$6,$7,$8,$9,$10,$11,NULL,$12,$13,$14,$15,'confirmed')`,
          [ins.rows[0].id,r.version,r.category,s.game_name,r.component_id,r.component_type,r.component_label,r.file_name,r.mime_type,r.size_bytes,r.sha256,r.order_id,r.id,`打样单 ${s.code} 确认稿件带入`,user.id])
      }
    }
    await recordEntityAudit(client,{entityType:'sample_order',entityId:id,entityLabel:s.code,action:'update',actorId:user.id,customerId:s.customer_id,before:{convertedOrderId:null},after:{convertedOrderId:ins.rows[0].id}})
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
