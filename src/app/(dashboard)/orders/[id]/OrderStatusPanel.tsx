'use client'

import { useRouter } from 'next/navigation'
import { Loader2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  allowedOrderTransitions,
  isTerminalOrderStatus,
  ORDER_STATUS_LABELS,
  orderStatusBadgeVariant,
  type OrderStatus,
} from '@/lib/order-status-workflow'
import { advanceOrderStatus } from '@/server/orders'

export function OrderStatusPanel({ orderId, status }: { orderId: string; status: OrderStatus }) {
  const router = useRouter()
  const [pending, setPending] = useState<OrderStatus | null>(null)
  const next = allowedOrderTransitions(status)
  const terminal = isTerminalOrderStatus(status)

  async function go(nextStatus: OrderStatus) {
    setPending(nextStatus)
    try {
      const r = await advanceOrderStatus({ orderId, nextStatus })
      if (!r.ok) {
        toast.error(r.errors[0]?.message ?? '状态更新失败')
        return
      }
      toast.success(`已更新为「${ORDER_STATUS_LABELS[nextStatus]}」`)
      router.refresh()
    } finally {
      setPending(null)
    }
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">订单状态</CardTitle>
        <CardDescription>按业务流程手动推进；发货仍会按批次自动更新「部分 / 全部发货」相关状态。</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-muted-foreground">当前</span>
          <Badge variant={orderStatusBadgeVariant(status)}>{ORDER_STATUS_LABELS[status]}</Badge>
        </div>
        {terminal ? (
          <p className="text-sm text-muted-foreground">已处于终态，不可再推进。</p>
        ) : next.length === 0 ? (
          <p className="text-sm text-muted-foreground">当前无可用手工推进（例如需先完成发货或入库动作）。</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {next.map((s) => (
              <Button
                key={s}
                type="button"
                size="sm"
                variant="outline"
                disabled={pending !== null}
                onClick={() => go(s)}
              >
                {pending === s && <Loader2 className="size-3.5 animate-spin mr-1.5" />}
                → {ORDER_STATUS_LABELS[s]}
              </Button>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
