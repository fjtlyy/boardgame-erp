import { NextResponse, type NextRequest } from 'next/server'
import { isOrderFileCategory, validateOrderFileMeta } from '@/lib/order-files'
import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { OrderFileError, registerStoredOrderFile } from '@/server/order-files'
import { appendChunk, chunkStatus, finalizeChunk, initChunkUpload, nasMaxFileBytes } from '@/server/order-file-storage'
export const dynamic='force-dynamic'
const str=(v:unknown)=>typeof v==='string'&&v.trim()?v.trim().slice(0,500):null
export async function POST(req:NextRequest,{params}:{params:Promise<{id:string}>}){
  const user=await getCurrentUser();if(!user)return NextResponse.json({ok:false,error:'UNAUTHORIZED'},{status:401})
  const{id}=await params;const action=req.nextUrl.searchParams.get('action')
  try{
    if(action==='init'){
      const b=await req.json() as Record<string,unknown>
      if(!isOrderFileCategory(b.category))return NextResponse.json({ok:false,error:'文件类别不合法'},{status:400})
      const meta=validateOrderFileMeta({fileName:String(b.fileName??''),mimeType:String(b.mimeType??''),sizeBytes:Number(b.size),maxBytes:nasMaxFileBytes()})
      if(!meta.ok)return NextResponse.json({ok:false,error:meta.error},{status:422})
      const uploadId=await initChunkUpload({orderId:id,fileName:String(b.fileName),mimeType:meta.mimeType,size:Number(b.size),category:b.category,productName:str(b.productName),componentId:str(b.componentId),note:str(b.note),targetFileId:str(b.targetFileId),asNewFile:b.asNewFile===true,actorId:user.id,createdAt:new Date().toISOString()})
      return NextResponse.json({ok:true,uploadId,received:0})}
    if(action==='status'){
      const uploadId=req.nextUrl.searchParams.get('uploadId')??'';const s=await chunkStatus(uploadId)
      if(s.meta.orderId!==id||s.meta.actorId!==user.id)return NextResponse.json({ok:false,error:'上传会话不属于当前用户/订单'},{status:403})
      return NextResponse.json({ok:true,received:s.received,size:s.meta.size})}
    if(action==='chunk'){
      const uploadId=req.nextUrl.searchParams.get('uploadId')??'';const offset=Number(req.nextUrl.searchParams.get('offset'))
      const s=await chunkStatus(uploadId)
      if(s.meta.orderId!==id||s.meta.actorId!==user.id)return NextResponse.json({ok:false,error:'上传会话不属于当前用户/订单'},{status:403})
      const buf=Buffer.from(await req.arrayBuffer())
      if(buf.length>16*1024*1024)return NextResponse.json({ok:false,error:'单分片超过16MB'},{status:413})
      const received=await appendChunk(uploadId,offset,buf)
      return NextResponse.json({ok:true,received})}
    if(action==='complete'){
      const b=await req.json() as Record<string,unknown>;const uploadId=String(b.uploadId??'')
      const s=await chunkStatus(uploadId)
      if(s.meta.orderId!==id||s.meta.actorId!==user.id)return NextResponse.json({ok:false,error:'上传会话不属于当前用户/订单'},{status:403})
      const done=await finalizeChunk(uploadId)
      const result=await registerStoredOrderFile({orderId:id,category:s.meta.category as never,productName:s.meta.productName,componentId:s.meta.componentId,note:s.meta.note,fileName:s.meta.fileName,mimeType:s.meta.mimeType,size:done.size,sha256:done.sha256,head:done.head,storagePath:done.relPath,storageKind:done.storageKind,actorId:user.id,targetFileId:s.meta.targetFileId??null,asNewFile:s.meta.asNewFile===true})
      return NextResponse.json({ok:true,results:[result]})}
    return NextResponse.json({ok:false,error:'未知上传动作'},{status:400})
  }catch(e){
    const received=(e as {received?:number})?.received
    if(e instanceof OrderFileError)return NextResponse.json({ok:false,error:e.message,received},{status:e.status})
    const requestId=logServerError(`POST /api/orders/[id]/files/chunk action=${action}`,e)
    return NextResponse.json({ok:false,error:`上传失败：服务器错误，文件未保存，请稍后重试或联系管理员（requestId=${requestId}）`,received,requestId},{status:500})}}
