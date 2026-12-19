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

import { validateAllocSets } from '@/lib/subcontract-allocation'
import { SubContractAllocationEditor } from './SubContractAllocationEditor'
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
  const [itemNotes, setItemNotes] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {}
    for (const it of sub.items) if (it.notes) init[it.componentId] = it.notes
    return init
  })
  const [submitting, setSubmitting] = useState(false)
  const ownExistingPieces = useMemo(() => {
    const map: Record<string, number> = {}
    for (const it of sub.items) map[it.componentId] = it.allocatedQuantity
    return map
  }, [sub.items])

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

  const allocErrors = validateAllocSets(allocations, componentRefs, allocSets, ownExistingPieces)
  const canSubmit = supplierId && items.length > 0 && allocErrors.length === 0 && !submitting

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
          notes: itemNotes[it.componentId]?.trim() || null,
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
            以游戏名分配为主：改游戏套数即带全部配件，展开配件可单独微调。可分配套数 = 当前未分配 + 本子合同原有分配。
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

          <SubContractAllocationEditor
            allocations={allocations}
            componentRefs={componentRefs}
            allocSets={allocSets}
            setAllocSets={setAllocSets}
            unitPriceByComponent={unitPriceByComponent}
            setUnitPriceByComponent={setUnitPriceByComponent}
            itemNotes={itemNotes}
            setItemNotes={setItemNotes}
            ownExistingPieces={ownExistingPieces}
          />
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

