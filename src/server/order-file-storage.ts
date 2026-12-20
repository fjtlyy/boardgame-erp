import 'server-only'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, stat, unlink } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable, Transform } from 'node:stream'
export function fileStoreDir():string|null{return process.env.ERP_FILE_STORE_DIR?.trim()||null}
export function maxFileBytes():number{
  const mb=Number(process.env.ERP_FILE_MAX_MB||500)
  return (Number.isFinite(mb)&&mb>0?mb:500)*1024*1024
}
export function safeStorePath(rel:string):string{
  const root=fileStoreDir();if(!root)throw new Error('未配置 ERP_FILE_STORE_DIR')
  const full=path.resolve(root,rel)
  if(!full.startsWith(path.resolve(root)+path.sep))throw new Error('文件路径不合法')
  return full
}
export async function writeToStore(stream:Readable,ext:string):Promise<{relPath:string;sha256:string;size:number;head:Buffer}>{
  const root=fileStoreDir();if(!root)throw new Error('未配置 ERP_FILE_STORE_DIR')
  const rel=`${new Date().toISOString().slice(0,7)}/${randomUUID()}${ext?'.'+ext.replace(/[^a-z0-9]/gi,''):''}`
  const full=safeStorePath(rel);await mkdir(path.dirname(full),{recursive:true})
  const tmp=full+'.tmp';const hash=createHash('sha256');let size=0;const headChunks:Buffer[]=[];let headLen=0
  const tap=new Transform({transform(chunk,enc,cb){const b=Buffer.from(chunk);size+=b.length;hash.update(b);
    if(headLen<1024){headChunks.push(b.subarray(0,1024-headLen));headLen+=Math.min(b.length,1024-headLen)}
    if(size>maxFileBytes())cb(new Error(`单文件超过上限 ${Math.round(maxFileBytes()/1048576)}MB`));else cb(null,b)}})
  try{await pipeline(stream,tap,createWriteStream(tmp));await rename(tmp,full)}
  catch(e){await unlink(tmp).catch(()=>{});throw e}
  return{relPath:rel,sha256:hash.digest('hex'),size,head:Buffer.concat(headChunks)}
}
export async function storeStat(rel:string){return stat(safeStorePath(rel))}
export function readFromStore(rel:string,range?:{start:number;end:number}){return createReadStream(safeStorePath(rel),range)}

// ── 分片上传：.part 落盘追加，断点以文件实际长度为准 ──
import { appendFile, readFile, writeFile } from 'node:fs/promises'
export type ChunkMeta={orderId:string;fileName:string;mimeType:string;size:number;category:string;productName:string|null;componentId:string|null;note:string|null;actorId:string;createdAt:string}
function chunkDir(){const r=fileStoreDir();if(!r)throw new Error('未配置 ERP_FILE_STORE_DIR，大文件无法落盘');return path.join(r,'.uploads')}
function chunkPaths(id:string){if(!/^[0-9a-f-]{36}$/.test(id))throw new Error('上传会话不合法');const d=chunkDir();return{part:path.join(d,id+'.part'),meta:path.join(d,id+'.json')}}
export async function initChunkUpload(meta:ChunkMeta):Promise<string>{
  if(meta.size>maxFileBytes())throw new Error(`单文件超过上限 ${Math.round(maxFileBytes()/1048576)}MB`)
  const id=randomUUID();const p=chunkPaths(id);await mkdir(chunkDir(),{recursive:true})
  await writeFile(p.part,'');await writeFile(p.meta,JSON.stringify(meta));return id}
export async function chunkStatus(id:string){const p=chunkPaths(id);const meta=JSON.parse(await readFile(p.meta,'utf8')) as ChunkMeta
  const s=await stat(p.part).catch(()=>null);return{meta,received:s?.size??0}}
export async function appendChunk(id:string,offset:number,buf:Buffer){
  const{meta,received}=await chunkStatus(id)
  if(offset!==received)throw Object.assign(new Error(`分片偏移不符：服务器已收 ${received} 字节，请从该位置续传`),{received})
  if(received+buf.length>meta.size)throw new Error('分片超过声明文件大小')
  await appendFile(chunkPaths(id).part,buf);return received+buf.length}
export async function finalizeChunk(id:string){
  const{meta,received}=await chunkStatus(id)
  if(received!==meta.size)throw new Error(`文件未传完：已收 ${received}/${meta.size} 字节`)
  const p=chunkPaths(id);const hash=createHash('sha256');const headChunks:Buffer[]=[];let headLen=0
  for await(const c of createReadStream(p.part)){const b=Buffer.from(c as Buffer);hash.update(b)
    if(headLen<1024){headChunks.push(b.subarray(0,1024-headLen));headLen+=Math.min(b.length,1024-headLen)}}
  const ext=meta.fileName.split('.').pop()??''
  const rel=`${new Date().toISOString().slice(0,7)}/${randomUUID()}${ext?'.'+ext.replace(/[^a-z0-9]/gi,''):''}`
  const full=safeStorePath(rel);await mkdir(path.dirname(full),{recursive:true});await rename(p.part,full)
  await unlink(p.meta).catch(()=>{})
  return{meta,relPath:rel,sha256:hash.digest('hex'),size:received,head:Buffer.concat(headChunks)}}
export async function abortChunk(id:string){const p=chunkPaths(id);await unlink(p.part).catch(()=>{});await unlink(p.meta).catch(()=>{})}
export async function deleteStored(rel:string){await unlink(safeStorePath(rel)).catch(()=>{})}
