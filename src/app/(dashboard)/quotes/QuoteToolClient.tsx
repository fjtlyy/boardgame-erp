'use client'

import { RefreshCw } from 'lucide-react'
import { useRouter } from 'next/navigation'
import * as React from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  formatRateSourceLabel,
  formatShanghaiDate,
  isAutoSyncedNote,
  SYNC_CURRENCIES,
} from '@/lib/exchange-rate-sync'
import type { ExchangeRate, QuoteEstimate } from '@/lib/quote-profit'
import type { QuoteRecord } from '@/server/quote-profit'

const selectClass = 'h-9 rounded-md border border-input bg-background px-2 text-sm'
const money = (cents: number | null | undefined) =>
  cents === null || cents === undefined ? '—' : (cents / 100).toFixed(2)

type CustomerOption = { id: string; name: string }

/**
 * 报价测算工具（仅管理员页面内使用）：填游戏名自动参考历史同类订单
 * 子合同单位成本，按目标毛利率反推建议报价，可保存为报价记录并转订单。
 */
export function QuoteToolClient({
  customers,
  rates: initialRates,
  quotes,
}: {
  customers: CustomerOption[]
  rates: ExchangeRate[]
  quotes: QuoteRecord[]
}) {
  const router = useRouter()
  const [gameName, setGameName] = React.useState('')
  const [sets, setSets] = React.useState(1000)
  const [marginPct, setMarginPct] = React.useState(30)
  const [currency, setCurrency] = React.useState('USD')
  const [customerId, setCustomerId] = React.useState('')
  const [extraCost, setExtraCost] = React.useState('')
  const [manualCost, setManualCost] = React.useState('')
  const [validUntil, setValidUntil] = React.useState('')
  const [estimate, setEstimate] = React.useState<QuoteEstimate | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [syncingRates, setSyncingRates] = React.useState(false)
  const [rates, setRates] = React.useState(initialRates)
  const [rateCurrency, setRateCurrency] = React.useState('USD')
  const [rateValue, setRateValue] = React.useState('')
  const [rateDate, setRateDate] = React.useState(() => formatShanghaiDate())

  async function runEstimate() {
    if (!gameName.trim()) return toast.error('请填游戏名称')
    setBusy(true)
    try {
      const res = await fetch('/api/quotes/estimate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gameName: gameName.trim(),
          sets,
          targetMargin: marginPct / 100,
          quoteCurrency: currency,
          extraUnitCostCny: extraCost ? Number(extraCost) : null,
          manualUnitCostCny: manualCost ? Number(manualCost) : null,
        }),
      })
      const data = await res.json()
      if (!res.ok || !data.ok) throw new Error(data.error ?? '测算失败')
      setEstimate(data.estimate as QuoteEstimate)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '测算失败')
    } finally {
      setBusy(false)
    }
  }

  async function saveQuote() {
    if (!estimate) return toast.error('请先测算')
    setBusy(true)
    try {
      const res = await fetch('/api/quotes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerId: customerId || null,
          customerName: customers.find((c) => c.id === customerId)?.name ?? null,
          gameName: gameName.trim(),
          sets,
          currency,
          estimatedUnitCostCents: estimate.unitCostCnyCents,
          quoteUnitPriceCents: estimate.suggestedUnitPriceCents,
          targetMargin: marginPct / 100,
          validUntil: validUntil || null,
          reference: {
            references: estimate.references,
            warnings: estimate.warnings,
            range: estimate.suggestedUnitPriceRangeCents,
          },
        }),
      })
      const data = await res.json()
      if (!res.ok || !data.ok) throw new Error(data.error ?? '保存失败')
      toast.success(`报价已保存：${data.code}`)
      router.refresh()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  async function saveRate() {
    if (!rateValue || Number(rateValue) <= 0) return toast.error('请填汇率')
    setBusy(true)
    try {
      const res = await fetch('/api/quotes/rates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currency: rateCurrency,
          rateToCny: Number(rateValue),
          rateDate,
        }),
      })
      const data = await res.json()
      if (!res.ok || !data.ok) throw new Error(data.error ?? '保存失败')
      setRates(data.rates as ExchangeRate[])
      toast.success('汇率已保存')
      router.refresh()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  async function syncRatesFromInternet() {
    const today = formatShanghaiDate()
    const manualToday = rates.filter(
      (r) =>
        (SYNC_CURRENCIES as readonly string[]).includes(r.currency) &&
        r.rateDate === today &&
        !isAutoSyncedNote(r.note),
    )

    let overwriteManual = false
    if (manualToday.length > 0) {
      const names = manualToday.map((r) => r.currency).join('、')
      overwriteManual = window.confirm(
        `今日（${today}）已有手动维护的 ${names} 汇率。\n点击“确定”覆盖今日手动汇率；点击“取消”保留手动汇率并仅同步其余币种。`,
      )
    }

    setSyncingRates(true)
    try {
      const res = await fetch('/api/quotes/rates/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ overwriteManual }),
      })
      const data = await res.json()
      if (!res.ok || !data.ok) throw new Error(data.error ?? '联网同步失败')
      setRates(data.rates as ExchangeRate[])
      const updated = (data.updatedCurrencies as string[] | undefined) ?? []
      const skipped = (data.skippedManualCurrencies as string[] | undefined) ?? []
      const sourceLabel = (data.sourceLabel as string | undefined) ?? '中国银行现汇买入价'
      if (data.isFallback) {
        toast.warning(
          `${data.fallbackReason ?? '已切换备源'}：已更新 ${updated.join('、') || '无'}（${sourceLabel}）`,
        )
      } else if (updated.length > 0) {
        toast.success(
          `已同步 ${updated.join('、')}（${sourceLabel}）${
            skipped.length > 0 ? `；保留今日手动：${skipped.join('、')}` : ''
          }`,
        )
      } else {
        toast.info(`今日汇率均为手动维护（${skipped.join('、')}），未覆盖`)
      }
      router.refresh()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '联网同步失败')
    } finally {
      setSyncingRates(false)
    }
  }

  async function quoteAction(id: string, body: Record<string, string>) {
    setBusy(true)
    try {
      const res = await fetch(`/api/quotes/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await res.json()
      if (!res.ok || !data.ok) throw new Error(data.error ?? '操作失败')
      toast.success(body.action === 'convert' ? `已转订单 ${data.orderCode}` : '状态已更新')
      router.refresh()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '操作失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-6">
      <section id="quote-estimate" className="scroll-mt-24 rounded-lg border bg-card p-4 space-y-4">
        <h2 className="font-semibold">报价测算</h2>
        <p className="text-sm text-muted-foreground">
          填游戏名称自动参考历史同类订单的子合同单位成本（人民币含税口径，中位值），
          按目标毛利率反推建议报价。历史不足时可手动填单位成本。
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm">
            游戏名称
            <Input value={gameName} onChange={(e) => setGameName(e.target.value)} placeholder="如 卡牌游戏名" />
          </label>
          <label className="text-sm">
            客户（可选）
            <select className={selectClass} value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
              <option value="">未定客户</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            套数
            <Input type="number" min={1} value={sets} onChange={(e) => setSets(Number(e.target.value))} className="w-28" />
          </label>
          <label className="text-sm">
            目标毛利率%
            <Input type="number" min={0} max={99} value={marginPct} onChange={(e) => setMarginPct(Number(e.target.value))} className="w-24" />
          </label>
          <label className="text-sm">
            报价币种
            <select className={selectClass} value={currency} onChange={(e) => setCurrency(e.target.value)}>
              {['USD', 'EUR', 'CNY', 'GBP'].map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
          <label className="text-sm">
            额外单位成本(元/套)
            <Input type="number" min={0} step="0.01" value={extraCost} onChange={(e) => setExtraCost(e.target.value)} className="w-32" placeholder="可选" />
          </label>
          <label className="text-sm">
            手动单位成本(元/套)
            <Input type="number" min={0} step="0.01" value={manualCost} onChange={(e) => setManualCost(e.target.value)} className="w-32" placeholder="无历史时填" />
          </label>
          <label className="text-sm">
            报价有效期
            <Input type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
          </label>
          <Button onClick={runEstimate} disabled={busy}>测算</Button>
          <Button variant="outline" onClick={saveQuote} disabled={busy || !estimate}>保存为报价记录</Button>
        </div>

        {estimate && (
          <div className="space-y-2 text-sm">
            <p>
              估算单位成本：<strong>¥{money(estimate.unitCostCnyCents)}/套</strong>
              {' '}总成本 ¥{money(estimate.totalCostCnyCents)}
              {' '}建议报价：<strong>{currency} {money(estimate.suggestedUnitPriceCents)}/套</strong>
              {estimate.suggestedUnitPriceRangeCents && (
                <>（区间 {money(estimate.suggestedUnitPriceRangeCents[0])}–{money(estimate.suggestedUnitPriceRangeCents[1])}）</>
              )}
              {' '}总价 {currency} {money(estimate.suggestedTotalCents)}
            </p>
            {estimate.warnings.map((w) => (
              <p key={w} className="text-amber-600">⚠ {w}</p>
            ))}
            {estimate.references.length > 0 && (
              <ul className="list-disc pl-5 text-muted-foreground">
                {estimate.references.map((r) => (
                  <li key={r.orderId}>
                    参考 {r.orderCode}（{r.customerName}，{r.orderDate}，{r.sets} 套）：
                    单位成本 ¥{money(r.unitCostCnyCents)}/套，{r.basis}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      <section id="exchange-rates" className="scroll-mt-24 rounded-lg border bg-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">汇率维护</h2>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={syncRatesFromInternet}
            disabled={busy || syncingRates}
          >
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${syncingRates ? 'animate-spin' : ''}`} />
            {syncingRates ? '同步中...' : '一键同步中行汇率'}
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">
          1 单位外币 = ? 元人民币。口径：中国银行现汇买入价（USD / EUR / GBP），系统每日自动同步一次；自动同步不覆盖当日手动维护的汇率。
        </p>
        {rates.length === 0 ? (
          <p className="text-sm text-muted-foreground">当前尚未维护任何汇率，可点击右上角“一键同步中行汇率”或下方手动录入。</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {rates.map((r) => (
              <button
                key={r.currency}
                type="button"
                onClick={() => {
                  setRateCurrency(r.currency)
                  setRateValue(String(r.rateToCny))
                  setRateDate(r.rateDate)
                }}
                className="inline-flex items-center gap-1.5 rounded-md border bg-muted/40 px-2.5 py-1 text-xs hover:bg-muted transition-colors"
                title="点击回填到下方输入框以便微调"
              >
                <span className="font-semibold">{r.currency}</span>
                <span>{r.rateToCny}</span>
                <span className="text-muted-foreground">· {r.rateDate}</span>
                <span className="rounded bg-background px-1.5 py-0.5 text-[11px] text-muted-foreground border">
                  {formatRateSourceLabel(r.note)}
                </span>
              </button>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm">
            币种
            <select className={selectClass} value={rateCurrency} onChange={(e) => setRateCurrency(e.target.value)}>
              {['USD', 'EUR', 'GBP'].map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
          <label className="text-sm">
            汇率
            <Input type="number" min={0} step="0.0001" value={rateValue} onChange={(e) => setRateValue(e.target.value)} className="w-32" placeholder="如 7.20" />
          </label>
          <label className="text-sm">
            日期
            <Input type="date" value={rateDate} onChange={(e) => setRateDate(e.target.value)} />
          </label>
          <Button variant="outline" onClick={saveRate} disabled={busy || syncingRates}>保存汇率</Button>
        </div>
      </section>

      <section className="rounded-lg border bg-card p-4 space-y-3">
        <h2 className="font-semibold">报价记录</h2>
        {quotes.length === 0 ? (
          <p className="text-sm text-muted-foreground">暂无报价记录：先在上方“报价测算”填游戏名/套数/毛利率点“测算”（无历史成本时填手动单位成本），再点“保存为报价记录”，这里才会出现记录。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-2 pr-3">报价号</th><th className="pr-3">游戏</th>
                  <th className="pr-3">客户</th><th className="pr-3">套数</th>
                  <th className="pr-3">估算成本(¥/套)</th><th className="pr-3">报价</th>
                  <th className="pr-3">毛利率</th><th className="pr-3">有效期</th>
                  <th className="pr-3">状态</th><th>操作</th>
                </tr>
              </thead>
              <tbody>
                {quotes.map((q) => (
                  <tr key={q.id} className="border-b">
                    <td className="py-2 pr-3">{q.code}</td>
                    <td className="pr-3">{q.gameName}</td>
                    <td className="pr-3">{q.customerName ?? '—'}</td>
                    <td className="pr-3">{q.sets}</td>
                    <td className="pr-3">{money(q.estimatedUnitCostCents)}</td>
                    <td className="pr-3">{q.currency} {money(q.quoteUnitPriceCents)}/套 · {money(q.quoteTotalCents)}</td>
                    <td className="pr-3">{q.targetMargin === null ? '—' : `${(q.targetMargin * 100).toFixed(0)}%`}</td>
                    <td className="pr-3">{q.validUntil ?? '—'}</td>
                    <td className="pr-3">{q.status}</td>
                    <td className="space-x-2 whitespace-nowrap">
                      {q.status !== 'converted' && (
                        <>
                          <Button size="sm" variant="outline" disabled={busy} onClick={() => quoteAction(q.id, { status: 'sent' })}>已发送</Button>
                          <Button size="sm" variant="outline" disabled={busy} onClick={() => quoteAction(q.id, { status: 'accepted' })}>已接受</Button>
                          <Button size="sm" disabled={busy} onClick={() => quoteAction(q.id, { action: 'convert' })}>转订单</Button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}

/** 订单手动成本项录入/删除（利润明细展开区内使用） */
export function ManualCostForm({
  orderId,
  manualCosts,
}: {
  orderId: string
  manualCosts: Array<{ id: string; category: string; label: string; amountCents: number; currency: string }>
}) {
  const router = useRouter()
  const [category, setCategory] = React.useState('其他')
  const [label, setLabel] = React.useState('')
  const [amount, setAmount] = React.useState('')
  const [currency, setCurrency] = React.useState('CNY')
  const [busy, setBusy] = React.useState(false)

  async function add() {
    if (!label.trim() || !amount) return toast.error('请填成本名称和金额')
    setBusy(true)
    try {
      const res = await fetch('/api/quotes/manual-costs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId, category, label: label.trim(), amount: Number(amount), currency }),
      })
      const data = await res.json()
      if (!res.ok || !data.ok) throw new Error(data.error ?? '添加失败')
      toast.success('手动成本已添加')
      setLabel('')
      setAmount('')
      router.refresh()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '添加失败')
    } finally {
      setBusy(false)
    }
  }

  async function remove(id: string) {
    setBusy(true)
    try {
      const res = await fetch(`/api/quotes/manual-costs?id=${id}`, { method: 'DELETE' })
      const data = await res.json()
      if (!res.ok || !data.ok) throw new Error(data.error ?? '删除失败')
      router.refresh()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '删除失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-2">
      {manualCosts.map((m) => (
        <p key={m.id} className="text-sm">
          手动成本 {m.category}：{m.label} {m.currency} {money(m.amountCents)}{' '}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => remove(m.id)}>删除</Button>
        </p>
      ))}
      <div className="flex flex-wrap items-end gap-2">
        <Input value={category} onChange={(e) => setCategory(e.target.value)} className="w-24" placeholder="类别" />
        <Input value={label} onChange={(e) => setLabel(e.target.value)} className="w-40" placeholder="成本名称" />
        <Input type="number" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className="w-28" placeholder="金额" />
        <select className={selectClass} value={currency} onChange={(e) => setCurrency(e.target.value)}>
          {['CNY', 'USD', 'EUR'].map((c) => <option key={c}>{c}</option>)}
        </select>
        <Button size="sm" variant="outline" disabled={busy} onClick={add}>加手动成本</Button>
      </div>
    </div>
  )
}
