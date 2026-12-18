import Link from 'next/link'

import { FirstUseGuide } from '@/components/first-use-guide'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { aggregateProfit } from '@/lib/quote-profit'
import { getAdminUser } from '@/server/auth'
import { listCustomers } from '@/server/customers'
import { ensureTodayExchangeRatesSynced } from '@/server/exchange-rate-sync'
import {
  listExchangeRates,
  listOrderProfits,
  listQuotes,
  type ProfitFilters,
} from '@/server/quote-profit'

import { ManualCostForm, QuoteToolClient } from './QuoteToolClient'

export const dynamic = 'force-dynamic'

const selectClass = 'h-9 rounded-md border border-input bg-background px-2 text-sm'
const money = (cents: number | null | undefined) =>
  cents === null || cents === undefined ? '—' : (cents / 100).toFixed(2)
const pct = (v: number | null) => (v === null ? '—' : `${(v * 100).toFixed(1)}%`)

/**
 * 报价成本与利润测算（仅管理员）：报价测算工具、订单利润视图、利润报表。
 * 普通员工访问只看到无权限提示，不泄露任何金额数据。
 */
export default async function QuotesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const admin = await getAdminUser()
  if (!admin) {
    return (
      <main className="mx-auto w-full max-w-3xl px-4 py-10">
        <h1 className="text-2xl font-semibold">报价与利润</h1>
        <p className="mt-3 text-sm text-muted-foreground">
          成本与利润数据仅管理员可见。如需查看请联系管理员。
        </p>
      </main>
    )
  }

  const sp = await searchParams
  const one = (v: string | string[] | undefined) => (typeof v === 'string' && v ? v : undefined)
  const filters: ProfitFilters = {
    month: one(sp.month),
    customerId: one(sp.customerId),
    keyword: one(sp.keyword),
  }
  await ensureTodayExchangeRatesSynced()
  const [rows, customers, rates, quotes] = await Promise.all([
    listOrderProfits(filters),
    listCustomers({ activeOnly: true }),
    listExchangeRates(),
    listQuotes(),
  ])
  const exportQs = new URLSearchParams(
    Object.entries(filters).filter(([, v]) => v) as Array<[string, string]>,
  ).toString()

  const aggTable = (title: string, groupBy: 'month' | 'customer' | 'game') => (
    <div className="rounded-lg border bg-card p-4">
      <h3 className="font-semibold">{title}</h3>
      <table className="mt-2 w-full text-sm">
        <thead>
          <tr className="border-b text-left text-muted-foreground">
            <th className="py-1 pr-2">分组</th><th className="pr-2">订单</th>
            <th className="pr-2">收入(¥)</th><th className="pr-2">成本(¥)</th>
            <th className="pr-2">毛利(¥)</th><th>毛利率</th>
          </tr>
        </thead>
        <tbody>
          {aggregateProfit(rows, groupBy).length === 0 && (
            <tr><td colSpan={6} className="py-2 text-muted-foreground">暂无可汇总的订单：先有订单（及成本数据）后这里才有汇总；也可检查下方筛选是否过窄。</td></tr>
          )}
          {aggregateProfit(rows, groupBy).map((a) => (
            <tr key={a.key} className={`border-b ${a.grossMargin !== null && a.grossMargin < 0.1 ? 'text-red-600' : ''}`}>
              <td className="py-1 pr-2">{a.key}{a.incompleteCount > 0 ? `（${a.incompleteCount} 单未录全）` : ''}</td>
              <td className="pr-2">{a.orderCount}</td>
              <td className="pr-2">{money(a.revenueCnyCents)}</td>
              <td className="pr-2">{money(a.costCnyCents)}</td>
              <td className="pr-2">{money(a.grossProfitCnyCents)}</td>
              <td>{pct(a.grossMargin)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )

  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-6 md:px-8 space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">报价成本与利润测算</h1>
        <p className="text-sm text-muted-foreground">
          仅管理员可见。成本口径：生产成本取子合同金额（有关联供应商发票时发票仅参考不重复计，
          无子合同时取发票价税合计），运费保费取出口单证，费用发票与手动成本照单计入；
          多币种按维护汇率折算人民币，缺汇率时分币种列示不强行合并。
          订纸工单无金额，不计入成本。
        </p>
      </div>

      <FirstUseGuide
        title="第一次使用：报价与利润先做什么"
        intro="本页三块：①报价测算（按历史同类订单成本或手动成本、目标毛利率反推建议报价）；②汇率维护（外币折人民币）；③订单利润与报表（已有订单的收入−成本）。三块数据来源不同，空着通常是前置数据还没准备好，不是功能没做。"
        steps={[
          '先维护汇率：到“汇率维护”点击“一键同步中行汇率”（默认每天自动同步中国银行现汇买入价），或手动录入覆盖。没汇率时外币利润只能分币种列示、无法合并成人民币毛利。',
          '做报价：到“报价测算”填游戏名、套数、目标毛利率后点“测算”；没有历史同类订单时，填“手动单位成本”再测算。测算后可保存为报价记录。',
          '看利润：下方“订单利润与报表”来自已有订单及其成本（子合同/供应商发票/出口单证运费保费/费用与手动成本）。订单没有成本数据时毛利不完整，页面会标注“成本未录全”。',
        ]}
        emptyReason={
          rates.length === 0
            ? '当前还没有维护任何汇率：请先在下方“汇率维护”保存 USD 汇率，否则外币报价与利润折算会缺人民币口径。'
            : rows.length === 0 && quotes.length === 0
              ? '当前没有订单利润行、也没有报价记录：订单利润需要先有订单（及子合同等成本数据）；报价记录需要先完成一次测算并保存。'
              : undefined
        }
        actions={[
          { href: '#exchange-rates', label: '先维护汇率', primary: rates.length === 0 },
          { href: '#quote-estimate', label: '去报价测算', primary: rates.length > 0 },
          { href: '#order-profits', label: '看订单利润' },
        ]}
        defaultOpen={rates.length === 0 || (rows.length === 0 && quotes.length === 0)}
      />

      <QuoteToolClient
        customers={customers.map((c) => ({ id: c.id, name: c.name }))}
        rates={rates}
        quotes={quotes}
      />

      <section id="order-profits" className="scroll-mt-24 space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 className="text-lg font-semibold">订单利润与报表</h2>
          <a href={`/api/quotes/export${exportQs ? `?${exportQs}` : ''}`}>
            <Button variant="outline">导出 Excel</Button>
          </a>
        </div>
        <form method="get" className="flex flex-wrap items-end gap-3">
          <label className="text-sm">
            月份
            <Input type="month" name="month" defaultValue={filters.month ?? ''} />
          </label>
          <label className="text-sm">
            客户
            <select name="customerId" className={selectClass} defaultValue={filters.customerId ?? ''}>
              <option value="">全部客户</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            关键词
            <Input name="keyword" defaultValue={filters.keyword ?? ''} placeholder="订单号/游戏/客户" />
          </label>
          <Button type="submit" variant="outline">筛选</Button>
        </form>

        <div className="grid gap-4 lg:grid-cols-3">
          {aggTable('按月份汇总', 'month')}
          {aggTable('按客户汇总', 'customer')}
          {aggTable('按游戏汇总（一单多游戏只计第一个）', 'game')}
        </div>

        <div className="overflow-x-auto rounded-lg border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="px-3 py-2">订单</th><th className="pr-3">客户/游戏</th>
                <th className="pr-3">收入</th><th className="pr-3">成本(¥)</th>
                <th className="pr-3">毛利(¥)</th><th className="pr-3">毛利率</th>
                <th>完整性/警告</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const low = r.profit.grossMargin !== null && r.profit.grossMargin < 0.1
                return (
                  <tr key={r.orderId} className={`border-b align-top ${low ? 'bg-red-50 text-red-700' : ''}`}>
                    <td className="px-3 py-2">
                      <Link href={`/orders/${r.orderId}`} className="underline">{r.orderCode}</Link>
                      <div className="text-xs text-muted-foreground">{r.month} · {r.orderTitle}</div>
                      <details className="mt-1">
                        <summary className="cursor-pointer text-xs">成本明细</summary>
                        <ul className="mt-1 space-y-1 text-xs">
                          {r.costs.map((c, i) => (
                            <li key={i} className={c.counted ? '' : 'text-muted-foreground'}>
                              [{c.category}] {c.label}：{c.currency} {money(c.amountCents)}
                              （{c.basis}{c.counted ? '' : '，不计入'}）
                            </li>
                          ))}
                          {r.costs.length === 0 && <li>暂无成本数据：该订单还没有子合同、关联供应商发票、出口单证费用或手动成本，利润暂不完整；可在下方加手动成本，或先补子合同/发票。</li>}
                        </ul>
                        <div className="mt-2">
                          <ManualCostForm orderId={r.orderId} manualCosts={r.manualCosts} />
                        </div>
                      </details>
                    </td>
                    <td className="pr-3">{r.customerName}<div className="text-xs text-muted-foreground">{r.gameNames.join('、') || '—'}</div></td>
                    <td className="pr-3">
                      {r.profit.revenueCurrency} {money(r.profit.revenueCents)}
                      <div className="text-xs text-muted-foreground">¥{money(r.profit.revenueCnyCents)}</div>
                    </td>
                    <td className="pr-3">
                      {money(r.profit.costCnyCents)}
                      {r.profit.costCnyCents === null && (
                        <div className="text-xs">
                          {Object.entries(r.profit.costByCurrency)
                            .map(([cur, cents]) => `${cur} ${money(cents)}`)
                            .join('；') || '—'}
                        </div>
                      )}
                    </td>
                    <td className="pr-3">{money(r.profit.grossProfitCnyCents)}</td>
                    <td className="pr-3">{pct(r.profit.grossMargin)}</td>
                    <td className="text-xs">
                      {r.profit.incomplete
                        ? `成本未录全（缺${r.profit.missingCategories.join('、') || '收入'}），利润仅供参考`
                        : '完整'}
                      {r.profit.usedRates.length > 0 && (
                        <div>汇率：{r.profit.usedRates.map((x) => `${x.currency} ${x.rateToCny}（${x.rateDate}）`).join('；')}</div>
                      )}
                      {r.profit.warnings.map((w) => <div key={w} className="text-amber-600">{w}</div>)}
                    </td>
                  </tr>
                )
              })}
              {rows.length === 0 && (
                <tr><td colSpan={7} className="px-3 py-4 text-muted-foreground">暂无符合条件的订单：若系统里还没有订单，这里本来就是空的，请先建订单并录子合同等成本；若已有订单，请清空月份/客户/关键词筛选再看。</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  )
}
