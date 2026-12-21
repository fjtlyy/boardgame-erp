import 'server-only'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, stat, unlink } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable, Transform } from 'node:stream'
export function fileStoreDir():string|null{return process.env.ERP_FILE_STORE_DIR?.trim()||null}
export function nasFileDir():string{return process.env.ERP_NAS_FILE_DIR?.trim()||'/mnt/nas-erp/erp-files'}
export function nasMaxFileBytes():number{const mb=Number(process.env.ERP_NAS_FILE_MAX_MB||20480);return (Number.isFinite(mb)&&mb>0?mb:20480)*1024*1024}
export type StoredKind='disk'|'nas'
export async function assertNasMounted():Promise<string>{
  const dir=nasFileDir()
  // /mnt 下必须真挂载，防 NAS 掉线时写进本地空目录冒充成功
  if(dir.startsWith('/mnt/')){
    const mounts=await readFile('/proc/mounts','utf8').catch(()=> '')
    const points=mounts.split('\n').map(l=>l.split(' ')[1]?.replace(/\\040/g,' ')).filter(Boolean)
    if(!points.some(m=>dir===m||dir.startsWith(m+'/')))throw new Error(`NAS 未挂载（${dir}），大文件无法转存 NAS，请先检查 NAS 挂载后重试`)
  }
  await mkdir(dir,{recursive:true});return dir}
function safePathIn(root:string,rel:string):string{const full=path.resolve(root,rel);if(!full.startsWith(path.resolve(root)+path.sep))throw new Error('文件路径不合法');return full}
export function safeNasPath(rel:string):string{return safePathIn(nasFileDir(),rel)}
export function readStored(rel:string,kind:StoredKind,range?:{start:number;end:number}){return createReadStream(kind==='nas'?safeNasPath(rel):safeStorePath(rel),range)}
const seg=(v:string|null|undefined,fb:string)=>{const s=(v??'').trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_').replace(/^\.+$/,'').slice(0,80);return s||fb}
export function planNasRelPath(i:{customerName?:string|null;orderCode?:string|null;productName?:string|null;componentLabel?:string|null;category:string;version:number;fileName:string}):string{
  return [seg(i.customerName,'未归属客户'),seg(i.orderCode,'未归属订单'),seg(i.productName,'整单'),seg(i.componentLabel,'整单文件'),seg(i.category,'other'),`v${i.version}`,seg(i.fileName,'file')].join('/')}
export async function moveStoredWithinNas(fromRel:string,toRel:string):Promise<string>{
  await assertNasMounted();const from=safeNasPath(fromRel);let to=safeNasPath(toRel);await mkdir(path.dirname(to),{recursive:true})
  // 同名已存在（重传/并发）加短随机后缀，绝不覆盖旧版本实体
  if(await stat(to).catch(()=>null)){const ext=path.extname(to);to=to.slice(0,to.length-ext.length)+'-'+randomUUID().slice(0,8)+ext}
  await rename(from,to);return path.relative(nasFileDir(),to)}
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
export type ChunkMeta={orderId:string;fileName:string;mimeType:string;size:number;category:string;productName:string|null;componentId:string|null;note:string|null;actorId:string;createdAt:string;storageKind?:StoredKind;targetFileId?:string|null;asNewFile?:boolean}
function chunkDir(kind:StoredKind='disk'){if(kind==='nas')return path.join(nasFileDir(),'.uploads');const r=fileStoreDir();if(!r)throw new Error('未配置 ERP_FILE_STORE_DIR，大文件无法落盘');return path.join(r,'.uploads')}
function chunkPaths(id:string,kind:StoredKind='disk'){if(!/^[0-9a-f-]{36}$/.test(id))throw new Error('上传会话不合法');const d=chunkDir(kind);return{part:path.join(d,id+'.part'),meta:path.join(d,id+'.json')}}
async function locateChunk(id:string){for(const kind of ['disk','nas'] as StoredKind[]){const p=chunkPaths(id,kind);try{const meta=JSON.parse(await readFile(p.meta,'utf8')) as ChunkMeta;return{kind:meta.storageKind??kind,paths:p,meta}}catch{}}throw new Error('上传会话不存在或已过期，请重新选择文件上传')}
export async function initChunkUpload(meta:ChunkMeta):Promise<string>{
  if(meta.size>nasMaxFileBytes())throw new Error(`单文件超过 NAS 上限 ${Math.round(nasMaxFileBytes()/1048576)}MB`)
  const kind:StoredKind=meta.size>maxFileBytes()?'nas':'disk'
  if(kind==='nas')await assertNasMounted()
  const full={...meta,storageKind:kind}
  const id=randomUUID();const p=chunkPaths(id,kind);await mkdir(chunkDir(kind),{recursive:true})
  await writeFile(p.part,'');await writeFile(p.meta,JSON.stringify(full));return id}
export async function chunkStatus(id:string){const{meta,paths}=await locateChunk(id)
  const s=await stat(paths.part).catch(()=>null);return{meta,received:s?.size??0}}
export async function appendChunk(id:string,offset:number,buf:Buffer){
  const{meta,received}=await chunkStatus(id)
  if(offset!==received)throw Object.assign(new Error(`分片偏移不符：服务器已收 ${received} 字节，请从该位置续传`),{received})
  if(received+buf.length>meta.size)throw new Error('分片超过声明文件大小')
  await appendFile((await locateChunk(id)).paths.part,buf);return received+buf.length}
export async function finalizeChunk(id:string){
  const{meta,received}=await chunkStatus(id)
  if(received!==meta.size)throw new Error(`文件未传完：已收 ${received}/${meta.size} 字节`)
  const p=(await locateChunk(id)).paths;const hash=createHash('sha256');const headChunks:Buffer[]=[];let headLen=0
  for await(const c of createReadStream(p.part)){const b=Buffer.from(c as Buffer);hash.update(b)
    if(headLen<1024){headChunks.push(b.subarray(0,1024-headLen));headLen+=Math.min(b.length,1024-headLen)}}
  const kind=meta.storageKind??'disk';const ext=meta.fileName.split('.').pop()??''
  const rel=kind==='nas'?`.uploads/${randomUUID()}${ext?'.'+ext.replace(/[^a-z0-9]/gi,''):''}`:`${new Date().toISOString().slice(0,7)}/${randomUUID()}${ext?'.'+ext.replace(/[^a-z0-9]/gi,''):''}`
  const full=kind==='nas'?safeNasPath(rel):safeStorePath(rel);await mkdir(path.dirname(full),{recursive:true});await rename(p.part,full)
  await unlink(p.meta).catch(()=>{})
  return{meta,relPath:rel,storageKind:kind,sha256:hash.digest('hex'),size:received,head:Buffer.concat(headChunks)}}
export async function abortChunk(id:string){const p=(await locateChunk(id).catch(()=>null))?.paths;if(p){await unlink(p.part).catch(()=>{});await unlink(p.meta).catch(()=>{})}}
export async function deleteStored(rel:string,kind:StoredKind='disk'){await unlink(kind==='nas'?safeNasPath(rel):safeStorePath(rel)).catch(()=>{})}
