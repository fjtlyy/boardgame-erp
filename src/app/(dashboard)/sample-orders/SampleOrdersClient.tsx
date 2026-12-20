'use client'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import { Button } from '@/components/ui/button'
import { SAMPLE_STATUS_LABELS, SAMPLE_TYPE_LABELS, canTransitionSample, type SampleStatus } from '@/lib/sample-order'
import { transitionSampleOrder, convertSampleToOrderDraft, type SampleOrder } from '@/server/sample-orders'

const NEXT: Partial<Record<SampleStatus,SampleStatus>> = {pending:'sampling',sampling:'shipped',shipped:'confirmed'}
export function SampleOrdersClient({rows}:{rows:SampleOrder[]}){
  const router=useRouter(); const [pending,start]=useTransition(); const [msg,setMsg]=useState('')
  const act=(fn:()=>Promise<unknown>)=>start(async()=>{try{await fn();router.refresh()}catch(e){setMsg(e instanceof Error?e.message:'操作失败')}})
  if(!rows.length) return <p className="text-sm text-muted-foreground">暂无打样单。点右上「新建打样单」，或在订单详情里新建。</p>
  return <div className="space-y-3">{msg&&<p className="text-sm text-red-600">{msg}</p>}
    {rows.map(r=><div key={r.id} className="rounded-xl border p-4 flex flex-wrap gap-3 items-center justify-between">
      <div className="space-y-1">
        <div className="font-medium">{r.code} · {r.customerName} · {r.gameName}{r.componentName?` · ${r.componentName}`:''}</div>
        <div className="text-sm text-muted-foreground">
          {SAMPLE_TYPE_LABELS[r.sampleType as keyof typeof SAMPLE_TYPE_LABELS]??r.sampleType} · {r.quantity} 件
          {r.feeCents!=null?` · 费用 ${r.currency} ${(r.feeCents/100).toFixed(2)}`:''}
          {r.dueDate?` · 交期 ${r.dueDate}`:''} · 状态 {SAMPLE_STATUS_LABELS[r.status]}
          {r.orderCode?<> · 关联订单 <Link className="underline" href={`/orders/${r.orderId}`}>{r.orderCode}</Link></>:''}
          {r.artworkFileId?' · 已关联印刷稿件':''}{r.sampleFileId?' · 已关联打样稿件':''}
        </div>
        {r.remark&&<div className="text-sm">{r.remark}</div>}
      </div>
      <div className="flex gap-2 flex-wrap">
        {NEXT[r.status]&&canTransitionSample(r.status,NEXT[r.status]!)&&
          <Button size="sm" disabled={pending} onClick={()=>act(()=>transitionSampleOrder(r.id,NEXT[r.status]!))}>
            {r.status==='pending'?'开始打样':r.status==='sampling'?'标记已寄出':'客户确认'}</Button>}
        {r.status==='confirmed'&&!r.convertedOrderId&&
          <Button size="sm" variant="outline" disabled={pending} onClick={()=>act(async()=>{
            const res=await convertSampleToOrderDraft(r.id); if('orderId' in res) router.push(`/orders/${res.orderId}`)})}>
            转正式订单草稿</Button>}
        {r.convertedOrderId&&<Button size="sm" variant="outline" asChild><Link href={`/orders/${r.convertedOrderId}`}>查看正式订单</Link></Button>}
        {canTransitionSample(r.status,'void')&&
          <Button size="sm" variant="ghost" disabled={pending} onClick={()=>act(()=>transitionSampleOrder(r.id,'void'))}>作废</Button>}
      </div>
    </div>)}
  </div>
}
