'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  PAPER_ORDER_SOURCE_LABELS,
  PAPER_ORDER_STATUS_LABELS,
  showPaperStaleBadge,
} from '@/lib/paper-order-card-link'
import {
  formatProductionDetail,
  productionDetailFromSnapshot,
} from '@/lib/production-spoilage'
import {
  generatePaperOrdersForOrder,
  regeneratePaperOrdersForOrder,
} from '@/server/paper-order-actions'
import { isMergeStalePaperOrder } from '@/lib/order-merge'
import { repairMergedOrderQuantities } from '@/server/order-merge'
import type { PaperOrder } from '@/server/paper-orders'

export function OrderPaperOrdersPanel({
  orderId,
  paperOrders,
  cardCount,
}: {
  orderId: string
  paperOrders: PaperOrder[]
  cardCount: number
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [busy, setBusy] = useState(false)

  // 只数合并导致的过期：作废留痕不算，OG 等其他游戏的规格过期不算合并前套数
  // 已确认/已下单不再提示过期核对，只有草稿过期才提示刷新
  const staleActive = paperOrders.filter((po) => po.status === 'draft' && isMergeStalePaperOrder(po))
  const otherStale = paperOrders.filter(
    (po) => showPaperStaleBadge(po.status, po.isStale) && !isMergeStalePaperOrder(po),
  )
  async function repairMerged() {
    setBusy(true)
    try {
      const r = await repairMergedOrderQuantities(orderId)
      if (!r.ok) { toast.error(r.error); return }
      toast.success(
        r.lines.length
          ? `已按合并后套数刷新：${r.lines.join('；')}`
          : '子订单与订纸数量已与合并后套数一致，无需修复',
      )
      r.warnings.forEach((w) => toast.warning(w))
      startTransition(() => router.refresh())
    } finally { setBusy(false) }
  }
  async function generate() {
    setBusy(true)
    try {
      const r = paperOrders.length
        ? await regeneratePaperOrdersForOrder(orderId)
        : await generatePaperOrdersForOrder(orderId)
      if (!r.ok) {
        toast.error(r.error)
        return
      }
      toast.success(
        `订纸工单：新建 ${r.summary.created}、按新规则刷新草稿 ${r.summary.updated}、过期/手工未覆盖 ${r.summary.stale}、无变化 ${r.summary.unchanged}`,
      )
      startTransition(() => router.refresh())
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card id="paper-orders" className="scroll-mt-20">
      <CardHeader className="flex flex-row items-start justify-between gap-3">
        <div>
          <CardTitle className="text-base">卡牌订纸工单</CardTitle>
          <CardDescription>
            每个卡牌部件自动生成一张草稿（匹配优先同一游戏名历史，其次相同尺寸及数量共用，最后成本计算推荐），确认后才生效。已有草稿点「按新规则重新生成草稿」原地刷新，手工改过的草稿不覆盖、只标过期。
          </CardDescription>
        </div>
        {cardCount > 0 && (
          <Button size="sm" variant="outline" onClick={generate} disabled={busy || pending}>
            {paperOrders.length ? '按新规则重新生成草稿' : '生成订纸工单'}
          </Button>
        )}
      </CardHeader>
      <CardContent>
        {staleActive.length > 0 && (
          <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm">
            <span>
              {staleActive.length} 张订纸工单因订单合并已过期（数量还是合并前套数）。
              点一键修复只按合并后总套数刷新合并相关游戏的子订单分配与订纸数量，未分配套数全部分配到既有子订单（多工厂按原比例）；
              已下单订纸不自动改量，会提示与供应商核对。
              {otherStale.length > 0 &&
                `另有 ${otherStale.length} 张过期与合并无关（如规格变化），不在本次修复范围。`}
            </span>
            <Button size="sm" onClick={repairMerged} disabled={busy || pending}>
              一键按合并后套数刷新
            </Button>
          </div>
        )}
        {cardCount === 0 ? (
          <p className="text-sm text-muted-foreground">本订单没有卡牌部件，不生成订纸工单。</p>
        ) : paperOrders.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            尚未生成。新建订单会自动生成；历史订单点「生成订纸工单」补生成草稿。
          </p>
        ) : (
          <div className="space-y-2">
            {paperOrders.map((po) => (
              <div key={po.id} className="flex flex-wrap items-center gap-2 border rounded-md p-3 text-sm">
                <Link href={`/paper-orders/${po.id}`} className="font-mono text-xs underline">
                  {po.code}
                </Link>
                <span className="font-medium">
                  {po.productName ? `[${po.productName}] ` : ''}
                  {po.plateName ?? '未填版名'}
                </span>
                <Badge variant="outline">{PAPER_ORDER_STATUS_LABELS[po.status]}</Badge>
                <Badge variant="secondary">{PAPER_ORDER_SOURCE_LABELS[po.source]}</Badge>
                {po.status === 'cancelled' ? <Badge variant="destructive">已作废留痕（数量为作废时快照）</Badge> : showPaperStaleBadge(po.status, po.isStale) && <Badge variant="destructive">已过期，刷新数量后确认</Badge>}
                <span className="text-muted-foreground text-xs">
                  {po.paperName ?? '纸名待确认'}
                  {po.paperWeightGsm ? ` ${po.paperWeightGsm}g` : ''}
                  {po.sheetSize ? ` · 备纸 门幅×裁切长 ${po.sheetSize}mm` : ''}
                  {po.goodSheets !== null ? ` · 印刷数量 ${po.goodSheets.toLocaleString()} + 生产放数 ${po.productionWasteSheets ?? 0} + 调机数量 ${po.debugSheets ?? 0} = 订纸总数量 ${(po.totalSheets ?? po.paperTotal ?? 0).toLocaleString()} 张` : po.paperTotal ? ` · 总数 ${po.paperTotal.toLocaleString()} 张` : ''}
                  {po.paperWeightKg !== null ? ` · ${po.paperWeightKg}kg / ${po.paperReams}令` : ''}
                  {po.estimatedCostCents !== null
                    ? ` · 估算 ¥${(po.estimatedCostCents / 100).toLocaleString()}`
                    : ''}
                </span>
                {(() => {
                  const detail = productionDetailFromSnapshot(
                    po.generationBasis.spoilage,
                    po.productionWasteSheets,
                  )
                  return detail ? (
                    <p className="w-full text-xs text-muted-foreground">
                      生产放数明细：{formatProductionDetail(detail)}
                    </p>
                  ) : null
                })()}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
