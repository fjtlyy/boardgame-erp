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
 it('超NAS上限初始化拒绝',async()=>{process.env.ERP_NAS_FILE_MAX_MB='500';await expect(m.initChunkUpload({orderId:'o',fileName:'a.pdf',mimeType:'application/pdf',size:501*1024*1024,category:'artwork',productName:null,componentId:null,note:null,actorId:'u',createdAt:''})).rejects.toThrow(/NAS 上限/);delete process.env.ERP_NAS_FILE_MAX_MB})})
import {planSharedLinks} from '@/lib/order-files'
describe('多游戏共用关联',()=>{it('去重排除自身',()=>{expect(planSharedLinks(['a','b','a','self'],'self')).toEqual(['a','b'])})})
import {isContractImageCategory} from '@/lib/order-files'
describe('合同插图与印刷稿分离',()=>{it('只取打样/其他图片',()=>{expect(isContractImageCategory('sample_photo')).toBe(true);expect(isContractImageCategory('artwork')).toBe(false);expect(isContractImageCategory('die')).toBe(false)})})
describe('大文件自动入NAS',()=>{
 it('超服务器上限走NAS并规划目录',async()=>{
  process.env.ERP_FILE_MAX_MB='1';process.env.ERP_NAS_FILE_DIR=await mkdtemp(path.join(tmpdir(),'erp-nas-'))
  const data=Buffer.alloc(2*1024*1024,9)
  const id=await m.initChunkUpload({orderId:'o',fileName:'big.ai',mimeType:'application/pdf',size:data.length,category:'artwork',productName:'OG',componentId:null,note:null,actorId:'u',createdAt:''})
  expect((await m.chunkStatus(id)).meta.storageKind).toBe('nas')
  await m.appendChunk(id,0,data);const done=await m.finalizeChunk(id)
  expect(done.storageKind).toBe('nas')
  const planned=m.planNasRelPath({customerName:'Tiffany',orderCode:'ORD-1',productName:'OG',componentLabel:'盒子',category:'artwork',version:2,fileName:'big.ai'})
  expect(planned).toBe('Tiffany/ORD-1/OG/盒子/artwork/v2/big.ai')
  const moved=await m.moveStoredWithinNas(done.relPath,planned);expect(moved).toBe(planned)
  process.env.ERP_FILE_MAX_MB='500'})
 it('NAS未挂载明确失败',async()=>{
  process.env.ERP_FILE_MAX_MB='1';process.env.ERP_NAS_FILE_DIR='/mnt/nas-erp/erp-files'
  await expect(m.initChunkUpload({orderId:'o',fileName:'big.ai',mimeType:'application/pdf',size:2*1024*1024,category:'artwork',productName:null,componentId:null,note:null,actorId:'u',createdAt:''})).rejects.toThrow(/NAS 未挂载/)
  process.env.ERP_FILE_MAX_MB='500'})})
