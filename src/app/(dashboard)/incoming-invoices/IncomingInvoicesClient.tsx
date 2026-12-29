'use client'

import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { FileUp, Pencil, RotateCcw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'

import { FilePreviewButton } from '@/components/file-preview'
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
  type InvoiceKind,
  type ParsedIncomingInvoice,
} from '@/lib/incoming-invoice-parse'
import {
  checkBuyerTitle,
  DEFAULT_COMPANY_NAME,
  type CompanyIdentity,
} from '@/lib/incoming-invoice-validate'
import type { ScoredOrderCandidate } from '@/lib/incoming-invoice-match'
import {
  INVOICE_IMAGE_PRIVACY_NOTICE,
  isInvoiceImageFileName,
} from '@/lib/incoming-invoice-image'
import type { IncomingInvoiceListItem } from '@/server/incoming-invoices'
import { scrollContentToTop } from '@/lib/scroll-content'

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
  taxExempt: boolean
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
  invoiceKind: InvoiceKind
  buyerTitleAck: boolean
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
  pdfSha256: string | null
  company: CompanyIdentity | null
  /** ai_image = 图片 AI 提取（字段标注来源，保存后待确认）；pdf_text = PDF 解析 */
  extractionEngine: 'pdf_text' | 'ai_image' | null
  fieldSources: Record<string, string>
  previewIsImage: boolean
  /** 非空表示编辑已保存发票（走 PUT，不带文件） */
  editingId: string | null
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
    invoiceKind: parsed.invoiceKind,
    buyerTitleAck: false,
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
      taxExempt: l.taxExempt,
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
  summary: { count: number; amountCents: number; taxCents: number; totalCents: number; deductibleTaxCents: number; unknownKindCount: number }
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
    const selected = [...files]
    const hasImage = selected.some((f) => isInvoiceImageFileName(f.name))
    // 图片含税号金额且要发给视觉模型：上传前明示并需管理员确认
    if (hasImage && !window.confirm(INVOICE_IMAGE_PRIVACY_NOTICE)) {
      if (fileInputRef.current) fileInputRef.current.value = ''
      return
    }
    const newItems: QueueItem[] = selected.map((file, i) => ({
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
      pdfSha256: null,
      company: null,
      extractionEngine: null,
      fieldSources: {},
      previewIsImage: isInvoiceImageFileName(file.name),
      editingId: null,
      form: null,
    }))
    setQueue((prev) => [...prev, ...newItems])
    setCurrentKey(newItems[0].key)

    // 逐个解析排队核对
    for (const item of newItems) {
      try {
        const fd = new FormData()
        fd.append('file', item.file)
        if (isInvoiceImageFileName(item.file.name)) fd.append('aiPrivacyAck', '1')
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
        invoiceKind: f.invoiceKind,
        buyerTitleAck: f.buyerTitleAck,
        pdfSha256: item.pdfSha256,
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
          taxRate: l.taxExempt ? 0 : Number(l.taxRatePercent || '0') / 100,
          taxExempt: l.taxExempt,
          amountCents: moneyToCents(l.amountYuan),
          taxCents: moneyToCents(l.taxYuan),
        })),
      }
      let res: Response
      if (item.editingId) {
        res = await fetch(`/api/incoming-invoices/${item.editingId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
      } else {
        const fd = new FormData()
        fd.append('file', item.file)
        fd.append('data', JSON.stringify(payload))
        res = await fetch('/api/incoming-invoices', { method: 'POST', body: fd })
      }
      const data = await res.json()
      if (!data.ok) throw new Error(data.error || '保存失败')
      patchItem(item.key, { status: 'saved' })
      toast.success(
        data.status === 'pending'
          ? `发票 ${f.invoiceNumber} 已保存为待确认，请在台账中确认`
          : `发票 ${f.invoiceNumber} 已保存`,
      )
      router.refresh()
    } catch (e) {
      patchItem(item.key, { status: 'review' })
      toast.error(e instanceof Error ? e.message : '保存失败')
    }
  }

  async function remove(item: IncomingInvoiceListItem) {
    const ok = window.confirm(
      `确定删除发票 ${item.invoiceNumber}？\n销方：${item.sellerName}\n价税合计：¥${centsToYuan(item.totalCents)}\n开票日期：${item.invoiceDate}\n\n软删除：数据与原 PDF 保留，可在「已删除」中恢复。`,
    )
    if (!ok) return
    setDeletingId(item.id)
    try {
      const res = await fetch(`/api/incoming-invoices/${item.id}`, { method: 'DELETE' })
      const data = await res.json()
      if (!data.ok) throw new Error(data.error || '删除失败')
      toast.success('已删除（可恢复）')
      router.refresh()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '删除失败')
    } finally {
      setDeletingId(null)
    }
  }

  async function restore(item: IncomingInvoiceListItem) {
    try {
      const res = await fetch(`/api/incoming-invoices/${item.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'restore' }),
      })
      const data = await res.json()
      if (!data.ok) throw new Error(data.error || '恢复失败')
      toast.success(`发票 ${item.invoiceNumber} 已恢复`)
      router.refresh()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '恢复失败')
    }
  }

  async function startEdit(item: IncomingInvoiceListItem) {
    try {
      const res = await fetch(`/api/incoming-invoices/${item.id}`)
      const data = await res.json()
      if (!data.ok) throw new Error(data.error || '读取失败')
      const d = data.detail
      const key = `edit-${item.id}`
      const form: ReviewForm = {
        invoiceNumber: d.invoiceNumber,
        invoiceDate: d.invoiceDate,
        sellerName: d.sellerName,
        sellerTaxNo: d.sellerTaxNo ?? '',
        buyerName: d.buyerName ?? '',
        buyerTaxNo: d.buyerTaxNo ?? '',
        amountYuan: centsToYuan(d.amountCents),
        taxYuan: centsToYuan(d.taxCents),
        totalYuan: centsToYuan(d.totalCents),
        invoiceType: d.invoiceType,
        invoiceKind: d.invoiceKind,
        buyerTitleAck: d.buyerTitleAck,
        expenseCategory: d.expenseCategory ?? '其他',
        supplierId: d.supplierId ?? '',
        orderId: d.orderId ?? '',
        shipmentId: d.shipmentId ?? '',
        remark: d.remark ?? '',
        lines: d.lines.map((l: Record<string, unknown>) => ({
          itemName: String(l.itemName),
          spec: String(l.spec ?? ''),
          unit: String(l.unit ?? ''),
          quantity: l.quantity !== null && l.quantity !== undefined ? String(l.quantity) : '',
          unitPrice: l.unitPrice !== null && l.unitPrice !== undefined ? String(l.unitPrice) : '',
          taxRatePercent: String(Math.round(Number(l.taxRate) * 10000) / 100),
          taxExempt: Boolean(l.taxExempt),
          amountYuan: centsToYuan(Number(l.amountCents)),
          taxYuan: centsToYuan(Number(l.taxCents)),
        })),
      }
      setQueue((prev) => [
        ...prev.filter((q) => q.key !== key),
        {
          key,
          file: new File([], `编辑 ${item.invoiceNumber}`),
          previewUrl: item.hasPdf ? `/api/incoming-invoices/${item.id}/pdf` : '',
          status: 'review',
          warnings: d.invoiceKind === 'unknown' ? ['发票种类未补录（专票/普票），请核对原票后选择'] : [],
          duplicate: false,
          matchedSupplierName: null,
          supplierMatchBasis: null,
          orderCandidates: [],
          autoMatchedOrderCode: null,
          matchConfidence: null,
          matchBasis: null,
          pdfSha256: null,
          company: null,
          extractionEngine: null,
          fieldSources: {},
          previewIsImage: Boolean(item.sourceMimeType?.startsWith('image/')),
          editingId: item.id,
          form,
        },
      ])
      setCurrentKey(key)
      scrollContentToTop()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '读取失败')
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
  const buyerCheck = f
    ? checkBuyerTitle(f.buyerName, f.buyerTaxNo, current?.company ?? { name: DEFAULT_COMPANY_NAME, taxNo: null })
    : null

  return (
    <div className="space-y-6">
      <Card id="upload-invoice" className="scroll-mt-24">
        <CardHeader>
          <CardTitle className="text-base">上传电子发票 PDF / 发票图片（第一步）</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
              multiple
              className="hidden"
              onChange={(e) => onFiles(e.target.files)}
            />
            <Button type="button" onClick={() => fileInputRef.current?.click()}>
              <FileUp className="size-4" /> 选择 PDF / 图片（可多选）
            </Button>
            <span className="text-sm text-muted-foreground">
              PDF 自动解析预填；JPG/PNG/WebP 图片（≤10MB）由 AI 视觉模型提取，图片含税号金额将发送给模型，仅管理员可用，提取后逐项核对、保存为待确认。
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
              {current.previewIsImage ? (
                // eslint-disable-next-line @next/next/no-img-element -- 本地 blob 原图预览
                <img
                  alt="发票图片预览"
                  src={current.previewUrl}
                  className="max-h-[560px] w-full rounded-md border object-contain"
                />
              ) : (
                <iframe
                  title="发票预览"
                  src={current.previewUrl}
                  className="h-[560px] w-full rounded-md border"
                />
              )}
              <div className="space-y-3">
                {current.extractionEngine === 'ai_image' && (
                  <p className="rounded-md bg-blue-500/10 px-3 py-2 text-sm text-blue-700 dark:text-blue-400">
                    本表单由 AI 从发票图片提取（标注「AI 提取」的字段），请逐项与原图核对；保存后为待确认状态，须在台账再次确认，不会自动确认。
                  </p>
                )}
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
                {buyerCheck?.abnormal && (
                  <div className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
                    <p>⚠ 购方抬头异常：{buyerCheck.reasons.join('；')}</p>
                    <label className="mt-1 flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={f.buyerTitleAck}
                        onChange={(e) => patchForm(current.key, { buyerTitleAck: e.target.checked })}
                      />
                      确认抬头异常仍录入
                    </label>
                  </div>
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
                    {current.fieldSources.invoiceNumber && (
                      <Badge variant="outline" className="ml-1 align-middle text-[10px]">AI 提取</Badge>
                    )}
                    <Input
                      value={f.invoiceNumber}
                      onChange={(e) => patchForm(current.key, { invoiceNumber: e.target.value })}
                    />
                  </label>
                  <label className="text-sm">
                    开票日期
                    {current.fieldSources.invoiceDate && (
                      <Badge variant="outline" className="ml-1 align-middle text-[10px]">AI 提取</Badge>
                    )}
                    <Input
                      type="date"
                      value={f.invoiceDate}
                      onChange={(e) => patchForm(current.key, { invoiceDate: e.target.value })}
                    />
                  </label>
                  <label className="text-sm">
                    销方名称
                    {current.fieldSources.sellerName && (
                      <Badge variant="outline" className="ml-1 align-middle text-[10px]">AI 提取</Badge>
                    )}
                    <Input
                      value={f.sellerName}
                      onChange={(e) => patchForm(current.key, { sellerName: e.target.value })}
                    />
                  </label>
                  <label className="text-sm">
                    销方税号
                    {current.fieldSources.sellerTaxNo && (
                      <Badge variant="outline" className="ml-1 align-middle text-[10px]">AI 提取</Badge>
                    )}
                    <Input
                      value={f.sellerTaxNo}
                      onChange={(e) => patchForm(current.key, { sellerTaxNo: e.target.value })}
                    />
                  </label>
                  <label className="text-sm">
                    购方名称（抬头）
                    {current.fieldSources.buyerName && (
                      <Badge variant="outline" className="ml-1 align-middle text-[10px]">AI 提取</Badge>
                    )}
                    <Input
                      value={f.buyerName}
                      onChange={(e) => patchForm(current.key, { buyerName: e.target.value })}
                    />
                  </label>
                  <label className="text-sm">
                    购方税号
                    {current.fieldSources.buyerTaxNo && (
                      <Badge variant="outline" className="ml-1 align-middle text-[10px]">AI 提取</Badge>
                    )}
                    <Input
                      value={f.buyerTaxNo}
                      onChange={(e) => patchForm(current.key, { buyerTaxNo: e.target.value })}
                    />
                  </label>
                  <label className="text-sm">
                    发票种类
                    {current.fieldSources.invoiceKind && (
                      <Badge variant="outline" className="ml-1 align-middle text-[10px]">AI 提取</Badge>
                    )}
                    <select
                      className={selectClass}
                      value={f.invoiceKind}
                      onChange={(e) => patchForm(current.key, { invoiceKind: e.target.value as InvoiceKind })}
                    >
                      <option value="special">增值税专用发票（可抵扣）</option>
                      <option value="ordinary">普通发票</option>
                      <option value="unknown">未识别/待补录</option>
                    </select>
                  </label>
                  <label className="text-sm">
                    金额（不含税）
                    {current.fieldSources.amountCents && (
                      <Badge variant="outline" className="ml-1 align-middle text-[10px]">AI 提取</Badge>
                    )}
                    <Input
                      value={f.amountYuan}
                      onChange={(e) => patchForm(current.key, { amountYuan: e.target.value })}
                    />
                  </label>
                  <label className="text-sm">
                    税额
                    {current.fieldSources.taxCents && (
                      <Badge variant="outline" className="ml-1 align-middle text-[10px]">AI 提取</Badge>
                    )}
                    <Input
                      value={f.taxYuan}
                      onChange={(e) => patchForm(current.key, { taxYuan: e.target.value })}
                    />
                  </label>
                  <label className="text-sm">
                    价税合计
                    {current.fieldSources.totalCents && (
                      <Badge variant="outline" className="ml-1 align-middle text-[10px]">AI 提取</Badge>
                    )}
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
                    {current.fieldSources.remark && (
                      <Badge variant="outline" className="ml-1 align-middle text-[10px]">AI 提取</Badge>
                    )}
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
                              className="min-w-48"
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
                                  className={field === 'unitPrice' ? 'w-32' : 'w-24'}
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
                  disabled={!isAdmin || current.status === 'saving' || current.duplicate || (buyerCheck?.abnormal && !f.buyerTitleAck)}
                  onClick={() => save(current)}
                >
                  {!isAdmin
                    ? '保存需管理员权限'
                    : current.editingId
                      ? '保存修改'
                      : current.extractionEngine === 'ai_image' ||
                          f.invoiceType === 'expense' || !f.supplierId
                        ? '保存为待确认'
                        : '核对无误，保存'}
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card id="invoice-ledger" className="scroll-mt-24">
        <CardHeader>
          <CardTitle className="text-base">
            台账（{summary.count} 张 · 金额 ¥{centsToYuan(summary.amountCents)} · 税额 ¥
            {centsToYuan(summary.taxCents)} · 可抵扣税额（专票）¥
            {centsToYuan(summary.deductibleTaxCents)} · 价税合计 ¥{centsToYuan(summary.totalCents)}
            {summary.unknownKindCount > 0 && ` · ${summary.unknownKindCount} 张种类待补录`}）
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
                      <div className="flex flex-wrap gap-1">
                        <Badge variant={item.invoiceType === 'supplier' ? 'default' : 'secondary'}>
                          {item.invoiceType === 'supplier' ? '供应商' : '费用'}
                        </Badge>
                        <Badge variant="outline">
                          {item.invoiceKind === 'special' ? '专票' : item.invoiceKind === 'ordinary' ? '普票' : '种类待补录'}
                        </Badge>
                        {item.sourceMimeType?.startsWith('image/') && (
                          <Badge variant="outline">图片AI提取</Badge>
                        )}
                        {item.isRedLetter && <Badge variant="destructive">红字</Badge>}
                        {item.buyerTitleAbnormal && (
                          <Badge variant="outline" className="border-destructive text-destructive">抬头异常</Badge>
                        )}
                        {item.deleted && <Badge variant="secondary">已删除</Badge>}
                      </div>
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
                        <FilePreviewButton
                          src={`/api/incoming-invoices/${item.id}/pdf`}
                          fileName={`${item.invoiceNumber}.${item.sourceMimeType === 'image/jpeg' ? 'jpg' : item.sourceMimeType?.split('/')[1] || 'pdf'}`}
                          mimeType={item.sourceMimeType || 'application/pdf'}
                          label={item.sourceMimeType?.startsWith('image/') ? '原图预览' : 'PDF 预览'}
                        />
                      )}
                    </TableCell>
                    {isAdmin && (
                      <TableCell>
                        <div className="flex items-center gap-1">
                          {!item.deleted && (
                            <Button type="button" size="icon" variant="ghost" onClick={() => startEdit(item)} aria-label="编辑">
                              <Pencil className="size-4" />
                            </Button>
                          )}
                          {item.deleted && (
                            <Button type="button" size="sm" variant="outline" onClick={() => restore(item)}>
                              <RotateCcw className="size-4" /> 恢复
                            </Button>
                          )}
                          {item.status === 'pending' && !item.deleted && (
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
                          {!item.deleted && (
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            disabled={deletingId === item.id}
                          onClick={() => remove(item)}
                          aria-label="删除"
                        >
                            <Trash2 className="size-4" />
                          </Button>
                          )}
                        </div>
                      </TableCell>
                    )}
                  </TableRow>
                ))}
                {items.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={11} className="text-center text-muted-foreground">
                      暂无符合当前筛选的发票记录。若从未录入，请到上方上传电子发票 PDF 或发票图片、核对后保存；若已保存过，请清空页面上方筛选再看。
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
