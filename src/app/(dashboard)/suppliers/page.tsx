import { listSuppliers } from '@/server/suppliers'

import { SuppliersClient } from './SuppliersClient'

export const dynamic = 'force-dynamic'

export default async function SuppliersPage() {
  const suppliers = await listSuppliers({ activeOnly: false })
  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-6 md:px-8 space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">供应商管理</h1>
        <p className="text-sm text-muted-foreground">{suppliers.length} 条记录</p>
      </div>
      <SuppliersClient suppliers={suppliers} />
    </main>
  )
}
