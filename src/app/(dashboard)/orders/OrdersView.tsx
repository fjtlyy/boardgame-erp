'use client'

import { useMemo, useState, type ReactNode } from 'react'
import { LayoutGrid, Network } from 'lucide-react'

import { OrderMindmap } from '@/components/order-mindmap/OrderMindmap'
import { Button } from '@/components/ui/button'
import type { MindmapOrder } from '@/lib/order-mindmap'
import { cn } from '@/lib/utils'

/**
 * 订单列表视图切换：表格（服务端渲染传入）↔ 思维导图。
 * 搜索/筛选在页面层共用，两种视图吃同一份订单数据。
 */
export function OrdersView({
  orders,
  centerTitle,
  centerSub,
  children,
}: {
  orders: MindmapOrder[]
  centerTitle: string
  centerSub: string
  children: ReactNode
}) {
  const [view, setView] = useState<'table' | 'mindmap'>('table')
  const stableOrders = useMemo(() => orders, [orders])

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1.5">
        <Button
          type="button"
          size="sm"
          variant={view === 'table' ? 'default' : 'outline'}
          className={cn('rounded-full', view !== 'table' && 'text-muted-foreground')}
          onClick={() => setView('table')}
        >
          <LayoutGrid className="size-3.5" /> 表格
        </Button>
        <Button
          type="button"
          size="sm"
          variant={view === 'mindmap' ? 'default' : 'outline'}
          className={cn('rounded-full', view !== 'mindmap' && 'text-muted-foreground')}
          onClick={() => setView('mindmap')}
        >
          <Network className="size-3.5" /> 思维导图
        </Button>
      </div>
      {view === 'mindmap' ? (
        <OrderMindmap
          orders={stableOrders}
          centerTitle={centerTitle}
          centerSub={centerSub}
          showAmount
          height={600}
          emptyText="暂无订单。点击「新建订单」创建第一个订单，或清除筛选再看。"
        />
      ) : (
        children
      )}
    </div>
  )
}
