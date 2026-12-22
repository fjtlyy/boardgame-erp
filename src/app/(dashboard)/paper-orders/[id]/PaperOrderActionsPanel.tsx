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
  showPaperStaleBadge,
  type PaperOrderStatus,
} from '@/lib/paper-order-card-link'
import { Checkbox } from '@/components/ui/checkbox'
import {
  formatProductionDetail,
  productionDetailFromSnapshot,
} from '@/lib/production-spoilage'
import { paperOrderQuantityLabel } from '@/lib/order-merge'
import {
  unlinkPaperOrder,
  unlinkPaperOrderCard,
} from '@/server/paper-order-manual-link'
import {
  previewRegeneratePaperOrder,
  regeneratePaperOrder,
} from '@/server/paper-order-actions'
import type { PaperRegeneratePreview } from '@/server/paper-order-generation'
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
  const [regenPreview, setRegenPreview] = useState<PaperRegeneratePreview | null>(null)
  const [confirmOverwriteManual, setConfirmOverwriteManual] = useState(false)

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
          {showPaperStaleBadge(order.status, order.isStale) && <Badge variant="destructive" className="whitespace-normal text-left">已过期：{order.staleReason}</Badge>}
          {order.orderId && (
            <Link href={`/orders/${order.orderId}`} className="underline">
              关联订单 {order.orderCode ?? ''}
            </Link>
          )}
          {order.productName && <span>产品：{order.productName}</span>}
          {order.supplierName && <span>供应商：{order.supplierName}</span>}
          {order.orderSets !== null && (
            <span>
              {paperOrderQuantityLabel(order)}
              {order.status !== 'cancelled' && order.totalCards !== null ? ` = ${order.totalCards.toLocaleString()} 张卡` : ''}
            </span>
          )}
          {order.status === 'cancelled' && (
            <span className="w-full text-destructive">
              本工单已作废留痕，下方数量是作废时快照；合并后数量看保留单的汇总工单，
              在关联订单的订纸面板点「一键按合并后套数刷新」。
            </span>
          )}
          {order.estimatedCostCents !== null && (
            <span>估算成本 ¥{(order.estimatedCostCents / 100).toLocaleString()}</span>
          )}
        </div>
        {order.goodSheets !== null && (
          <div>
            <p className="font-medium">
              开数 {order.imposition ?? '待确认'} · 印刷数量 {order.goodSheets.toLocaleString()} + 生产放数 {(order.productionWasteSheets ?? 0).toLocaleString()} + 调机数量 {(order.debugSheets ?? 0).toLocaleString()} = 订纸总数量 {(order.totalSheets ?? order.paperTotal ?? 0).toLocaleString()} 张
            </p>
            {(() => {
              const detail = productionDetailFromSnapshot(
                order.generationBasis.spoilage,
                order.productionWasteSheets,
              )
              return detail ? (
                <p className="text-xs text-muted-foreground">
                  生产放数明细：{formatProductionDetail(detail)}
                </p>
              ) : null
            })()}
          </div>
        )}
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
                  {c.goodSheets !== null ? ` · 开数 ${c.imposition ?? '待确认'} · 印刷数量 ${c.goodSheets.toLocaleString()} + 生产放数 ${c.productionWasteSheets ?? 0} + 调机数量 ${c.debugSheets ?? 0} = 订纸总数量 ${(c.totalSheets ?? c.paperTotal ?? 0).toLocaleString()} 张` : c.paperTotal ? ` · 总数 ${c.paperTotal.toLocaleString()} 张` : ''}
                  {c.paperWeightKg !== null ? ` · ${c.paperWeightKg}kg / ${c.paperReams}令，整令订购 ${c.orderQuantitySheets?.toLocaleString()} 张` : ''}
                  {c.estimatedCostCents !== null
                    ? ` · 估算 ¥${(c.estimatedCostCents / 100).toLocaleString()}`
                    : ' · 价格待确认'}
                </p>
                {(() => {
                  const detail = productionDetailFromSnapshot(
                    c.spoilage,
                    c.productionWasteSheets,
                  )
                  return detail ? (
                    <p className="text-xs text-muted-foreground">
                      生产放数明细：{formatProductionDetail(detail)}
                    </p>
                  ) : null
                })()}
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
        {order.cardLinks.length > 0 && (
          <div className="space-y-2 border-t pt-3">
            <p className="font-medium">关联卡牌（{order.cardLinks.length} 张）</p>
            {order.cardLinks.map((l) => (
              <div
                key={`${l.orderId}:${l.componentId}`}
                className="flex flex-wrap items-center gap-2 text-xs"
              >
                <Link href={`/orders/${l.orderId}`} className="underline">
                  {l.orderCode}
                </Link>
                <span>{l.productName ?? '未命名游戏'}</span>
                {l.isPrimary && <Badge variant="outline">主关联</Badge>}
                {isAdmin && order.status !== 'cancelled' && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6"
                    disabled={busy || (order.status === 'ordered' && !confirmUnlinkOrdered)}
                    onClick={() =>
                      run(
                        () =>
                          unlinkPaperOrderCard({
                            paperOrderId: order.id,
                            orderId: l.orderId,
                            componentId: l.componentId,
                            confirmOrdered: confirmUnlinkOrdered,
                          }),
                        '已解除该卡牌关联',
                      )
                    }
                  >
                    解除此关联
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
        {isAdmin && order.orderId && (
          <div className="space-y-2 border-t pt-3">
            <p className="font-medium">按新规则重新生成</p>
            {order.status === 'draft' ? (
              <>
                <p className="text-xs text-muted-foreground">
                  保留工单号和全部关联，原地按当前规则重算版数、生产放数、调机数量和成本。
                  先预览新旧差异，确认后才覆盖；手工改过的草稿需勾选确认覆盖。
                  多卡同规格按套数汇总，规格不一致不混算。
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true)
                      try {
                        const r = await previewRegeneratePaperOrder(order.id)
                        if (!r.ok) { toast.error(r.error); return }
                        setRegenPreview(r.preview)
                      } finally { setBusy(false) }
                    }}
                  >
                    预览重新生成差异
                  </Button>
                  {regenPreview && (
                    <Button
                      size="sm"
                      disabled={
                        busy ||
                        (regenPreview.manualEdited && !confirmOverwriteManual)
                      }
                      onClick={() =>
                        run(
                          () =>
                            regeneratePaperOrder({
                              paperOrderId: order.id,
                              confirmOverwriteManual,
                            }),
                          '已按新规则重新生成草稿',
                        )
                      }
                    >
                      确认重新生成
                    </Button>
                  )}
                </div>
                {regenPreview && (
                  <div className="border rounded-md p-3 space-y-1 text-xs">
                    {regenPreview.warnings.map((w) => (
                      <p key={w} className="text-amber-600">{w}</p>
                    ))}
                    {regenPreview.diffs.map((d) => (
                      <div key={d.paperOrderId}>
                        {d.anomalyReasons.map((r) => (
                          <p key={r} className="text-destructive">异常：{r}</p>
                        ))}
                        {d.changed ? (
                          d.changes.map((c) => <p key={c}>{c}</p>)
                        ) : (
                          <p>新旧无差异，已是当前规则结果</p>
                        )}
                      </div>
                    ))}
                    {regenPreview.manualEdited && (
                      <label className="flex items-center gap-2 pt-1">
                        <Checkbox
                          checked={confirmOverwriteManual}
                          onCheckedChange={(v) => setConfirmOverwriteManual(v === true)}
                        />
                        这张草稿手工改过，我确认覆盖手工内容
                      </label>
                    )}
                  </div>
                )}
              </>
            ) : (
              <p className="text-xs text-muted-foreground">
                已确认/已下单工单不能原地重新生成，也不再提示过期核对：确认了就 OK、已下单就行；
                如需改量请先退回草稿再重新生成，或新建工单。
              </p>
            )}
          </div>
        )}
        {isAdmin && order.status !== 'cancelled' && (
          <div className="space-y-2 border-t pt-3">
            <p className="font-medium">手动关联订单（可多选卡牌）</p>
            <p className="text-xs text-muted-foreground">
              {order.orderId
                ? `已关联 ${order.cardLinks.length} 张卡牌，主关联 ${order.orderCode ?? ''}${order.productName ? ` · ${order.productName}` : ''}。追加/解除只动关联指针，不改数量金额纸规，历史保留在审计。`
                : '尚未关联订单。搜索订单号/客户/游戏名，可勾选多张卡牌（跨订单/多游戏）一次关联。'}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setLinkOpen(true)}>
                {order.orderId ? '追加关联卡牌' : '手动关联订单'}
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
