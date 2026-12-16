import { FirstUseGuide } from '@/components/first-use-guide'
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

      <FirstUseGuide
        title="第一次使用：进项发票怎么录入"
        intro="这里是供应商发票与费用发票的台账。发票不是手工逐行敲的：上传电子发票 PDF 后系统自动解析预填，你核对无误再保存，保存后才进入下方台账。"
        steps={[
          '点下方“去上传发票 PDF”，选择一张或多张电子发票 PDF（可多选）。',
          '系统自动解析发票号码、销方、金额与税额并预填；逐项核对，必要时改类型/类别/关联订单。',
          '销方能匹配到供应商的，按供应商发票入账并可关联订单；匹配不到的默认费用发票、保存为“待确认”，需管理员在台账里确认。',
          '保存需管理员权限；同一发票号码重复上传会被拒绝（防重复）。台账上方的筛选只用于查已保存的发票，第一次录入不用先筛选。',
        ]}
        emptyReason={
          items.length === 0
            ? '当前台账为空：还没有保存过发票，或上方筛选条件没有匹配结果。先上传一张电子发票 PDF 并保存，这里就会出现记录；若刚保存却看不到，请清空筛选再看。'
            : undefined
        }
        actions={[
          { href: '#upload-invoice', label: '去上传发票 PDF', primary: true },
          { href: '#invoice-ledger', label: '看发票台账' },
        ]}
        defaultOpen={items.length === 0}
      />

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
