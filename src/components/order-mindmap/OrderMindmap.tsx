'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import {
  AlertTriangle,
  ChevronsDownUp,
  ChevronsUpDown,
  Download,
  Loader2,
  Maximize,
  Maximize2,
  Minimize2,
  Minus,
  MousePointerClick,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  X,
} from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  buildMindmapExportSvg,
  computeFitTransform,
  computeFocusTransform,
  computeMindmapLayout,
  countCategoryWarnings,
  defaultCollapsedGroupKeys,
  filterMindmapOrders,
  groupMindmapOrders,
  isMindmapOrderOverdue,
  MINDMAP_GEOMETRY as G,
  MINDMAP_GROUP_BY_LABELS,
  type MindmapCategoryKey,
  type MindmapDetail,
  type MindmapGroupBy,
  type MindmapOrder,
  type MindmapTransform,
  pinchTransform,
  summarizeMindmapGroup,
  zoomTransformAtPoint,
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
  /** 点击选中订单卡片「问 AI」回调（可选） */
  onAskOrder?: (order: MindmapOrder) => void
}

/**
 * 订单思维导图（共享组件：订单列表 / 助手查询 / 手机聊天）。
 * 中心 → 分组（客户/状态/出货月）→ 订单 → 五个分类分支 → 明细叶节点。
 * 支持：光标锚点缩放、双指捏合锚点跟随、全屏查看、导图内搜索/仅逾期/一键折叠、
 * 分组与分类风险信号上浮、手机窄屏底部清晰明细抽屉、PNG/SVG 导出。
 */
