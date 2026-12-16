import Link from 'next/link'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { AGING_LABELS, type OpenItem, type PartySummary } from '@/lib/ar-ap'
import { loadArAp, type ReceivableBasis } from '@/server/ar-ap'
import { getAdminUser } from '@/server/auth'

import { FinanceClient } from './FinanceClient'

export const dynamic = 'force-dynamic'

const selectClass = 'h-9 rounded-md border border-input bg-background px-2 text-sm'
const money = (cents: number) => (cents / 100).toFixed(2)

/**
 * 应收应付对账（仅管理员）：应收/应付视图与账龄、收付款录入核销、
 * 发票对账差异、对账单入口。普通员工只看到无权限提示，不泄露金额。
 */
export default async function FinancePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const admin = await getAdminUser()
  if (!admin) {
    return (
      <main className="mx-auto w-full max-w-3xl px-4 py-10">
        <h1 className="text-2xl font-semibold">应收应付</h1>
        <p className="mt-3 text-sm text-muted-foreground">
          资金数据仅管理员可见。如需查看请联系管理员。
        </p>
      </main>
    )
  }

  const sp = await searchParams
  const basis: ReceivableBasis = sp.basis === 'customs' ? 'customs' : 'order'
  const data = await loadArAp(basis)
  const year = data.today.slice(0, 4)

  const summaryTable = (title: string, rows: PartySummary[]) => (
    <div className="rounded-lg border bg-card p-4">
      <h3 className="font-semibold">{title}</h3>
      <div className="overflow-x-auto">
        <table className="mt-2 w-full text-sm">
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              <th className="py-1 pr-2">往来单位</th><th className="pr-2">币种</th>
              <th className="pr-2">总金额</th><th className="pr-2">已核销</th>
              <th className="pr-2">未结余额</th><th className="pr-2">逾期</th>
              <th>账龄（未结）</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={`${s.partyId}|${s.currency}`} className="border-b align-top">
                <td className="py-1 pr-2">{s.partyName}<span className="text-xs text-muted-foreground">（{s.openCount}/{s.itemCount} 单未结）</span></td>
                <td className="pr-2">{s.currency}</td>
                <td className="pr-2">{money(s.totalCents)}</td>
                <td className="pr-2">{money(s.allocatedCents)}</td>
                <td className="pr-2 font-medium">{money(s.balanceCents)}</td>
                <td className={`pr-2 ${s.overdueCents > 0 ? 'font-medium text-red-600' : ''}`}>
                  {money(s.overdueCents)}
                </td>
                <td className="text-xs">
                  {(Object.keys(AGING_LABELS) as Array<keyof typeof AGING_LABELS>)
                    .filter((b) => s.aging[b] > 0)
                    .map((b) => `${AGING_LABELS[b]} ${money(s.aging[b])}`)
                    .join('；') || '—'}
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={7} className="py-3 text-muted-foreground">暂无数据</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )

  const itemTable = (title: string, items: OpenItem[], partyLabel: string) => (
    <section className="space-y-2">
      <h2 className="text-lg font-semibold">{title}</h2>
      <div className="overflow-x-auto rounded-lg border bg-card">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              <th className="px-3 py-2">单据</th><th className="pr-3">{partyLabel}</th>
              <th className="pr-3">金额</th><th className="pr-3">已核销</th>
              <th className="pr-3">未结余额</th><th className="pr-3">到期日/账龄</th>
              <th>口径/警告</th>
            </tr>
          </thead>
          <tbody>
            {items.map((it) => {
              const overdue = it.balanceCents > 0 && it.overdueDays !== null && it.overdueDays > 0
              return (
                <tr key={`${it.kind}:${it.id}`} className={`border-b align-top ${overdue ? 'bg-red-50 text-red-700' : ''}`}>
                  <td className="px-3 py-2">
                    {it.kind === 'order' ? (
                      <Link href={`/orders/${it.id}`} className="underline">{it.code}</Link>
                    ) : (
                      it.code
                    )}
                    <div className="text-xs text-muted-foreground">{it.title} · {it.status}</div>
                    <details className="mt-1">
                      <summary className="cursor-pointer text-xs">核销明细</summary>
                      <ul className="mt-1 space-y-1 text-xs">
                        {data.payments
                          .filter((p) => !p.deletedAt)
                          .flatMap((p) =>
                            p.allocations
                              .filter((a) => a.targetKind === it.kind && a.targetId === it.id)
                              .map((a, i) => (
                                <li key={`${p.id}-${i}`}>
                                  {p.paidOn} {p.direction === 'in' ? '收款' : '付款'} {p.method}
                                  {p.referenceNo ? ` ${p.referenceNo}` : ''}：核销 {it.currency} {money(a.amountCents)}
                                </li>
                              )),
                          )}
                        {it.allocatedCents === 0 && <li>暂无核销</li>}
                      </ul>
                    </details>
                  </td>
                  <td className="pr-3">{it.partyName}</td>
                  <td className="pr-3">{it.currency} {money(it.totalCents)}</td>
                  <td className="pr-3">{money(it.allocatedCents)}</td>
                  <td className="pr-3 font-medium">{money(it.balanceCents)}</td>
                  <td className="pr-3">
                    {it.dueDate ?? '未知'}
                    <div className="text-xs">
                      {AGING_LABELS[it.bucket]}
                      {it.overdueDays !== null && it.balanceCents > 0
                        ? it.overdueDays > 0
                          ? `（逾期 ${it.overdueDays} 天）`
                          : `（${-it.overdueDays} 天后到期）`
                        : ''}
                    </div>
                  </td>
                  <td className="text-xs">
                    {it.basis}
                    {it.warnings.map((w) => (
                      <div key={w} className="text-amber-600">{w}</div>
                    ))}
                  </td>
                </tr>
              )
            })}
            {items.length === 0 && (
              <tr><td colSpan={7} className="px-3 py-4 text-muted-foreground">暂无数据</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  )

  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-6 md:px-8 space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">应收应付对账</h1>
        <p className="text-sm text-muted-foreground">
          仅管理员可见。应收默认按订单总金额全额口径（非取消、非草稿），可切换为出口单证已出金额；
          应付按子合同金额优先，无子合同时进项发票兜底，发票只作对账参考不重复计。
          已收/已付为核销到单据的金额；到期日 = 预计出货日/子合同交付日 + 账期（默认 30 天）。
          多币种分币种汇总，收付款按录入汇率快照折人民币。
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Link href="/finance?basis=order">
            <Button variant={basis === 'order' ? 'default' : 'outline'} size="sm">
              应收：订单全额口径
            </Button>
          </Link>
          <Link href="/finance?basis=customs">
            <Button variant={basis === 'customs' ? 'default' : 'outline'} size="sm">
              应收：单证已出金额口径
            </Button>
          </Link>
          <a href={`/api/finance/export?basis=${basis}`}>
            <Button variant="outline" size="sm">导出 Excel</Button>
          </a>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {summaryTable('应收汇总（按客户+币种）', data.receivableSummary)}
        {summaryTable('应付汇总（按供应商+币种）', data.payableSummary)}
      </div>

      {data.supplierInvoiceRefs.some((r) => r.warnings.length > 0) && (
        <section className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 space-y-1">
          <h2 className="font-semibold">供应商发票对账差异（参考，不改变应付余额）</h2>
          {data.supplierInvoiceRefs
            .filter((r) => r.warnings.length > 0)
            .map((r) => (
              <p key={r.supplierId} className="text-sm">
                {r.supplierName}：发票价税合计 ¥{money(r.invoicedCents)}；
                {r.warnings.join('；')}
              </p>
            ))}
        </section>
      )}

      <FinanceClient data={data} />

      {itemTable(
        `应收明细（${basis === 'customs' ? '单证已出金额口径' : '订单全额口径'}）`,
        data.receivableItems,
        '客户',
      )}
      {itemTable('应付明细（子合同口径优先）', data.payableItems, '供应商')}

      <section className="rounded-lg border bg-card p-4 space-y-3">
        <h2 className="text-lg font-semibold">生成对账单</h2>
        <form method="get" action="/finance/statement" className="flex flex-wrap items-end gap-3">
          <label className="text-sm">
            往来单位
            <select name="party" className={selectClass} required defaultValue="">
              <option value="" disabled>请选择</option>
              {data.customers.map((c) => (
                <option key={c.id} value={`customer:${c.id}`}>客户 {c.name}</option>
              ))}
              {data.suppliers.map((s) => (
                <option key={s.id} value={`supplier:${s.id}`}>供应商 {s.name}</option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            币种
            <Input name="currency" defaultValue="USD" maxLength={3} className="w-20 uppercase" />
          </label>
          <label className="text-sm">
            从
            <Input type="date" name="from" defaultValue={`${year}-01-01`} required />
          </label>
          <label className="text-sm">
            到
            <Input type="date" name="to" defaultValue={data.today} required />
          </label>
          <Button type="submit" variant="outline">查看对账单（可打印）</Button>
        </form>
        <p className="text-sm text-muted-foreground">
          对账单按单币种生成：期初 + 期间单据 − 期间收付款 = 期末；未核销收付款、超收/超付、
          发票差异列为差异待处理。
        </p>
      </section>
    </main>
  )
}
