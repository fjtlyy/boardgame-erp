import { Button } from '@/components/ui/button'
import { loadStatement } from '@/server/ar-ap'
import { getAdminUser } from '@/server/auth'

export const dynamic = 'force-dynamic'

const money = (cents: number) => (cents / 100).toFixed(2)

/** 对账单打印页（仅管理员）：期初/期间发生/期末 + 差异待处理。 */
export default async function StatementPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const admin = await getAdminUser()
  if (!admin) {
    return (
      <main className="mx-auto w-full max-w-3xl px-4 py-10">
        <h1 className="text-2xl font-semibold">对账单</h1>
        <p className="mt-3 text-sm text-muted-foreground">资金数据仅管理员可见。</p>
      </main>
    )
  }
  const sp = await searchParams
  const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : '')
  const [partyTypeRaw, partyId] = one(sp.party).split(':')
  const partyType = partyTypeRaw === 'supplier' ? 'supplier' : 'customer'
  const currency = (one(sp.currency) || 'USD').toUpperCase()
  const from = one(sp.from)
  const to = one(sp.to)
  if (!partyId || !from || !to) {
    return (
      <main className="mx-auto w-full max-w-3xl px-4 py-10">
        <p className="text-sm">参数不完整，请从应收应付页生成对账单。</p>
      </main>
    )
  }
  const st = await loadStatement({ partyType, partyId, currency, from, to })
  const dirLabel = st.direction === 'receivable' ? '应收' : '应付'
  const exportQs = new URLSearchParams({
    partyType, partyId, currency, from, to,
  }).toString()

  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-6 space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3 print:hidden">
        <h1 className="text-2xl font-semibold">{dirLabel}对账单</h1>
        <div className="flex gap-2">
          <a href={`/api/finance/statement-export?${exportQs}`}>
            <Button variant="outline" size="sm">导出 Excel</Button>
          </a>
        </div>
      </div>
      <p className="text-sm text-muted-foreground print:hidden">
        打印：浏览器菜单打印或另存 PDF。
      </p>
      <section className="rounded-lg border bg-card p-6 space-y-4">
        <header className="space-y-1">
          <h2 className="text-xl font-semibold">
            {st.partyName} {dirLabel}对账单
          </h2>
          <p className="text-sm text-muted-foreground">
            币种 {st.currency} · 期间 {st.from} 至 {st.to} ·
            {st.direction === 'receivable'
              ? '单据口径：订单总金额全额（订单创建日）'
              : '单据口径：子合同金额优先，无子合同时进项发票兜底'}
          </p>
        </header>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              <th className="py-1 pr-3">日期</th><th className="pr-3">类型</th>
              <th className="pr-3">单据/收付款</th><th className="pr-3 text-right">发生额</th>
              <th className="text-right">累计余额</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b font-medium">
              <td className="py-2 pr-3">{st.from}</td><td className="pr-3">期初</td>
              <td className="pr-3">期初余额</td><td className="pr-3 text-right">—</td>
              <td className="text-right">{money(st.openingCents)}</td>
            </tr>
            {st.lines.map((l, i) => (
              <tr key={i} className="border-b align-top">
                <td className="py-2 pr-3">{l.date}</td>
                <td className="pr-3">
                  {l.kind === 'document' ? '单据' : st.direction === 'receivable' ? '收款' : '付款'}
                </td>
                <td className="pr-3">
                  {l.label}
                  {l.note ? <div className="text-xs text-muted-foreground">{l.note}</div> : null}
                </td>
                <td className="pr-3 text-right">{money(l.amountCents)}</td>
                <td className="text-right">{money(l.runningBalanceCents)}</td>
              </tr>
            ))}
            <tr className="border-b">
              <td className="py-2 pr-3" colSpan={3}>期间单据合计</td>
              <td className="pr-3 text-right">{money(st.documentTotalCents)}</td><td />
            </tr>
            <tr className="border-b">
              <td className="py-2 pr-3" colSpan={3}>
                期间{st.direction === 'receivable' ? '收款' : '付款'}合计
              </td>
              <td className="pr-3 text-right">-{money(st.paymentTotalCents)}</td><td />
            </tr>
            <tr className="font-semibold">
              <td className="py-2 pr-3" colSpan={3}>期末余额</td>
              <td className="pr-3 text-right">—</td>
              <td className="text-right">{money(st.closingCents)}</td>
            </tr>
          </tbody>
        </table>
        {st.differences.length > 0 && (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm space-y-1">
            <p className="font-medium">差异待处理</p>
            {st.differences.map((d) => (
              <p key={d}>{d}</p>
            ))}
          </div>
        )}
      </section>
    </main>
  )
}
