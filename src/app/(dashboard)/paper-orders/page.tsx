import Link from 'next/link'
import { Plus, Settings2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { getCurrentUser } from '@/server/auth'
import { listCustomers } from '@/server/customers'
import { countUnlinkedPaperOrders } from '@/server/paper-order-manual-link'
import { listPaperOrders } from '@/server/paper-orders'

import { PaperOrdersClient } from './PaperOrdersClient'

export const dynamic = 'force-dynamic'

export default async function PaperOrdersPage(props: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}) {
  const sp = (await props.searchParams) ?? {}
  const get = (k: string) =>
    Array.isArray(sp[k]) ? (sp[k] as string[])[0] : (sp[k] as string | undefined)

  const field = get('field') as 'code' | 'plate_name' | 'order_date' | undefined
  const q = get('q')
  const customerId = get('customerId')
  const status = get('status')
  const source = get('source')
  const unlinked = get('unlinked') === '1'
  const showAll = get('showAll') === '1'

  const user = await getCurrentUser()
  const isAdmin = user?.role === 'admin'
  const orders = await listPaperOrders({
    q: q || undefined,
    field: field && q ? field : undefined,
    customerId: customerId || undefined,
    status: status || undefined,
    source: source || undefined,
    unlinked: unlinked || undefined,
    showAll: showAll || undefined,
  })
  const customers = await listCustomers()
  const unlinkedCount = isAdmin ? await countUnlinkedPaperOrders() : 0

  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-6 md:px-8 space-y-6">
      <PageHeader />
      <PaperOrdersClient
        orders={orders}
        customers={customers}
        isAdmin={isAdmin}
        unlinkedCount={unlinkedCount}
        initialUnlinked={unlinked}
        initialQ={q}
        initialField={field}
        initialCustomerId={customerId}
        initialStatus={status}
        initialSource={source}
        initialShowAll={showAll}
      />
    </main>
  )
}

function PageHeader() {
  return (
    <div className="flex items-center justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">订纸工单</h1>
        <p className="text-sm text-muted-foreground">订单卡牌自动生成草稿（历史优先/成本候选），确认后下单；也可手工新建</p>
      </div>
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" asChild>
          <Link href="/paper-orders/rules">
            <Settings2 className="size-4" /> 版号规则
          </Link>
        </Button>
        <Button size="sm" asChild>
          <Link href="/paper-orders/new">
            <Plus className="size-4" /> 新建工单
          </Link>
        </Button>
      </div>
    </div>
  )
}
