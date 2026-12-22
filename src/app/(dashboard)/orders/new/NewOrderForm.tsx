'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { invalidateDictionary } from '@/components/forms/useDictionary'
import { collectDictKeys } from '@/config/accessoryConfig'
import { generateClientId } from '@/lib/client-id'
import type { HistoryProductCard, SmartParseResult } from '@/lib/smart-order-entry'
import {
  ORDER_FILE_CATEGORY_LABELS,
  formatFileSize,
  type OrderFileCategory,
} from '@/lib/order-files'
import type { Customer } from '@/server/customers'
import type { CarryCandidate } from '@/server/order-files'
import { createOrder } from '@/server/orders'
import { validateOrderDraftAction } from '@/server/order-validation'
import { OrderValidationPanel } from '@/components/forms/OrderValidationPanel'
import type { OrderValidationResult } from '@/lib/order-validation'

import { BomBuilder, type DraftProduct } from './BomBuilder'
import { SmartEntryPanel } from './SmartEntryPanel'

export type NewOrderInitial = {
  customerId?: string
  title?: string
  currency?: string
  products?: DraftProduct[]
  /** 复制来源订单号，展示溯源提示 */
  sourceOrderCode?: string
  /** 返单带出文件引用：来源订单与当前版文件候选（默认全选，可取消） */
  carryFromOrderId?: string
  carryCandidates?: CarryCandidate[]
}

