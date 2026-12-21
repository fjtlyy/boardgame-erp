/** 印刷稿确定性差异：纯逻辑，AI 只基于此清单摘要。 */
export type PrintFileMeta = {
  pageCount: number | null
  pageBoxes: string[]
  texts: string[]
  spotColors: string[]
  fonts: string[]
  imageHashes: string[]
  colorValues: string[]
  layers?: string[]
  textItems?: Array<{str:string;page:number;rect:{x:number;y:number;w:number;h:number}}>
}
export type DiffItem = { kind: string; label: string; detail: string; page?: number; rect?: {x:number;y:number;w:number;h:number}|null }
const uniq=(a:string[])=>[...new Set(a.map(s=>s.trim()).filter(Boolean))].sort()
function setDiff(kind:string,label:string,before:string[],after:string[],out:DiffItem[]){
  const b=new Set(uniq(before)),a=new Set(uniq(after))
  const added=[...a].filter(x=>!b.has(x)),removed=[...b].filter(x=>!a.has(x))
  if(added.length)out.push({kind,label:`${label}新增`,detail:added.slice(0,20).join('；')})
  if(removed.length)out.push({kind,label:`${label}删除`,detail:removed.slice(0,20).join('；')})
}
export function diffPrintMeta(before:PrintFileMeta|null,after:PrintFileMeta):DiffItem[]{
  if(!before)return[{kind:'first',label:'首版印刷稿',detail:`共 ${after.pageCount??'?'} 页，无上一确认版可比对`}]
  const out:DiffItem[]=[]
  if(before.pageCount!==after.pageCount)out.push({kind:'pages',label:'页数变化',detail:`${before.pageCount??'?'} → ${after.pageCount??'?'} 页`})
  if(uniq(before.pageBoxes).join('|')!==uniq(after.pageBoxes).join('|'))
    out.push({kind:'box',label:'页面尺寸/出血框变化',detail:`${uniq(before.pageBoxes).join(',')||'无'} → ${uniq(after.pageBoxes).join(',')||'无'}`})
  { // 文字差异带页码坐标（有坐标框选点亮，无坐标清单定位页）
    const b=new Set(uniq(before.texts)),a=new Set(uniq(after.texts))
    for(const t of [...a].filter(x=>!b.has(x)).slice(0,20)){const it=after.textItems?.find(i=>i.str===t);out.push({kind:'text',label:'文字新增',detail:t,page:it?.page??1,rect:it?.rect??null})}
    for(const t of [...b].filter(x=>!a.has(x)).slice(0,20)){const it=before.textItems?.find(i=>i.str===t);out.push({kind:'text',label:'文字删除',detail:t,page:it?.page??1,rect:it?.rect??null})}
  }
  setDiff('spot','专色',before.spotColors,after.spotColors,out)
  setDiff('font','字体',before.fonts,after.fonts,out)
  setDiff('image','内嵌图片',before.imageHashes,after.imageHashes,out)
  setDiff('color','颜色数值',before.colorValues,after.colorValues,out)
  if(uniq(before.layers??[]).join('|')!==uniq(after.layers??[]).join('|'))
    out.push({kind:'layers',label:'图层变化',detail:`${uniq(before.layers??[]).join('、')||'无图层'} → ${uniq(after.layers??[]).join('、')||'无图层'}`,page:1,rect:null})
  if(!out.length)out.push({kind:'none',label:'程序未检出内容差异',detail:'页数/尺寸/文字/专色/字体/图片/颜色数值均无变化；条码与像素热力图为第二档，未检不等于无变化'})
  return out
}
export function retentionEligible(v:{versionStatus:string;isCurrent:boolean;locked:boolean;ageDays:number;keepDays?:number}):boolean{
  if(v.locked||v.isCurrent||v.versionStatus==='confirmed')return false
  return v.ageDays>=(v.keepDays??90)
}
