import Link from 'next/link'
import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SAMPLE_STATUSES, SAMPLE_STATUS_LABELS } from '@/lib/sample-order'
import { listSampleOrders } from '@/server/sample-orders'
import { SampleOrdersClient } from './SampleOrdersClient'
export const dynamic='force-dynamic'
export default async function SampleOrdersPage({searchParams}:{searchParams?:Promise<Record<string,string|string[]|undefined>>}){
  const sp=(await searchParams)??{}
  const get=(k:string)=>Array.isArray(sp[k])?(sp[k] as string[])[0]:(sp[k] as string|undefined)
  const status=get('status'); const q=get('q')
  const rows=await listSampleOrders({status:status||undefined,q:q||undefined})
  return <main className="mx-auto w-full max-w-7xl px-4 py-6 md:px-8 space-y-6">
    <div className="flex items-center justify-between gap-4">
      <div><h1 className="text-2xl font-semibold tracking-tight">打样单</h1>
      <p className="text-sm text-muted-foreground">待打样 → 打样中 → 已寄出 → 客户确认，确认后可转正式订单草稿</p></div>
      <Button size="sm" asChild><Link href="/sample-orders/new"><Plus className="size-4"/>新建打样单</Link></Button>
    </div>
    <form className="flex flex-wrap gap-2" method="get">
      <input name="q" defaultValue={q} placeholder="搜索编号/客户/游戏" className="border rounded-md px-3 py-2 text-sm bg-background"/>
      <select name="status" defaultValue={status??''} className="border rounded-md px-3 py-2 text-sm bg-background">
        <option value="">全部状态</option>
        {SAMPLE_STATUSES.map(s=><option key={s} value={s}>{SAMPLE_STATUS_LABELS[s]}</option>)}
      </select>
      <Button size="sm" variant="outline" type="submit">筛选</Button>
    </form>
    <SampleOrdersClient rows={rows}/>
  </main>
}
