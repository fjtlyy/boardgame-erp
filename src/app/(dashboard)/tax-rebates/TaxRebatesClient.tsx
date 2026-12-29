'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  estimateRebateCents,
  exportCnyCents,
  REBATE_STATUS_LABELS,
  type RebateStatus,
} from '@/lib/tax-rebate'
import type { RebateRecord, TaxRebateData } from '@/server/tax-rebate'
import { scrollContentToTop } from '@/lib/scroll-content'

const selectClass = 'h-9 rounded-md border border-input bg-background px-2 text-sm'
const money = (cents: number | null) => (cents === null ? '—' : (cents / 100).toFixed(2))
const toCentsInput = (v: string) => Math.round(Number(v || 0) * 100)

type FormState = {
  customsNo: string
  exportDate: string
  contractNo: string
  hsCode: string
  exportAmount: string
  currency: string
  rateToCny: string
  rebateRatePct: string
  status: RebateStatus
  declaredOn: string
  reviewedOn: string
  receivedOn: string
  receivedAmount: string
  agentFee: string
  note: string
}

/**
 * 退税记录生成/编辑（含专票多选分配）、设置与 HS 税率维护、软删除恢复。
 * 金额/估算保存时服务端重算；此处预览仅供参考，口径见页面说明。
 */
export function TaxRebatesClient({ data }: { data: TaxRebateData }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [candidateId, setCandidateId] = useState('')
  const [editing, setEditing] = useState<RebateRecord | null>(null)
  const [form, setForm] = useState<FormState | null>(null)
  const [allocs, setAllocs] = useState<Record<string, string>>({})
  const [invoiceKeyword, setInvoiceKeyword] = useState('')
  const [settingsForm, setSettingsForm] = useState({
    defaultRatePct: String(data.settings.defaultRebateRate * 100),
    warnDays: String(data.settings.warnDays),
    overdueDays: String(data.settings.overdueDays),
  })
  const [rateForm, setRateForm] = useState({ hsCode: '', productName: '', ratePct: '', note: '' })

  async function call(url: string, method: string, body?: unknown) {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? `操作失败（${res.status}）`)
      router.refresh()
      return true
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败')
      return false
    } finally {
      setBusy(false)
    }
  }

  function startEdit(r: RebateRecord) {
    setEditing(r)
    setForm({
      customsNo: r.customsNo ?? '',
      exportDate: r.exportDate ?? '',
      contractNo: r.contractNo ?? '',
      hsCode: r.hsCode ?? '',
      exportAmount: r.exportAmountCents === null ? '' : money(r.exportAmountCents),
      currency: r.currency,
      rateToCny: r.rateToCny === null ? '' : String(r.rateToCny),
      rebateRatePct: r.rebateRate === null ? '' : String(r.rebateRate * 100),
      status: r.status,
      declaredOn: r.declaredOn ?? '',
      reviewedOn: r.reviewedOn ?? '',
      receivedOn: r.receivedOn ?? '',
      receivedAmount: r.receivedAmountCents === null ? '' : money(r.receivedAmountCents),
      agentFee: money(r.agentFeeCents),
      note: r.note ?? '',
    })
    setAllocs(
      Object.fromEntries(r.links.map((l) => [l.invoiceId, money(l.allocatedTaxCents)])),
    )
    setError(null)
    scrollContentToTop()
  }

  function onStatusChange(status: RebateStatus) {
    if (!form) return
    const next = { ...form, status }
    // 按目标状态自动清理不该填的日期/金额，减少勾稽报错（服务端仍复核）
    if (status === 'pending') {
      next.declaredOn = next.reviewedOn = next.receivedOn = next.receivedAmount = ''
    } else if (status === 'declared') {
      next.declaredOn = next.declaredOn || data.today
      next.reviewedOn = next.receivedOn = next.receivedAmount = ''
    } else if (status === 'reviewed') {
      next.declaredOn = next.declaredOn || data.today
      next.reviewedOn = next.reviewedOn || data.today
      next.receivedOn = next.receivedAmount = ''
    } else if (status === 'received') {
      next.declaredOn = next.declaredOn || data.today
      next.reviewedOn = next.reviewedOn || next.declaredOn
      next.receivedOn = next.receivedOn || data.today
    }
    setForm(next)
  }

  const preview = useMemo(() => {
    if (!form) return null
    const deductible = Object.values(allocs).reduce((s, v) => s + toCentsInput(v), 0)
    const rate = form.currency === 'CNY' ? 1 : form.rateToCny ? Number(form.rateToCny) : null
    const cny = exportCnyCents(
      form.exportAmount ? toCentsInput(form.exportAmount) : null,
      rate,
    )
    const estimated = estimateRebateCents({
      deductibleTaxCents: deductible,
      exportCnyCents: cny,
      rebateRate: form.rebateRatePct ? Number(form.rebateRatePct) / 100 : null,
    })
    return { deductible, cny, estimated }
  }, [form, allocs])

  const invoiceOptions = useMemo(() => {
    const linkedIds = new Set(editing?.links.map((l) => l.invoiceId) ?? [])
    return data.invoices.filter((inv) => {
      if (inv.remainingTaxCents === 0 && !linkedIds.has(inv.id)) return false
      if (!invoiceKeyword.trim()) return true
      const k = invoiceKeyword.trim().toLowerCase()
      return (
        inv.invoiceNumber.toLowerCase().includes(k) ||
        inv.sellerName.toLowerCase().includes(k)
      )
    })
  }, [data.invoices, editing, invoiceKeyword])

  async function submitEdit() {
    if (!editing || !form) return
    const ok = await call(`/api/tax-rebates/${editing.id}`, 'PUT', {
      customsNo: form.customsNo || null,
      exportDate: form.exportDate || null,
      contractNo: form.contractNo || null,
      hsCode: form.hsCode || null,
      exportAmountCents: form.exportAmount ? toCentsInput(form.exportAmount) : null,
      currency: form.currency.toUpperCase(),
      rateToCny: form.rateToCny ? Number(form.rateToCny) : null,
      rebateRate: form.rebateRatePct ? Number(form.rebateRatePct) / 100 : null,
      status: form.status,
      declaredOn: form.declaredOn || null,
      reviewedOn: form.reviewedOn || null,
      receivedOn: form.receivedOn || null,
      receivedAmountCents: form.receivedAmount ? toCentsInput(form.receivedAmount) : null,
      agentFeeCents: toCentsInput(form.agentFee),
      note: form.note || null,
      invoiceLinks: Object.entries(allocs)
        .filter(([, v]) => toCentsInput(v) !== 0)
        .map(([invoiceId, v]) => ({ invoiceId, allocatedTaxCents: toCentsInput(v) })),
    })
    if (ok) {
      setEditing(null)
      setForm(null)
    }
  }

  const field = (label: string, node: React.ReactNode) => (
    <label className="space-y-1 text-sm">
      <span className="text-muted-foreground">{label}</span>
      {node}
    </label>
  )

  return (
    <div className="space-y-6">
      {error && (
        <p className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
        </p>
      )}

      <section id="generate-rebate" className="scroll-mt-24 rounded-lg border bg-card p-4 space-y-3">
        <h2 className="text-lg font-semibold">从出口单证生成退税记录（第一步）</h2>
        <div className="flex flex-wrap items-end gap-3">
          {field(
            '待生成批次（已有出口单证、尚无退税记录）',
            <select
              className={`${selectClass} min-w-80`}
              value={candidateId}
              onChange={(e) => setCandidateId(e.target.value)}
            >
              <option value="">请选择批次</option>
              {data.candidates.map((c) => (
                <option key={c.declarationId} value={c.declarationId}>
                  {c.orderCode} {c.orderTitle} · {c.shipmentCode} · {c.customerName} ·{' '}
                  {c.currency} {money(c.totalAmountCents)}
                  {c.documentDate ? ` · 单证 ${c.documentDate}` : ''}
                </option>
              ))}
            </select>,
          )}
          <Button
            disabled={busy || !candidateId}
            onClick={async () => {
              if (await call('/api/tax-rebates', 'POST', { declarationId: candidateId })) {
                setCandidateId('')
              }
            }}
          >
            生成退税记录
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">
          生成时带入合同号、出口金额/币种、出口日期（单证日期优先）、首行 HS 编码与退税率
          （HS 维护表最长前缀匹配，无匹配用全局默认）、汇率快照（取最新维护汇率）；均可后改。
          报关单号待海关编号出来后补填。
        </p>
        {data.candidates.length === 0 && (
          <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
            当前没有待生成批次：要么发货批次还没生成出口单证，要么已有单证的批次都已生成退税记录。
            若是前者，请先到发货批次生成出口单证，再回本页刷新生成。
          </p>
        )}
      </section>

      {editing && form && (
        <section className="rounded-lg border border-primary/40 bg-card p-4 space-y-4">
          <h2 className="text-lg font-semibold">
            编辑退税记录：{editing.orderCode} {editing.orderTitle}（{editing.shipmentCode}）
          </h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {field('报关单号（海关编号，可后填）',
              <Input value={form.customsNo} onChange={(e) => setForm({ ...form, customsNo: e.target.value })} />)}
            {field('合同号',
              <Input value={form.contractNo} onChange={(e) => setForm({ ...form, contractNo: e.target.value })} />)}
            {field('出口日期',
              <Input type="date" value={form.exportDate} onChange={(e) => setForm({ ...form, exportDate: e.target.value })} />)}
            {field('HS 编码',
              <Input value={form.hsCode} onChange={(e) => setForm({ ...form, hsCode: e.target.value })} />)}
            {field('出口金额',
              <Input type="number" step="0.01" min="0" value={form.exportAmount} onChange={(e) => setForm({ ...form, exportAmount: e.target.value })} />)}
            {field('出口币种',
              <Input maxLength={3} className="uppercase" value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} />)}
            {field('汇率快照（1 单位币种=人民币元）',
              <Input type="number" step="0.000001" min="0" value={form.rateToCny} onChange={(e) => setForm({ ...form, rateToCny: e.target.value })} />)}
            {field(`退税率 %（来源：${editing.rebateRateSource ?? '未标注'}）`,
              <Input type="number" step="0.01" min="0" max="100" value={form.rebateRatePct} onChange={(e) => setForm({ ...form, rebateRatePct: e.target.value })} />)}
            {field('申报状态（逐级流转，不可跳级）',
              <select className={`${selectClass} w-full`} value={form.status} onChange={(e) => onStatusChange(e.target.value as RebateStatus)}>
                {(Object.keys(REBATE_STATUS_LABELS) as RebateStatus[]).map((s) => (
                  <option key={s} value={s}>{REBATE_STATUS_LABELS[s]}</option>
                ))}
              </select>)}
            {field('申报日期',
              <Input type="date" value={form.declaredOn} onChange={(e) => setForm({ ...form, declaredOn: e.target.value })} />)}
            {field('审核日期',
              <Input type="date" value={form.reviewedOn} onChange={(e) => setForm({ ...form, reviewedOn: e.target.value })} />)}
            {field('到账日期',
              <Input type="date" value={form.receivedOn} onChange={(e) => setForm({ ...form, receivedOn: e.target.value })} />)}
            {field('实际到账金额（人民币元）',
              <Input type="number" step="0.01" min="0" value={form.receivedAmount} onChange={(e) => setForm({ ...form, receivedAmount: e.target.value })} />)}
            {field('代理服务费（人民币元）',
              <Input type="number" step="0.01" min="0" value={form.agentFee} onChange={(e) => setForm({ ...form, agentFee: e.target.value })} />)}
            {field('备注（异常状态必填）',
              <Input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />)}
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-end gap-3">
              <h3 className="font-semibold">关联进项专票（多选，按分配税额）</h3>
              <Input
                placeholder="搜索发票号/销方"
                className="w-56"
                value={invoiceKeyword}
                onChange={(e) => setInvoiceKeyword(e.target.value)}
              />
            </div>
            <p className="text-sm text-muted-foreground">
              仅已确认增值税专用发票可关联；一张专票可拆分到多个批次，但分配合计不得超过发票税额
              （防重复抵扣）。默认分配该票尚未分配的税额，可改小。红字专票分配额为负。
            </p>
            <div className="max-h-64 overflow-y-auto rounded-md border">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="px-3 py-2">关联</th><th className="pr-3">发票号 / 销方</th>
                    <th className="pr-3">开票日</th><th className="pr-3">税额</th>
                    <th className="pr-3">未分配</th><th>本记录分配（元）</th>
                  </tr>
                </thead>
                <tbody>
                  {invoiceOptions.map((inv) => {
                    const current = editing.links.find((l) => l.invoiceId === inv.id)
                    const available = inv.remainingTaxCents + (current?.allocatedTaxCents ?? 0)
                    const checked = inv.id in allocs
                    return (
                      <tr key={inv.id} className="border-b">
                        <td className="px-3 py-1.5">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              const next = { ...allocs }
                              if (e.target.checked) next[inv.id] = money(available)
                              else delete next[inv.id]
                              setAllocs(next)
                            }}
                          />
                        </td>
                        <td className="pr-3">{inv.invoiceNumber}<div className="text-xs text-muted-foreground">{inv.sellerName}</div></td>
                        <td className="pr-3">{inv.invoiceDate}</td>
                        <td className="pr-3">¥{money(inv.taxCents)}</td>
                        <td className="pr-3">¥{money(available)}</td>
                        <td>
                          {checked && (
                            <Input
                              type="number"
                              step="0.01"
                              className="w-32"
                              value={allocs[inv.id]}
                              onChange={(e) => setAllocs({ ...allocs, [inv.id]: e.target.value })}
                            />
                          )}
                        </td>
                      </tr>
                    )
                  })}
                  {invoiceOptions.length === 0 && (
                    <tr><td colSpan={6} className="px-3 py-3 text-muted-foreground">
                      无可关联专票：需先在进项发票台账上传供应商发票、确认其为增值税专用发票且状态已确认；普票/待确认发票不能关联抵扣。
                    </td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {preview && (
            <p className="text-sm">
              预览（保存时服务端重算）：可抵扣税额 ¥{money(preview.deductible)}；出口折人民币{' '}
              {preview.cny === null ? '—（缺金额/汇率）' : `¥${money(preview.cny)}`}；应退估算{' '}
              <span className="font-medium">
                {preview.estimated === null ? '暂无（缺专票/汇率/退税率）' : `¥${money(preview.estimated)}`}
              </span>
              （估算，以税务机关核定为准）
            </p>
          )}
          <div className="flex gap-2">
            <Button disabled={busy} onClick={submitEdit}>保存</Button>
            <Button variant="outline" disabled={busy} onClick={() => { setEditing(null); setForm(null) }}>
              取消
            </Button>
          </div>
        </section>
      )}

      <section id="rebate-records" className="scroll-mt-24 space-y-2">
        <h2 className="text-lg font-semibold">退税记录</h2>
        <div className="overflow-x-auto rounded-lg border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="px-3 py-2">订单 / 批次</th><th className="pr-3">报关单号 / 合同号</th>
                <th className="pr-3">出口</th><th className="pr-3">可抵扣 / 应退估算</th>
                <th className="pr-3">状态</th><th className="pr-3">到账 / 代理费</th>
                <th className="pr-3">提示</th><th>操作</th>
              </tr>
            </thead>
            <tbody>
              {data.records.map((r) => (
                <tr
                  key={r.id}
                  className={`border-b align-top ${
                    r.urgency === 'overdue'
                      ? 'bg-red-50 text-red-700 dark:bg-red-950/30'
                      : r.urgency === 'warn'
                        ? 'bg-amber-50 dark:bg-amber-950/30'
                        : r.status === 'exception'
                          ? 'bg-red-50 dark:bg-red-950/30'
                          : ''
                  }`}
                >
                  <td className="px-3 py-2">
                    <Link href={`/orders/${r.orderId}`} className="underline">{r.orderCode}</Link>
                    <div className="text-xs text-muted-foreground">
                      {r.orderTitle} · {r.customerName} · {r.shipmentCode}
                    </div>
                  </td>
                  <td className="pr-3">
                    {r.customsNo ?? <span className="text-amber-600">未填</span>}
                    <div className="text-xs text-muted-foreground">{r.contractNo ?? '—'}</div>
                  </td>
                  <td className="pr-3">
                    {r.exportDate ?? '未填'}
                    {r.daysSinceExport !== null && r.status === 'pending' && (
                      <div className="text-xs">出口后 {r.daysSinceExport} 天</div>
                    )}
                    <div className="text-xs text-muted-foreground">
                      {r.currency} {money(r.exportAmountCents)}
                      {r.exportCnyCents !== null ? ` ≈ ¥${money(r.exportCnyCents)}` : ''}
                    </div>
                  </td>
                  <td className="pr-3">
                    ¥{money(r.deductibleTaxCents)} /{' '}
                    <span className="font-medium">
                      {r.estimatedRebateCents === null ? '暂无估算（缺专票/汇率/退税率，点编辑补齐）' : `¥${money(r.estimatedRebateCents)}`}
                    </span>
                    <div className="text-xs text-muted-foreground">
                      退税率 {r.rebateRate === null ? '未填' : `${(r.rebateRate * 100).toFixed(2)}%`}
                      {r.hsCode ? ` · HS ${r.hsCode}` : ''} · 专票 {r.links.length} 张
                    </div>
                  </td>
                  <td className="pr-3">
                    {REBATE_STATUS_LABELS[r.status]}
                    {r.urgency === 'overdue' && <div className="text-xs font-medium">超期未申报</div>}
                    {r.urgency === 'warn' && <div className="text-xs text-amber-600">待申报提醒</div>}
                    <div className="text-xs text-muted-foreground">
                      {r.declaredOn ? `申报 ${r.declaredOn}` : ''}
                      {r.reviewedOn ? ` · 审核 ${r.reviewedOn}` : ''}
                    </div>
                  </td>
                  <td className="pr-3">
                    {r.receivedOn ? `${r.receivedOn} ¥${money(r.receivedAmountCents)}` : '—'}
                    <div className="text-xs text-muted-foreground">代理费 ¥{money(r.agentFeeCents)}</div>
                  </td>
                  <td className="pr-3 text-xs">
                    {r.warnings.map((w) => (
                      <div key={w} className="text-amber-600">{w}</div>
                    ))}
                    {r.note && <div>备注：{r.note}</div>}
                  </td>
                  <td className="whitespace-nowrap">
                    <Button variant="outline" size="sm" disabled={busy} onClick={() => startEdit(r)}>
                      编辑
                    </Button>{' '}
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => call(`/api/tax-rebates/${r.id}`, 'DELETE')}
                    >
                      删除
                    </Button>
                  </td>
                </tr>
              ))}
              {data.records.length === 0 && (
                <tr><td colSpan={8} className="px-3 py-4 text-muted-foreground">
                  暂无退税记录：先在发货批次生成出口单证，再到上方“从出口单证生成退税记录”选批次生成；生成后在这里编辑、关联进项专票并流转申报状态。若已生成过，请检查页面上方筛选。
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
        {data.deletedRecords.length > 0 && (
          <p className="text-sm text-muted-foreground">
            已删除：
            {data.deletedRecords.map((r) => (
              <span key={r.id} className="ml-2">
                {r.orderCode}（{REBATE_STATUS_LABELS[r.status]}）
                <Button
                  variant="outline"
                  size="sm"
                  className="ml-1"
                  disabled={busy}
                  onClick={() => call(`/api/tax-rebates/${r.id}?restore=1`, 'DELETE')}
                >
                  恢复
                </Button>
              </span>
            ))}
          </p>
        )}
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section id="rebate-settings" className="scroll-mt-24 rounded-lg border bg-card p-4 space-y-3">
          <h2 className="text-lg font-semibold">退税设置</h2>
          <div className="flex flex-wrap items-end gap-3">
            {field('全局默认退税率 %',
              <Input type="number" step="0.01" min="0" max="100" className="w-28" value={settingsForm.defaultRatePct}
                onChange={(e) => setSettingsForm({ ...settingsForm, defaultRatePct: e.target.value })} />)}
            {field('待申报标黄（出口后天数）',
              <Input type="number" min="1" className="w-28" value={settingsForm.warnDays}
                onChange={(e) => setSettingsForm({ ...settingsForm, warnDays: e.target.value })} />)}
            {field('待申报标红（出口后天数）',
              <Input type="number" min="2" className="w-28" value={settingsForm.overdueDays}
                onChange={(e) => setSettingsForm({ ...settingsForm, overdueDays: e.target.value })} />)}
            <Button
              disabled={busy}
              onClick={() =>
                call('/api/tax-rebates/settings', 'PUT', {
                  defaultRebateRate: Number(settingsForm.defaultRatePct) / 100,
                  warnDays: Number(settingsForm.warnDays),
                  overdueDays: Number(settingsForm.overdueDays),
                })
              }
            >
              保存设置
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">
            默认退税率仅在 HS 维护表无匹配时带入新记录；改设置不回改已有记录的退税率。
            阈值即时影响列表标黄/标红与首页提醒。
          </p>
        </section>

        <section className="rounded-lg border bg-card p-4 space-y-3">
          <h2 className="text-lg font-semibold">HS 退税率维护</h2>
          <div className="flex flex-wrap items-end gap-3">
            {field('HS 编码（4–13 位）',
              <Input className="w-36" value={rateForm.hsCode} onChange={(e) => setRateForm({ ...rateForm, hsCode: e.target.value })} />)}
            {field('商品名（可选）',
              <Input className="w-36" value={rateForm.productName} onChange={(e) => setRateForm({ ...rateForm, productName: e.target.value })} />)}
            {field('退税率 %',
              <Input type="number" step="0.01" min="0" max="100" className="w-24" value={rateForm.ratePct}
                onChange={(e) => setRateForm({ ...rateForm, ratePct: e.target.value })} />)}
            <Button
              disabled={busy || !rateForm.hsCode || !rateForm.ratePct}
              onClick={async () => {
                if (
                  await call('/api/tax-rebates/settings', 'POST', {
                    hsCode: rateForm.hsCode,
                    productName: rateForm.productName || null,
                    rebateRate: Number(rateForm.ratePct) / 100,
                    note: rateForm.note || null,
                  })
                ) {
                  setRateForm({ hsCode: '', productName: '', ratePct: '', note: '' })
                }
              }}
            >
              保存税率
            </Button>
          </div>
          <ul className="space-y-1 text-sm">
            {data.rates.map((r) => (
              <li key={r.id} className="flex items-center gap-2">
                <span className="font-mono">{r.hsCode}</span>
                <span>{r.productName ?? ''}</span>
                <span className="font-medium">{(r.rebateRate * 100).toFixed(2)}%</span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => call(`/api/tax-rebates/settings?id=${r.id}`, 'DELETE')}
                >
                  删除
                </Button>
              </li>
            ))}
            {data.rates.length === 0 && (
              <li className="text-muted-foreground">暂无 HS 税率：新记录将用左侧全局默认退税率；如各商品税率不同，请在此按 HS 编码维护后再生成记录。</li>
            )}
          </ul>
          <p className="text-sm text-muted-foreground">
            生成记录时按单证首行 HS 编码最长前缀匹配（如维护 9504 可匹配 950490…）。
          </p>
        </section>
      </div>
    </div>
  )
}
