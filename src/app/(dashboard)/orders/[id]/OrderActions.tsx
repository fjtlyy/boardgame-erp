'use client'

import { useState } from 'react'
import { Split, Truck } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { ORDER_STATUSES_ALLOW_SHIPMENT, ORDER_STATUSES_ALLOW_SUBCONTRACT } from '@/lib/order-status-workflow'
import type { ComponentAllocation, OrderStatus } from '@/server/orders'
import type { Supplier } from '@/server/supplier-meta'

import { SplitDialog } from './SplitDialog'
import { ShipmentDialog } from './ShipmentDialog'

export type ComponentRef = {
  type: string
  kindCode?: string | null
  alias: string | null
  sku: string | null
  productGroup: string | null
  productName: string | null
  /** 订单行投影认领的商品库 ID（第 7 批） */
  productId?: string | null
  /** 单套用量（quantity 字段） */
  perSetQty: number | null
  /** 商品套数（productSets 字段） */
  productSets: number | null
  /** 卡牌背面模式标签（同一背面/不同背面/背面待确认），非卡牌为 null */
  cardBackLabel?: string | null
}

export function OrderActions({
  orderId,
  orderStatus,
  allocations,
  componentRefs,
  suppliers,
}: {
  orderId: string
  orderStatus: OrderStatus
  allocations: ComponentAllocation[]
  componentRefs: Record<string, ComponentRef>
  suppliers: Supplier[]
}) {
  const [splitOpen, setSplitOpen] = useState(false)
  const [shipOpen, setShipOpen] = useState(false)
  const hasUnallocated = allocations.some((a) => a.unallocatedQuantity > 0)
  const hasUnshipped = allocations.some((a) => a.unshippedQuantity > 0)
  const canSplit = hasUnallocated && ORDER_STATUSES_ALLOW_SUBCONTRACT.has(orderStatus)
  const canShip = hasUnshipped && ORDER_STATUSES_ALLOW_SHIPMENT.has(orderStatus)

  return (
    <div className="flex w-full items-center gap-2 sm:w-auto">
      <Button variant="outline" className="flex-1 sm:flex-none" onClick={() => setSplitOpen(true)} disabled={!canSplit}>
        <Split className="size-4" /> 拆单
      </Button>
      <Button className="flex-1 sm:flex-none" onClick={() => setShipOpen(true)} disabled={!canShip}>
        <Truck className="size-4" /> 新建发货批次
      </Button>

      {splitOpen && (
        <SplitDialog
          orderId={orderId}
          allocations={allocations}
          componentRefs={componentRefs}
          suppliers={suppliers}
          onClose={() => setSplitOpen(false)}
        />
      )}
      {shipOpen && (
        <ShipmentDialog
          orderId={orderId}
          allocations={allocations}
          componentRefs={componentRefs}
          onClose={() => setShipOpen(false)}
        />
      )}
    </div>
  )
}
