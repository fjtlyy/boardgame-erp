import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { requireUser } from '@/server/auth'
import {
  EXPENSE_CATEGORIES,
  listIncomingInvoiceOptions,
  listIncomingInvoices,
  type IncomingInvoiceFilters,
} from '@/server/incoming-invoices'

import { IncomingInvoicesClient } from './IncomingInvoicesClient'

export const dynamic = 'force-dynamic'

const selectClass = 'h-9 rounded-md border border-input bg-background px-2 text-sm'

export default async function IncomingInvoicesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const user = await requireUser()
  const sp = await searchParams
  const one = (v: string | string[] | undefined) => (typeof v === 'string' && v ? v : undefined)

  const filters: IncomingInvoiceFilters = {
    month: one(sp.month),
    type: one(sp.type) === 'supplier' || one(sp.type) === 'expense'
      ? (one(sp.type) as 'supplier' | 'expense')
      : undefined,
    supplierId: one(sp.supplierId),
    category: one(sp.category),
    keyword: one(sp.keyword),
    includeDeleted: one(sp.deleted) === '1',
    status:
      one(sp.status) === 'pending' || one(sp.status) === 'confirmed'
        ? (one(sp.status) as 'pending' | 'confirmed')
        : undefined,
  }

  const [{ items, summary }, options] = await Promise.all([
    listIncomingInvoices(filters),
    listIncomingInvoiceOptions(),
  ])

  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-6 md:px-8 space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">进项发票台账</h1>
        <p className="text-sm text-muted-foreground">
          供应商发票与费用发票统一录入：上传电子发票 PDF 自动解析，核对后保存。
        </p>
      </div>

      <form method="get" className="flex flex-wrap items-end gap-3">
        <label className="text-sm">
          月份
          <Input type="month" name="month" defaultValue={filters.month ?? ''} />
        </label>
        <label className="text-sm">
          类型
          <select name="type" defaultValue={filters.type ?? ''} className={selectClass}>
            <option value="">全部</option>
            <option value="supplier">供应商发票</option>
            <option value="expense">费用发票</option>
          </select>
        </label>
        <label className="text-sm">
          状态
          <select name="status" defaultValue={filters.status ?? ''} className={selectClass}>
            <option value="">全部</option>
            <option value="pending">待确认</option>
            <option value="confirmed">已确认</option>
          </select>
        </label>
        <label className="text-sm">
          供应商
          <select name="supplierId" defaultValue={filters.supplierId ?? ''} className={selectClass}>
            <option value="">全部</option>
            {options.suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          费用类别
          <select name="category" defaultValue={filters.category ?? ''} className={selectClass}>
            <option value="">全部</option>
            {EXPENSE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          关键词（发票号码/销方）
          <Input name="keyword" defaultValue={filters.keyword ?? ''} />
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="deleted" value="1" defaultChecked={filters.includeDeleted} />
          只看已删除
        </label>
        <Button type="submit" variant="outline">
          筛选
        </Button>
      </form>

      <IncomingInvoicesClient
        items={items}
        summary={summary}
        options={options}
        isAdmin={user.role === 'admin'}
      />
    </main>
  )
}
