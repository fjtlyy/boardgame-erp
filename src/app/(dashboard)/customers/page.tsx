import { listCustomers } from '@/server/customers'

import { CustomersClient } from './CustomersClient'

export const dynamic = 'force-dynamic'

export default async function CustomersPage() {
  const customers = await listCustomers({ activeOnly: false })
  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-6 md:px-8 space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">客户管理</h1>
        <p className="text-sm text-muted-foreground">{customers.length} 条记录</p>
      </div>
      <CustomersClient customers={customers} />
    </main>
  )
}
