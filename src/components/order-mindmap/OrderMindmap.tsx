'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { Loader2, Maximize, Minus, Plus, RotateCcw, X } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  computeMindmapLayout,
  groupMindmapOrders,
  isMindmapOrderOverdue,
  MINDMAP_GEOMETRY as G,
  MINDMAP_GROUP_BY_LABELS,
  type MindmapCategoryKey,
  type MindmapDetail,
  type MindmapGroupBy,
  type MindmapOrder,
} from '@/lib/order-mindmap'
import { orderStatusBadgeVariant, type OrderStatus } from '@/lib/order-status-workflow'
import { cn } from '@/lib/utils'

const GROUP_COLORS = ['#0d9488', '#d97706', '#7c3aed', '#e11d48', '#2563eb', '#65a30d']
const CATEGORY_COLORS: Record<MindmapCategoryKey, string> = {
  components: '#0d9488',
  subcontracts: '#d97706',
  shipments: '#2563eb',
  files: '#7c3aed',
  dies: '#e11d48',
}

type Transform = { scale: number; tx: number; ty: number }
type DetailState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; detail: MindmapDetail }

function todayShanghai(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date())
}

function bezier(x1: number, y1: number, x2: number, y2: number): string {
  const mx = (x1 + x2) / 2
  return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`
}

export type OrderMindmapProps = {
  orders: MindmapOrder[]
  /** 中心节点标题，如「订单列表」或查询条件 */
  centerTitle: string
  /** 中心节点副标题，如「全部订单 · 23 个订单」 */
  centerSub: string
  /** 是否在选中订单节点显示金额（仅订单列表场景 true；助手场景不传金额也不显示） */
  showAmount?: boolean
  /** 画布高度 px（手机端传紧凑值） */
  height?: number
  emptyText?: string
}

/**
 * 订单思维导图（共享组件：订单列表 / 助手查询 / 手机聊天）。
 * 中心 → 分组（客户/状态/出货月）→ 订单 → 五个分类分支 → 明细叶节点。
 * 选中订单聚焦高亮放大、其余变暗缩小；明细选中时按需请求
 * GET /api/orders/[id]/mindmap，不预加载全部订单明细。
 */
export function OrderMindmap({
  orders,
  centerTitle,
  centerSub,
  showAmount = false,
  height = 560,
  emptyText = '暂无订单，换个筛选条件试试。',
}: OrderMindmapProps) {
  const [groupBy, setGroupBy] = useState<MindmapGroupBy>('customer')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [openCategory, setOpenCategory] = useState<MindmapCategoryKey>('components')
  const [selectedLeaf, setSelectedLeaf] = useState<string | null>(null)
  const [details, setDetails] = useState<Record<string, DetailState>>({})
  const [transform, setTransform] = useState<Transform | null>(null)
  const [dragging, setDragging] = useState(false)
  const viewRef = useRef<HTMLDivElement | null>(null)
  const pointersRef = useRef(new Map<number, { x: number; y: number }>())
  const pinchRef = useRef<{ distance: number; scale: number } | null>(null)
  const today = useMemo(todayShanghai, [])

  // 订单集合变化（新查询/新筛选）时重置聚焦，避免选中已不在列表里的订单
  const signature = orders.map((o) => o.id).join(',')
  const lastSignatureRef = useRef(signature)
  useEffect(() => {
    if (lastSignatureRef.current === signature) return
    lastSignatureRef.current = signature
    setSelectedId(null)
    setSelectedLeaf(null)
    setCollapsed(new Set())
    setTransform(null)
  }, [signature])

  const groups = useMemo(() => groupMindmapOrders(orders, groupBy), [orders, groupBy])
  const selectedDetailState = selectedId ? details[selectedId] : undefined
  const selectedDetail =
    selectedDetailState?.status === 'ready' ? selectedDetailState.detail : null
  const layout = useMemo(
    () =>
      computeMindmapLayout({
        groups,
        collapsedKeys: collapsed,
        selectedId,
        detail: selectedDetail,
        openCategory,
      }),
    [groups, collapsed, selectedId, selectedDetail, openCategory],
  )
  const selectedOrder = orders.find((o) => o.id === selectedId) ?? null
  const focusing = selectedId !== null

  const fit = useCallback(
    (expanded: boolean) => {
      const view = viewRef.current
      if (!view) return
      const width = expanded ? G.expandedWidth : G.baseWidth
      const scale = Math.min(1, Math.max(0.2, (view.clientWidth - 14) / width))
      setTransform({ scale, tx: 8, ty: 8 })
    },
    [],
  )

  const focusSelected = useCallback(() => {
    const view = viewRef.current
    if (!view || !layout.selected) return
    const scale = Math.min(1.05, Math.max(0.25, (view.clientWidth - 16) / 790))
    setTransform({
      scale,
      tx: 10 - (G.orderX - 6) * scale,
      ty: view.clientHeight / 2 - layout.selected.centerY * scale,
    })
  }, [layout.selected])

  // 初始适应屏幕
  useEffect(() => {
    if (transform === null && orders.length > 0) fit(false)
  }, [transform, orders.length, fit])

  // 选中/明细加载完成/切换分类后自动居中聚焦
  const focusKey = selectedId
    ? `${selectedId}:${selectedDetailState?.status ?? 'none'}:${openCategory}`
    : null
  const lastFocusKeyRef = useRef<string | null>(null)
  useEffect(() => {
    if (!focusKey || lastFocusKeyRef.current === focusKey) return
    lastFocusKeyRef.current = focusKey
    focusSelected()
  }, [focusKey, focusSelected])

  const loadDetail = useCallback((orderId: string) => {
    setDetails((prev) => {
      if (prev[orderId]?.status === 'ready' || prev[orderId]?.status === 'loading') return prev
      return { ...prev, [orderId]: { status: 'loading' } }
    })
    void (async () => {
      try {
        const res = await fetch(`/api/orders/${orderId}/mindmap`, {
          headers: { accept: 'application/json' },
        })
        const data = (await res.json().catch(() => null)) as
          | { ok: true; detail: MindmapDetail }
          | { ok: false; error?: string }
          | null
        if (!res.ok || !data?.ok) {
          throw new Error(
            res.status === 401 ? '登录已过期，请刷新页面重新登录' : '明细加载失败',
          )
        }
        setDetails((prev) => ({ ...prev, [orderId]: { status: 'ready', detail: data.detail } }))
      } catch (e) {
        setDetails((prev) => ({
          ...prev,
          [orderId]: {
            status: 'error',
            message: e instanceof Error ? e.message : '明细加载失败',
          },
        }))
      }
    })()
  }, [])

  const selectOrder = (orderId: string) => {
    if (selectedId === orderId) {
      exitFocus()
      return
    }
    setSelectedId(orderId)
    setOpenCategory('components')
    setSelectedLeaf(null)
    lastFocusKeyRef.current = null
    loadDetail(orderId)
  }

  const exitFocus = () => {
    setSelectedId(null)
    setSelectedLeaf(null)
    lastFocusKeyRef.current = null
    fit(false)
  }

  const zoomBy = useCallback((factor: number) => {
    setTransform((prev) => {
      if (!prev) return prev
      const view = viewRef.current
      const cx = (view?.clientWidth ?? 0) / 2
      const cy = (view?.clientHeight ?? 0) / 2
      const scale = Math.max(0.2, Math.min(1.8, prev.scale * factor))
      const ratio = scale / prev.scale
      return {
        scale,
        tx: cx - (cx - prev.tx) * ratio,
        ty: cy - (cy - prev.ty) * ratio,
      }
    })
  }, [])

  // 滚轮缩放需非 passive 监听才能阻止页面滚动（与刀线 2D 查看器一致）
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      zoomBy(e.deltaY < 0 ? 1.1 : 0.9)
    }
    view.addEventListener('wheel', onWheel, { passive: false })
    return () => view.removeEventListener('wheel', onWheel)
  }, [zoomBy, orders.length])

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('[data-mm-node],button,a')) return
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    ;(e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId)
    setDragging(true)
    if (pointersRef.current.size === 2 && transform) {
      const [a, b] = [...pointersRef.current.values()]
      pinchRef.current = {
        distance: Math.hypot(a.x - b.x, a.y - b.y),
        scale: transform.scale,
      }
    }
  }
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const prevPoint = pointersRef.current.get(e.pointerId)
    if (!prevPoint) return
    const dx = e.clientX - prevPoint.x
    const dy = e.clientY - prevPoint.y
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pointersRef.current.size === 2 && pinchRef.current) {
      const [a, b] = [...pointersRef.current.values()]
      const distance = Math.hypot(a.x - b.x, a.y - b.y)
      if (distance > 0 && pinchRef.current.distance > 0) {
        const nextScale = Math.max(
          0.2,
          Math.min(1.8, pinchRef.current.scale * (distance / pinchRef.current.distance)),
        )
        setTransform((prev) => (prev ? { ...prev, scale: nextScale } : prev))
      }
      return
    }
    setTransform((prev) => (prev ? { ...prev, tx: prev.tx + dx, ty: prev.ty + dy } : prev))
  }
  const endPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(e.pointerId)
    if (pointersRef.current.size < 2) pinchRef.current = null
    if (pointersRef.current.size === 0) setDragging(false)
  }

  if (orders.length === 0) {
    return (
      <div className="flex items-center justify-center rounded-xl border border-dashed px-4 py-14 text-center text-sm text-muted-foreground">
        {emptyText}
      </div>
    )
  }

  const paths: React.ReactNode[] = []
  const nodes: React.ReactNode[] = []

  nodes.push(
    <div
      key="center"
      data-mm-node
      className={cn(
        'absolute flex flex-col justify-center rounded-xl bg-primary px-3 text-primary-foreground shadow-md transition-all duration-300',
        focusing && 'scale-[0.96] opacity-30',
      )}
      style={{ left: G.centerX, top: layout.centerY - G.centerH / 2, width: G.centerW, height: G.centerH }}
    >
      <div className="text-[15px] font-extrabold leading-tight">{centerTitle}</div>
      <div className="mt-0.5 text-[11px] opacity-85">{centerSub}</div>
    </div>,
  )

  layout.groups.forEach((placement, groupIndex) => {
    const color = GROUP_COLORS[groupIndex % GROUP_COLORS.length]
    const { group } = placement
    const hasSelected = group.orders.some((o) => o.id === selectedId)
    paths.push(
      <path
        key={`p-center-${group.key}`}
        d={bezier(G.centerX + G.centerW, layout.centerY, G.groupX, placement.centerY)}
        fill="none"
        stroke={color}
        strokeWidth={3}
        opacity={focusing && !hasSelected ? 0.15 : 0.65}
      />,
    )
    nodes.push(
      <button
        key={`group-${group.key}`}
        type="button"
        data-mm-node
        onClick={() => {
          // 折叠含选中订单的分组时先退出聚焦，避免分支消失但仍处于聚焦态
          if (!placement.collapsed && hasSelected) exitFocus()
          setCollapsed((prev) => {
            const next = new Set(prev)
            if (next.has(group.key)) next.delete(group.key)
            else next.add(group.key)
            return next
          })
        }}
        className={cn(
          'absolute flex items-center gap-1.5 rounded-xl border-[1.5px] bg-card px-2.5 text-left shadow-sm transition-all duration-300',
          focusing && (hasSelected ? 'scale-[0.98] opacity-55' : 'scale-[0.96] opacity-30'),
        )}
        style={{
          left: G.groupX,
          top: placement.centerY - G.groupH / 2,
          width: G.groupW,
          height: G.groupH,
          borderColor: color,
        }}
        title={placement.collapsed ? '展开分组' : '折叠分组'}
      >
        <span className="size-2.5 shrink-0 rounded-full" style={{ background: color }} />
        <span className="min-w-0">
          <span className="block truncate text-[13px] font-bold">{group.name}</span>
          <span className="block whitespace-nowrap text-[11px] text-muted-foreground">
            {group.orders.length} 单 · {group.totalSets.toLocaleString()} 套{' '}
            {placement.collapsed ? '▸ 已折叠' : '▾'}
          </span>
        </span>
      </button>,
    )
    if (placement.collapsed) return

    for (const orderPlacement of placement.orders) {
      const order = orderPlacement.order
      const isSelected = order.id === selectedId
      const overdue = isMindmapOrderOverdue(order, today)
      paths.push(
        <path
          key={`p-order-${order.id}`}
          d={bezier(
            G.groupX + G.groupW,
            placement.centerY,
            G.orderX,
            isSelected ? orderPlacement.centerY : orderPlacement.blockY + G.orderH / 2,
          )}
          fill="none"
          stroke={color}
          strokeWidth={isSelected ? 3.5 : 2}
          opacity={focusing && !isSelected ? 0.12 : 0.65}
        />,
      )

      if (isSelected) {
        const cy = orderPlacement.centerY
        if (selectedDetailState?.status === 'loading' || !selectedDetailState) {
          nodes.push(
            <div
              key="detail-loading"
              data-mm-node
              className="absolute flex items-center gap-2 rounded-xl border bg-card px-3 text-sm text-muted-foreground shadow-sm"
              style={{ left: G.categoryX, top: cy - 22, width: 220, height: 44 }}
            >
              <Loader2 className="size-4 animate-spin" /> 加载订单明细…
            </div>,
          )
          paths.push(
            <path
              key="p-loading"
              d={bezier(G.orderX + G.orderW, cy, G.categoryX, cy)}
              fill="none"
              stroke="#94a3b8"
              strokeWidth={2.5}
              opacity={0.6}
            />,
          )
        } else if (selectedDetailState.status === 'error') {
          nodes.push(
            <div
              key="detail-error"
              data-mm-node
              className="absolute rounded-xl border border-destructive/60 bg-card px-3 py-2 shadow-sm"
              style={{ left: G.categoryX, top: cy - 36, width: 240 }}
            >
              <p className="text-sm text-destructive">{selectedDetailState.message}</p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="mt-1.5"
                onClick={() => {
                  setDetails((prev) => {
                    const next = { ...prev }
                    delete next[order.id]
                    return next
                  })
                  loadDetail(order.id)
                }}
              >
                <RotateCcw className="size-3.5" /> 重试
              </Button>
            </div>,
          )
          paths.push(
            <path
              key="p-error"
              d={bezier(G.orderX + G.orderW, cy, G.categoryX, cy)}
              fill="none"
              stroke="#dc2626"
              strokeWidth={2.5}
              opacity={0.6}
            />,
          )
        } else if (selectedDetail) {
          const categoryTotal =
            selectedDetail.categories.length * (G.categoryH + G.categoryGap) - G.categoryGap
          let categoryY = cy - categoryTotal / 2
          for (const category of selectedDetail.categories) {
            const categoryCenterY = categoryY + G.categoryH / 2
            const isOpen = category.key === openCategory
            const catColor = CATEGORY_COLORS[category.key]
            paths.push(
              <path
                key={`p-cat-${category.key}`}
                d={bezier(G.orderX + G.orderW, cy, G.categoryX, categoryCenterY)}
                fill="none"
                stroke={catColor}
                strokeWidth={isOpen ? 3.5 : 2.5}
                opacity={isOpen ? 0.9 : 0.55}
              />,
            )
            nodes.push(
              <button
                key={`cat-${category.key}`}
                type="button"
                data-mm-node
                onClick={() => {
                  setOpenCategory(category.key)
                  setSelectedLeaf(null)
                }}
                className={cn(
                  'absolute flex items-center gap-1.5 rounded-xl border-[1.5px] bg-card px-2.5 text-left shadow-sm transition-all duration-300',
                  isOpen && 'z-[5] scale-105 border-[2.5px] shadow-lg',
                )}
                style={{
                  left: G.categoryX,
                  top: categoryY,
                  width: G.categoryW,
                  height: G.categoryH,
                  borderColor: catColor,
                }}
              >
                <span className="size-2.5 shrink-0 rounded-full" style={{ background: catColor }} />
                <span className="min-w-0">
                  <span className="block whitespace-nowrap text-[13px] font-bold">
                    {category.name}
                  </span>
                  <span className="block truncate text-[11px] text-muted-foreground">
                    {category.summary}
                  </span>
                </span>
              </button>,
            )
            if (isOpen) {
              const leafTotal = category.leaves.length * (G.leafH + G.leafGap) - G.leafGap
              let leafY = cy - leafTotal / 2
              for (const leaf of category.leaves) {
                const leafCenterY = leafY + G.leafH / 2
                paths.push(
                  <path
                    key={`p-leaf-${leaf.id}`}
                    d={bezier(G.categoryX + G.categoryW, categoryCenterY, G.leafX, leafCenterY)}
                    fill="none"
                    stroke={catColor}
                    strokeWidth={2}
                    opacity={0.6}
                  />,
                )
                nodes.push(
                  <Link
                    key={`leaf-${leaf.id}`}
                    href={leaf.href}
                    data-mm-node
                    onClick={() => setSelectedLeaf(leaf.id)}
                    className={cn(
                      'absolute block overflow-hidden rounded-xl border-[1.5px] bg-card px-2.5 py-1.5 shadow-sm transition-all duration-300 hover:border-primary',
                      selectedLeaf === leaf.id && 'z-[5] scale-105 border-[2.5px] border-primary shadow-lg',
                      leaf.warn && selectedLeaf !== leaf.id && 'border-destructive/70',
                    )}
                    style={{ left: G.leafX, top: leafY, width: G.leafW, height: G.leafH }}
                    title={`${leaf.title} — ${leaf.sub}`}
                  >
                    <span className="block truncate text-xs font-semibold">
                      {leaf.title}
                      {leaf.warn ? <span className="ml-1 font-bold text-destructive">注意</span> : null}
                    </span>
                    <span className="mt-px block truncate text-[11px] text-muted-foreground">
                      {leaf.sub}
                    </span>
                  </Link>,
                )
                leafY += G.leafH + G.leafGap
              }
            }
            categoryY += G.categoryH + G.categoryGap
          }
        }
      }

      const pct =
        order.totalSets > 0
          ? Math.min(100, Math.round((order.shippedSets / order.totalSets) * 100))
          : 0
      nodes.push(
        <div
          key={`order-${order.id}`}
          data-mm-node
          role="button"
          tabIndex={0}
          onClick={() => selectOrder(order.id)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              selectOrder(order.id)
            }
          }}
          className={cn(
            'absolute cursor-pointer overflow-hidden rounded-xl border-[1.5px] bg-card px-2.5 py-2 shadow-sm transition-all duration-300',
            isSelected
              ? 'z-[6] scale-[1.06] border-[2.5px] border-primary shadow-xl'
              : focusing
                ? 'scale-[0.96] opacity-30'
                : 'hover:border-primary',
            overdue && !isSelected && 'border-destructive/70',
          )}
          style={{
            left: G.orderX,
            top: orderPlacement.nodeY,
            width: G.orderW,
            height: orderPlacement.nodeH,
          }}
          title={isSelected ? '再点一次退出聚焦' : '点选聚焦展开明细'}
        >
          <span className="font-mono text-[10px] text-muted-foreground">{order.code}</span>{' '}
          <Badge
            variant={orderStatusBadgeVariant(order.status as OrderStatus)}
            className="px-1.5 py-0 text-[10px]"
          >
            {order.statusLabel}
          </Badge>
          {overdue ? (
            <Badge variant="destructive" className="ml-1 px-1.5 py-0 text-[10px]">
              逾期
            </Badge>
          ) : null}
          <div className="truncate text-[13px] font-bold">{order.title}</div>
          {isSelected ? (
            <div className="mt-1.5 border-t border-dashed pt-1.5 text-[11.5px] leading-[1.7]">
              <span className="text-muted-foreground">客户</span> {order.customerName}
              {showAmount && order.totalAmount != null ? (
                <>
                  {'　'}
                  <span className="text-muted-foreground">金额</span> {order.currency ?? ''}{' '}
                  {order.totalAmount.toLocaleString()}
                </>
              ) : null}
              <br />
              <span className="text-muted-foreground">发货</span>{' '}
              {order.shippedSets.toLocaleString()} / {order.totalSets.toLocaleString()} 套（
              {pct}%）
              <div className="my-1 h-1.5 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
              </div>
              {order.subContractCount !== undefined ? (
                <>
                  <span className="text-muted-foreground">拆单</span>{' '}
                  {order.subContractsDelivered ?? 0}/{order.subContractCount} 已交付{'　'}
                </>
              ) : null}
              <span className="text-muted-foreground">预计出货</span>{' '}
              {order.expectedShipDate ?? '未填'}
              {overdue ? <span className="ml-1 font-bold text-destructive">已逾期</span> : null}
              <br />
              <Link
                href={`/orders/${order.id}`}
                onClick={(e) => e.stopPropagation()}
                className="mt-1 inline-block rounded-lg bg-primary px-3 py-1 text-xs font-semibold text-primary-foreground hover:bg-primary/90"
              >
                打开订单详情 →
              </Link>
            </div>
          ) : (
            <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
              {order.customerName} · {order.totalSets.toLocaleString()} 套 · 已发{' '}
              {order.shippedSets.toLocaleString()} · 预计 {order.expectedShipDate ?? '未填'}
            </div>
          )}
        </div>,
      )
    }
  })

  return (
    <div className="overflow-hidden rounded-xl border bg-background">
      <div className="flex flex-wrap items-center gap-1.5 border-b bg-muted/30 px-3 py-2">
        <div className="flex overflow-hidden rounded-full border">
          {(Object.keys(MINDMAP_GROUP_BY_LABELS) as MindmapGroupBy[]).map((by) => (
            <button
              key={by}
              type="button"
              onClick={() => {
                setGroupBy(by)
                setCollapsed(new Set())
                setSelectedId(null)
                setSelectedLeaf(null)
                lastFocusKeyRef.current = null
                fit(false)
              }}
              className={cn(
                'px-2.5 py-1 text-xs',
                groupBy === by
                  ? 'bg-primary font-semibold text-primary-foreground'
                  : 'text-muted-foreground hover:bg-muted',
              )}
            >
              {MINDMAP_GROUP_BY_LABELS[by]}
            </button>
          ))}
        </div>
        {selectedOrder ? (
          <Button type="button" size="sm" variant="destructive" className="h-7 rounded-full px-2.5 text-xs" onClick={exitFocus}>
            <X className="size-3.5" /> 退出聚焦：{selectedOrder.code}
          </Button>
        ) : null}
        <div className="ml-auto flex items-center gap-1.5">
          <Button type="button" size="sm" variant="outline" className="h-7 rounded-full px-2 text-xs" onClick={() => zoomBy(0.83)} aria-label="缩小">
            <Minus className="size-3.5" />
          </Button>
          <Button type="button" size="sm" variant="outline" className="h-7 rounded-full px-2 text-xs" onClick={() => zoomBy(1.2)} aria-label="放大">
            <Plus className="size-3.5" />
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 rounded-full px-2.5 text-xs"
            onClick={() => fit(focusing)}
          >
            <Maximize className="size-3.5" /> 适应屏幕
          </Button>
        </div>
        <p className="w-full text-[11px] text-muted-foreground">
          点订单聚焦展开游戏/部件、拆单、发货批次、文件、刀模，其余节点变暗缩小；点分类切换明细，点明细跳对应位置；拖拽空白平移，滚轮/双指缩放。
        </p>
      </div>
      <div
        ref={viewRef}
        className={cn('relative touch-none overflow-hidden', dragging ? 'cursor-grabbing' : 'cursor-grab')}
        style={{
          height,
          backgroundImage:
            'radial-gradient(circle, var(--border) 1px, transparent 1px)',
          backgroundSize: '22px 22px',
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
      >
        <div
          className="absolute left-0 top-0 origin-top-left"
          style={{
            width: G.expandedWidth,
            height: layout.totalH,
            transform: transform
              ? `translate(${transform.tx}px, ${transform.ty}px) scale(${transform.scale})`
              : undefined,
            transition: dragging ? 'none' : 'transform 0.45s ease',
            visibility: transform ? 'visible' : 'hidden',
          }}
        >
          <svg
            width={G.expandedWidth}
            height={layout.totalH}
            className="absolute left-0 top-0"
            aria-hidden
          >
            {paths}
          </svg>
          {nodes}
        </div>
      </div>
    </div>
  )
}
