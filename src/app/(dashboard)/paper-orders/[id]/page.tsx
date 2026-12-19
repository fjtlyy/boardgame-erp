import { notFound } from 'next/navigation'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { getCurrentUser } from '@/server/auth'
import { listCustomers } from '@/server/customers'
import { getPaperOrder, listPaperTypes } from '@/server/paper-orders'

import { PaperOrderEditClient } from './PaperOrderEditClient'
import { PaperOrderActionsPanel } from './PaperOrderActionsPanel'

export const dynamic = 'force-dynamic'

export default async function PaperOrderDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const user = await getCurrentUser()
  const [order, customers, paperTypes] = await Promise.all([
    getPaperOrder(id),
    listCustomers(),
    listPaperTypes(),
  ])
  if (!order) notFound()

  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-6 md:px-8 space-y-6">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="sm" asChild>
          <Link href="/paper-orders">
            <ArrowLeft className="size-4" /> 返回列表
          </Link>
        </Button>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">订纸工单 {order.code}</h1>
          <p className="text-sm text-muted-foreground">
            {order.customerName ?? '未关联客户'}
            {order.orderDate ? ` · 制单 ${order.orderDate}` : ''}
          </p>
        </div>
      </div>
      <PaperOrderActionsPanel order={order} isAdmin={user?.role === 'admin'} />
      <PaperOrderEditClient order={order} customers={customers} paperTypes={paperTypes} />
    </main>
  )
}
