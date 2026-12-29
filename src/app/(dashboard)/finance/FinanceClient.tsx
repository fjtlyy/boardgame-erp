'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { ArApData, PaymentRecord } from '@/server/ar-ap'
import { scrollContentToTop } from '@/lib/scroll-content'

const selectClass = 'h-9 rounded-md border border-input bg-background px-2 text-sm'
const money = (cents: number) => (cents / 100).toFixed(2)
const toCentsInput = (v: string) => Math.round(Number(v || 0) * 100)

type AllocRow = { targetKey: string; amount: string }

/**
 * 收付款录入/编辑（含拆分核销）、软删除恢复、账期维护。
 * 核销目标按方向+往来单位+币种过滤，余额为当前未核销额（编辑时含本笔原核销需服务端复核）。
 */
export function FinanceClient({ data }: { data: ArApData }) {
  const router = useRouter()
  const [editing, setEditing] = useState<PaymentRecord | null>(null)
  const [direction, setDirection] = useState<'in' | 'out'>('in')
  const [partyId, setPartyId] = useState('')
  const [amount, setAmount] = useState('')
  const [currency, setCurrency] = useState('USD')
  const [rate, setRate] = useState('')
  const [paidOn, setPaidOn] = useState(data.today)
  const [method, setMethod] = useState('银行转账')
  const [referenceNo, setReferenceNo] = useState('')
  const [note, setNote] = useState('')
  const [allocs, setAllocs] = useState<AllocRow[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [termsParty, setTermsParty] = useState('')
  const [termsDays, setTermsDays] = useState('30')

  const parties = direction === 'in' ? data.customers : data.suppliers

  const targetOptions = useMemo(() => {
    if (!partyId) return []
    const opts: Array<{ key: string; label: string; balanceCents: number }> = []
    if (direction === 'in') {
      for (const o of data.allocatable.orders) {
        if (o.customerId === partyId && o.currency === currency) {
          opts.push({
            key: `order:${o.id}`,
            label: `${o.label} 未核销 ${currency} ${money(o.balanceCents)}`,
            balanceCents: o.balanceCents,
          })
        }
      }
    } else {
      for (const s of data.allocatable.subContracts) {
        if (s.supplierId === partyId && s.currency === currency) {
          opts.push({
            key: `sub_contract:${s.id}`,
            label: `${s.label} 未核销 ${currency} ${money(s.balanceCents)}`,
            balanceCents: s.balanceCents,
          })
        }
      }
      for (const i of data.allocatable.invoices) {
        if (i.supplierId === partyId && i.currency === currency) {
          opts.push({
            key: `incoming_invoice:${i.id}`,
            label: `${i.label} 未核销 ${currency} ${money(i.balanceCents)}（发票参考核销，勿与子合同重复核销同一笔债务）`,
            balanceCents: i.balanceCents,
          })
        }
      }
    }
    return opts
  }, [data, direction, partyId, currency])

  const allocSum = allocs.reduce((s, a) => s + toCentsInput(a.amount), 0)
  const amountCents = toCentsInput(amount)

  function startEdit(p: PaymentRecord) {
    setEditing(p)
    setDirection(p.direction)
    setPartyId(p.customerId ?? p.supplierId ?? '')
    setAmount(money(p.amountCents))
    setCurrency(p.currency)
    setRate(p.rateToCny && p.currency !== 'CNY' ? String(p.rateToCny) : '')
    setPaidOn(p.paidOn)
    setMethod(p.method)
    setReferenceNo(p.referenceNo ?? '')
    setNote(p.note ?? '')
    setAllocs(
      p.allocations.map((a) => ({
        targetKey: `${a.targetKind}:${a.targetId}`,
        amount: money(a.amountCents),
      })),
    )
    setError(null)
    scrollContentToTop()
  }

  function reset() {
    setEditing(null)
    setAmount('')
    setReferenceNo('')
    setNote('')
    setAllocs([])
    setError(null)
  }

  async function submit() {
    setBusy(true)
    setError(null)
    try {
      const body = {
        direction,
        customerId: direction === 'in' ? partyId || null : null,
        supplierId: direction === 'out' ? partyId || null : null,
        amountCents,
        currency,
        rateToCny: rate ? Number(rate) : null,
        paidOn,
        method,
        referenceNo: referenceNo || null,
        note: note || null,
        allocations: allocs
          .filter((a) => a.targetKey && toCentsInput(a.amount) > 0)
          .map((a) => {
            const [targetKind, targetId] = a.targetKey.split(':')
            return { targetKind, targetId, amountCents: toCentsInput(a.amount) }
          }),
      }
      const res = await fetch(
        editing ? `/api/finance/payments/${editing.id}` : '/api/finance/payments',
        {
          method: editing ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
      )
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? `保存失败（${res.status}）`)
      reset()
      router.refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  async function removeOrRestore(p: PaymentRecord) {
    const restore = Boolean(p.deletedAt)
    if (
      !restore &&
      !window.confirm(
        `软删除这笔${p.direction === 'in' ? '收款' : '付款'}？\n${p.partyName} ${p.currency} ${money(p.amountCents)}（${p.paidOn}）\n核销将失效，可恢复。`,
      )
    ) {
      return
    }
    setBusy(true)
    try {
      const res = await fetch(
        `/api/finance/payments/${p.id}${restore ? '?restore=1' : ''}`,
        { method: 'DELETE' },
      )
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? '操作失败')
      if (editing?.id === p.id) reset()
      router.refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败')
    } finally {
      setBusy(false)
    }
  }

  async function saveTerms() {
    if (!termsParty) return
    const [partyType, partyId2] = termsParty.split(':')
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/finance/terms', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ partyType, partyId: partyId2, termsDays: Number(termsDays) }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? '保存失败')
      router.refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      {data.dataWarnings.length > 0 && (
        <div className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-4 text-sm space-y-1">
          {data.dataWarnings.map((w) => (
            <p key={w}>⚠ {w}</p>
          ))}
        </div>
      )}
      <section id="record-payment" className="scroll-mt-24 rounded-lg border bg-card p-4 space-y-3">
        <h2 className="text-lg font-semibold">
          {editing ? '编辑收付款' : '录入收付款（在这里录第一笔）'}
        </h2>
        <p className="text-sm text-muted-foreground">
          收款选客户、付款选供应商；保存后用下方“拆分核销”对到订单/子合同，未核销部分挂往来账。
          若往来单位下拉为空，请先到客户/供应商管理建档。
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm">
            方向
            <select
              className={selectClass}
              value={direction}
              onChange={(e) => {
                setDirection(e.target.value as 'in' | 'out')
                setPartyId('')
                setAllocs([])
              }}
            >
              <option value="in">收款（客户）</option>
              <option value="out">付款（供应商）</option>
            </select>
          </label>
          <label className="text-sm">
            {direction === 'in' ? '客户' : '供应商'}
            <select
              className={selectClass}
              value={partyId}
              onChange={(e) => {
                setPartyId(e.target.value)
                setAllocs([])
              }}
            >
              <option value="">请选择</option>
              {parties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}（账期 {p.termsDays} 天）
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            金额
            <Input
              type="number" min="0" step="0.01" className="w-36"
              value={amount} onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          <label className="text-sm">
            币种
            <Input
              className="w-20 uppercase" maxLength={3}
              value={currency}
              onChange={(e) => {
                setCurrency(e.target.value.toUpperCase())
                setAllocs([])
              }}
            />
          </label>
          {currency !== 'CNY' && (
            <label className="text-sm">
              汇率（1{currency}=?元，空=用维护汇率）
              <Input
                type="number" min="0" step="0.0001" className="w-36"
                value={rate} onChange={(e) => setRate(e.target.value)}
              />
            </label>
          )}
          <label className="text-sm">
            日期
            <Input type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
          </label>
          <label className="text-sm">
            方式
            <select className={selectClass} value={method} onChange={(e) => setMethod(e.target.value)}>
              {['TT', '银行转账', '现金', '承兑', '其他'].map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            水单号/参考号
            <Input value={referenceNo} onChange={(e) => setReferenceNo(e.target.value)} />
          </label>
          <label className="text-sm">
            备注
            <Input value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
        </div>

        <div className="space-y-2">
          <div className="flex items-center gap-3">
            <h3 className="text-sm font-semibold">拆分核销（可选，未核销部分挂往来账）</h3>
            <Button
              type="button" variant="outline" size="sm"
              disabled={!partyId || targetOptions.length === 0}
              onClick={() => setAllocs([...allocs, { targetKey: targetOptions[0]?.key ?? '', amount: '' }])}
            >
              加一行核销
            </Button>
            <span className={`text-sm ${allocSum > amountCents ? 'text-red-600' : 'text-muted-foreground'}`}>
              已核销 {money(allocSum)} / 总额 {money(amountCents)}
              {amountCents > allocSum ? `，未核销 ${money(amountCents - allocSum)}` : ''}
              {allocSum > amountCents ? '，超过总额将拒绝保存' : ''}
            </span>
          </div>
          {partyId && targetOptions.length === 0 && (
            <p className="text-sm text-muted-foreground">
              该往来单位在 {currency} 下没有可核销单据（币种须与单据一致）。
            </p>
          )}
          {allocs.map((a, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <select
                className={`${selectClass} max-w-xl`}
                value={a.targetKey}
                onChange={(e) => {
                  const next = [...allocs]
                  next[i] = { ...a, targetKey: e.target.value }
                  setAllocs(next)
                }}
              >
                {targetOptions.map((o) => (
                  <option key={o.key} value={o.key}>{o.label}</option>
                ))}
                {a.targetKey && !targetOptions.some((o) => o.key === a.targetKey) && (
                  <option value={a.targetKey}>（原核销单据 {a.targetKey}）</option>
                )}
              </select>
              <Input
                type="number" min="0" step="0.01" className="w-36" placeholder="核销金额"
                value={a.amount}
                onChange={(e) => {
                  const next = [...allocs]
                  next[i] = { ...a, amount: e.target.value }
                  setAllocs(next)
                }}
              />
              <Button
                type="button" variant="ghost" size="sm"
                onClick={() => setAllocs(allocs.filter((_, j) => j !== i))}
              >
                删除
              </Button>
            </div>
          ))}
        </div>

        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex gap-2">
          <Button type="button" disabled={busy || !partyId || amountCents <= 0} onClick={submit}>
            {editing ? '保存修改' : '保存'}
          </Button>
          {editing && (
            <Button type="button" variant="outline" disabled={busy} onClick={reset}>
              取消编辑
            </Button>
          )}
        </div>
      </section>

      <section id="payment-terms" className="scroll-mt-24 rounded-lg border bg-card p-4 space-y-3">
        <h2 className="text-lg font-semibold">账期维护</h2>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm">
            往来单位
            <select className={selectClass} value={termsParty} onChange={(e) => setTermsParty(e.target.value)}>
              <option value="">请选择</option>
              {data.customers.map((c) => (
                <option key={c.id} value={`customer:${c.id}`}>客户 {c.name}（现 {c.termsDays} 天）</option>
              ))}
              {data.suppliers.map((s) => (
                <option key={s.id} value={`supplier:${s.id}`}>供应商 {s.name}（现 {s.termsDays} 天）</option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            账期天数
            <Input
              type="number" min="0" max="365" className="w-28"
              value={termsDays} onChange={(e) => setTermsDays(e.target.value)}
            />
          </label>
          <Button type="button" variant="outline" disabled={busy || !termsParty} onClick={saveTerms}>
            保存账期
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">
          应收到期日 = 预计出货日 + 客户账期；应付到期日 = 子合同交付日 + 供应商账期。默认 30 天。
        </p>
      </section>

      <section id="payment-records" className="scroll-mt-24 rounded-lg border bg-card p-4 space-y-3">
        <h2 className="text-lg font-semibold">收付款记录</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="py-1 pr-3">日期</th><th className="pr-3">方向/往来单位</th>
                <th className="pr-3">金额</th><th className="pr-3">折人民币</th>
                <th className="pr-3">核销</th><th className="pr-3">方式/水单号</th><th>操作</th>
              </tr>
            </thead>
            <tbody>
              {data.payments.map((p) => (
                <tr key={p.id} className={`border-b align-top ${p.deletedAt ? 'opacity-50' : ''}`}>
                  <td className="py-2 pr-3">{p.paidOn}</td>
                  <td className="pr-3">
                    {p.direction === 'in' ? '收款' : '付款'} · {p.partyName}
                    {p.deletedAt ? '（已删除）' : ''}
                    {p.note ? <div className="text-xs text-muted-foreground">{p.note}</div> : null}
                  </td>
                  <td className="pr-3">{p.currency} {money(p.amountCents)}</td>
                  <td className="pr-3">
                    {p.amountCnyCents === null ? '缺汇率' : `¥${money(p.amountCnyCents)}`}
                    {p.rateToCny && p.currency !== 'CNY' ? (
                      <div className="text-xs text-muted-foreground">汇率 {p.rateToCny}</div>
                    ) : null}
                  </td>
                  <td className="pr-3">
                    {money(p.allocatedCents)}
                    {p.unallocatedCents > 0 ? (
                      <span className="text-amber-600">（未核销 {money(p.unallocatedCents)}）</span>
                    ) : null}
                    <div className="text-xs text-muted-foreground">
                      {p.allocations.map((a) => `${a.label} ${money(a.amountCents)}`).join('；')}
                    </div>
                  </td>
                  <td className="pr-3">{p.method}{p.referenceNo ? ` / ${p.referenceNo}` : ''}</td>
                  <td>
                    <div className="flex gap-1">
                      {!p.deletedAt && (
                        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => startEdit(p)}>
                          编辑
                        </Button>
                      )}
                      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => removeOrRestore(p)}>
                        {p.deletedAt ? '恢复' : '删除'}
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
              {data.payments.length === 0 && (
                <tr><td colSpan={7} className="py-4 text-muted-foreground">暂无收付款记录：还没有录入过收款或付款。请到上方“录入收付款”选方向与往来单位、填金额后保存，并尽量拆分核销到订单/子合同。</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}
