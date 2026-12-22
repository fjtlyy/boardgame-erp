'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, Merge } from 'lucide-react'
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
import { Label } from '@/components/ui/label'
import {
  executeOrderMerge,
  listMergeCandidates,
  previewOrderMerge,
  type MergeCandidate,
  type MergePreview,
} from '@/server/order-merge'

/**
 * 合并订单（管理员）：选同客人另一订单 → 合并清单预览 → 确认执行。
 * 保留先下的订单号；后单标记已合并、不删。已出货/已开票/已付款
 * 核销的在清单里直接显示阻止原因，确认按钮禁用。
 */
export function MergeOrderButton({ orderId, orderCode }: { orderId: string; orderCode: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <Merge className="size-4" /> 合并订单
      </Button>
      {open && (
        <MergeOrderDialog
          orderId={orderId}
          orderCode={orderCode}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

function MergeOrderDialog({
  orderId,
  orderCode,
  onClose,
}: {
  orderId: string
  orderCode: string
  onClose: () => void
}) {
  const router = useRouter()
  const [candidates, setCandidates] = useState<MergeCandidate[] | null>(null)
  const [otherId, setOtherId] = useState('')
  const [combineSameGame, setCombineSameGame] = useState(true)
  // 预览与选择绑定：选择变化后旧预览自动失效（派生，不在 effect 里同步清状态）
  const [previewState, setPreviewState] = useState<{
    otherId: string
    combineSameGame: boolean
    preview: MergePreview
  } | null>(null)
  const preview =
    previewState &&
    previewState.otherId === otherId &&
    previewState.combineSameGame === combineSameGame
      ? previewState.preview
      : null
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    listMergeCandidates(orderId)
      .then((r) => {
        if (r.ok) setCandidates(r.candidates)
        else toast.error(r.error)
      })
      .catch((e) => toast.error(`加载可合并订单失败：${e instanceof Error ? e.message : String(e)}`))
  }, [orderId])

  useEffect(() => {
    if (!otherId) return
    let live = true
    previewOrderMerge({ orderId, otherOrderId: otherId, combineSameGame })
      .then((r) => {
        if (!live) return
        if (r.ok) setPreviewState({ otherId, combineSameGame, preview: r.preview })
        else toast.error(r.error)
      })
      .catch((e) => {
        if (live) toast.error(`生成合并清单失败：${e instanceof Error ? e.message : String(e)}`)
      })
    return () => {
      live = false
    }
  }, [orderId, otherId, combineSameGame])

  async function confirm() {
    if (!preview?.plan.ok || busy) return
    setBusy(true)
    try {
      const r = await executeOrderMerge({
        orderId,
        otherOrderId: otherId,
        combineSameGame,
      })
      if (!r.ok) {
        toast.error(r.error)
        return
      }
      toast.success(
        r.alreadyMerged
          ? `${r.sourceCode} 已合并到 ${r.targetCode}`
          : `已合并：${r.sourceCode} 并入 ${r.targetCode}`,
      )
      onClose()
      router.push(`/orders/${r.targetId}`)
      router.refresh()
    } catch (e) {
      // 服务端抛错也必须有明确反馈，不能点了没反应
      toast.error(`合并失败，两单未做任何改动：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  const plan = preview?.plan
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>合并订单（{orderCode}）</DialogTitle>
          <DialogDescription>
            同一个客人漏下又补下的两单合并成一单：保留先下的订单号，后单的游戏、金额、文稿并入，
            后单标记「已合并」不再默认显示、不删除，可追溯；合并不可拆回。已出货、已开票或已付款核销的订单不能合并。
          </DialogDescription>
        </DialogHeader>
        <DialogScrollBody className="space-y-4">
          <div className="space-y-2">
            <Label>选择同一客人的另一订单</Label>
            {candidates === null ? (
              <div className="text-sm text-muted-foreground">加载中…</div>
            ) : candidates.length === 0 ? (
              <div className="text-sm text-muted-foreground border border-dashed rounded p-3">
                这个客人没有其他可合并的订单（已出货/已取消/已合并的不在此列）。
              </div>
            ) : (
              <div className="space-y-1">
                {candidates.map((c) => (
                  <label
                    key={c.id}
                    className="flex items-center gap-2 border rounded p-2 text-sm cursor-pointer"
                  >
                    <input
                      type="radio"
                      name="merge-other"
                      checked={otherId === c.id}
                      onChange={() => setOtherId(c.id)}
                      className="size-4"
                    />
                    <span className="font-medium">{c.code}</span>
                    <span className="text-muted-foreground">{c.title}</span>
                    <span className="ml-auto text-muted-foreground">
                      {c.statusLabel}
                      {c.totalAmount != null && ` · ${c.currency} ${c.totalAmount}`}
                      {c.expectedShipDate && ` · 交期 ${c.expectedShipDate}`}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </div>

          <label className="flex items-start gap-2 text-sm cursor-pointer">
            <input
              type="checkbox"
              checked={combineSameGame}
              onChange={(e) => setCombineSameGame(e.target.checked)}
              className="size-4 mt-0.5"
            />
            <span>
              同一个游戏两单都有且规格相同时，套数相加（不勾选则保留两行）。
              规格不同的同名游戏始终保留两行并标明来源订单。
            </span>
          </label>

          {plan && preview && (
            <div className="border rounded p-3 space-y-2 text-sm">
              <div className="font-medium">合并清单</div>
              <div>
                保留订单号 <b>{plan.targetCode}</b>，{plan.sourceCode} 并入后标记已合并。
              </div>
              <ul className="list-disc pl-5 space-y-1">
                {plan.games.map((g, i) => (
                  <li key={i}>
                    {g.productName}：{g.note}
                  </li>
                ))}
              </ul>
              <div>
                金额：{preview.currency} {preview.targetAmount ?? '—'} +{' '}
                {preview.sourceAmount ?? '—'} ={' '}
                <b>{plan.totalAmount ?? '留空待核对'}</b>
                ；交期取较早：<b>{plan.expectedShipDate ?? '未填'}</b>
              </div>
              {preview.subContractPlan.lines.length > 0 && (
                <ul className="list-disc pl-5 space-y-1">
                  {preview.subContractPlan.lines.map((l, i) => (
                    <li key={i}>{l}</li>
                  ))}
                </ul>
              )}
              <div className="text-muted-foreground">
                后单子订单 {preview.downstream.subContracts} 个（同供应商同游戏的合并为一张、其余迁移）、订纸关联{' '}
                {preview.downstream.paperOrders} 张、文稿 {preview.downstream.files}{' '}
                份随合并迁移到保留单（保留单已有子订单{' '}
                {preview.downstream.targetSubContracts ?? 0} 个、订纸工单{' '}
                {preview.downstream.targetPaperOrders ?? 0} 张，不动）。
              </div>
              {plan.warnings.length > 0 && (
                <div className="text-muted-foreground">
                  以下为警告，不阻止合并；点「确认合并」即按警告说明处理：
                </div>
              )}
              {plan.warnings.map((w, i) => (
                <div key={i} className="text-amber-600">
                  ⚠ {w}
                </div>
              ))}
              {plan.blockers.map((b, i) => (
                <div key={i} className="text-destructive">
                  ✕ {b}
                </div>
              ))}
            </div>
          )}
        </DialogScrollBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button onClick={confirm} disabled={!plan?.ok || busy}>
            {busy && <Loader2 className="size-4 animate-spin" />}
            {busy ? '合并中…' : '确认合并'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
