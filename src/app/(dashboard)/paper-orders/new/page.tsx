import { listCustomers } from '@/server/customers'
import { listPaperTypes } from '@/server/paper-orders'

import { NewPaperOrderForm } from './NewPaperOrderForm'

export const dynamic = 'force-dynamic'

export default async function NewPaperOrderPage() {
  const [customers, paperTypes] = await Promise.all([listCustomers(), listPaperTypes()])
  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-6 md:px-8 space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">新建订纸工单</h1>
        <p className="text-sm text-muted-foreground">编号将按 YYYYMMDD-N 自动生成</p>
      </header>
      <NewPaperOrderForm customers={customers} paperTypes={paperTypes} />
    </main>
  )
}