export function NewOrderForm({
  customers,
  initial,
}: {
  customers: Customer[]
  initial?: NewOrderInitial
}) {
  const router = useRouter()
  const [customerId, setCustomerId] = useState<string>(initial?.customerId ?? '')
  const [title, setTitle] = useState(initial?.title ?? '')
  const [poNumber, setPoNumber] = useState('')
  const [currency, setCurrency] = useState(initial?.currency ?? 'USD')
  const [totalAmount, setTotalAmount] = useState<string>('')
  const [expectedShipDate, setExpectedShipDate] = useState('')
  const [notes, setNotes] = useState('')
  const [products, setProducts] = useState<DraftProduct[]>(initial?.products ?? [])
  const [submitting, setSubmitting] = useState(false)
  const [validation, setValidation] = useState<OrderValidationResult | null>(null)
  // 智能带入的待确认字段（金额/套数高亮）与来源标注
  const [amountNeedsConfirm, setAmountNeedsConfirm] = useState(false)
  const [annotations, setAnnotations] = useState<string[]>(
    initial?.sourceOrderCode
      ? [`已复制订单 ${initial.sourceOrderCode} 的客户、商品与规格；PO 号、交期、金额已清空，请重新填写并确认套数。`]
      : [],
  )

  const [carryFromOrderId, setCarryFromOrderId] = useState<string | null>(
    initial?.carryFromOrderId ?? null,
  )
  const [carryCandidates, setCarryCandidates] = useState<CarryCandidate[]>(
    initial?.carryCandidates ?? [],
  )
  const [carrySelected, setCarrySelected] = useState<Set<string>>(
    () => new Set((initial?.carryCandidates ?? []).map((c) => c.id)),
  )

  // 控制台 AI 助手草稿交接：?aiDraft=1 时读 sessionStorage 预填，只预填不保存
  const aiDraftAppliedRef = useRef(false)
  useEffect(() => {
    if (aiDraftAppliedRef.current) return
    if (!new URLSearchParams(window.location.search).has('aiDraft')) return
    aiDraftAppliedRef.current = true
    try {
      const raw = sessionStorage.getItem('erp-ai-order-draft')
      sessionStorage.removeItem('erp-ai-order-draft')
      if (!raw) return
      const draft = JSON.parse(raw) as SmartParseResult
      if (draft && typeof draft === 'object' && draft.fields) applyParsed(draft)
    } catch {
      // 草稿损坏/不可用时静默，用户可用智能录入面板重贴文本
    }
  }, [])

  const totalComponents = products.reduce((n, p) => n + p.components.length, 0)
  const canSubmit = customerId && title.trim() && totalComponents > 0 && !submitting

  function applyHistoryCard(card: HistoryProductCard) {
    const draft: DraftProduct = {
      draftId: generateClientId(),
      name: card.productName,
      sets: card.sets ?? 1000,
      components: card.components.map((c) => {
        const values = { ...c.values }
        delete values.sku
        return {
          draftId: generateClientId(),
          type: c.type,
          alias: c.alias ?? undefined,
          values,
        }
      }),
    }
    setProducts((ps) => [...ps, draft])
    if (!title.trim() && card.productName) setTitle(card.productName)
    if (!customerId) setCustomerId(card.customerId)
    if (card.totalAmount != null && !totalAmount) {
      setTotalAmount(String(card.totalAmount))
      setCurrency(card.currency)
      setAmountNeedsConfirm(true)
    }
    setAnnotations((a) => [
      `商品「${card.productName || card.orderTitle}」规格来自历史订单 ${card.orderCode}（${card.orderDate}），套数 ${draft.sets.toLocaleString()} 套与金额请确认${card.stale ? '；该订单超 6 个月，价格可能已变动' : ''}。`,
      ...a,
    ])
    toast.success(`已带入历史商品（来自 ${card.orderCode}），请确认套数与金额`)
    loadCarryCandidates(card.orderId, card.orderCode)
    return draft.draftId
  }

  // 返单文件提示：拉来源订单当前版文件，默认全选引用带入，可取消勾选
  function loadCarryCandidates(orderId: string, orderCode: string) {
    void fetch(`/api/orders/${orderId}/files?current=1`)
      .then((r) => r.json())
      .then((j: { ok?: boolean; files?: Array<Record<string, unknown>> }) => {
        if (!j?.ok || !j.files?.length) return
        const candidates: CarryCandidate[] = j.files.map((f) => ({
          id: String(f.id),
          category: f.category as OrderFileCategory,
          fileName: String(f.fileName),
          version: Number(f.version),
          productName: (f.productName as string | null) ?? null,
          componentId: (f.componentId as string | null) ?? null,
          componentLabel: (f.componentLabel as string | null) ?? null,
          sizeBytes: Number(f.sizeBytes),
          sourceOrderCode: orderCode,
        }))
        setCarryFromOrderId(orderId)
        setCarryCandidates(candidates)
        setCarrySelected(new Set(candidates.map((c) => c.id)))
      })
      .catch(() => undefined)
  }

  function applyParsed(result: SmartParseResult) {
    const f = result.fields
    if (f.customerId) setCustomerId(f.customerId)
    if (f.title) setTitle(f.title)
    if (f.poNumber) setPoNumber(f.poNumber)
    if (f.currency) setCurrency(f.currency)
    if (f.totalAmount != null) {
      setTotalAmount(String(f.totalAmount))
      setAmountNeedsConfirm(true)
    }
    if (f.expectedShipDate) setExpectedShipDate(f.expectedShipDate)
    const draftProducts = result.products?.length
      ? result.products
      : result.product
        ? [result.product]
        : []
    if (draftProducts.length > 0) {
      const drafts: DraftProduct[] = draftProducts.map((prod) => ({
        draftId: generateClientId(),
        name: prod.name,
        sets: prod.sets,
        components: prod.components.map((c) => ({
          draftId: generateClientId(),
          type: c.type,
          alias: c.alias ?? undefined,
          values: { ...c.values },
        })),
      }))
      setProducts((ps) => [...ps, ...drafts])
    }
    const sourceText = Object.entries(result.sources)
      .map(([k, v]) => `${k}=${v}`)
      .join('；')
    setAnnotations((a) => [
      `${result.engine === 'llm' ? 'AI' : '规则'}解析预填完成${result.historyOrderCode ? `，缺失规格参考历史订单 ${result.historyOrderCode}` : ''}。字段来源：${sourceText || '无'}。套数与金额请确认。`,
      ...a,
    ])
  }

  async function handleSubmit(ackCodes?: string[]) {
    if (!canSubmit) return
    setSubmitting(true)
    try {
      // 展开成扁平 component 数组，附带 productGroup / productName 元数据
      const flat = products.flatMap((p) =>
        p.components.map((c) => ({
          type: c.type,
          alias: c.alias ?? null,
          // quantity 永远表示“单套用量”，不再被套数覆盖
          values: { ...c.values },
          productGroup: p.draftId,
          productName: p.name,
          productSets: p.sets,
        })),
      )

      if (!ackCodes) {
        const v = await validateOrderDraftAction({
          customerId, currency,
          totalAmount: totalAmount ? Number(totalAmount) : null,
          expectedShipDate: expectedShipDate || null, components: flat,
        })
        setValidation(v)
        if (v.level !== 'green') return
        ackCodes = []
      }
      const r = await createOrder({
        customerId,
        title: title.trim(),
        poNumber: poNumber.trim() || null,
        currency,
        totalAmount: totalAmount ? Number(totalAmount) : null,
        expectedShipDate: expectedShipDate || null,
        notes: notes.trim() || null,
        components: flat,
        carryFromOrderId: carrySelected.size > 0 ? carryFromOrderId : null,
        carryFileIds: [...carrySelected],
        // 复制订单已手动勾选带入文件：尊重勾选（含全不选），不自动带历史文稿；
        // 智能录入/手动新建未勾选时，服务端按同客户同产品自动带入历史文稿。
        skipAutoCarryArtwork: Boolean(initial?.carryFromOrderId),
        validationAck: ackCodes,
      })
      if (!r.ok) {
        toast.error(`订单创建失败 (${r.errors.length})`, {
          description: r.errors.slice(0, 3).map((e) => `· ${e.path.join('.')}: ${e.message}`).join('\n'),
        })
        return
      }
      // 字典缓存失效，让其他表单刷到新值
      for (const k of collectDictKeys()) invalidateDictionary(k)
      toast.success(`订单已创建：${r.orderCode}`)
      router.push(`/orders/${r.orderId}`)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="space-y-6">
      <SmartEntryPanel
        customerId={customerId}
        existingProductNames={products.map((p) => p.name)}
        onApplyCard={applyHistoryCard}
        onRemoveProduct={(draftId) => setProducts((ps) => ps.filter((p) => p.draftId !== draftId))}
        onApplyParsed={applyParsed}
      />
      {annotations.length > 0 && (
        <ul className="rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs space-y-1">
          {annotations.map((a, i) => (
            <li key={i}>⚠ {a}</li>
          ))}
        </ul>
      )}
      {carryCandidates.length > 0 && (
        <div className="rounded-md border px-3 py-2 text-sm space-y-2">
          <p className="font-medium">
            来源订单当前版文件（{carryCandidates.length}）：勾选的将按游戏/部件对应以引用带入新订单
            （不复制文件，标注来源；上传新版后独立版本链，避免返单用错图稿）
          </p>
          <ul className="space-y-1">
            {carryCandidates.map((c) => (
              <li key={c.id}>
                <label className="flex flex-wrap items-center gap-2">
                  <input
                    type="checkbox"
                    checked={carrySelected.has(c.id)}
                    onChange={(e) =>
                      setCarrySelected((prev) => {
                        const next = new Set(prev)
                        if (e.target.checked) next.add(c.id)
                        else next.delete(c.id)
                        return next
                      })
                    }
                  />
                  <span>{c.fileName}</span>
                  <span className="text-xs text-muted-foreground">
                    {ORDER_FILE_CATEGORY_LABELS[c.category]} · v{c.version} ·{' '}
                    {formatFileSize(c.sizeBytes)} · 来自 {c.sourceOrderCode}
                    {c.productName ? ` · ${c.productName}` : ''}{c.componentLabel ? ` / ${c.componentLabel}` : ' / 未归属'}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      )}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">订单信息</CardTitle>
          <CardDescription>客户、PO、币种、预计出货日</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-12 gap-4">
            <div className="col-span-12 md:col-span-6 space-y-1.5">
              <Label className="text-xs">客户 <span className="text-destructive">*</span></Label>
              <Select value={customerId} onValueChange={setCustomerId}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="选择客户" />
                </SelectTrigger>
                <SelectContent>
                  {customers.length === 0 && (
                    <SelectItem value="__empty__" disabled>
                      暂无客户（请先在数据库种子里添加）
                    </SelectItem>
                  )}
                  {customers.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      <span className="font-mono text-xs text-muted-foreground mr-2">{c.code}</span>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="col-span-12 md:col-span-6 space-y-1.5">
              <Label className="text-xs">订单标题 <span className="text-destructive">*</span></Label>
              <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="例：暗黑桌游 Q3 量产" maxLength={200} />
            </div>
            <div className="col-span-6 md:col-span-3 space-y-1.5">
              <Label className="text-xs">PO 号</Label>
              <Input value={poNumber} onChange={(e) => setPoNumber(e.target.value)} placeholder="客户 PO" maxLength={64} />
            </div>
            <div className="col-span-6 md:col-span-2 space-y-1.5">
              <Label className="text-xs">币种</Label>
              <Select value={currency} onValueChange={setCurrency}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {['USD', 'CNY', 'EUR', 'JPY', 'GBP'].map((c) => (
                    <SelectItem key={c} value={c}>
                      {c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="col-span-6 md:col-span-3 space-y-1.5">
              <Label className="text-xs">订单金额</Label>
              <Input
                type="number"
                step="0.01"
                value={totalAmount}
                onChange={(e) => {
                  setTotalAmount(e.target.value)
                  setAmountNeedsConfirm(false)
                }}
                placeholder="0.00"
                className={amountNeedsConfirm ? 'ring-2 ring-amber-400 bg-amber-50 dark:bg-amber-950/30' : undefined}
              />
              {amountNeedsConfirm && (
                <p className="text-xs text-amber-600">金额为智能带入，请确认</p>
              )}
            </div>
            <div className="col-span-6 md:col-span-4 space-y-1.5">
              <Label className="text-xs">预计出货日</Label>
              <Input
                type="date"
                value={expectedShipDate}
                onChange={(e) => setExpectedShipDate(e.target.value)}
              />
            </div>
            <div className="col-span-12 space-y-1.5">
              <Label className="text-xs">备注</Label>
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={2000} />
            </div>
          </div>
        </CardContent>
      </Card>

      <BomBuilder
        products={products}
        onChange={setProducts}
        customerId={customerId || null}
        onAutoloadSource={(card) => loadCarryCandidates(card.orderId, card.orderCode)}
      />

      {validation && validation.level !== 'green' && (
        <OrderValidationPanel
          result={validation}
          onConfirmSave={() => handleSubmit(validation.issues.map((i) => i.code))}
          onBackToEdit={() => setValidation(null)}
        />
      )}
      <div className="flex items-center justify-end gap-2 sticky bottom-0 bg-background/80 backdrop-blur py-3 border-t -mx-6 px-6">
        <Button variant="ghost" onClick={() => router.push('/orders')}>取消</Button>
        <Button onClick={() => handleSubmit()} disabled={!canSubmit}>
          {submitting && <Loader2 className="size-4 animate-spin" />}
          创建订单
        </Button>
      </div>
    </div>
  )
}
