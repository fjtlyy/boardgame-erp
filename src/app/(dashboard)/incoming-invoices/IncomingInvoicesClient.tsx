'use client'

import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { FileUp, Trash2 } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  centsToYuan,
  moneyToCents,
  type IncomingInvoiceType,
  type ParsedIncomingInvoice,
} from '@/lib/incoming-invoice-parse'
import type { ScoredOrderCandidate } from '@/lib/incoming-invoice-match'
import type { IncomingInvoiceListItem } from '@/server/incoming-invoices'

type Options = {
  suppliers: { id: string; code: string; name: string; tax_registration_no: string | null }[]
  orders: { id: string; code: string; title: string }[]
  shipments: { id: string; code: string; order_code: string }[]
}

type LineForm = {
  itemName: string
  spec: string
  unit: string
  quantity: string
  unitPrice: string
  taxRatePercent: string
  amountYuan: string
  taxYuan: string
}

type ReviewForm = {
  invoiceNumber: string
  invoiceDate: string
  sellerName: string
  sellerTaxNo: string
  buyerName: string
  buyerTaxNo: string
  amountYuan: string
  taxYuan: string
  totalYuan: string
  invoiceType: IncomingInvoiceType
  expenseCategory: string
  supplierId: string
  orderId: string
  shipmentId: string
  remark: string
  lines: LineForm[]
}

type QueueItem = {
  key: string
  file: File
  previewUrl: string
  status: 'parsing' | 'review' | 'saving' | 'saved' | 'error'
  error?: string
  warnings: string[]
  duplicate: boolean
  matchedSupplierName: string | null
  supplierMatchBasis: 'tax_no' | 'name' | null
  orderCandidates: ScoredOrderCandidate[]
  autoMatchedOrderCode: string | null
  matchConfidence: 'strong' | 'weak' | null
  matchBasis: string | null
  form: ReviewForm | null
}

const CATEGORIES = ['办公用品', '运费物流', '差旅交通', '服务费', '房租水电', '设备耗材', '其他']
const selectClass =
  'h-9 rounded-md border border-input bg-background px-2 text-sm w-full'

function formFromParsed(
  parsed: ParsedIncomingInvoice,
  suggestedType: IncomingInvoiceType,
  matchedSupplierId: string | null,
  autoMatchedOrderId: string | null,
): ReviewForm {
  return {
    invoiceNumber: parsed.invoiceNumber ?? '',
    invoiceDate: parsed.invoiceDate ?? '',
    sellerName: parsed.sellerName ?? '',
    sellerTaxNo: parsed.sellerTaxNo ?? '',
    buyerName: parsed.buyerName ?? '',
    buyerTaxNo: parsed.buyerTaxNo ?? '',
    amountYuan: parsed.amountCents !== null ? centsToYuan(parsed.amountCents) : '',
    taxYuan: parsed.taxCents !== null ? centsToYuan(parsed.taxCents) : '',
    totalYuan: parsed.totalCents !== null ? centsToYuan(parsed.totalCents) : '',
    invoiceType: suggestedType,
    expenseCategory: '其他',
    supplierId: matchedSupplierId ?? '',
    orderId: autoMatchedOrderId ?? '',
    shipmentId: '',
    remark: parsed.remark ?? '',
    lines: parsed.lines.map((l) => ({
      itemName: l.itemName,
      spec: l.spec ?? '',
      unit: l.unit ?? '',
      quantity: l.quantity !== null ? String(l.quantity) : '',
      unitPrice: l.unitPrice !== null ? String(l.unitPrice) : '',
      taxRatePercent: String(Math.round(l.taxRate * 10000) / 100),
      amountYuan: centsToYuan(l.amountCents),
      taxYuan: centsToYuan(l.taxCents),
    })),
  }
}

