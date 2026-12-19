'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { invoiceLineCents, invoiceTotalAmount } from '@/lib/invoice-contract'
import { toCnUpperMoney } from '@/lib/money-cn'

type SupplierLite = { id: string; code: string; name: string }

type CatalogItem = { name: string; default_unit: string | null; usage_count: number }

type InvoiceApiLine = {
  itemName: string
  unit: string | null
  quantity: number
  unitPrice: number
  lineSubtotal: number
  remark: string | null
  cardsPerSet?: number | null
  cardTotal?: number | null
}

type InvoiceApi = {
  id: string
  invoiceDate: string
  currency: string
  orderNo?: string | null
  memo?: string | null
  lines: InvoiceApiLine[]
  contract?: { contentJson?: Record<string, unknown>; contentHtml?: string | null }
}

type Line = {
  id: string
  itemName: string
  unit: string
  quantity: string
  unitPrice: string
  remark: string
  contractSpec: string
  contractProductName: string
  cardsPerSet: number | null
  cardTotal: number | null
}

const BUYER_NAME_FIXED = '宁波皓驰进出口贸易有限公司'

function uid() {
  return `${Date.now()}_${Math.random().toString(16).slice(2)}`
}

function parseNum(s: string): number | null {
  const t = s.trim()
  if (!t) return null
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}

