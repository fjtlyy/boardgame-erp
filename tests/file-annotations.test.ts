import { describe, expect, it } from 'vitest'
import { mergeDiffChecklist, normalizeRect, validateAnnotationInput, type FileAnnotation } from '@/lib/file-annotations'
import { diffPrintMeta, type PrintFileMeta } from '@/lib/print-file-diff'
const ann=(over:Partial<FileAnnotation>):FileAnnotation=>({id:'a1',orderFileId:'f2',version:1,page:1,rect:{x:.1,y:.2,w:.3,h:.1},source:'manual',diffKind:null,body:'条码改了',status:'open',archivedAt:null,createdByName:'fjt',createdAt:'2026-12-21',resolvedAt:null,...over})
describe('版本批注',()=>{
  it('手动框选校验：无位置/无说明拒绝，坐标钳制',()=>{
    expect(validateAnnotationInput({page:1,body:'x'}).ok).toBe(false)
    expect(validateAnnotationInput({page:1,rect:{x:.1,y:.1,w:.2,h:.2},body:''}).ok).toBe(false)
    const v=validateAnnotationInput({page:2,rect:{x:.9,y:.9,w:.5,h:.5},body:'条码修改'})
    expect(v.ok&&v.value.rect.w).toBeCloseTo(.1)
    expect(normalizeRect({x:0,y:0,w:0,h:.5})).toBeNull()
  })
  it('手动与AI同一清单标注来源，上一版未解决优先对照',()=>{
    const list=mergeDiffChecklist(
      [{kind:'text',label:'文字新增',detail:'NEW',page:1,rect:{x:0,y:0,w:.2,h:.05}},{kind:'spot',label:'专色新增',detail:'P186',page:1,rect:null}],
      [ann({}),ann({id:'a2',version:2,status:'resolved',body:'已改'})],2)
    expect(list[0].source).toBe('manual');expect(list[0].label).toContain('上一版');expect(list[0].status).toBe('open')
    expect(list.filter(i=>i.source==='ai')).toHaveLength(2)
    expect(list.at(-1)?.status).toBe('resolved')
  })
  it('文字差异带页码坐标，图层变化进清单',()=>{
    const base:PrintFileMeta={pageCount:1,pageBoxes:['595x842pt'],texts:['OLD'],spotColors:[],fonts:[],imageHashes:[],colorValues:[],layers:['刀线'],
      textItems:[{str:'OLD',page:1,rect:{x:.1,y:.1,w:.2,h:.03}}]}
    const items=diffPrintMeta(base,{...base,texts:['NEW'],layers:['刀线','出血'],textItems:[{str:'NEW',page:1,rect:{x:.2,y:.3,w:.2,h:.03}}]})
    const added=items.find(i=>i.detail==='NEW');expect(added?.page).toBe(1);expect(added?.rect?.x).toBe(.2)
    expect(items.find(i=>i.kind==='layers')?.detail).toContain('出血')
  })
})