export function OrderMindmap({
  orders,
  centerTitle,
  centerSub,
  showAmount = false,
  height = 560,
  emptyText = '暂无订单，换个筛选条件试试。',
  onAskOrder,
}: OrderMindmapProps) {
  const today = useMemo(todayShanghai, [])
  const [groupBy, setGroupBy] = useState<MindmapGroupBy>('customer')
  const [searchKeyword, setSearchKeyword] = useState('')
  const [overdueOnly, setOverdueOnly] = useState(false)

  const overdueTotal = useMemo(
    () => orders.filter((o) => isMindmapOrderOverdue(o, today)).length,
    [orders, today],
  )
  const filteredOrders = useMemo(
    () => filterMindmapOrders(orders, { keyword: searchKeyword, overdueOnly, today }),
    [orders, searchKeyword, overdueOnly, today],
  )
  const groups = useMemo(
    () => groupMindmapOrders(filteredOrders, groupBy),
    [filteredOrders, groupBy],
  )

  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() =>
    defaultCollapsedGroupKeys(groups, today),
  )
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [openCategory, setOpenCategory] = useState<MindmapCategoryKey>('components')
  const [selectedLeaf, setSelectedLeaf] = useState<string | null>(null)
  const [details, setDetails] = useState<Record<string, DetailState>>({})
  const [transform, setTransform] = useState<MindmapTransform | null>(null)
  const [dragging, setDragging] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [wheelZoomDirect, setWheelZoomDirect] = useState(false)
  const [isCompact, setIsCompact] = useState(false)

  const viewRef = useRef<HTMLDivElement | null>(null)
  const pointersRef = useRef(new Map<number, { x: number; y: number }>())
  const panStartRef = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const pinchStartRef = useRef<{
    distance: number
    midX: number
    midY: number
    scale: number
    tx: number
    ty: number
  } | null>(null)
  const transformRef = useRef<MindmapTransform | null>(transform)
  const wheelDirectRef = useRef(wheelZoomDirect || isFullscreen)

  useEffect(() => {
    transformRef.current = transform
  }, [transform])

  useEffect(() => {
    wheelDirectRef.current = wheelZoomDirect || isFullscreen
  }, [wheelZoomDirect, isFullscreen])

  // 订单集合变化（新查询/新筛选）时重置聚焦并按阈值智能折叠
  const signature = orders.map((o) => o.id).join(',')
  const lastSignatureRef = useRef(signature)
  useEffect(() => {
    if (lastSignatureRef.current === signature) return
    lastSignatureRef.current = signature
    const nextGroups = groupMindmapOrders(orders, groupBy)
    setSelectedId(null)
    setSelectedLeaf(null)
    setSearchKeyword('')
    setOverdueOnly(false)
    setCollapsed(defaultCollapsedGroupKeys(nextGroups, today))
    setTransform(null)
  }, [signature, orders, groupBy, today])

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
  const selectedOrder = filteredOrders.find((o) => o.id === selectedId) ?? null
  const focusing = selectedId !== null

  const fit = useCallback(
    (expanded: boolean) => {
      const view = viewRef.current
      if (!view) return
      const contentW = expanded ? G.expandedWidth : G.baseWidth
      setTransform(
        computeFitTransform({
          viewW: view.clientWidth,
          viewH: view.clientHeight,
          contentW,
          contentH: layout.totalH,
          mode: 'fit-all',
        }),
      )
    },
    [layout.totalH],
  )

  const focusSelected = useCallback(() => {
    const view = viewRef.current
    if (!view || !layout.selected) return
    setTransform(
      computeFocusTransform({
        viewW: view.clientWidth,
        viewH: view.clientHeight,
        selected: layout.selected,
        isCompact,
      }),
    )
  }, [layout.selected, isCompact])

  // 监听画布尺寸变化（侧边栏折叠、手机横竖屏、切换全屏）
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const updateSize = () => {
      setIsCompact(view.clientWidth < 640)
    }
    updateSize()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      setIsCompact(entry.contentRect.width < 640)
    })
    observer.observe(view)
    return () => observer.disconnect()
  }, [orders.length, isFullscreen])

  // 初始适应屏幕
  useEffect(() => {
    if (transform === null && filteredOrders.length > 0) fit(false)
  }, [transform, filteredOrders.length, fit])

  // 切换全屏时重算适应视口或重新聚焦
  const prevFullscreenRef = useRef(isFullscreen)
  useEffect(() => {
    if (prevFullscreenRef.current === isFullscreen) return
    prevFullscreenRef.current = isFullscreen
    const id = requestAnimationFrame(() => {
      if (selectedId && layout.selected) focusSelected()
      else fit(false)
    })
    return () => cancelAnimationFrame(id)
  }, [isFullscreen, selectedId, layout.selected, focusSelected, fit])

  // 全屏时锁定背景滚动
  useEffect(() => {
    if (!isFullscreen) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prevOverflow
    }
  }, [isFullscreen])

  // 选中/明细加载完成/切换分类后自动居中聚焦
  const focusKey = selectedId
    ? `${selectedId}:${selectedDetailState?.status ?? 'none'}:${openCategory}:${isCompact ? 'c' : 'w'}`
    : null
  const lastFocusKeyRef = useRef<string | null>(null)
  useEffect(() => {
    if (!focusKey || lastFocusKeyRef.current === focusKey) return
    lastFocusKeyRef.current = focusKey
    focusSelected()
  }, [focusKey, focusSelected])

  const loadDetail = useCallback((orderId: string, forceRefresh = false) => {
    setDetails((prev) => {
      if (!forceRefresh && (prev[orderId]?.status === 'ready' || prev[orderId]?.status === 'loading')) {
        return prev
      }
      return { ...prev, [orderId]: { status: 'loading' } }
    })
    void (async () => {
      try {
        const res = await fetch(`/api/orders/${orderId}/mindmap`, {
          cache: 'no-store',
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

  const exitFocus = useCallback(() => {
    setSelectedId(null)
    setSelectedLeaf(null)
    lastFocusKeyRef.current = null
    fit(false)
  }, [fit])

  const selectOrder = useCallback(
    (orderId: string, toggleIfSelected = true) => {
      if (toggleIfSelected && selectedId === orderId) {
        exitFocus()
        return
      }
      // 如果目标订单所在分组被折叠，先展开它
      const targetGroup = groups.find((g) => g.orders.some((o) => o.id === orderId))
      if (targetGroup && collapsed.has(targetGroup.key)) {
        setCollapsed((prev) => {
          const next = new Set(prev)
          next.delete(targetGroup.key)
          return next
        })
      }
      setSelectedId(orderId)
      setOpenCategory('components')
      setSelectedLeaf(null)
      lastFocusKeyRef.current = null
      loadDetail(orderId)
    },
    [selectedId, exitFocus, groups, collapsed, loadDetail],
  )

  const zoomAt = useCallback((factor: number, anchorX?: number, anchorY?: number) => {
    setTransform((prev) => {
      if (!prev) return prev
      const view = viewRef.current
      const ax = anchorX ?? (view?.clientWidth ?? 0) / 2
      const ay = anchorY ?? (view?.clientHeight ?? 0) / 2
      return zoomTransformAtPoint(prev, factor, ax, ay)
    })
  }, [])

  // 滚轮缩放：全屏或开启直接滚轮时直接缩放；内嵌默认需要 Ctrl/⌘ + 滚轮以免劫持页面滚动
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const onWheel = (e: WheelEvent) => {
      if (!wheelDirectRef.current && !e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const rect = view.getBoundingClientRect()
      const ax = e.clientX - rect.left
      const ay = e.clientY - rect.top
      zoomAt(e.deltaY < 0 ? 1.12 : 0.89, ax, ay)
    }
    view.addEventListener('wheel', onWheel, { passive: false })
    return () => view.removeEventListener('wheel', onWheel)
  }, [zoomAt, filteredOrders.length, isFullscreen])

  // 键盘导航：Esc 退出聚焦/全屏，上下键切换可见订单
  const visibleOrderIds = useMemo(
    () =>
      layout.groups.flatMap((gp) => (gp.collapsed ? [] : gp.orders.map((op) => op.order.id))),
    [layout.groups],
  )
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return
      }
      if (e.key === 'Escape') {
        if (selectedId) {
          e.preventDefault()
          exitFocus()
        } else if (isFullscreen) {
          e.preventDefault()
          setIsFullscreen(false)
        }
        return
      }
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && visibleOrderIds.length > 0 && (selectedId || isFullscreen)) {
        e.preventDefault()
        const idx = selectedId ? visibleOrderIds.indexOf(selectedId) : -1
        const nextIdx =
          e.key === 'ArrowDown'
            ? (idx + 1) % visibleOrderIds.length
            : (idx - 1 + visibleOrderIds.length) % visibleOrderIds.length
        selectOrder(visibleOrderIds[nextIdx], false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selectedId, isFullscreen, visibleOrderIds, exitFocus, selectOrder])

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('[data-mm-node],button,a,input')) return
    const view = viewRef.current
    const rect = view?.getBoundingClientRect()
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    ;(e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId)
    setDragging(true)

    if (pointersRef.current.size === 1) {
      panStartRef.current = { x: e.clientX, y: e.clientY, moved: false }
      pinchStartRef.current = null
    } else if (pointersRef.current.size === 2 && transformRef.current && rect) {
      const [a, b] = [...pointersRef.current.values()]
      pinchStartRef.current = {
        distance: Math.hypot(a.x - b.x, a.y - b.y),
        midX: (a.x + b.x) / 2 - rect.left,
        midY: (a.y + b.y) / 2 - rect.top,
        scale: transformRef.current.scale,
        tx: transformRef.current.tx,
        ty: transformRef.current.ty,
      }
      panStartRef.current = null
    }
  }

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const prevPoint = pointersRef.current.get(e.pointerId)
    if (!prevPoint) return
    const dx = e.clientX - prevPoint.x
    const dy = e.clientY - prevPoint.y
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })

    if (pointersRef.current.size === 2 && pinchStartRef.current && viewRef.current) {
      const rect = viewRef.current.getBoundingClientRect()
      const [a, b] = [...pointersRef.current.values()]
      const next = pinchTransform(pinchStartRef.current, {
        distance: Math.hypot(a.x - b.x, a.y - b.y),
        midX: (a.x + b.x) / 2 - rect.left,
        midY: (a.y + b.y) / 2 - rect.top,
      })
      setTransform(next)
      return
    }

    if (panStartRef.current && Math.hypot(e.clientX - panStartRef.current.x, e.clientY - panStartRef.current.y) > 5) {
      panStartRef.current.moved = true
    }
    setTransform((prev) => (prev ? { ...prev, tx: prev.tx + dx, ty: prev.ty + dy } : prev))
  }

  const endPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const wasSingleTapBlank =
      pointersRef.current.size === 1 && panStartRef.current && !panStartRef.current.moved
    pointersRef.current.delete(e.pointerId)
    if (pointersRef.current.size < 2) pinchStartRef.current = null
    if (pointersRef.current.size === 0) {
      setDragging(false)
      panStartRef.current = null
      if (wasSingleTapBlank && selectedId) {
        exitFocus()
      }
    }
  }

  const exportImage = useCallback(() => {
    const svg = buildMindmapExportSvg({
      centerTitle,
      centerSub,
      layout,
      today,
      selectedId,
      detail: selectedDetail,
      openCategory,
      showAmount,
    })
    const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(svgBlob)
    const filenameBase = `${centerTitle || '订单思维导图'}-${today}`.replace(/[\\/:*?"<>|]/g, '_')

    const triggerDownload = (href: string, ext: 'png' | 'svg') => {
      const a = document.createElement('a')
      a.href = href
      a.download = `${filenameBase}.${ext}`
      document.body.appendChild(a)
      a.click()
      a.remove()
    }

    const img = new Image()
    img.onload = () => {
      try {
        const scale = 2
        const canvas = document.createElement('canvas')
        canvas.width = img.width * scale
        canvas.height = img.height * scale
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('no ctx')
        ctx.fillStyle = '#ffffff'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.scale(scale, scale)
        ctx.drawImage(img, 0, 0)
        canvas.toBlob((pngBlob) => {
          if (pngBlob) {
            const pngUrl = URL.createObjectURL(pngBlob)
            triggerDownload(pngUrl, 'png')
            setTimeout(() => URL.revokeObjectURL(pngUrl), 1000)
          } else {
            triggerDownload(url, 'svg')
          }
          URL.revokeObjectURL(url)
        }, 'image/png')
      } catch {
        triggerDownload(url, 'svg')
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
    }
    img.onerror = () => {
      triggerDownload(url, 'svg')
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    }
    img.src = url
  }, [centerTitle, centerSub, layout, today, selectedId, selectedDetail, openCategory, showAmount])

  if (orders.length === 0) {
    return (
      <div className="flex items-center justify-center rounded-xl border border-dashed px-4 py-14 text-center text-sm text-muted-foreground">
        {emptyText}
      </div>
    )
  }

  const allCollapsed = groups.length > 0 && groups.every((g) => collapsed.has(g.key))
  const canvasHeight = isFullscreen ? 'calc(100vh - 116px)' : `${height}px`

  const paths: React.ReactNode[] = []
  const nodes: React.ReactNode[] = []

  if (filteredOrders.length > 0) {
    nodes.push(
      <div
        key="center"
        data-mm-node
        className={cn(
          'absolute flex flex-col justify-center rounded-xl bg-primary px-3 text-primary-foreground shadow-md transition-all duration-300',
          focusing && 'scale-[0.96] opacity-30',
        )}
        style={{
          left: G.centerX,
          top: layout.centerY - G.centerH / 2,
          width: G.centerW,
          height: G.centerH,
        }}
      >
        <div className="truncate text-[15px] font-extrabold leading-tight">{centerTitle}</div>
        <div className="mt-0.5 truncate text-[11px] opacity-85">{centerSub}</div>
      </div>,
    )
  }

  layout.groups.forEach((placement, groupIndex) => {
    const color = GROUP_COLORS[groupIndex % GROUP_COLORS.length]
    const { group } = placement
    const hasSelected = group.orders.some((o) => o.id === selectedId)
    const summary = summarizeMindmapGroup(group, today)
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
          if (!placement.collapsed && hasSelected) exitFocus()
          setCollapsed((prev) => {
            const next = new Set(prev)
            if (next.has(group.key)) next.delete(group.key)
            else next.add(group.key)
            return next
          })
        }}
        className={cn(
          'absolute flex flex-col justify-center overflow-hidden rounded-xl border-[1.5px] bg-card px-2.5 text-left shadow-sm transition-all duration-300',
          focusing && (hasSelected ? 'scale-[0.98] opacity-55' : 'scale-[0.96] opacity-30'),
        )}
        style={{
          left: G.groupX,
          top: placement.centerY - G.groupH / 2,
          width: G.groupW,
          height: G.groupH,
          borderColor: summary.overdueCount > 0 && placement.collapsed ? '#dc2626' : color,
        }}
        title={placement.collapsed ? '展开分组' : '折叠分组'}
      >
        <div className="flex items-center gap-1.5">
          <span className="size-2.5 shrink-0 rounded-full" style={{ background: color }} />
          <span className="min-w-0 flex-1 truncate text-[13px] font-bold">{group.name}</span>
          {summary.overdueCount > 0 ? (
            <span className="shrink-0 rounded bg-destructive px-1 py-px text-[10px] font-bold text-destructive-foreground">
              {summary.overdueCount} 逾期
            </span>
          ) : null}
        </div>
        <div className="mt-0.5 flex items-center justify-between pl-4 text-[10.5px] text-muted-foreground">
          <span className="truncate">
            {group.orders.length} 单 · {group.totalSets.toLocaleString()} 套
          </span>
          <span className="ml-1 shrink-0">{placement.collapsed ? '▸' : '▾'}</span>
        </div>
        <div className="absolute bottom-0 left-0 right-0 h-[2.5px] bg-muted/60">
          <div
            className="h-full transition-all"
            style={{ width: `${summary.shipProgressPct}%`, background: color }}
          />
        </div>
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
                onClick={() => loadDetail(order.id, true)}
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
            const warnCount = countCategoryWarnings(category)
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
                  borderColor: warnCount > 0 && !isOpen ? '#dc2626' : catColor,
                }}
              >
                <span className="size-2.5 shrink-0 rounded-full" style={{ background: catColor }} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-1">
                    <span className="truncate text-[13px] font-bold">{category.name}</span>
                    {warnCount > 0 ? (
                      <span className="shrink-0 rounded bg-destructive/15 px-1 text-[10px] font-bold text-destructive">
                        {warnCount} 注意
                      </span>
                    ) : null}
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
            <div className="mt-1.5 border-t border-dashed pt-1.5 text-[11.5px] leading-[1.65]">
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
                <div className="h-full bg-primary transition-all" style={{ width: `${pct}%` }} />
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
              <div className="mt-1.5 flex items-center gap-1.5">
                <Link
                  href={`/orders/${order.id}`}
                  onClick={(e) => e.stopPropagation()}
                  className="inline-block rounded-lg bg-primary px-2.5 py-1 text-xs font-semibold text-primary-foreground hover:bg-primary/90"
                >
                  打开详情 →
                </Link>
                {onAskOrder ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      onAskOrder(order)
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border bg-background px-2 py-1 text-xs font-medium hover:bg-muted"
                  >
                    <Sparkles className="size-3" /> 问 AI
                  </button>
                ) : null}
              </div>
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

  const openCategoryObj =
    selectedDetail?.categories.find((c) => c.key === openCategory) ?? selectedDetail?.categories[0]

  return (
    <div
      className={cn(
        'overflow-hidden rounded-xl border bg-background',
        isFullscreen && 'fixed inset-2 z-50 flex flex-col shadow-2xl sm:inset-4',
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5 border-b bg-muted/30 px-3 py-2">
        <div className="flex overflow-hidden rounded-full border">
          {(Object.keys(MINDMAP_GROUP_BY_LABELS) as MindmapGroupBy[]).map((by) => (
            <button
              key={by}
              type="button"
              onClick={() => {
                setGroupBy(by)
                const nextGroups = groupMindmapOrders(filteredOrders, by)
                setCollapsed(defaultCollapsedGroupKeys(nextGroups, today))
                setSelectedId(null)
                setSelectedLeaf(null)
                lastFocusKeyRef.current = null
                setTransform(null)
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

        <div className="relative w-36 sm:w-44">
          <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={searchKeyword}
            onChange={(e) => {
              setSearchKeyword(e.target.value)
              setSelectedId(null)
              setTransform(null)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && filteredOrders.length > 0) {
                e.preventDefault()
                selectOrder(filteredOrders[0].id, false)
              }
            }}
            placeholder="定位单号/客户/游戏"
            className="h-7 rounded-full pl-7 pr-6 text-xs"
          />
          {searchKeyword ? (
            <button
              type="button"
              aria-label="清空搜索"
              onClick={() => {
                setSearchKeyword('')
                setTransform(null)
              }}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3" />
            </button>
          ) : null}
        </div>

        {overdueTotal > 0 ? (
          <Button
            type="button"
            size="sm"
            variant={overdueOnly ? 'destructive' : 'outline'}
            className="h-7 rounded-full px-2.5 text-xs"
            onClick={() => {
              setOverdueOnly((v) => !v)
              setSelectedId(null)
              setCollapsed(new Set())
              setTransform(null)
            }}
          >
            <AlertTriangle className="size-3.5" /> 仅逾期 ({overdueTotal})
          </Button>
        ) : null}

        {groups.length > 1 ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 rounded-full px-2.5 text-xs"
            onClick={() => {
              if (allCollapsed) {
                setCollapsed(new Set())
              } else {
                if (selectedId) exitFocus()
                setCollapsed(new Set(groups.map((g) => g.key)))
              }
              setTransform(null)
            }}
          >
            {allCollapsed ? (
              <>
                <ChevronsUpDown className="size-3.5" /> 全部展开
              </>
            ) : (
              <>
                <ChevronsDownUp className="size-3.5" /> 全部折叠
              </>
            )}
          </Button>
        ) : null}

        {selectedOrder ? (
          <>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              className="h-7 rounded-full px-2.5 text-xs"
              onClick={exitFocus}
            >
              <X className="size-3.5" /> 退出聚焦：{selectedOrder.code}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 rounded-full px-2 text-xs"
              onClick={() => loadDetail(selectedOrder.id, true)}
              title="刷新该订单最新明细"
            >
              <RefreshCw
                className={cn('size-3.5', selectedDetailState?.status === 'loading' && 'animate-spin')}
              />
            </Button>
          </>
        ) : null}

        <div className="ml-auto flex flex-wrap items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 rounded-full px-2 text-xs"
            onClick={() => zoomAt(0.83)}
            aria-label="缩小"
          >
            <Minus className="size-3.5" />
          </Button>
          <span className="min-w-10 text-center font-mono text-[11px] text-muted-foreground">
            {transform ? `${Math.round(transform.scale * 100)}%` : '—'}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 rounded-full px-2 text-xs"
            onClick={() => zoomAt(1.2)}
            aria-label="放大"
          >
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
          {!isFullscreen ? (
            <Button
              type="button"
              size="sm"
              variant={wheelZoomDirect ? 'default' : 'outline'}
              className="hidden h-7 rounded-full px-2 text-xs sm:inline-flex"
              onClick={() => setWheelZoomDirect((v) => !v)}
              title={wheelZoomDirect ? '当前：直接滚轮缩放画布' : '当前：Ctrl/⌘ + 滚轮缩放，不挡页面滚动'}
            >
              <MousePointerClick className="size-3.5" /> {wheelZoomDirect ? '直接滚轮' : 'Ctrl+滚轮'}
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 rounded-full px-2 text-xs"
            onClick={exportImage}
            title="导出当前思维导图图片"
          >
            <Download className="size-3.5" /> <span className="hidden sm:inline">导出图</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant={isFullscreen ? 'default' : 'outline'}
            className="h-7 rounded-full px-2 text-xs"
            onClick={() => setIsFullscreen((v) => !v)}
            title={isFullscreen ? '退出全屏 (Esc)' : '全屏查看'}
          >
            {isFullscreen ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
          </Button>
        </div>

        <p className="w-full text-[11px] text-muted-foreground">
          点订单聚焦展开五大分支（含逾期/缺文件/刀模警告上浮）；点空白或按 Esc 退出聚焦；拖拽空白平移，
          {wheelZoomDirect || isFullscreen ? '滚轮/双指缩放' : 'Ctrl+滚轮 / 双指缩放'}。
        </p>
      </div>

      {filteredOrders.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 px-4 py-16 text-center text-sm text-muted-foreground">
          <span>没有匹配当前过滤条件的订单。</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setSearchKeyword('')
              setOverdueOnly(false)
              setTransform(null)
            }}
          >
            清空导图过滤
          </Button>
        </div>
      ) : (
        <div
          ref={viewRef}
          className={cn(
            'relative touch-none overflow-hidden',
            isFullscreen && 'flex-1',
            dragging ? 'cursor-grabbing' : 'cursor-grab',
          )}
          style={{
            height: isFullscreen ? undefined : canvasHeight,
            minHeight: isFullscreen ? 260 : undefined,
            backgroundImage: 'radial-gradient(circle, var(--border) 1px, transparent 1px)',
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
              transition: dragging ? 'none' : 'transform 0.35s ease',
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
      )}

      {/* 手机/窄屏底部正常字号明细抽屉：避免缩放后叶节点文字太小看不清 */}
      {isCompact && selectedOrder ? (
        <div className="border-t bg-card p-3 space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-mono text-xs text-muted-foreground">{selectedOrder.code}</span>
                <Badge variant={orderStatusBadgeVariant(selectedOrder.status as OrderStatus)}>
                  {selectedOrder.statusLabel}
                </Badge>
                {isMindmapOrderOverdue(selectedOrder, today) ? (
                  <Badge variant="destructive">逾期</Badge>
                ) : null}
              </div>
              <div className="truncate text-sm font-bold">{selectedOrder.title}</div>
              <div className="text-xs text-muted-foreground">
                {selectedOrder.customerName} · 已发 {selectedOrder.shippedSets.toLocaleString()}/
                {selectedOrder.totalSets.toLocaleString()} 套 · 预计{' '}
                {selectedOrder.expectedShipDate ?? '未填'}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {onAskOrder ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-xs"
                  onClick={() => onAskOrder(selectedOrder)}
                >
                  <Sparkles className="size-3.5" /> 问 AI
                </Button>
              ) : null}
              <Link
                href={`/orders/${selectedOrder.id}`}
                className="inline-flex h-7 items-center rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground"
              >
                详情 →
              </Link>
            </div>
          </div>

          {selectedDetailState?.status === 'loading' ? (
            <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" /> 正在加载订单明细…
            </div>
          ) : selectedDetailState?.status === 'error' ? (
            <div className="flex items-center justify-between rounded-lg border border-destructive/50 px-2.5 py-2 text-xs text-destructive">
              <span>{selectedDetailState.message}</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => loadDetail(selectedOrder.id, true)}
              >
                重试
              </Button>
            </div>
          ) : selectedDetail ? (
            <>
              <div className="flex gap-1.5 overflow-x-auto pb-1">
                {selectedDetail.categories.map((cat) => {
                  const warnCount = countCategoryWarnings(cat)
                  const active = cat.key === openCategory
                  return (
                    <button
                      key={cat.key}
                      type="button"
                      onClick={() => setOpenCategory(cat.key)}
                      className={cn(
                        'flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-xs',
                        active ? 'border-primary bg-primary font-semibold text-primary-foreground' : 'bg-background',
                      )}
                    >
                      <span>{cat.name}</span>
                      {warnCount > 0 ? (
                        <span
                          className={cn(
                            'rounded-full px-1 text-[10px] font-bold',
                            active ? 'bg-destructive text-destructive-foreground' : 'bg-destructive/15 text-destructive',
                          )}
                        >
                          {warnCount}
                        </span>
                      ) : null}
                    </button>
                  )
                })}
              </div>
              {openCategoryObj ? (
                <ul className="max-h-44 divide-y overflow-y-auto rounded-lg border bg-background">
                  {openCategoryObj.leaves.map((leaf) => (
                    <li key={leaf.id}>
                      <Link
                        href={leaf.href}
                        className="block px-3 py-2 text-xs hover:bg-muted/50"
                      >
                        <div className={cn('font-semibold', leaf.warn && 'text-destructive')}>
                          {leaf.title}
                        </div>
                        <div className="text-[11px] text-muted-foreground">{leaf.sub}</div>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
