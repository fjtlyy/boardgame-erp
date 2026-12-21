'use client'
import { useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { mergeDiffChecklist, SOURCE_LABELS, type AnnotationRect, type FileAnnotation } from '@/lib/file-annotations'
import type { OrderFileRow } from '@/server/order-files'

type Data = { version:number; previous:{id:string;version:number}|null; annotations:FileAnnotation[] }
export function VersionAnnotationDialog({ file, isAdmin, previousVersion, label }: { file: OrderFileRow; isAdmin: boolean; previousVersion?: number | null; label?: string }) {
  const [open,setOpen]=useState(false); const [data,setData]=useState<Data|null>(null)
  const [mode,setMode]=useState<'side'|'overlay'>('side'); const [opacity,setOpacity]=useState(0.5)
  const [annotate,setAnnotate]=useState(false); const [draft,setDraft]=useState<AnnotationRect|null>(null)
  const [page,setPage]=useState(1); const [body,setBody]=useState(''); const [selected,setSelected]=useState<string|null>(null)
  const [layersOff,setLayersOff]=useState<Set<string>>(new Set())
  const drag=useRef<{x:number;y:number}|null>(null)
  const load=useCallback(async()=>{const r=await fetch(`/api/order-files/${file.id}/annotations`);const d=await r.json().catch(()=>null)
    if(r.ok&&d?.ok)setData(d);else toast.error(d?.error??'批注加载失败')},[file.id])
  const checklist=mergeDiffChecklist(file.diffSummary,data?.annotations??[],file.version)
  const layers=(file.diffSummary??[]).filter(d=>d.kind==='layers')
  const rel=(e:React.PointerEvent)=>{const b=(e.currentTarget as HTMLElement).getBoundingClientRect();return{x:Math.min(1,Math.max(0,(e.clientX-b.left)/b.width)),y:Math.min(1,Math.max(0,(e.clientY-b.top)/b.height))}}
  async function save(){if(!draft){toast.error('先在右侧稿件上框选/点选位置');return}
    const r=await fetch(`/api/order-files/${file.id}/annotations`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({page,rect:draft,body})})
    const d=await r.json().catch(()=>null);if(!r.ok||!d?.ok){toast.error(d?.error??'保存失败');return}
    toast.success('手动批注已保存（与自动差异同一清单）');setBody('');setDraft(null);setAnnotate(false);await load()}
  async function toggle(id:string,resolved:boolean){const r=await fetch(`/api/order-files/${file.id}/annotations`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({annotationId:id,resolved})})
    const d=await r.json().catch(()=>null);if(!r.ok||!d?.ok){toast.error(d?.error??'操作失败');return}await load()}
  const rects=checklist.filter(i=>i.rect)
  const overlay=(interactive:boolean)=>(
    <div className={`absolute inset-0 ${interactive&&annotate?'cursor-crosshair':''}`}
      onPointerDown={interactive&&annotate?(e)=>{drag.current=rel(e);setDraft({...drag.current,w:0.01,h:0.01})}:undefined}
      onPointerMove={interactive&&annotate?(e)=>{if(!drag.current)return;const p=rel(e);setDraft({x:Math.min(drag.current.x,p.x),y:Math.min(drag.current.y,p.y),w:Math.abs(p.x-drag.current.x)||0.01,h:Math.abs(p.y-drag.current.y)||0.01})}:undefined}
      onPointerUp={interactive&&annotate?()=>{drag.current=null}:undefined}>
      {rects.map(i=><button key={i.key} type="button" title={`${SOURCE_LABELS[i.source]}：${i.label}`}
        onClick={()=>setSelected(i.key)}
        className={`absolute border-2 ${i.source==='manual'?'border-amber-500 bg-amber-400/20':'border-sky-500 bg-sky-400/20'} ${selected===i.key?'ring-2 ring-red-500':''}`}
        style={{left:`${i.rect!.x*100}%`,top:`${i.rect!.y*100}%`,width:`${Math.max(i.rect!.w*100,2)}%`,height:`${Math.max(i.rect!.h*100,2)}%`}} />)}
      {draft&&<div className="absolute border-2 border-red-500 bg-red-400/20" style={{left:`${draft.x*100}%`,top:`${draft.y*100}%`,width:`${draft.w*100}%`,height:`${draft.h*100}%`}} />}
    </div>)
  const pane=(id:string,label:string,interactive:boolean,style?:React.CSSProperties)=>(
    <div className="min-w-0 flex-1"><p className="mb-1 text-xs font-medium">{label}</p>
      <div className="relative h-[52vh] overflow-hidden rounded border bg-white" style={style}>
        <iframe src={`/api/order-files/${id}/download`} title={label} className="h-full w-full" />
        {overlay(interactive)}
      </div></div>)
  return(<>
    <Button size="sm" variant={previousVersion!=null?'default':'outline'} onClick={()=>{setOpen(true);void load()}}>{label??'版本批注'}</Button>
    <Dialog open={open} onOpenChange={setOpen}><DialogContent className="max-w-6xl sm:max-w-6xl">
      <DialogHeader><DialogTitle>{previousVersion!=null?`新旧版本对比 v${previousVersion}→v${file.version}`:'版本批注'} · {file.fileName}</DialogTitle>
      <DialogDescription>蓝框=AI 自动识别的更改处，黄框=人工框选批注，同一清单；批注绑定本版本对，下一版（v{file.version+1}）对照是否已改。AI 识别不出时手动框选位置写说明。客户确认生产版时本版批注留档。</DialogDescription></DialogHeader>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Button size="sm" variant={mode==='side'?'default':'outline'} onClick={()=>setMode('side')}>左右对照</Button>
        <Button size="sm" variant={mode==='overlay'?'default':'outline'} onClick={()=>setMode('overlay')}>叠加对照</Button>
        {mode==='overlay'&&<label>新版透明度 <input type="range" min={0.1} max={0.9} step={0.1} value={opacity} onChange={e=>setOpacity(Number(e.target.value))} /></label>}
        {isAdmin&&<Button size="sm" variant={annotate?'default':'outline'} onClick={()=>setAnnotate(!annotate)}>{annotate?'正在框选（拖动或点选）':'手动框选批注'}</Button>}
        <span className="text-muted-foreground">蓝框=AI识别差异 · 黄框=手动批注 · 无坐标差异在清单定位页码</span>
      </div>
      {mode==='side'
        ?<div className="flex gap-3">{data?.previous?pane(data.previous.id,`上一版 v${data.previous.version}`,false):<div className="flex-1 rounded border p-4 text-xs text-muted-foreground">无上一版可对照</div>}{pane(file.id,`本版 v${file.version}`,true)}</div>
        :<div className="relative">{data?.previous&&pane(data.previous.id,`叠加：上一版 v${data.previous.version} + 本版 v${file.version}`,false)}
          <div className="absolute inset-x-0 bottom-0 top-5" style={{opacity}}><iframe src={`/api/order-files/${file.id}/download`} title="本版叠加" className="h-full w-full bg-white" /></div>
          <div className="absolute inset-x-0 bottom-0 top-5">{overlay(true)}</div></div>}
      {layers.length>0&&<div className="flex flex-wrap gap-2 text-xs"><span className="font-medium">图层（OCG）：</span>
        {layers.map((l,i)=><label key={i} className="flex items-center gap-1"><input type="checkbox" checked={!layersOff.has(l.detail)} onChange={e=>setLayersOff(prev=>{const n=new Set(prev);if(e.target.checked)n.delete(l.detail);else n.add(l.detail);return n})} />{l.detail}</label>)}
        <span className="text-muted-foreground">内嵌查看器不支持按图层渲染，开关为查看记录；图层增删已进差异清单</span></div>}
      <div className="grid gap-3 md:grid-cols-2">
        <ul className="max-h-44 space-y-1 overflow-auto text-xs">
          {checklist.length===0&&<li className="text-muted-foreground">暂无差异与批注。AI 识别不出时点「手动框选批注」。</li>}
          {checklist.map(i=><li key={i.key} className={`rounded border px-2 py-1 ${selected===i.key?'border-red-500':''}`}>
            <button type="button" className="text-left" onClick={()=>{setSelected(i.key);setPage(i.page)}}>
              <b>[{SOURCE_LABELS[i.source]}]</b> {i.label} · 第{i.page}页{i.rect?' · 已框选':' · 无坐标'}：{i.detail}
              {i.status==='resolved'?'（已解决）':i.status==='open'?'（未解决）':''}{i.archived?'（确认留档）':''}
            </button>
            {isAdmin&&i.annotationId&&<Button size="sm" variant="ghost" onClick={()=>void toggle(i.annotationId!,i.status!=='resolved')}>{i.status==='resolved'?'重开':'标记已解决'}</Button>}
          </li>)}
        </ul>
        {isAdmin&&<div className="space-y-2 text-xs">
          <label>页码 <input type="number" min={1} value={page} onChange={e=>setPage(Number(e.target.value))} className="w-16 rounded border px-1 py-0.5" /></label>
          <textarea value={body} onChange={e=>setBody(e.target.value)} placeholder="哪里修改了？如：条码由 690… 改为 691…，AI 未识别，手动记录" className="h-20 w-full rounded border p-2" />
          <Button size="sm" disabled={!draft||!body.trim()} onClick={()=>void save()}>保存手动批注{draft?'（已框选）':'（先框选位置）'}</Button>
        </div>}
      </div>
      <DialogFooter><Button variant="outline" onClick={()=>setOpen(false)}>关闭</Button></DialogFooter>
    </DialogContent></Dialog>
  </>)
}
