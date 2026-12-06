import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import { componentsBomToDraftProducts } from '@/lib/order-bom-ui'
import { listCustomers } from '@/server/customers'
import { getOrder } from '@/server/orders'

import { EditOrderForm } from './EditOrderForm'

export const dynamic = 'force-dynamic'

export default async function EditOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const [order, customers] = await Promise.all([getOrder(id), listCustomers()])
  if (!order) notFound()
  if (order.status !== 'draft') {
    redirect(`/orders/${id}`)
  }

  const initialProducts = componentsBomToDraftProducts(order.components.items)

  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-6 md:px-8 space-y-6">
      <header>
        <p className="text-xs text-muted-foreground mb-1">
          <Link href="/orders" className="hover:text-foreground hover:underline">
            订单
          </Link>
          <span className="mx-1.5 text-border">/</span>
          <Link href={`/orders/${id}`} className="hover:text-foreground hover:underline font-mono">
            {order.code}
          </Link>
          <span className="mx-1.5 text-border">/</span>
          <span>编辑</span>
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">编辑草稿订单</h1>
        <p className="text-sm text-muted-foreground mt-1">
          若已存在拆单分配，保存时新 BOM 必须仍满足各子合同上的分配量。
        </p>
      </header>
      <EditOrderForm
        orderId={order.id}
        customers={customers}
        initialCustomerId={order.customerId}
        initialTitle={order.title}
        initialPoNumber={order.poNumber}
        initialCurrency={order.currency}
        initialTotalAmount={order.totalAmount}
        initialExpectedShipDate={order.expectedShipDate}
        initialNotes={order.notes}
        initialProducts={initialProducts}
      />
    </main>
  )
}
