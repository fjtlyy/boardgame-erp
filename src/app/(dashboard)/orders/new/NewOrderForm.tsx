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
import { invalidateDictionary } from '@/components/forms/useDictionary'
import { collectDictKeys } from '@/config/accessoryConfig'
import type { Customer } from '@/server/customers'
import { createOrder } from '@/server/orders'

import { BomBuilder, type DraftProduct } from './BomBuilder'

export function NewOrderForm({ customers }: { customers: Customer[] }) {
  const router = useRouter()
  const [customerId, setCustomerId] = useState<string>('')
  const [title, setTitle] = useState('')
  const [poNumber, setPoNumber] = useState('')
  const [currency, setCurrency] = useState('USD')
  const [totalAmount, setTotalAmount] = useState<string>('')
  const [expectedShipDate, setExpectedShipDate] = useState('')
  const [notes, setNotes] = useState('')
  const [products, setProducts] = useState<DraftProduct[]>([])
  const [submitting, setSubmitting] = useState(false)

  const totalComponents = products.reduce((n, p) => n + p.components.length, 0)
  const canSubmit = customerId && title.trim() && totalComponents > 0 && !submitting

  async function handleSubmit() {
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

      const r = await createOrder({
        customerId,
        title: title.trim(),
        poNumber: poNumber.trim() || null,
        currency,
        totalAmount: totalAmount ? Number(totalAmount) : null,
        expectedShipDate: expectedShipDate || null,
        notes: notes.trim() || null,
        components: flat,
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
                onChange={(e) => setTotalAmount(e.target.value)}
                placeholder="0.00"
              />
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

      <BomBuilder products={products} onChange={setProducts} />

      <div className="flex items-center justify-end gap-2 sticky bottom-0 bg-background/80 backdrop-blur py-3 border-t -mx-6 px-6">
        <Button variant="ghost" onClick={() => router.push('/orders')}>取消</Button>
        <Button onClick={handleSubmit} disabled={!canSubmit}>
          {submitting && <Loader2 className="size-4 animate-spin" />}
          创建订单
        </Button>
      </div>
    </div>
  )
}
