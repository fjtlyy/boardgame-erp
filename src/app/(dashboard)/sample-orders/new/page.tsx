'use client'
import { useRouter, useSearchParams } from 'next/navigation'
import { Suspense, useState, useTransition } from 'react'
import { Button } from '@/components/ui/button'
import { SAMPLE_TYPES, SAMPLE_TYPE_LABELS } from '@/lib/sample-order'
import { createSampleOrder } from '@/server/sample-orders'

function Form(){
  const router=useRouter(); const sp=useSearchParams(); const [pending,start]=useTransition(); const [err,setErr]=useState('')
  const [f,setF]=useState({
    customerName:sp.get('customerName')??'', gameName:sp.get('gameName')??'', componentName:sp.get('componentName')??'',
    orderId:sp.get('orderId')??'', quantity:sp.get('quantity')??'1', sampleType:'physical',
    fee:'', currency:'USD', dueDate:'', remark:sp.get('remark')??'', specText:sp.get('specText')??'',
    artworkFileId:sp.get('artworkFileId')??'', sampleFileId:sp.get('sampleFileId')??'',
  })
  const set=(k:string,v:string)=>setF(s=>({...s,[k]:v}))
  const input="border rounded-md px-3 py-2 text-sm bg-background w-full"
  const field=(label:string,node:React.ReactNode)=><label className="space-y-1 text-sm"><span>{label}</span>{node}</label>
  return <main className="mx-auto w-full max-w-3xl px-4 py-6 space-y-6">
    <div><h1 className="text-2xl font-semibold">新建打样单</h1>
    <p className="text-sm text-muted-foreground">核对清单后点确认创建；关联订单时印刷稿件/打样稿件在订单文稿区上传后回填文件编号。</p></div>
    {err&&<p className="text-sm text-red-600">{err}</p>}
    <div className="grid md:grid-cols-2 gap-4">
      {field('客户名称 *',<input className={input} value={f.customerName} onChange={e=>set('customerName',e.target.value)}/>)}
      {field('游戏名称 *',<input className={input} value={f.gameName} onChange={e=>set('gameName',e.target.value)}/>)}
      {field('配件名称',<input className={input} value={f.componentName} onChange={e=>set('componentName',e.target.value)} placeholder="盒子/卡牌/说明书"/>)}
      {field('打样数量 *',<input className={input} type="number" min="1" value={f.quantity} onChange={e=>set('quantity',e.target.value)}/>)}
      {field('打样类型',<select className={input} value={f.sampleType} onChange={e=>set('sampleType',e.target.value)}>
        {SAMPLE_TYPES.map(t=><option key={t} value={t}>{SAMPLE_TYPE_LABELS[t]}</option>)}</select>)}
      {field('交期',<input className={input} type="date" value={f.dueDate} onChange={e=>set('dueDate',e.target.value)}/>)}
      {field('打样费用',<input className={input} type="number" min="0" step="0.01" value={f.fee} onChange={e=>set('fee',e.target.value)}/>)}
      {field('币种',<input className={input} maxLength={3} value={f.currency} onChange={e=>set('currency',e.target.value.toUpperCase())}/>)}
    </div>
    {field('游戏规格/配件规格（确认后作为产品历史带入新订单）',<textarea className={input} rows={3} value={f.specText} onChange={e=>set('specText',e.target.value)} placeholder="盒子/卡牌/说明书尺寸、张数、工艺"/>)}
    {field('备注',<textarea className={input} rows={3} value={f.remark} onChange={e=>set('remark',e.target.value)}/>)}
    <div className="flex gap-2">
      <Button disabled={pending} onClick={()=>start(async()=>{try{
        await createSampleOrder({...f,quantity:Number(f.quantity),fee:f.fee?Number(f.fee):null,
          orderId:f.orderId||null,componentName:f.componentName||null,dueDate:f.dueDate||null,
          artworkFileId:f.artworkFileId||null,sampleFileId:f.sampleFileId||null,remark:f.remark||null,specText:f.specText||null})
        router.push('/sample-orders')
      }catch(e){setErr(e instanceof Error?e.message:'创建失败')}})}>确认创建打样单</Button>
      <Button variant="outline" onClick={()=>router.back()}>取消</Button>
    </div>
  </main>
}
export default function Page(){return <Suspense><Form/></Suspense>}
