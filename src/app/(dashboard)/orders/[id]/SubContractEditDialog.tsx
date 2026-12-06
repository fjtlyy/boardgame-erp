'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'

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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import type { ComponentAllocation, SubContractRow } from '@/server/orders'
import type { Supplier } from '@/server/supplier-meta'
import { updateSubContractDraft } from '@/server/subcontracts'

import type { ComponentRef } from './OrderActions'

export function SubContractEditDialog({
  orderId,
  sub,
  allocations,
  componentRefs,
  suppliers,
  onClose,
}: {
  orderId: string
  sub: SubContractRow
  allocations: ComponentAllocation[]
  componentRefs: Record<string, ComponentRef>
  suppliers: Supplier[]
  onClose: () => void
}) {
  const router = useRouter()
  const [supplierId, setSupplierId] = useState(sub.supplierId)
  const [amount, setAmount] = useState(sub.amount !== null ? String(sub.amount) : '')
  const [currency, setCurrency] = useState(sub.currency)
  const [expectedDelivery, setExpectedDelivery] = useState(sub.expectedDelivery ?? '')
  const [notes, setNotes] = useState(sub.notes ?? '')
  const [allocSets, setAllocSets] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {}
    for (const it of sub.items) {
      const per = componentRefs[it.componentId]?.perSetQty ?? 1
      const sets = per > 0 ? Math.floor(it.allocatedQuantity / per) : 0
      init[it.componentId] = sets > 0 ? String(sets) : ''
    }
    return init
  })
  const [unitPriceByComponent, setUnitPriceByComponent] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {}
    for (const it of sub.items) {
      if (it.unitPriceIncTax != null && Number.isFinite(it.unitPriceIncTax)) {
        init[it.componentId] = String(it.unitPriceIncTax)
      }
    }
    return init
  })
  const [submitting, setSubmitting] = useState(false)

  const items = useMemo(
    () =>
      Object.entries(allocSets)
        .map(([componentId, raw]) => {
          const sets = Number(raw)
          const per = componentRefs[componentId]?.perSetQty ?? 1
          const pieces = Math.floor(sets * per)
          const upRaw = unitPriceByComponent[componentId]
          const upNum = upRaw !== undefined && upRaw.trim() !== '' ? Number(upRaw) : NaN
          const unitPriceIncTax =
            Number.isFinite(upNum) && upNum >= 0 ? Math.round(upNum * 10000) / 10000 : null
          return { componentId, allocatedQuantity: pieces, unitPriceIncTax, _sets: sets, _per: per }
        })
        .filter((it) => Number.isFinite(it._sets) && it._sets > 0 && it.allocatedQuantity > 0),
    [allocSets, componentRefs, unitPriceByComponent],
  )

  const canSubmit = supplierId && items.length > 0 && !submitting

  async function handleSubmit() {
    if (!canSubmit) return
    setSubmitting(true)
    try {
      const r = await updateSubContractDraft({
        subContractId: sub.id,
        orderId,
        supplierId,
        amount: amount ? Number(amount) : null,
        currency,
        expectedDelivery: expectedDelivery || null,
        notes: notes.trim() || null,
        items: items.map((it) => ({
          componentId: it.componentId,
          allocatedQuantity: it.allocatedQuantity,
          unitPriceIncTax: it.unitPriceIncTax,
          notes: null,
        })),
      })
      if (!r.ok) {
        toast.error('保存失败', {
          description: r.errors.slice(0, 3).map((e) => `· ${e.path.join('.')}: ${e.message}`).join('\n'),
        })
        return
      }
      toast.success('子合同已更新')
      router.refresh()
      onClose()
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>编辑子合同（草稿）</DialogTitle>
          <DialogDescription>
            修改供应商、商务信息或分配。可分配套数 = 当前未分配 + 本子合同原有分配。
          </DialogDescription>
        </DialogHeader>

        <DialogScrollBody className="space-y-4">
          <div className="grid grid-cols-12 gap-4">
            <div className="col-span-12 md:col-span-6 space-y-1.5">
              <Label className="text-xs">承接供应商 <span className="text-destructive">*</span></Label>
              <Select value={supplierId} onValueChange={setSupplierId}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="选择供应商" />
                </SelectTrigger>
                <SelectContent>
                  {suppliers.length === 0 && (
                    <SelectItem value="__empty__" disabled>
                      暂无供应商
                    </SelectItem>
                  )}
                  {suppliers.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      <span className="font-mono text-xs text-muted-foreground mr-2">{s.code}</span>
                      {s.name}
                      <span className="text-xs text-muted-foreground ml-2">({s.category})</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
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
            <div className="col-span-6 md:col-span-4 space-y-1.5">
              <Label className="text-xs">合同金额</Label>
              <Input type="number" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
            </div>
            <div className="col-span-6 md:col-span-4 space-y-1.5">
              <Label className="text-xs">预计交付</Label>
              <Input type="date" value={expectedDelivery} onChange={(e) => setExpectedDelivery(e.target.value)} />
            </div>
            <div className="col-span-12 space-y-1.5">
              <Label className="text-xs">备注</Label>
              <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />
            </div>
          </div>

          <div>
            <Label className="text-xs">分配套数（提交时换算为件数）</Label>
            <div className="mt-2 space-y-3">
              {groupAllocationsForEdit(allocations, componentRefs, sub).map((g) => (
                <div key={g.key} className="border rounded-md">
                  <div className="px-3 py-1.5 bg-muted/40 border-b flex items-center gap-2 text-xs">
                    <span className={`font-medium ${g.isSolo ? 'text-muted-foreground' : ''}`}>
                      {g.isSolo ? '散件' : (g.name ?? '未命名商品')}
                    </span>
                    <span className="text-muted-foreground">· {g.items.length} 个配件</span>
                  </div>
                  <ul className="divide-y">
                    {g.items.map((a) => {
                      const ref = componentRefs[a.componentId]
                      const per = ref?.perSetQty ?? 1
                      const subPieces = sub.items.find((x) => x.componentId === a.componentId)?.allocatedQuantity ?? 0
                      const effectiveUnalloc = a.unallocatedQuantity + subPieces
                      const maxSets = per > 0 ? Math.floor(effectiveUnalloc / per) : 0
                      const value = allocSets[a.componentId] ?? ''
                      const setsNum = Number(value)
                      const pieces = Number.isFinite(setsNum) ? Math.floor(setsNum * per) : 0
                      return (
                        <li key={a.componentId} className="flex flex-wrap items-center gap-3 px-3 py-2">
                          <div className="flex-1 min-w-0">
                            <div className="font-medium truncate">{ref?.alias ?? '（未命名）'}</div>
                            {ref?.sku && <div className="text-[11px] font-mono text-muted-foreground">{ref.sku}</div>}
                            <div className="text-xs text-muted-foreground">
                              类型 {ref?.type ?? a.componentType}
                              {' · '}单套用量 <strong>{per}</strong>
                              {' · '}BOM {a.bomQuantity} 件
                              {' · '}可改分配 <strong>{maxSets}</strong> 套
                              {Number.isFinite(setsNum) && setsNum > 0 && (
                                <>
                                  {' · '}本次约 <strong>{pieces}</strong> 件
                                </>
                              )}
                            </div>
                          </div>
                          <div className="flex items-end gap-2 shrink-0">
                            <div className="space-y-1">
                              <Label className="text-[10px] text-muted-foreground">套数</Label>
                              <Input
                                type="number"
                                min={0}
                                max={maxSets}
                                step={1}
                                value={value}
                                placeholder="0"
                                onChange={(e) => setAllocSets((prev) => ({ ...prev, [a.componentId]: e.target.value }))}
                                className="w-20 text-right"
                                disabled={maxSets === 0}
                              />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-[10px] text-muted-foreground">含税单价/套</Label>
                              <Input
                                type="number"
                                min={0}
                                step="0.0001"
                                value={unitPriceByComponent[a.componentId] ?? ''}
                                placeholder="选填"
                                onChange={(e) =>
                                  setUnitPriceByComponent((prev) => ({
                                    ...prev,
                                    [a.componentId]: e.target.value,
                                  }))
                                }
                                className="w-28 text-right"
                                disabled={maxSets === 0}
                              />
                            </div>
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        </DialogScrollBody>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button onClick={handleSubmit} disabled={!canSubmit}>
            {submitting && <Loader2 className="size-4 animate-spin" />}
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

type AllocGroup = {
  key: string
  name: string | null
  isSolo: boolean
  items: ComponentAllocation[]
}

function groupAllocationsForEdit(
  allocations: ComponentAllocation[],
  refs: Record<string, ComponentRef>,
  sub: SubContractRow,
): AllocGroup[] {
  const subIds = new Set(sub.items.map((x) => x.componentId))
  const map = new Map<string, AllocGroup>()
  for (const a of allocations) {
    if (!subIds.has(a.componentId)) continue
    const ref = refs[a.componentId]
    const g = ref?.productGroup ?? null
    const key = g ?? `__solo__:${a.componentId}`
    let bucket = map.get(key)
    if (!bucket) {
      bucket = { key, name: ref?.productName ?? null, isSolo: !g, items: [] }
      map.set(key, bucket)
    }
    bucket.items.push(a)
  }
  return Array.from(map.values())
}