export function ShipmentInvoiceEditor({
  shipmentId,
  suppliers,
}: {
  shipmentId: string
  suppliers: SupplierLite[]
}) {
  const [supplierId, setSupplierId] = useState<string>(suppliers[0]?.id ?? '')
  const [invoiceId, setInvoiceId] = useState<string | null>(null)
  const [invoiceDate, setInvoiceDate] = useState<string>('')
  const [currency, setCurrency] = useState<string>('CNY')
  const [orderNo, setOrderNo] = useState<string>('')
  const [memo, setMemo] = useState<string>('')
  const [lines, setLines] = useState<Line[]>(() => [
    {
      id: uid(),
      itemName: '',
      unit: '',
      quantity: '',
      unitPrice: '',
      remark: '',
      contractSpec: '',
      contractProductName: '',
      cardsPerSet: null,
      cardTotal: null,
    },
  ])
  const [contractNo, setContractNo] = useState<string>('')
  const [signedAt, setSignedAt] = useState<string>('')
  const [contractConfirmed, setContractConfirmed] = useState(false)

  const [loading, setLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  // autocomplete state
  const [activeRowId, setActiveRowId] = useState<string | null>(null)
  const [catalog, setCatalog] = useState<CatalogItem[]>([])
  const [catalogOpen, setCatalogOpen] = useState(false)
  const lastQueryRef = useRef<string>('')
  const debounceRef = useRef<number | null>(null)

  useEffect(() => {
    if (!supplierId) return
    let alive = true
    async function run() {
      setLoading(true)
      try {
        const r = await fetch(`/api/shipments/${shipmentId}/web-invoice?supplierId=${supplierId}`, { cache: 'no-store' })
        const j = (await r.json()) as { ok: boolean; invoice: InvoiceApi | null }
        if (!alive) return
        if (j.ok && j.invoice) {
          setInvoiceId(typeof j.invoice.id === 'string' ? j.invoice.id : null)
          setInvoiceDate(j.invoice.invoiceDate ?? '')
          setCurrency(j.invoice.currency ?? 'CNY')
          setOrderNo(j.invoice.orderNo ?? '')
          setMemo(j.invoice.memo ?? '')
          const cj = (j.invoice.contract?.contentJson ?? {}) as Record<string, unknown>
          setContractNo(typeof cj.contractNo === 'string' ? (cj.contractNo as string) : '')
          setSignedAt(typeof cj.signedAt === 'string' ? (cj.signedAt as string) : '')
          setContractConfirmed(!!cj.confirmedAt)
          setLines(
            (Array.isArray(j.invoice.lines) ? j.invoice.lines : []).map((ln) => ({
              id: uid(),
              itemName: String(ln.itemName ?? ''),
              unit: String(ln.unit ?? ''),
              quantity: String(ln.quantity ?? ''),
              unitPrice: String(ln.unitPrice ?? ''),
              remark: String(ln.remark ?? ''),
              contractSpec: String(ln.itemName ?? ''),
              contractProductName: String(ln.itemName ?? ''),
              cardsPerSet: typeof ln.cardsPerSet === 'number' ? ln.cardsPerSet : null,
              cardTotal: typeof ln.cardTotal === 'number' ? ln.cardTotal : null,
            })) || [],
          )
        } else {
          setInvoiceId(null)
          setInvoiceDate('')
          setCurrency('CNY')
          setOrderNo('')
          setMemo('')
          setLines([
            {
              id: uid(),
              itemName: '',
              unit: '',
              quantity: '',
              unitPrice: '',
              remark: '',
              contractSpec: '',
              contractProductName: '',
              cardsPerSet: null,
              cardTotal: null,
            },
          ])
          setContractNo('')
          setSignedAt('')
          setContractConfirmed(false)
        }
      } catch (e) {
        toast.error('加载失败', { description: (e as Error).message })
      } finally {
        if (alive) setLoading(false)
      }
    }
    run()
    return () => {
      alive = false
    }
  }, [shipmentId, supplierId])

  const totals = useMemo(() => {
    // 与服务端同一口径：整数分精确运算，行小计之和 = 总计
    const amountIncTax = invoiceTotalAmount(
      lines.map((ln) => ({
        quantity: parseNum(ln.quantity) ?? 0,
        unitPrice: parseNum(ln.unitPrice) ?? 0,
      })),
    )
    return {
      amountIncTax,
      amountIncTaxCnUpper: toCnUpperMoney(amountIncTax),
    }
  }, [lines])

  const canSubmit = !loading && !submitting && !!supplierId && lines.some((l) => l.itemName.trim())

  function updateLineWithInvoiceSync(id: string, patch: Partial<Line>) {
    setLines((prev) =>
      prev.map((l) => {
        if (l.id !== id) return l
        const next = { ...l, ...patch }
        if (patch.itemName !== undefined) {
          const oldName = l.itemName
          const newName = patch.itemName
          if (!l.contractSpec || l.contractSpec.trim() === '' || l.contractSpec === oldName) {
            next.contractSpec = newName
          }
          if (!l.contractProductName || l.contractProductName.trim() === '' || l.contractProductName === oldName) {
            next.contractProductName = newName
          }
        }
        if (!next.contractSpec) next.contractSpec = next.itemName
        if (!next.contractProductName) next.contractProductName = next.itemName
        return next
      }),
    )
  }

  function addLine() {
    setLines((prev) => [
      ...prev,
      {
        id: uid(),
        itemName: '',
        unit: '',
        quantity: '',
        unitPrice: '',
        remark: '',
        contractSpec: '',
        contractProductName: '',
        cardsPerSet: null,
        cardTotal: null,
      },
    ])
  }

  function removeLine(id: string) {
    setLines((prev) => (prev.length <= 1 ? prev : prev.filter((l) => l.id !== id)))
  }

  async function fetchCatalog(query: string) {
    const q = query.trim()
    lastQueryRef.current = q
    if (!q) {
      setCatalog([])
      return
    }
    const r = await fetch(`/api/invoice-item-catalog?query=${encodeURIComponent(q)}&limit=10`, { cache: 'no-store' })
    const j = (await r.json()) as { ok: boolean; items?: CatalogItem[] }
    if (lastQueryRef.current !== q) return
    setCatalog(Array.isArray(j.items) ? j.items : [])
  }

  function onItemNameChange(rowId: string, value: string) {
    updateLineWithInvoiceSync(rowId, { itemName: value })
    setActiveRowId(rowId)
    setCatalogOpen(true)
    if (debounceRef.current) window.clearTimeout(debounceRef.current)
    debounceRef.current = window.setTimeout(() => {
      fetchCatalog(value).catch(() => setCatalog([]))
    }, 150)
  }

  function chooseCatalogItem(rowId: string, item: CatalogItem) {
    updateLineWithInvoiceSync(rowId, {
      itemName: item.name,
      unit: item.default_unit ?? '',
    })
    setCatalogOpen(false)
  }

  async function handleSubmit() {
    if (!canSubmit) return
    setSubmitting(true)
    try {
      const payload = {
        supplierId,
        invoiceDate: invoiceDate || null,
        currency: currency || null,
        orderNo: orderNo.trim() || null,
        memo: memo.trim() || null,
        lines: lines
          .map((l) => ({
            itemName: l.itemName.trim(),
            unit: l.unit.trim() || null,
            quantity: parseNum(l.quantity) ?? NaN,
            unitPrice: parseNum(l.unitPrice) ?? NaN,
            remark: l.remark.trim() || null,
          }))
          .filter((l) => l.itemName),
        contractJson: {
          version: 1,
          title: '出口产品供需合同',
          contractNo: contractNo.trim(),
          signedAt: signedAt || invoiceDate || new Date().toISOString().slice(0, 10),
          demandSide: { name: BUYER_NAME_FIXED },
          supplySide: { supplierId },
          lines: lines
            .map((l) => {
              const qty = parseNum(l.quantity) ?? 0
              const up = parseNum(l.unitPrice) ?? 0
              const total = invoiceLineCents(qty, up) / 100
              return {
                spec: l.contractSpec.trim() || l.itemName.trim(),
                productName: l.contractProductName.trim() || l.itemName.trim(),
                quantity: qty,
                unit: l.unit.trim() || '件',
                unitPriceIncTax: up,
                lineTotal: total,
              }
            })
            .filter((x) => x.productName),
          totalAmount: totals.amountIncTax,
          confirmedAt: contractConfirmed ? new Date().toISOString() : null,
        },
        contractHtml: null,
      }

      const r = await fetch(`/api/shipments/${shipmentId}/web-invoice`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const j = (await r.json()) as {
        ok: boolean
        invoice?: InvoiceApi
        errors?: Array<{ path: string[]; message: string }>
      }
      if (!j.ok) {
        toast.error('保存失败', {
          description: (j.errors ?? []).slice(0, 3).map((e) => `· ${e.path.join('.')}: ${e.message}`).join('\n') || '请检查输入',
        })
        return
      }
      if (typeof j.invoice?.id === 'string') setInvoiceId(j.invoice.id)
      toast.success('发票已保存')
    } catch (e) {
      toast.error('保存失败', { description: (e as Error).message })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-12 gap-4">
        <div className="col-span-12 md:col-span-6 space-y-1.5">
          <Label className="text-xs">购货单位（固定）</Label>
          <Input value={BUYER_NAME_FIXED} readOnly />
        </div>
        <div className="col-span-12 md:col-span-6 space-y-1.5">
          <Label className="text-xs">
            销货方（供应商）<span className="text-destructive"> *</span>
          </Label>
          <Select value={supplierId} onValueChange={setSupplierId}>
            <SelectTrigger className="w-full">
              <SelectValue placeholder="选择供应商" />
            </SelectTrigger>
            <SelectContent>
              {suppliers.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  <span className="font-mono text-xs text-muted-foreground mr-2">{s.code}</span>
                  {s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="col-span-6 md:col-span-3 space-y-1.5">
          <Label className="text-xs">开票日期</Label>
          <Input type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} />
        </div>
        <div className="col-span-6 md:col-span-3 space-y-1.5">
          <Label className="text-xs">币种</Label>
          <Select value={currency} onValueChange={setCurrency}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {['CNY', 'USD', 'EUR', 'JPY', 'GBP'].map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="col-span-12 md:col-span-6 flex items-end justify-end gap-2 flex-wrap">
          {invoiceId && (
            <>
              <Button type="button" variant="outline" asChild>
                <a href={`/api/invoices/${invoiceId}/export?format=docx&type=invoice`}>Word（发票）</a>
              </Button>
              <Button type="button" variant="outline" asChild>
                <a href={`/invoices/${invoiceId}/print?type=invoice`} target="_blank" rel="noreferrer">
                  打印 / PDF（开票信息）
                </a>
              </Button>
              <Button type="button" variant="outline" asChild disabled={!contractConfirmed}>
                <a
                  href={contractConfirmed ? `/api/invoices/${invoiceId}/export?format=docx&type=contract` : '#'}
                  aria-disabled={!contractConfirmed}
                  onClick={(e) => {
                    if (!contractConfirmed) e.preventDefault()
                  }}
                >
                  Word（已确认合同）
                </a>
              </Button>
              <Button type="button" variant="outline" asChild disabled={!contractConfirmed}>
                <a
                  href={contractConfirmed ? `/invoices/${invoiceId}/print?type=contract` : '#'}
                  target="_blank"
                  rel="noreferrer"
                  aria-disabled={!contractConfirmed}
                  onClick={(e) => {
                    if (!contractConfirmed) e.preventDefault()
                  }}
                >
                  打印 / PDF（已确认合同）
                </a>
              </Button>
            </>
          )}
          <Button type="button" variant="outline" onClick={addLine}>
            <Plus className="size-4" />
            新增行
          </Button>
          <Button type="button" onClick={handleSubmit} disabled={!canSubmit}>
            {submitting && <Loader2 className="size-4 animate-spin" />}
            保存
          </Button>
        </div>
      </div>

      <div className="relative">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-[280px]">货物或应税劳务名称</TableHead>
              <TableHead className="w-[90px]">单位</TableHead>
              <TableHead className="w-[120px] text-right">数量</TableHead>
              <TableHead className="w-[140px] text-right">单价</TableHead>
              <TableHead className="w-[140px] text-right">行小计</TableHead>
              <TableHead>备注</TableHead>
              <TableHead className="w-[80px]" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {lines.map((l) => (
              <TableRow key={l.id} className="align-top">
                <TableCell className="relative">
                  <Input
                    value={l.itemName}
                    onFocus={() => {
                      setActiveRowId(l.id)
                      setCatalogOpen(true)
                      fetchCatalog(l.itemName).catch(() => setCatalog([]))
                    }}
                    onChange={(e) => onItemNameChange(l.id, e.target.value)}
                    placeholder="输入后自动补全"
                  />
                </TableCell>
                <TableCell>
                  <Input
                    value={l.unit}
                    onChange={(e) => updateLineWithInvoiceSync(l.id, { unit: e.target.value })}
                    placeholder="如：套/件"
                  />
                </TableCell>
                <TableCell>
                  <Input
                    className="text-right"
                    inputMode="decimal"
                    value={l.quantity}
                    onChange={(e) => updateLineWithInvoiceSync(l.id, { quantity: e.target.value })}
                    placeholder="0"
                  />
                </TableCell>
                <TableCell>
                  <Input
                    className="text-right"
                    inputMode="decimal"
                    value={l.unitPrice}
                    onChange={(e) => updateLineWithInvoiceSync(l.id, { unitPrice: e.target.value })}
                    placeholder="0.00"
                  />
                </TableCell>
                <TableCell>
                  <div className="h-9 flex items-center justify-end tabular-nums text-sm">
                    {(invoiceLineCents(parseNum(l.quantity) ?? 0, parseNum(l.unitPrice) ?? 0) / 100).toFixed(2)}
                  </div>
                </TableCell>
                <TableCell>
                  <Input
                    value={l.remark}
                    onChange={(e) => updateLineWithInvoiceSync(l.id, { remark: e.target.value })}
                    placeholder="选填"
                  />
                </TableCell>
                <TableCell className="text-right">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => removeLine(l.id)}
                    disabled={lines.length <= 1}
                    title="删除行"
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>

        {catalogOpen && activeRowId && catalog.length > 0 && (
          <div
            className="absolute z-20 mt-2 w-[360px] rounded-md border bg-background shadow-md overflow-hidden"
            onMouseLeave={() => setCatalogOpen(false)}
          >
            <div className="px-3 py-2 text-xs text-muted-foreground border-b">已用过的名称（点击选择，单位自动联动）</div>
            <ul className="max-h-60 overflow-auto">
              {catalog.map((it) => (
                <li key={it.name}>
                  <button
                    type="button"
                    className="w-full text-left px-3 py-2 hover:bg-muted/50"
                    onClick={() => chooseCatalogItem(activeRowId, it)}
                  >
                    <div className="text-sm">{it.name}</div>
                    <div className="text-[11px] text-muted-foreground">
                      单位 {it.default_unit ?? '—'} · 使用 {it.usage_count}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <div className="grid grid-cols-12 gap-4">
        <div className="col-span-12 border rounded-md p-4 space-y-1">
          <div className="text-xs text-muted-foreground">价税合计</div>
          <div className="text-2xl font-semibold tabular-nums">
            {currency} {totals.amountIncTax.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
          <div className="text-sm mt-2">
            中文大写：<span className="font-medium">{totals.amountIncTaxCnUpper}</span>
          </div>
          <div className="mt-3 grid grid-cols-12 gap-3">
            <div className="col-span-12 md:col-span-6 space-y-1.5">
              <Label className="text-xs">订单号</Label>
              <Input value={orderNo} onChange={(e) => setOrderNo(e.target.value)} placeholder="用户填写" />
            </div>
            <div className="col-span-12 space-y-1.5">
              <Label className="text-xs">备注</Label>
              <Textarea rows={3} value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="用户填写" />
            </div>
          </div>
        </div>
      </div>

      <div className="border rounded-md p-4 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="text-base font-semibold">合同（发票下方自动生成，可编辑）</div>
          <Button type="button" variant={contractConfirmed ? 'secondary' : 'outline'} onClick={() => setContractConfirmed((v) => !v)}>
            {contractConfirmed ? '已确认' : '未确认'}
          </Button>
        </div>

        <div className="text-center text-lg font-semibold">出口产品供需合同</div>
        <div className="grid grid-cols-12 gap-3 text-sm">
          <div className="col-span-12 md:col-span-6 space-y-1.5">
            <Label className="text-xs">需方（固定）</Label>
            <Input value={BUYER_NAME_FIXED} readOnly />
          </div>
          <div className="col-span-12 md:col-span-6 space-y-1.5">
            <Label className="text-xs">供方（来自供应商）</Label>
            <Input value={suppliers.find((s) => s.id === supplierId)?.name ?? ''} readOnly />
          </div>
          <div className="col-span-12 md:col-span-6 space-y-1.5">
            <Label className="text-xs">合同编号</Label>
            <Input value={contractNo} onChange={(e) => setContractNo(e.target.value)} placeholder="如：8311051-6" />
          </div>
          <div className="col-span-12 md:col-span-6 space-y-1.5">
            <Label className="text-xs">签订时间</Label>
            <Input type="date" value={signedAt} onChange={(e) => setSignedAt(e.target.value)} />
          </div>
        </div>

        <div className="text-sm">
          供需双方本着平等互利、协商一致的原则，签订本合同，以资双方信守执行。
        </div>

        <div className="border rounded-md overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/40">
              <tr>
                <th className="text-left p-2 w-[24%]">产品名称、种类、规格</th>
                <th className="text-center p-2 w-[10%]">图片</th>
                <th className="text-left p-2 w-[12%]">产品名称</th>
                <th className="text-right p-2 w-[8%]">数量</th>
                <th className="text-center p-2 w-[6%]">单位</th>
                <th className="text-right p-2 w-[10%]">卡牌数量（张/套）</th>
                <th className="text-right p-2 w-[10%]">卡牌总数量（张）</th>
                <th className="text-right p-2 w-[10%]">单价（含税）</th>
                <th className="text-right p-2 w-[10%]">总金额</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => {
                const qty = parseNum(l.quantity) ?? 0
                const up = parseNum(l.unitPrice) ?? 0
                const total = invoiceLineCents(qty, up) / 100
                return (
                  <tr key={l.id} className="border-t align-top">
                    <td className="p-2">
                      <Input value={l.contractSpec} onChange={(e) => updateLineWithInvoiceSync(l.id, { contractSpec: e.target.value })} />
                    </td>
                    <td className="p-2 text-center text-muted-foreground">—</td>
                    <td className="p-2">
                      <Input
                        value={l.contractProductName}
                        onChange={(e) => updateLineWithInvoiceSync(l.id, { contractProductName: e.target.value })}
                      />
                    </td>
                    <td className="p-2 text-right tabular-nums">{qty}</td>
                    <td className="p-2 text-center">{l.unit.trim() || '件'}</td>
                    <td className="p-2 text-right tabular-nums">{l.cardsPerSet ?? '—'}</td>
                    <td className="p-2 text-right tabular-nums">
                      {l.cardsPerSet === null
                        ? '—'
                        : l.unit.trim() === '张'
                          ? qty
                          : qty * l.cardsPerSet}
                    </td>
                    <td className="p-2 text-right tabular-nums">{up.toFixed(2)}</td>
                    <td className="p-2 text-right tabular-nums">{total.toFixed(2)}</td>
                  </tr>
                )
              })}
              <tr className="border-t">
                <td className="p-2 text-center font-medium" colSpan={8}>
                  总计：
                </td>
                <td className="p-2 text-right tabular-nums font-medium">{totals.amountIncTax.toFixed(2)}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="text-sm space-y-1">
          <div>二、商品质量标准：供方按出口产品标准进行制造。（加工）</div>
          <div>三、商品定价条款：商品定价，供需双方商定按以上单价确定价格。如因原料、材料、生产条件发生变化，需要动产品要求，应经供需双方协商，否则，造成损失由违约方承担经济责任。</div>
          <div>四、包装方式及标准：按需方提供的尺码，由供方无偿提供出口包装物（料）</div>
          <div>五、交货方式：工厂装箱</div>
          <div className="pl-4">1.交货时间：20天，货工厂装箱。</div>
          <div className="pl-4">2.运输方式：需方安排运输车辆，供方安排装车贴标</div>
          <div>六、验收标准，方法及提出异议期限：大货完成后通知安排验货，验货通过后方可发货。</div>
          <div>七、付款日期及结算方式：发票后30天内付清全款。</div>
          <div>八、其他约定事项：双方一致同意，协商、调解及向需方所在地法院解决。</div>
        </div>

        <div className="border rounded-md overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/40">
              <tr>
                <th className="text-left p-2 w-1/2">需方：{BUYER_NAME_FIXED}</th>
                <th className="text-left p-2 w-1/2">供方：{suppliers.find((s) => s.id === supplierId)?.name ?? ''}</th>
              </tr>
            </thead>
            <tbody>
              {['地址：', '联系人：', '电话：', '传真：', '', '签字盖章：', '日期：'].map((label) => (
                <tr key={label} className="border-t">
                  <td className="p-2">{label}</td>
                  <td className="p-2">{label}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

// legacy helper removed (contract is now structured & auto-generated)