export function IncomingInvoicesClient({
  items,
  summary,
  options,
  isAdmin,
}: {
  items: IncomingInvoiceListItem[]
  summary: { count: number; amountCents: number; taxCents: number; totalCents: number }
  options: Options
  isAdmin: boolean
}) {
  const router = useRouter()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [queue, setQueue] = useState<QueueItem[]>([])
  const [currentKey, setCurrentKey] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  const current = queue.find((q) => q.key === currentKey) ?? queue[0] ?? null

  function patchItem(key: string, patch: Partial<QueueItem>) {
    setQueue((prev) => prev.map((q) => (q.key === key ? { ...q, ...patch } : q)))
  }

  function patchForm(key: string, patch: Partial<ReviewForm>) {
    setQueue((prev) =>
      prev.map((q) =>
        q.key === key && q.form ? { ...q, form: { ...q.form, ...patch } } : q,
      ),
    )
  }

  async function onFiles(files: FileList | null) {
    if (!files?.length) return
    const newItems: QueueItem[] = [...files].map((file, i) => ({
      key: `${Date.now()}-${i}-${file.name}`,
      file,
      previewUrl: URL.createObjectURL(file),
      status: 'parsing',
      warnings: [],
      duplicate: false,
      matchedSupplierName: null,
      supplierMatchBasis: null,
      orderCandidates: [],
      autoMatchedOrderCode: null,
      matchConfidence: null,
      matchBasis: null,
      form: null,
    }))
    setQueue((prev) => [...prev, ...newItems])
    setCurrentKey(newItems[0].key)

    // 逐个解析排队核对
    for (const item of newItems) {
      try {
        const fd = new FormData()
        fd.append('file', item.file)
        const res = await fetch('/api/incoming-invoices/parse', { method: 'POST', body: fd })
        const data = await res.json()
        if (!data.ok) throw new Error(data.error || '解析失败')
        patchItem(item.key, {
          status: 'review',
          warnings: data.parsed.warnings ?? [],
          duplicate: Boolean(data.duplicate),
          matchedSupplierName: data.matchedSupplier?.name ?? null,
          supplierMatchBasis: data.matchedSupplier?.matchBasis ?? null,
          orderCandidates: data.orderMatch?.candidates ?? [],
          autoMatchedOrderCode: data.orderMatch?.autoMatched?.orderCode ?? null,
          matchConfidence: data.orderMatch?.confidence ?? null,
          matchBasis: data.orderMatch?.basis ?? null,
          form: formFromParsed(
            data.parsed,
            data.suggestedType,
            data.matchedSupplier?.id ?? null,
            data.orderMatch?.autoMatched?.orderId ?? null,
          ),
        })
      } catch (e) {
        patchItem(item.key, {
          status: 'error',
          error: e instanceof Error ? e.message : '解析失败',
        })
      }
    }
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  async function save(item: QueueItem) {
    if (!item.form) return
    const f = item.form
    const amountCents = moneyToCents(f.amountYuan)
    const taxCents = moneyToCents(f.taxYuan)
    const totalCents = moneyToCents(f.totalYuan)
    if ([amountCents, taxCents, totalCents].some((n) => Number.isNaN(n))) {
      toast.error('金额格式不正确')
      return
    }
    patchItem(item.key, { status: 'saving' })
    try {
      const payload = {
        invoiceNumber: f.invoiceNumber.trim(),
        invoiceType: f.invoiceType,
        sellerName: f.sellerName.trim(),
        sellerTaxNo: f.sellerTaxNo.trim() || null,
        buyerName: f.buyerName.trim() || null,
        buyerTaxNo: f.buyerTaxNo.trim() || null,
        invoiceDate: f.invoiceDate,
        amountCents,
        taxCents,
        totalCents,
        expenseCategory: f.invoiceType === 'expense' ? f.expenseCategory : null,
        supplierId: f.supplierId || null,
        orderId: f.orderId || null,
        shipmentId: f.shipmentId || null,
        remark: f.remark.trim() || null,
        lines: f.lines.map((l) => ({
          itemName: l.itemName.trim(),
          spec: l.spec.trim() || null,
          unit: l.unit.trim() || null,
          quantity: l.quantity ? Number(l.quantity) : null,
          unitPrice: l.unitPrice ? Number(l.unitPrice) : null,
          taxRate: Number(l.taxRatePercent || '0') / 100,
          amountCents: moneyToCents(l.amountYuan),
          taxCents: moneyToCents(l.taxYuan),
        })),
      }
      const fd = new FormData()
      fd.append('file', item.file)
      fd.append('data', JSON.stringify(payload))
      const res = await fetch('/api/incoming-invoices', { method: 'POST', body: fd })
      const data = await res.json()
      if (!data.ok) throw new Error(data.error || '保存失败')
      patchItem(item.key, { status: 'saved' })
      toast.success(
        f.invoiceType === 'expense'
          ? `发票 ${f.invoiceNumber} 已保存为待确认，请在台账中确认`
          : `发票 ${f.invoiceNumber} 已保存`,
      )
      router.refresh()
    } catch (e) {
      patchItem(item.key, { status: 'review' })
      toast.error(e instanceof Error ? e.message : '保存失败')
    }
  }

  async function remove(id: string, invoiceNumber: string) {
    if (!window.confirm(`确定删除发票 ${invoiceNumber}？原 PDF 附件也会一并删除。`)) return
    setDeletingId(id)
    try {
      const res = await fetch(`/api/incoming-invoices/${id}`, { method: 'DELETE' })
      const data = await res.json()
      if (!data.ok) throw new Error(data.error || '删除失败')
      toast.success('已删除')
      router.refresh()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '删除失败')
    } finally {
      setDeletingId(null)
    }
  }

  const [confirmingId, setConfirmingId] = useState<string | null>(null)

  async function confirm(id: string, invoiceNumber: string) {
    setConfirmingId(id)
    try {
      const res = await fetch(`/api/incoming-invoices/${id}`, { method: 'PATCH' })
      const data = await res.json()
      if (!data.ok) throw new Error(data.error || '确认失败')
      toast.success(`发票 ${invoiceNumber} 已确认`)
      router.refresh()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '确认失败')
    } finally {
      setConfirmingId(null)
    }
  }

  const f = current?.form

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">上传电子发票 PDF</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf"
              multiple
              className="hidden"
              onChange={(e) => onFiles(e.target.files)}
            />
            <Button type="button" onClick={() => fileInputRef.current?.click()}>
              <FileUp className="size-4" /> 选择 PDF（可多选）
            </Button>
            <span className="text-sm text-muted-foreground">
              自动解析预填，核对确认后保存；保存需管理员权限。
            </span>
          </div>

          {queue.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {queue.map((q) => (
                <Button
                  key={q.key}
                  type="button"
                  size="sm"
                  variant={current?.key === q.key ? 'default' : 'outline'}
                  onClick={() => setCurrentKey(q.key)}
                >
                  {q.file.name}
                  {q.status === 'parsing' && '（解析中）'}
                  {q.status === 'saved' && '（已保存）'}
                  {q.status === 'error' && '（失败）'}
                </Button>
              ))}
            </div>
          )}

          {current?.status === 'error' && (
            <p className="text-sm text-destructive">{current.error}</p>
          )}

          {current && f && current.status !== 'saved' && (
            <div className="grid gap-4 lg:grid-cols-2">
              <iframe
                title="发票预览"
                src={current.previewUrl}
                className="h-[560px] w-full rounded-md border"
              />
              <div className="space-y-3">
                {current.duplicate && (
                  <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
                    该发票号码已录入，保存会被拒绝（防重复）。
                  </p>
                )}
                {current.matchedSupplierName ? (
                  <div className="space-y-2 rounded-md bg-muted px-3 py-2 text-sm">
                    <p>
                      销方{current.supplierMatchBasis === 'name' ? '名称' : '税号'}已匹配供应商：
                      {current.matchedSupplierName}，归为供应商发票。
                    </p>
                    {current.autoMatchedOrderCode ? (
                      <p>
                        已{current.matchConfidence === 'strong' ? '自动' : '预选'}匹配订单{' '}
                        {current.autoMatchedOrderCode}（依据：{current.matchBasis}）
                        {current.matchConfidence === 'weak' && '，匹配不确定请核对'}，可修改。
                      </p>
                    ) : (
                      <p className="text-amber-700 dark:text-amber-400">
                        ⚠ 该供应商暂无可关联的订单（无子合同记录），请手动选择关联订单或不关联。
                      </p>
                    )}
                    {current.orderCandidates.length > 1 && (
                      <div className="space-y-1">
                        <p className="text-muted-foreground">候选订单（按匹配度排序）：</p>
                        {current.orderCandidates.map((c) => (
                          <label key={c.orderId} className="flex items-center gap-2">
                            <input
                              type="radio"
                              name={`candidate-${current.key}`}
                              checked={f.orderId === c.orderId}
                              onChange={() => patchForm(current.key, { orderId: c.orderId })}
                            />
                            <span>
                              {c.orderCode} {c.orderTitle}（{c.reasons.join('+')}，匹配分 {c.score}）
                            </span>
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="rounded-md bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-400">
                    未匹配到供应商，已默认为费用发票，请确认。保存后为待确认状态，管理员确认后才转已确认。
                  </p>
                )}
                {current.warnings.length > 0 && (
                  <ul className="rounded-md bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-400">
                    {current.warnings.map((w) => (
                      <li key={w}>⚠ {w}</li>
                    ))}
                  </ul>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <label className="text-sm">
                    发票号码
                    <Input
                      value={f.invoiceNumber}
                      onChange={(e) => patchForm(current.key, { invoiceNumber: e.target.value })}
                    />
                  </label>
                  <label className="text-sm">
                    开票日期
                    <Input
                      type="date"
                      value={f.invoiceDate}
                      onChange={(e) => patchForm(current.key, { invoiceDate: e.target.value })}
                    />
                  </label>
                  <label className="text-sm">
                    销方名称
                    <Input
                      value={f.sellerName}
                      onChange={(e) => patchForm(current.key, { sellerName: e.target.value })}
                    />
                  </label>
                  <label className="text-sm">
                    销方税号
                    <Input
                      value={f.sellerTaxNo}
                      onChange={(e) => patchForm(current.key, { sellerTaxNo: e.target.value })}
                    />
                  </label>
                  <label className="text-sm">
                    金额（不含税）
                    <Input
                      value={f.amountYuan}
                      onChange={(e) => patchForm(current.key, { amountYuan: e.target.value })}
                    />
                  </label>
                  <label className="text-sm">
                    税额
                    <Input
                      value={f.taxYuan}
                      onChange={(e) => patchForm(current.key, { taxYuan: e.target.value })}
                    />
                  </label>
                  <label className="text-sm">
                    价税合计
                    <Input
                      value={f.totalYuan}
                      onChange={(e) => patchForm(current.key, { totalYuan: e.target.value })}
                    />
                  </label>
                  <label className="text-sm">
                    类型
                    <select
                      className={selectClass}
                      value={f.invoiceType}
                      onChange={(e) =>
                        patchForm(current.key, {
                          invoiceType: e.target.value as IncomingInvoiceType,
                        })
                      }
                    >
                      <option value="supplier">供应商发票</option>
                      <option value="expense">费用发票</option>
                    </select>
                  </label>
                  {f.invoiceType === 'expense' ? (
                    <label className="text-sm">
                      费用类别
                      <select
                        className={selectClass}
                        value={f.expenseCategory}
                        onChange={(e) =>
                          patchForm(current.key, { expenseCategory: e.target.value })
                        }
                      >
                        {CATEGORIES.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : (
                    <>
                      <label className="text-sm">
                        关联供应商
                        <select
                          className={selectClass}
                          value={f.supplierId}
                          onChange={(e) => patchForm(current.key, { supplierId: e.target.value })}
                        >
                          <option value="">（不关联）</option>
                          {options.suppliers.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="text-sm">
                        关联订单
                        <select
                          className={selectClass}
                          value={f.orderId}
                          onChange={(e) => patchForm(current.key, { orderId: e.target.value })}
                        >
                          <option value="">（不关联）</option>
                          {options.orders.map((o) => (
                            <option key={o.id} value={o.id}>
                              {o.code} {o.title}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="text-sm">
                        关联发货批次
                        <select
                          className={selectClass}
                          value={f.shipmentId}
                          onChange={(e) => patchForm(current.key, { shipmentId: e.target.value })}
                        >
                          <option value="">（不关联）</option>
                          {options.shipments.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.code}（{s.order_code}）
                            </option>
                          ))}
                        </select>
                      </label>
                    </>
                  )}
                  <label className="text-sm">
                    备注
                    <Input
                      value={f.remark}
                      onChange={(e) => patchForm(current.key, { remark: e.target.value })}
                    />
                  </label>
                </div>

                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>品名</TableHead>
                        <TableHead>数量</TableHead>
                        <TableHead>单价</TableHead>
                        <TableHead>税率%</TableHead>
                        <TableHead>金额</TableHead>
                        <TableHead>税额</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {f.lines.map((line, idx) => (
                        <TableRow key={idx}>
                          <TableCell>
                            <Input
                              value={line.itemName}
                              onChange={(e) => {
                                const lines = [...f.lines]
                                lines[idx] = { ...line, itemName: e.target.value }
                                patchForm(current.key, { lines })
                              }}
                            />
                          </TableCell>
                          {(['quantity', 'unitPrice', 'taxRatePercent', 'amountYuan', 'taxYuan'] as const).map(
                            (field) => (
                              <TableCell key={field}>
                                <Input
                                  className="w-24"
                                  value={line[field]}
                                  onChange={(e) => {
                                    const lines = [...f.lines]
                                    lines[idx] = { ...line, [field]: e.target.value }
                                    patchForm(current.key, { lines })
                                  }}
                                />
                              </TableCell>
                            ),
                          )}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>

                <Button
                  type="button"
                  disabled={!isAdmin || current.status === 'saving' || current.duplicate}
                  onClick={() => save(current)}
                >
                  {!isAdmin
                    ? '保存需管理员权限'
                    : f.invoiceType === 'expense'
                      ? '保存为待确认'
                      : '核对无误，保存'}
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            台账（{summary.count} 张 · 金额 ¥{centsToYuan(summary.amountCents)} · 税额 ¥
            {centsToYuan(summary.taxCents)} · 价税合计 ¥{centsToYuan(summary.totalCents)}）
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>开票日期</TableHead>
                  <TableHead>发票号码</TableHead>
                  <TableHead>类型</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>销方</TableHead>
                  <TableHead>类别/关联</TableHead>
                  <TableHead className="text-right">金额</TableHead>
                  <TableHead className="text-right">税额</TableHead>
                  <TableHead className="text-right">价税合计</TableHead>
                  <TableHead>附件</TableHead>
                  {isAdmin && <TableHead />}
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell>{item.invoiceDate}</TableCell>
                    <TableCell className="font-mono text-xs">{item.invoiceNumber}</TableCell>
                    <TableCell>
                      <Badge variant={item.invoiceType === 'supplier' ? 'default' : 'secondary'}>
                        {item.invoiceType === 'supplier' ? '供应商' : '费用'}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {item.status === 'pending' ? (
                        <Badge variant="outline" className="border-amber-500 text-amber-700 dark:text-amber-400">
                          待确认
                        </Badge>
                      ) : (
                        <Badge variant="secondary">已确认</Badge>
                      )}
                    </TableCell>
                    <TableCell>{item.sellerName}</TableCell>
                    <TableCell>
                      {item.invoiceType === 'expense'
                        ? item.expenseCategory
                        : [item.supplierName, item.orderCode, item.shipmentCode]
                            .filter(Boolean)
                            .join(' / ') || '—'}
                    </TableCell>
                    <TableCell className="text-right">{centsToYuan(item.amountCents)}</TableCell>
                    <TableCell className="text-right">{centsToYuan(item.taxCents)}</TableCell>
                    <TableCell className="text-right">{centsToYuan(item.totalCents)}</TableCell>
                    <TableCell>
                      {item.hasPdf && (
                        <a
                          className="text-sm underline"
                          href={`/api/incoming-invoices/${item.id}/pdf`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          PDF
                        </a>
                      )}
                    </TableCell>
                    {isAdmin && (
                      <TableCell>
                        <div className="flex items-center gap-1">
                          {item.status === 'pending' && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={confirmingId === item.id}
                              onClick={() => confirm(item.id, item.invoiceNumber)}
                            >
                              确认
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            disabled={deletingId === item.id}
                          onClick={() => remove(item.id, item.invoiceNumber)}
                          aria-label="删除"
                        >
                            <Trash2 className="size-4" />
                          </Button>
                        </div>
                      </TableCell>
                    )}
                  </TableRow>
                ))}
                {items.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={11} className="text-center text-muted-foreground">
                      暂无记录，上传电子发票 PDF 开始录入
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
