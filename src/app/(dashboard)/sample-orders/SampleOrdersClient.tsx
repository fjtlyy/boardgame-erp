'use client'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import { Button } from '@/components/ui/button'
import { SAMPLE_STATUS_LABELS, SAMPLE_TYPE_LABELS, SAMPLE_TYPES, canTransitionSample, type SampleStatus } from '@/lib/sample-order'
import { SAMPLE_REVISION_KIND_LABELS, formatSampleValue } from '@/lib/sample-order-chain'
import { transitionSampleOrder, convertSampleToOrderDraft, updateSampleOrder, listSampleRevisions, listSampleFileOptions, type SampleOrder, type SampleRevision } from '@/server/sample-orders'

const NEXT: Partial<Record<SampleStatus,SampleStatus>> = {pending:'sampling',sampling:'shipped',shipped:'confirmed'}
const inputCls='border rounded-md px-2 py-1.5 text-sm bg-background w-full'
export function SampleOrdersClient({rows}:{rows:SampleOrder[]}){
  const router=useRouter(); const [pending,start]=useTransition(); const [msg,setMsg]=useState('')
  const [openId,setOpenId]=useState<string|null>(null); const [revisions,setRevisions]=useState<SampleRevision[]>([])
  const [editId,setEditId]=useState<string|null>(null); const [reason,setReason]=useState('')
  const [form,setForm]=useState<Record<string,string>>({}); const [fileOpts,setFileOpts]=useState<{id:string;label:string}[]>([])
  const act=(fn:()=>Promise<unknown>)=>start(async()=>{try{await fn();router.refresh()}catch(e){setMsg(e instanceof Error?e.message:'操作失败')}})
  const toggleChain=(r:SampleOrder)=>start(async()=>{
    if(openId===r.id){setOpenId(null);return}
    try{setRevisions(await listSampleRevisions(r.id));setOpenId(r.id)}catch(e){setMsg(e instanceof Error?e.message:'链条加载失败')}})
  const openEdit=(r:SampleOrder)=>start(async()=>{
    setEditId(editId===r.id?null:r.id); setReason('')
    setForm({quantity:String(r.quantity),fee:r.feeCents==null?'':String(r.feeCents/100),currency:r.currency,
      dueDate:r.dueDate??'',sampleType:r.sampleType,componentName:r.componentName??'',specText:r.specText??'',
      remark:r.remark??'',artworkFileId:r.artworkFileId??'',sampleFileId:r.sampleFileId??'',
      components:JSON.stringify(r.components,null,1)})
    setFileOpts(r.orderId?await listSampleFileOptions(r.orderId).catch(()=>[]):[])})
  const saveEdit=(r:SampleOrder)=>act(async()=>{
    let components:unknown; try{components=JSON.parse(form.components||'[]')}catch{throw new Error('配件规格 JSON 格式不正确')}
    if(!reason.trim()) throw new Error('请填写变更原因，链条需要记录')
    await updateSampleOrder(r.id,{quantity:Number(form.quantity),fee:form.fee===''?null:Number(form.fee),currency:form.currency,
      dueDate:form.dueDate||null,sampleType:form.sampleType,componentName:form.componentName||null,specText:form.specText||null,
      remark:form.remark||null,artworkFileId:form.artworkFileId||null,sampleFileId:form.sampleFileId||null,components,reason})
    setEditId(null); setMsg('已保存并记入变更链条')})
  if(!rows.length) return <p className="text-sm text-muted-foreground">暂无打样单。点右上「新建打样单」，或在订单详情里新建。</p>
  return <div className="space-y-3">{msg&&<p className="text-sm text-red-600">{msg}</p>}
    {rows.map(r=><div key={r.id} className="rounded-xl border p-4 space-y-3">
      <div className="flex flex-wrap gap-3 items-center justify-between">
      <div className="space-y-1">
        <div className="font-medium">{r.code} · {r.customerName} · {r.gameName}{r.componentName?` · ${r.componentName}`:''}
          <span className="text-xs text-muted-foreground"> · 第 {r.currentRevision} 版{r.confirmedRevision?` · 客户确认版第 ${r.confirmedRevision} 版`:''}</span></div>
        <div className="text-sm text-muted-foreground">
          {SAMPLE_TYPE_LABELS[r.sampleType as keyof typeof SAMPLE_TYPE_LABELS]??r.sampleType} · {r.quantity} 件
          {r.feeCents!=null?` · 费用 ${r.currency} ${(r.feeCents/100).toFixed(2)}`:''}
          {r.dueDate?` · 交期 ${r.dueDate}`:''} · 状态 {SAMPLE_STATUS_LABELS[r.status]}
          {r.orderCode?<> · 关联订单 <Link className="underline" href={`/orders/${r.orderId}`}>{r.orderCode}</Link></>:''}
          {r.artworkFileId?' · 已关联印刷稿件':''}{r.sampleFileId?' · 已关联打样稿件':''}
        </div>
        {r.specText&&<div className="text-sm">规格：{r.specText}</div>}
        {r.remark&&<div className="text-sm">{r.remark}</div>}
      </div>
      <div className="flex gap-2 flex-wrap">
        {NEXT[r.status]&&canTransitionSample(r.status,NEXT[r.status]!)&&
          <Button size="sm" disabled={pending} onClick={()=>act(()=>transitionSampleOrder(r.id,NEXT[r.status]!,reason||undefined))}>
            {r.status==='pending'?'开始打样':r.status==='sampling'?'标记已寄出':'客户确认'}</Button>}
        {r.status==='confirmed'&&<Button size="sm" variant="outline" disabled={pending}
          onClick={()=>act(()=>transitionSampleOrder(r.id,'sampling',reason||'客户要求修改，退回调整'))}>退回修改</Button>}
        {r.status!=='confirmed'&&r.status!=='void'&&
          <Button size="sm" variant="outline" disabled={pending} onClick={()=>openEdit(r)}>编辑数据</Button>}
        <Button size="sm" variant="outline" disabled={pending} onClick={()=>toggleChain(r)}>变更链条</Button>
        {r.status==='confirmed'&&!r.convertedOrderId&&
          <Button size="sm" variant="outline" disabled={pending} onClick={()=>act(async()=>{
            const res=await convertSampleToOrderDraft(r.id); if('orderId' in res) router.push(`/orders/${res.orderId}`)})}>
            转正式订单草稿</Button>}
        {r.convertedOrderId&&<Button size="sm" variant="outline" asChild><Link href={`/orders/${r.convertedOrderId}`}>查看正式订单</Link></Button>}
        {canTransitionSample(r.status,'void')&&r.status!=='confirmed'&&
          <Button size="sm" variant="ghost" disabled={pending} onClick={()=>act(()=>transitionSampleOrder(r.id,'void',reason||undefined))}>作废</Button>}
      </div></div>
      <input className={inputCls} placeholder="变更原因（状态变更/客户确认/退回修改时填写，记入链条）" value={editId===r.id||openId===r.id?reason:''}
        onChange={e=>setReason(e.target.value)} onFocus={()=>{if(editId!==r.id&&openId!==r.id)setReason('')}}/>
      {editId===r.id&&<div className="grid gap-2 md:grid-cols-3 border-t pt-3">
        <label className="text-xs">数量<input className={inputCls} type="number" value={form.quantity} onChange={e=>setForm({...form,quantity:e.target.value})}/></label>
        <label className="text-xs">费用<input className={inputCls} type="number" step="0.01" value={form.fee} onChange={e=>setForm({...form,fee:e.target.value})}/></label>
        <label className="text-xs">币种<input className={inputCls} value={form.currency} onChange={e=>setForm({...form,currency:e.target.value})}/></label>
        <label className="text-xs">交期<input className={inputCls} type="date" value={form.dueDate} onChange={e=>setForm({...form,dueDate:e.target.value})}/></label>
        <label className="text-xs">打样类型<select className={inputCls} value={form.sampleType} onChange={e=>setForm({...form,sampleType:e.target.value})}>
          {SAMPLE_TYPES.map(t=><option key={t} value={t}>{SAMPLE_TYPE_LABELS[t]}</option>)}</select></label>
        <label className="text-xs">配件<input className={inputCls} value={form.componentName} onChange={e=>setForm({...form,componentName:e.target.value})}/></label>
        <label className="text-xs md:col-span-3">规格说明（卡牌尺寸/盒子样式尺寸/印刷方式/材质表面）
          <textarea className={inputCls} rows={2} value={form.specText} onChange={e=>setForm({...form,specText:e.target.value})}/></label>
        <label className="text-xs md:col-span-3">配件规格 JSON（values 内含尺寸/样式/印刷/材质，逐项记入链条）
          <textarea className={inputCls+' font-mono'} rows={5} value={form.components} onChange={e=>setForm({...form,components:e.target.value})}/></label>
        <label className="text-xs">印刷稿件<select className={inputCls} value={form.artworkFileId} onChange={e=>setForm({...form,artworkFileId:e.target.value})}>
          <option value="">（无）</option>{fileOpts.map(o=><option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
        <label className="text-xs">打样稿件<select className={inputCls} value={form.sampleFileId} onChange={e=>setForm({...form,sampleFileId:e.target.value})}>
          <option value="">（无）</option>{fileOpts.map(o=><option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
        <label className="text-xs">备注<input className={inputCls} value={form.remark} onChange={e=>setForm({...form,remark:e.target.value})}/></label>
        <label className="text-xs md:col-span-3">变更原因（必填）<input className={inputCls} value={reason} onChange={e=>setReason(e.target.value)} placeholder="如：客户要求卡牌改 63×88"/></label>
        <div className="flex gap-2"><Button size="sm" disabled={pending} onClick={()=>saveEdit(r)}>保存并记入链条</Button>
          <Button size="sm" variant="ghost" onClick={()=>setEditId(null)}>取消</Button></div>
      </div>}
      {openId===r.id&&<div className="border-t pt-3 space-y-3">
        <div className="text-sm font-medium">变更链条：原始版 → 每次调整 → 客户确认版 → 转正式订单</div>
        {!revisions.length&&<p className="text-sm text-muted-foreground">暂无链条记录（迁移 0066 未部署时为空）。</p>}
        <ol className="relative border-l ml-2 space-y-4">
          {revisions.map(rev=><li key={rev.revisionNo} className="ml-4">
            <div className="text-sm font-medium">第 {rev.revisionNo} 版 · {SAMPLE_REVISION_KIND_LABELS[rev.kind]??rev.kind}
              {rev.revisionNo===1?'（原始版）':''}{r.confirmedRevision===rev.revisionNo?'（客户确认版，订单带入此版）':''}
              <span className="text-xs text-muted-foreground"> · {String(rev.createdAt).slice(0,16).replace('T',' ')}{rev.actorName?` · ${rev.actorName}`:''}</span></div>
            {rev.reason&&<div className="text-sm">原因：{rev.reason}</div>}
            {rev.changes.length>0&&<ul className="text-sm text-muted-foreground list-disc ml-5">
              {rev.changes.map((c,i)=><li key={i}>{c.label}：{formatSampleValue(c.before)} → {formatSampleValue(c.after)}</li>)}</ul>}
          </li>)}
        </ol>
      </div>}
    </div>)}
  </div>
}
