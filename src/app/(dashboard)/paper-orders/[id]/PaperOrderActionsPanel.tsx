'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  PAPER_ORDER_SOURCE_LABELS,
  PAPER_ORDER_STATUS_LABELS,
  paperCandidatePriorityLabel,
  type PaperOrderStatus,
} from '@/lib/paper-order-card-link'
import { Checkbox } from '@/components/ui/checkbox'
import { unlinkPaperOrder } from '@/server/paper-order-manual-link'
import { PaperOrderManualLinkDialog } from '../PaperOrderManualLinkDialog'
import {
  selectPaperOrderCandidate,
  transitionPaperOrder,
  type PaperOrder,
} from '@/server/paper-orders'

export function PaperOrderActionsPanel({ order, isAdmin }: { order: PaperOrder; isAdmin: boolean }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [linkOpen, setLinkOpen] = useState(false)
  const [confirmUnlinkOrdered, setConfirmUnlinkOrdered] = useState(false)

  async function run(fn: () => Promise<{ ok: boolean; errors?: Array<{ message: string }>; error?: string }>, okMsg: string) {
    setBusy(true)
    try {
      const r = await fn()
      if (!r.ok) {
        toast.error(r.errors?.[0]?.message ?? r.error ?? '操作失败')
        return
      }
      toast.success(okMsg)
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  const transitions: Array<{ to: PaperOrderStatus; label: string }> =
    order.status === 'draft'
      ? [
          { to: 'confirmed', label: '确认工单（管理员）' },
          { to: 'cancelled', label: '取消草稿' },
        ]
      : order.status === 'confirmed'
        ? [
            { to: 'ordered', label: '标记已下单（管理员）' },
            { to: 'draft', label: '退回草稿' },
            { to: 'cancelled', label: '取消工单（管理员）' },
          ]
        : order.status === 'legacy'
          ? [
              { to: 'confirmed', label: '确认工单（管理员）' },
              { to: 'cancelled', label: '取消工单' },
            ]
          : []

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">关联与生成依据</CardTitle>
        <CardDescription>
          状态流转：草稿待确认 → 已确认 → 已下单；已下单不可修改。金额仅管理员可见。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div className="flex flex-wrap gap-2">
          <Badge variant="outline">{PAPER_ORDER_STATUS_LABELS[order.status]}</Badge>
          <Badge variant="secondary">{PAPER_ORDER_SOURCE_LABELS[order.source]}</Badge>
          {order.isStale && <Badge variant="destructive">已过期：{order.staleReason}</Badge>}
          {order.orderId && (
            <Link href={`/orders/${order.orderId}`} className="underline">
              关联订单 {order.orderCode ?? ''}
            </Link>
          )}
          {order.productName && <span>产品：{order.productName}</span>}
          {order.supplierName && <span>供应商：{order.supplierName}</span>}
          {order.orderSets !== null && (
            <span>
              {order.orderSets.toLocaleString()} 套 × {order.cardsPerSet ?? 0} 张
              {order.totalCards !== null ? ` = ${order.totalCards.toLocaleString()} 张卡` : ''}
            </span>
          )}
          {order.estimatedCostCents !== null && (
            <span>估算成本 ¥{(order.estimatedCostCents / 100).toLocaleString()}</span>
          )}
        </div>
        {typeof order.generationBasis.selectedBasis === 'string' && (
          <p className="text-muted-foreground">{order.generationBasis.selectedBasis}</p>
        )}
        {order.candidateOptions.length > 0 && (
          <div className="space-y-2">
            <p className="font-medium">候选方案{order.status !== 'draft' ? '（草稿状态可切换）' : ''}</p>
            {order.candidateOptions.map((c) => (
              <div key={c.id} className="border rounded-md p-3 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{c.label}</span>
                  <Badge variant="outline">{paperCandidatePriorityLabel(c)}</Badge>
                  <Badge variant="secondary">{PAPER_ORDER_SOURCE_LABELS[c.source]}</Badge>
                  {(c.matchDifferences?.length ?? 0) > 0 && (
                    <Badge variant="destructive">
                      差异：{c.matchDifferences!.join('；')}
                    </Badge>
                  )}
                  {order.selectedCandidateId === c.id && <Badge>已选</Badge>}
                  {order.status === 'draft' && order.selectedCandidateId !== c.id && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        run(
                          () => selectPaperOrderCandidate({ id: order.id, candidateId: c.id }),
                          '已切换候选方案',
                        )
                      }
                    >
                      选此方案
                    </Button>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  {c.paperName ?? '纸名待确认'}
                  {c.paperWeightGsm ? ` ${c.paperWeightGsm}g` : ''}
                  {c.sheetSize ? ` · 备纸 门幅×裁切长 ${c.sheetSize}mm` : ''}
                  {c.impositionCols && c.impositionRows ? ` · ${c.impositionCols}×${c.impositionRows} 实卡 ${c.actualCardsPerImpression ?? '—'} 白牌 ${c.blankCardsPerImpression ?? '—'}` : ''}
                  {c.goodSheets !== null ? ` · 成品 ${c.goodSheets.toLocaleString()} + 生产放数 ${c.productionWasteSheets ?? 0} + 调机 ${c.debugSheets ?? 0} = 总数 ${(c.totalSheets ?? c.paperTotal ?? 0).toLocaleString()} 张` : c.paperTotal ? ` · 总数 ${c.paperTotal.toLocaleString()} 张` : ''}
                  {c.paperWeightKg !== null ? ` · ${c.paperWeightKg}kg / ${c.paperReams}令，整令订购 ${c.orderQuantitySheets?.toLocaleString()} 张` : ''}
                  {c.estimatedCostCents !== null
                    ? ` · 估算 ¥${(c.estimatedCostCents / 100).toLocaleString()}`
                    : ' · 价格待确认'}
                </p>
                <p className="text-xs text-muted-foreground">{c.basis}</p>
                {c.warnings.map((w) => (
                  <p key={w} className="text-xs text-amber-600">{w}</p>
                ))}
              </div>
            ))}
            <p className="text-xs text-muted-foreground">
              不用候选方案也可以在下方表单手工输入全部字段保存（来源记为手工输入）。
            </p>
          </div>
        )}
        {isAdmin && order.status !== 'cancelled' && (
          <div className="space-y-2 border-t pt-3">
            <p className="font-medium">手动关联订单</p>
            <p className="text-xs text-muted-foreground">
              {order.orderId
                ? `已关联 ${order.orderCode ?? ''}${order.productName ? ` · ${order.productName}` : ''}。改关联/解除只动关联指针，不改数量金额纸规，历史保留在审计。`
                : '尚未关联订单。搜索订单号/客户/游戏名，逐游戏选卡牌部件，人工确认后关联。'}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setLinkOpen(true)}>
                {order.orderId ? '改关联订单' : '手动关联订单'}
              </Button>
              {order.orderId && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy || (order.status === 'ordered' && !confirmUnlinkOrdered)}
                  onClick={() =>
                    run(
                      () => unlinkPaperOrder({ paperOrderId: order.id, confirmOrdered: confirmUnlinkOrdered }),
                      '已解除关联，历史保留在审计',
                    )
                  }
                >
                  解除关联
                </Button>
              )}
              {order.orderId && order.status === 'ordered' && (
                <label className="flex items-center gap-2 text-xs">
                  <Checkbox
                    checked={confirmUnlinkOrdered}
                    onCheckedChange={(v) => setConfirmUnlinkOrdered(v === true)}
                  />
                  已下单二次确认解除
                </label>
              )}
            </div>
            <PaperOrderManualLinkDialog
              paperOrder={order}
              open={linkOpen}
              onOpenChange={setLinkOpen}
            />
          </div>
        )}
        {transitions.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {transitions.map((t) => (
              <Button
                key={t.to}
                size="sm"
                variant={t.to === 'cancelled' ? 'destructive' : 'default'}
                disabled={busy}
                onClick={() =>
                  run(
                    () => transitionPaperOrder({ id: order.id, to: t.to }),
                    `工单已变更为${PAPER_ORDER_STATUS_LABELS[t.to]}`,
                  )
                }
              >
                {t.label}
              </Button>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
