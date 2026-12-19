'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import type { PaperLinkSuggestion } from '@/lib/paper-order-manual-link'
import {
  linkPaperOrderToCards,
  searchPaperLinkTargets,
} from '@/server/paper-order-manual-link'
import type { PaperOrder } from '@/server/paper-orders'

const BACK_LABELS: Record<string, string> = {
  same: '同一背面',
  different: '不同背面',
}

/**
 * 手动关联订单选择器：搜索订单号/客户/游戏名，逐游戏选卡牌部件，
 * 对照套数/张数/尺寸/背面，人工确认才关联；已占用部件阻止并给出已有工单。
 */
export function PaperOrderManualLinkDialog({
  paperOrder,
  open,
  onOpenChange,
  initialSuggestion,
}: {
  paperOrder: Pick<
    PaperOrder,
    | 'id'
    | 'code'
    | 'plateName'
    | 'status'
    | 'customerName'
    | 'orderSets'
    | 'cardsPerSet'
    | 'cutSize'
    | 'cardSnapshot'
    | 'orderCode'
    | 'productName'
  >
  open: boolean
  onOpenChange: (open: boolean) => void
  initialSuggestion?: PaperLinkSuggestion | null
}) {
  const router = useRouter()
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [suggestions, setSuggestions] = useState<PaperLinkSuggestion[]>([])
  const [selected, setSelected] = useState<PaperLinkSuggestion[]>([])
  const [confirmOrdered, setConfirmOrdered] = useState(false)
  const [existingId, setExistingId] = useState<string | null>(null)

  async function search(query: string) {
    setBusy(true)
    try {
      const r = await searchPaperLinkTargets({
        paperOrderId: paperOrder.id,
        q: query.trim() || undefined,
      })
      if (!r.ok) {
        toast.error(r.error)
        return
      }
      setSuggestions(r.suggestions)
    } finally {
      setBusy(false)
    }
  }

  const [prevOpen, setPrevOpen] = useState(false)
  if (open !== prevOpen) {
    setPrevOpen(open)
    if (open) {
      setSelected(initialSuggestion ? [initialSuggestion] : [])
      setConfirmOrdered(false)
      setExistingId(null)
    }
  }
  useEffect(() => {
    if (open) queueMicrotask(() => void search(''))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, paperOrder.id])

  function toggle(s: PaperLinkSuggestion) {
    setSelected((prev) =>
      prev.some((x) => x.orderId === s.orderId && x.componentId === s.componentId)
        ? prev.filter((x) => !(x.orderId === s.orderId && x.componentId === s.componentId))
        : [...prev, s],
    )
  }

  async function confirm() {
    if (selected.length === 0) return
    setBusy(true)
    setExistingId(null)
    try {
      const r = await linkPaperOrderToCards({
        paperOrderId: paperOrder.id,
        targets: selected.map((s) => ({
          orderId: s.orderId,
          componentId: s.componentId,
        })),
        confirmOrdered,
      })
      if (!r.ok) {
        toast.error(r.error)
        if (r.existingPaperOrderId) setExistingId(r.existingPaperOrderId)
        return
      }
      toast.success(
        r.warnings.length > 0
          ? `已关联 ${r.linked ?? selected.length} 张卡牌，规格不一致请核对后重新生成候选`
          : `已手动关联 ${r.linked ?? selected.length} 张卡牌`,
      )
      onOpenChange(false)
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  const snapshotSize =
    typeof paperOrder.cardSnapshot.sizeMm === 'string'
      ? paperOrder.cardSnapshot.sizeMm
      : null
  const snapshotBack =
    typeof paperOrder.cardSnapshot.cardBackMode === 'string'
      ? BACK_LABELS[paperOrder.cardSnapshot.cardBackMode]
      : null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            手动关联订单 · 工单 {paperOrder.code}
            {paperOrder.plateName ? `（${paperOrder.plateName}）` : ''}
          </DialogTitle>
          <DialogDescription>
            一张工单可关联多张卡牌（可跨订单/多游戏），勾选多项后一次确认；
            换关键词搜索已选保留。只补关联，不改数量/金额/纸规。
            {paperOrder.orderCode
              ? ` 当前主关联 ${paperOrder.orderCode}${paperOrder.productName ? ` · ${paperOrder.productName}` : ''}，再选即追加关联。`
              : ''}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 overflow-y-auto px-6 pb-2 text-sm">
          <div className="flex gap-2">
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void search(q)}
              placeholder="搜索订单号 / 客户 / 游戏名，留空看建议"
              className="h-9"
            />
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void search(q)}>
              搜索
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            工单现状：客户 {paperOrder.customerName ?? '未关联'}
            {paperOrder.orderSets !== null ? ` · ${paperOrder.orderSets.toLocaleString()} 套` : ''}
            {paperOrder.cardsPerSet !== null ? ` · ${paperOrder.cardsPerSet} 张/套` : ''}
            {snapshotSize ? ` · 卡牌 ${snapshotSize}mm` : paperOrder.cutSize ? ` · 裁切 ${paperOrder.cutSize}` : ''}
            {snapshotBack ? ` · ${snapshotBack}` : ''}
          </p>
          <div className="space-y-2">
            {suggestions.length === 0 && !busy && (
              <p className="border border-dashed rounded-md py-8 text-center text-muted-foreground">
                没找到带卡牌部件的订单，换订单号/客户/游戏名再搜
              </p>
            )}
            {suggestions.map((s) => {
              const key = `${s.orderId}:${s.componentId}`
              const isSelected = selected.some(
                (x) => x.orderId === s.orderId && x.componentId === s.componentId,
              )
              return (
                <button
                  key={key}
                  type="button"
                  disabled={Boolean(s.existingPaperOrderCode)}
                  onClick={() => toggle(s)}
                  className={`w-full text-left border rounded-md p-3 space-y-1 ${
                    isSelected ? 'border-primary ring-1 ring-primary' : ''
                  } ${s.existingPaperOrderCode ? 'opacity-60' : 'hover:bg-muted/50'}`}
                >
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">
                      {s.orderCode} · {s.productName ?? '未命名游戏'}
                      {s.alias ? `（${s.alias}）` : ''}
                    </span>
                    {s.reasons.map((r) => (
                      <Badge key={r} variant="outline">{r}</Badge>
                    ))}
                    {isSelected && <Badge>已选</Badge>}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    客户 {s.customerName ?? '—'} · {s.sets.toLocaleString()} 套 ·{' '}
                    {s.cardsPerSet} 张/套
                    {s.sizeMm ? ` · 卡牌 ${s.sizeMm}mm` : ''}
                    {s.cardBackMode ? ` · ${BACK_LABELS[s.cardBackMode] ?? s.cardBackMode}` : ''}
                  </span>
                  {s.existingPaperOrderCode && (
                    <span className="block text-xs text-destructive">
                      已有未取消订纸工单 {s.existingPaperOrderCode}，不能重复关联
                    </span>
                  )}
                  {s.warnings.map((w) => (
                    <span key={w} className="block text-xs text-amber-600">{w}</span>
                  ))}
                </button>
              )
            })}
          </div>
          {existingId && (
            <p className="text-xs">
              <Link href={`/paper-orders/${existingId}`} className="underline">
                查看已有订纸工单
              </Link>
            </p>
          )}
          {paperOrder.status === 'ordered' && (
            <label className="flex items-start gap-2 text-xs">
              <Checkbox
                checked={confirmOrdered}
                onCheckedChange={(v) => setConfirmOrdered(v === true)}
              />
              <span>
                工单已下单，我确认只补关联指针，不改已下单数量与金额（二次确认）
              </span>
            </label>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            取消
          </Button>
          <span className="text-xs text-muted-foreground self-center">
            已选 {selected.length} 张卡牌
            {selected.length > 0
              ? `：${selected.map((s) => `${s.orderCode} ${s.productName ?? ''}`).join('、')}`
              : ''}
          </span>
          <Button
            onClick={() => void confirm()}
            disabled={
              busy ||
              selected.length === 0 ||
              (paperOrder.status === 'ordered' && !confirmOrdered)
            }
          >
            确认关联 {selected.length > 0 ? `${selected.length} 张` : ''}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
