'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import type { DraftProduct } from '@/components/forms/ProductDialog'
import { invalidateDictionary } from '@/components/forms/useDictionary'
import { collectDictKeys } from '@/config/accessoryConfig'
import type { Customer } from '@/server/customers'
import { updateOrder } from '@/server/orders'
import { validateOrderDraftAction } from '@/server/order-validation'
import { OrderValidationPanel } from '@/components/forms/OrderValidationPanel'
import type { OrderValidationResult } from '@/lib/order-validation'

import { BomBuilder } from '../../new/BomBuilder'

export function EditOrderForm({
  orderId,
  customers,
  initialCustomerId,
  initialTitle,
  initialPoNumber,
  initialCurrency,
  initialTotalAmount,
  initialExpectedShipDate,
  initialNotes,
  initialProducts,
}: {
  orderId: string
  customers: Customer[]
  initialCustomerId: string
  initialTitle: string
  initialPoNumber: string | null
  initialCurrency: string
  initialTotalAmount: number | null
  initialExpectedShipDate: string | null
  initialNotes: string | null
  initialProducts: DraftProduct[]
}) {
  const router = useRouter()
  const [customerId, setCustomerId] = useState(initialCustomerId)
  const [title, setTitle] = useState(initialTitle)
  const [poNumber, setPoNumber] = useState(initialPoNumber ?? '')
  const [currency, setCurrency] = useState(initialCurrency)
  const [totalAmount, setTotalAmount] = useState(
    initialTotalAmount !== null ? String(initialTotalAmount) : '',
  )
  const [expectedShipDate, setExpectedShipDate] = useState(initialExpectedShipDate ?? '')
  const [notes, setNotes] = useState(initialNotes ?? '')
  const [products, setProducts] = useState<DraftProduct[]>(initialProducts)
  const [submitting, setSubmitting] = useState(false)
  const [validation, setValidation] = useState<OrderValidationResult | null>(null)

  const totalComponents = products.reduce((n, p) => n + p.components.length, 0)
  const canSubmit = customerId && title.trim() && totalComponents > 0 && !submitting

  async function handleSubmit(ackCodes?: string[]) {
    if (!canSubmit) return
    setSubmitting(true)
    try {
      const flat = products.flatMap((p) =>
        p.components.map((c) => ({
          id: c.draftId,
          type: c.type,
          alias: c.alias ?? null,
          values: { ...c.values },
          productGroup: p.draftId,
          productName: p.name,
          productSets: p.sets,
        })),
      )

      if (!ackCodes) {
        const v = await validateOrderDraftAction({
          customerId, orderId, currency,
          totalAmount: totalAmount ? Number(totalAmount) : null,
          expectedShipDate: expectedShipDate || null, components: flat,
        })
        setValidation(v)
        if (v.level !== 'green') return
        ackCodes = []
      }
      const r = await updateOrder({
        orderId,
        customerId,
        title: title.trim(),
        poNumber: poNumber.trim() || null,
        currency,
        totalAmount: totalAmount ? Number(totalAmount) : null,
        expectedShipDate: expectedShipDate || null,
        notes: notes.trim() || null,
        components: flat,
        validationAck: ackCodes,
      })
      if (!r.ok) {
        toast.error(`保存失败 (${r.errors.length})`, {
          description: r.errors.slice(0, 4).map((e) => `· ${e.path.join('.')}: ${e.message}`).join('\n'),
        })
        return
      }
      for (const k of collectDictKeys()) invalidateDictionary(k)
      toast.success('订单已更新')
      router.push(`/orders/${orderId}`)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">订单信息</CardTitle>
          <CardDescription>草稿订单可修改客户、商务字段与 BOM</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-12 gap-4">
            <div className="col-span-12 md:col-span-6 space-y-1.5">
              <Label className="text-xs">
                客户 <span className="text-destructive">*</span>
              </Label>
              <Select value={customerId} onValueChange={setCustomerId}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="选择客户" />
                </SelectTrigger>
                <SelectContent>
                  {customers.length === 0 && (
                    <SelectItem value="__empty__" disabled>
                      暂无客户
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
              <Label className="text-xs">
                订单标题 <span className="text-destructive">*</span>
              </Label>
              <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="标题" maxLength={200} />
            </div>
            <div className="col-span-6 md:col-span-3 space-y-1.5">
              <Label className="text-xs">PO 号</Label>
              <Input value={poNumber} onChange={(e) => setPoNumber(e.target.value)} maxLength={64} />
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
                onChange={(e) => setTotalAmount(e.target.value)}
                placeholder="0.00"
              />
            </div>
            <div className="col-span-6 md:col-span-4 space-y-1.5">
              <Label className="text-xs">预计出货日</Label>
              <Input type="date" value={expectedShipDate} onChange={(e) => setExpectedShipDate(e.target.value)} />
            </div>
            <div className="col-span-12 space-y-1.5">
              <Label className="text-xs">备注</Label>
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={2000} />
            </div>
          </div>
        </CardContent>
      </Card>

      <BomBuilder products={products} onChange={setProducts} customerId={customerId || null} />

      {validation && validation.level !== 'green' && (
        <OrderValidationPanel
          result={validation}
          onConfirmSave={() => handleSubmit(validation.issues.map((i) => i.code))}
          onBackToEdit={() => setValidation(null)}
        />
      )}
      <div className="flex items-center justify-end gap-2 sticky bottom-0 bg-background/80 backdrop-blur py-3 border-t -mx-6 px-6">
        <Button variant="ghost" onClick={() => router.push(`/orders/${orderId}`)}>
          取消
        </Button>
        <Button onClick={() => handleSubmit()} disabled={!canSubmit}>
          {submitting && <Loader2 className="size-4 animate-spin" />}
          保存修改
        </Button>
      </div>
    </div>
  )
}
