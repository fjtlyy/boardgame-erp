'use client'

import { useState } from 'react'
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
import type { ComponentAllocation } from '@/server/orders'
import type { Supplier } from '@/server/supplier-meta'
import { createSubContract } from '@/server/subcontracts'

import {
  groupAllocationsByProduct,
  maxProductSplitSets,
} from '@/lib/product-identity'

import type { ComponentRef } from './OrderActions'

function clampToMaxInt(raw: string, max: number): { next: string; clamped: boolean } {
  const n = Number(raw)
  if (!Number.isFinite(n)) return { next: '', clamped: false }
  const int = Math.floor(n)
  if (int <= 0) return { next: '', clamped: false }
  if (int > max) return { next: String(max), clamped: true }
  return { next: String(int), clamped: false }
}

export function SplitDialog({
  orderId,
  allocations,
  componentRefs,
  suppliers,
  onClose,
}: {
  orderId: string
  allocations: ComponentAllocation[]
  componentRefs: Record<string, ComponentRef>
  suppliers: Supplier[]
  onClose: () => void
}) {
  const router = useRouter()
  const [supplierId, setSupplierId] = useState<string>('')
  const [amount, setAmount] = useState<string>('')
  const [currency, setCurrency] = useState('USD')
  const [expectedDelivery, setExpectedDelivery] = useState('')
  const [notes, setNotes] = useState('')
  // 输入以“套”为单位；提交时按 perSetQty 换算为“件”
  const [allocSets, setAllocSets] = useState<Record<string, string>>({})
  /** 商品级整组外发套数（填了同步到组内全部配件；配件仍可单独改 = 按配件拆分） */
  const [productSets, setProductSets] = useState<Record<string, string>>({})
  /** 含税单价（每套），可选 */
  const [unitPriceByComponent, setUnitPriceByComponent] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)

  const items = Object.entries(allocSets)
    .map(([componentId, raw]) => {
      const sets = Number(raw)
      const per = componentRefs[componentId]?.perSetQty ?? 1
      const pieces = Math.floor(sets * per)
      const upRaw = unitPriceByComponent[componentId]
      const upNum = upRaw !== undefined && upRaw.trim() !== '' ? Number(upRaw) : NaN
      const unitPriceIncTax =
        Number.isFinite(upNum) && upNum >= 0 ? Math.round(upNum * 10000) / 10000 : null
      return {
        componentId,
        allocatedQuantity: pieces,
        unitPriceIncTax,
        _sets: sets,
        _per: per,
      }
    })
    .filter((it) => Number.isFinite(it._sets) && it._sets > 0 && it.allocatedQuantity > 0)

  const canSubmit = supplierId && items.length > 0 && !submitting

  async function handleSubmit() {
    if (!canSubmit) return
    setSubmitting(true)
    try {
      const r = await createSubContract({
        orderId,
        supplierId,
        amount: amount ? Number(amount) : null,
        currency,
        expectedDelivery: expectedDelivery || null,
        notes: notes.trim() || null,
        // DB 仍按“件数”存储与校验
        items: items.map((it) => ({
          componentId: it.componentId,
          allocatedQuantity: it.allocatedQuantity,
          unitPriceIncTax: it.unitPriceIncTax,
          notes: null,
        })),
      })
      if (!r.ok) {
        toast.error('拆单失败', {
          description: r.errors.slice(0, 3).map((e) => `· ${e.path.join('.')}: ${e.message}`).join('\n'),
        })
        return
      }
      toast.success(`子合同已创建：${r.subContractCode}`)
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
          <DialogTitle>新建子合同（拆单）</DialogTitle>
          <DialogDescription>
            优先按商品整组外发：在商品行填套数即带全部配件；展开后也可只填单个配件、不同配件分给不同供应商（逐单创建）。DB 触发器会防止超分配。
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
                    <SelectItem value="__empty__" disabled>暂无供应商</SelectItem>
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
                <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {['USD', 'CNY', 'EUR', 'JPY', 'GBP'].map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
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
            <Label className="text-xs">分配套数（先按商品整组填，或展开按配件填；提交时自动换算为件数）</Label>
            <div className="mt-2 space-y-3">
              {groupAllocationsByProduct(allocations, componentRefs).map((g) => (
                <div key={g.key} className="border rounded-md">
                  <div className="px-3 py-1.5 bg-muted/40 border-b flex flex-wrap items-center gap-2 text-xs">
                    <span className={`font-medium ${g.isSolo ? 'text-muted-foreground' : ''}`}>
                      {g.isSolo ? '散件' : (g.productName ?? '未命名商品')}
                    </span>
                    <span className="text-muted-foreground">
                      · {g.items.length} 个配件
                    </span>
                    {!g.isSolo && (
                      <span className="ml-auto flex items-center gap-1.5">
                        <span className="text-muted-foreground">
                          整商品外发（最多 {maxProductSplitSets(g, componentRefs)} 套）
                        </span>
                        <Input
                          type="number"
                          min={0}
                          max={maxProductSplitSets(g, componentRefs)}
                          step={1}
                          value={productSets[g.key] ?? ''}
                          placeholder="套数"
                          aria-label={`${g.productName ?? '商品'}整组外发套数`}
                          className="w-20 h-7 text-right"
                          disabled={maxProductSplitSets(g, componentRefs) === 0}
                          onChange={(e) => {
                            const maxSets = maxProductSplitSets(g, componentRefs)
                            const { next, clamped } = clampToMaxInt(e.target.value, maxSets)
                            if (clamped) {
                              toast.message('套数超出整组可分配上限', {
                                description: `该商品最多整组外发 ${maxSets} 套（受未分配最少的配件限制），已自动调整。`,
                              })
                            }
                            const value = e.target.value === '' ? '' : next
                            setProductSets((prev) => ({ ...prev, [g.key]: value }))
                            // 同步到组内全部配件；之后单独改某个配件即转为按配件拆分
                            setAllocSets((prev) => {
                              const out = { ...prev }
                              for (const a of g.items) out[a.componentId] = value
                              return out
                            })
                          }}
                        />
                      </span>
                    )}
                  </div>
                  <ul className="divide-y">
                    {g.items.map((a) => {
                      const ref = componentRefs[a.componentId]
                      const per = ref?.perSetQty ?? 1
                      const maxSets = per > 0 ? Math.floor(a.unallocatedQuantity / per) : 0
                      const value = allocSets[a.componentId] ?? ''
                      const setsNum = Number(value)
                      const pieces = Number.isFinite(setsNum) ? Math.floor(setsNum * per) : 0
                      return (
                        <li key={a.componentId} className="flex flex-wrap items-center gap-3 px-3 py-2">
                          <div className="flex-1 min-w-0">
                            <div className="font-medium truncate">{ref?.alias ?? '（未命名）'}</div>
                            {ref?.sku && (
                              <div className="text-[11px] font-mono text-muted-foreground">{ref.sku}</div>
                            )}
                            <div className="text-xs text-muted-foreground">
                              类型 {ref?.type ?? a.componentType}
                              {' '}· 单套用量 <strong>{per}</strong>
                              {' '}· BOM {a.bomQuantity} 件
                              {' '}· 已分配 {a.allocatedQuantity} 件
                              {' '}· 未分配 <strong>{a.unallocatedQuantity}</strong> 件
                              {' '}· 可分配 <strong>{maxSets}</strong> 套
                              {Number.isFinite(setsNum) && setsNum > 0 && (
                                <>
                                  {' '}· 本次约 <strong>{pieces}</strong> 件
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
                                onChange={(e) => {
                                  const nextRaw = e.target.value
                                  const { next, clamped } = clampToMaxInt(nextRaw, maxSets)
                                  if (clamped) {
                                    toast.message('套数超出可分配上限', {
                                      description: `最多可填 ${maxSets} 套，已自动调整为 ${maxSets}。`,
                                    })
                                  }
                                  setAllocSets((prev) => ({ ...prev, [a.componentId]: nextRaw === '' ? '' : next }))
                                }}
                                onBlur={(e) => {
                                  const { next, clamped } = clampToMaxInt(e.target.value, maxSets)
                                  if (clamped) {
                                    toast.message('套数超出可分配上限', {
                                      description: `最多可填 ${maxSets} 套，已自动调整为 ${maxSets}。`,
                                    })
                                  }
                                  setAllocSets((prev) => ({ ...prev, [a.componentId]: next }))
                                }}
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
          <Button variant="ghost" onClick={onClose}>取消</Button>
          <Button onClick={handleSubmit} disabled={!canSubmit}>
            {submitting && <Loader2 className="size-4 animate-spin" />}
            创建子合同
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
