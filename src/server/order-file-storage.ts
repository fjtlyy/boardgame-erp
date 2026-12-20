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
export function readFromStore(rel:string){return createReadStream(safeStorePath(rel))}
