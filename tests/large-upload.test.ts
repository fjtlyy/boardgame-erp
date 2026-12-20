import {describe,it,expect,beforeAll,vi} from 'vitest'
vi.mock('server-only',()=>({}))
import {mkdtemp} from 'node:fs/promises';import {tmpdir} from 'node:os';import path from 'node:path'
import {createHash} from 'node:crypto'
let m:typeof import('@/server/order-file-storage')
beforeAll(async()=>{process.env.ERP_FILE_STORE_DIR=await mkdtemp(path.join(tmpdir(),'erp-up-'));process.env.ERP_FILE_MAX_MB='500';m=await import('@/server/order-file-storage')})
describe('分片上传',()=>{
 it('追加续传与哈希',async()=>{
  const data=Buffer.alloc(3*1024*1024,7);const id=await m.initChunkUpload({orderId:'o',fileName:'a.pdf',mimeType:'application/pdf',size:data.length,category:'artwork',productName:null,componentId:null,note:null,actorId:'u',createdAt:''})
  expect(await m.appendChunk(id,0,data.subarray(0,1000000))).toBe(1000000)
  await expect(m.appendChunk(id,0,data.subarray(0,10))).rejects.toThrow(/偏移不符/)
  expect((await m.chunkStatus(id)).received).toBe(1000000)
  await m.appendChunk(id,1000000,data.subarray(1000000))
  const done=await m.finalizeChunk(id)
  expect(done.size).toBe(data.length);expect(done.sha256).toBe(createHash('sha256').update(data).digest('hex'))})
 it('超上限初始化拒绝',async()=>{await expect(m.initChunkUpload({orderId:'o',fileName:'a.pdf',mimeType:'application/pdf',size:501*1024*1024,category:'artwork',productName:null,componentId:null,note:null,actorId:'u',createdAt:''})).rejects.toThrow(/上限/)})})
import {planSharedLinks} from '@/lib/order-files'
describe('多游戏共用关联',()=>{it('去重排除自身',()=>{expect(planSharedLinks(['a','b','a','self'],'self')).toEqual(['a','b'])})})
import {isContractImageCategory} from '@/lib/order-files'
describe('合同插图与印刷稿分离',()=>{it('只取打样/其他图片',()=>{expect(isContractImageCategory('sample_photo')).toBe(true);expect(isContractImageCategory('artwork')).toBe(false);expect(isContractImageCategory('die')).toBe(false)})})
