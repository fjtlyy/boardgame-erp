'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, Package } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogScrollBody,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import type { ComponentAllocation } from '@/server/orders'
import { createShipment } from '@/server/shipments'

import type { ComponentRef } from './OrderActions'
import { formatComponentPieces } from '@/lib/subcontract-allocation'

function clampToMaxInt(raw: string, max: number): { next: string; clamped: boolean } {
  const n = Number(raw)
  if (!Number.isFinite(n)) return { next: '', clamped: false }
  const int = Math.floor(n)
  if (int <= 0) return { next: '', clamped: false }
  if (int > max) return { next: String(max), clamped: true }
  return { next: String(int), clamped: false }
}

type ShipGroup = {
  key: string                // productGroup id 或 `solo:${componentId}`
  isSolo: boolean
  name: string | null
  items: ComponentAllocation[]
  // 同一商品下可发套数取最小 floor(unshipped/perSetQty)
  maxSets: number
}

export function ShipmentDialog({
  orderId,
  allocations,
  componentRefs,
  onClose,
}: {
  orderId: string
  allocations: ComponentAllocation[]
  componentRefs: Record<string, ComponentRef>
  onClose: () => void
}) {
  const router = useRouter()
  const [carrier, setCarrier] = useState('')
  const [trackingNo, setTrackingNo] = useState('')
  const [shipDate, setShipDate] = useState('')
  const [estimatedArrival, setEstimatedArrival] = useState('')
  const [recipient, setRecipient] = useState('')
  const [phone, setPhone] = useState('')
  const [country, setCountry] = useState('')
  const [city, setCity] = useState('')
  const [state, setState] = useState('')
  const [line1, setLine1] = useState('')
  const [zip, setZip] = useState('')
  const [notes, setNotes] = useState('')
  /** 每个 group 的"商品发货套数"输入；散件 group 也用同样结构 */
  const [groupQty, setGroupQty] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)

  const groups = groupShipments(allocations, componentRefs)

  // 把每个 group 的套数 fan-out 成 component 维度的 shipment items
  const items = groups.flatMap((g) => {
    const raw = groupQty[g.key]
    const n = Number(raw)
    if (!Number.isFinite(n) || n <= 0) return []
    return g.items.map((a) => {
      const per = componentRefs[a.componentId]?.perSetQty ?? 1
      return { componentId: a.componentId, quantity: n * per }
    })
  })

  const hasAddress = recipient.trim() || country.trim() || city.trim() || line1.trim()
  const canSubmit = items.length > 0 && hasAddress && !submitting

  async function handleSubmit() {
    if (!canSubmit) return
    setSubmitting(true)
    try {
      const r = await createShipment({
        orderId,
        carrier: carrier.trim() || null,
        trackingNo: trackingNo.trim() || null,
        shipDate: shipDate || null,
        estimatedArrival: estimatedArrival || null,
        notes: notes.trim() || null,
        shipAddress: {
          recipient: recipient.trim() || null,
          phone: phone.trim() || null,
          country: country.trim() || null,
          state: state.trim() || null,
          city: city.trim() || null,
          line1: line1.trim() || null,
          zip: zip.trim() || null,
        },
        items: items.map((it) => ({ ...it, notes: null })),
      })
      if (!r.ok) {
        toast.error('发货失败', {
          description: r.errors.slice(0, 3).map((e) => `· ${e.path.join('.')}: ${e.message}`).join('\n'),
        })
        return
      }
      toast.success(`批次已创建：${r.shipmentCode}（第 ${r.batchNo} 批）`)
      router.refresh()
      onClose()
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>新建发货批次</DialogTitle>
          <DialogDescription>
            按商品整套发货：填一次套数自动展开为同商品下所有配件。散件单独按配件填。
          </DialogDescription>
        </DialogHeader>

        <DialogScrollBody className="space-y-4">
          {/* 物流 */}
          <div>
            <h4 className="text-xs font-medium text-muted-foreground mb-2">物流信息</h4>
            <div className="grid grid-cols-12 gap-4">
              <div className="col-span-6 md:col-span-3 space-y-1.5">
                <Label className="text-xs">承运商</Label>
                <Input value={carrier} onChange={(e) => setCarrier(e.target.value)} placeholder="DHL / FedEx / 顺丰" maxLength={100} />
              </div>
              <div className="col-span-6 md:col-span-3 space-y-1.5">
                <Label className="text-xs">物流号</Label>
                <Input value={trackingNo} onChange={(e) => setTrackingNo(e.target.value)} maxLength={100} />
              </div>
              <div className="col-span-6 md:col-span-3 space-y-1.5">
                <Label className="text-xs">发货日</Label>
                <Input type="date" value={shipDate} onChange={(e) => setShipDate(e.target.value)} />
              </div>
              <div className="col-span-6 md:col-span-3 space-y-1.5">
                <Label className="text-xs">预计到达</Label>
                <Input type="date" value={estimatedArrival} onChange={(e) => setEstimatedArrival(e.target.value)} />
              </div>
            </div>
          </div>

          {/* 收件地址 */}
          <div>
            <h4 className="text-xs font-medium text-muted-foreground mb-2">
              收件地址 <span className="text-destructive">*</span>
            </h4>
            <div className="grid grid-cols-12 gap-4">
              <div className="col-span-6 md:col-span-4 space-y-1.5">
                <Label className="text-xs">收件人</Label>
                <Input value={recipient} onChange={(e) => setRecipient(e.target.value)} maxLength={200} />
              </div>
              <div className="col-span-6 md:col-span-4 space-y-1.5">
                <Label className="text-xs">电话</Label>
                <Input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={50} />
              </div>
              <div className="col-span-6 md:col-span-2 space-y-1.5">
                <Label className="text-xs">国家</Label>
                <Input value={country} onChange={(e) => setCountry(e.target.value)} maxLength={100} placeholder="US / CN / JP" />
              </div>
              <div className="col-span-6 md:col-span-2 space-y-1.5">
                <Label className="text-xs">邮编</Label>
                <Input value={zip} onChange={(e) => setZip(e.target.value)} maxLength={50} />
              </div>
              <div className="col-span-6 md:col-span-3 space-y-1.5">
                <Label className="text-xs">省/州</Label>
                <Input value={state} onChange={(e) => setState(e.target.value)} maxLength={100} />
              </div>
              <div className="col-span-6 md:col-span-3 space-y-1.5">
                <Label className="text-xs">城市</Label>
                <Input value={city} onChange={(e) => setCity(e.target.value)} maxLength={100} />
              </div>
              <div className="col-span-12 md:col-span-6 space-y-1.5">
                <Label className="text-xs">详细地址</Label>
                <Input value={line1} onChange={(e) => setLine1(e.target.value)} maxLength={300} />
              </div>
            </div>
          </div>

          {/* 装箱明细：按商品/散件 */}
          <div>
            <h4 className="text-xs font-medium text-muted-foreground mb-2">装箱明细（按商品填套数）</h4>
            <ul className="space-y-2">
              {groups.map((g) => {
                const value = groupQty[g.key] ?? ''
                const disabled = g.maxSets === 0
                return (
                  <li key={g.key} className="border rounded-md p-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex-1 min-w-0 flex items-center gap-2 flex-wrap">
                        <Package className="size-4 text-muted-foreground" />
                        <span className="font-medium truncate">
                          {g.isSolo ? '散件' : (g.name ?? '未命名商品')}
                        </span>
                        {!g.isSolo && (
                          <Badge variant="secondary" className="text-xs">
                            {g.items.length} 个配件 / 套
                          </Badge>
                        )}
                        <span className="text-xs text-muted-foreground">
                          可发 <strong>{g.maxSets.toLocaleString()}</strong> 套
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Input
                          type="number"
                          min={0}
                          max={g.maxSets}
                          step={1}
                          value={value}
                          placeholder="0"
                          onChange={(e) => {
                            const nextRaw = e.target.value
                            const { next, clamped } = clampToMaxInt(nextRaw, g.maxSets)
                            if (clamped) {
                              toast.message('套数超出可发货上限', {
                                description: `最多可填 ${g.maxSets} 套，已自动调整为 ${g.maxSets}。`,
                              })
                            }
                            setGroupQty((p) => ({ ...p, [g.key]: nextRaw === '' ? '' : next }))
                          }}
                          onBlur={(e) => {
                            const { next, clamped } = clampToMaxInt(e.target.value, g.maxSets)
                            if (clamped) {
                              toast.message('套数超出可发货上限', {
                                description: `最多可填 ${g.maxSets} 套，已自动调整为 ${g.maxSets}。`,
                              })
                            }
                            setGroupQty((p) => ({ ...p, [g.key]: next }))
                          }}
                          className="w-24 text-right"
                          disabled={disabled}
                        />
                        <span className="text-xs text-muted-foreground">套</span>
                      </div>
                    </div>
                    {!g.isSolo && (
                      <ul className="mt-2 pl-6 grid sm:grid-cols-2 gap-1 text-xs text-muted-foreground">
                        {g.items.map((a) => {
                          const ref = componentRefs[a.componentId]
                          const kind = ref?.kindCode ?? a.componentType
                          return (
                          <li key={a.componentId} className="truncate">
                            · {a.alias ?? a.componentType} · 已发 {formatComponentPieces(kind, a.shippedQuantity, ref?.perSetQty)} / {formatComponentPieces(kind, a.bomQuantity, ref?.perSetQty)}
                          </li>
                          )
                        })}
                      </ul>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs">备注</Label>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={2000} />
          </div>
        </DialogScrollBody>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>取消</Button>
          <Button onClick={handleSubmit} disabled={!canSubmit}>
            {submitting && <Loader2 className="size-4 animate-spin" />}
            创建发货批次
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function groupShipments(
  allocations: ComponentAllocation[],
  refs: Record<string, ComponentRef>,
): ShipGroup[] {
  const map = new Map<string, ShipGroup>()
  for (const a of allocations) {
    const ref = refs[a.componentId]
    const g = ref?.productGroup ?? null
    const key = g ?? `__solo__:${a.componentId}`
    const perSet = ref?.perSetQty ?? 1
    const maxSetsForComponent =
      perSet > 0 ? Math.floor(a.unshippedQuantity / perSet) : 0
    let bucket = map.get(key)
    if (!bucket) {
      bucket = {
        key,
        isSolo: !g,
        name: ref?.productName ?? null,
        items: [],
        maxSets: maxSetsForComponent,
      }
      map.set(key, bucket)
    } else {
      bucket.maxSets = Math.min(bucket.maxSets, maxSetsForComponent)
    }
    bucket.items.push(a)
  }
  return Array.from(map.values())
}
