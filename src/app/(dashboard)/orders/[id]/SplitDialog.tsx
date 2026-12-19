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

import { validateAllocSets } from '@/lib/subcontract-allocation'
import { SubContractAllocationEditor } from './SubContractAllocationEditor'

import type { ComponentRef } from './OrderActions'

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
  /** 配件差异原因备注（可选，随明细落库） */
  const [itemNotes, setItemNotes] = useState<Record<string, string>>({})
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

  const allocErrors = validateAllocSets(allocations, componentRefs, allocSets)
  const canSubmit = supplierId && items.length > 0 && allocErrors.length === 0 && !submitting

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
          notes: itemNotes[it.componentId]?.trim() || null,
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
            以游戏名分配为主：在游戏行填总套数即带全部配件；配件为辅，展开后可单独微调套数或只分单个配件（逐单创建）。超分配会被拒绝并说明哪个配件。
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

          <SubContractAllocationEditor
            allocations={allocations}
            componentRefs={componentRefs}
            allocSets={allocSets}
            setAllocSets={setAllocSets}
            unitPriceByComponent={unitPriceByComponent}
            setUnitPriceByComponent={setUnitPriceByComponent}
            itemNotes={itemNotes}
            setItemNotes={setItemNotes}
          />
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
