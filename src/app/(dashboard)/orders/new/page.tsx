import { listCustomers } from '@/server/customers'

import { NewOrderForm } from './NewOrderForm'

export const dynamic = 'force-dynamic'

export default async function NewOrderPage() {
  const customers = await listCustomers()
  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-6 md:px-8 space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">新建订单</h1>
        <p className="text-sm text-muted-foreground">填写客户信息与 BOM 配件清单。配件字段由 accessoryConfig 驱动。</p>
      </header>
      <NewOrderForm customers={customers} />
    </main>
  )
}
