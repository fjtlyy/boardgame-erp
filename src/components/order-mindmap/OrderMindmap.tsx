'use client'

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import {
  AlertTriangle,
  ArrowUpDown,
  Check,
  ChevronRight,
  Compass,
  Copy,
  Download,
  ExternalLink,
  Layers,
  Loader2,
  Map as MapIcon,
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
  Waves,
  X,
} from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  buildMindmapExportSvg,
  computeCategoryPlacements,
  computeFitTransform,
  computeFocusTransform,
  computeGroupFocusTransform,
  computeMindmapLayout,
  countCategoryWarnings,
  filterMindmapOrders,
  groupMindmapOrders,
  isMindmapOrderOverdue,
  mindmapOrderHealth,
  firstMindmapLeafChain,
  firstMindmapOpenLeafIds,
  mindmapHierarchyTrail,
  toggleMindmapOpenLeafIds,
  MINDMAP_GEOMETRY as G,
  MINDMAP_GROUP_BY_LABELS,
  MINDMAP_ORDER_SORT_LABELS,
  type MindmapCategoryKey,
  type MindmapCategoryLeafPlacement,
  type MindmapDetail,
  type MindmapGroupBy,
  type MindmapGroupPlacement,
  type MindmapLeaf,
  type MindmapOpenCategory,
  type MindmapOrder,
  type MindmapOrderSort,
  type MindmapTheme,
  type MindmapTransform,
  pinchTransform,
  sortMindmapGroupsOrders,
  summarizeMindmapGroup,
  zoomTransformAtPoint,
} from '@/lib/order-mindmap'
import {
  orderStatusBadgeVariant,
  type OrderStatus,
  type OrderStatusBadgeVariant,
} from '@/lib/order-status-workflow'
import { cn } from '@/lib/utils'

import { MindmapBackdrop } from './MindmapBackdrop'

const GROUP_COLORS = ['#2dd4bf', '#fbbf24', '#a78bfa', '#fb7185', '#38bdf8', '#a3e635']
const CATEGORY_COLORS: Record<MindmapCategoryKey, string> = {
  components: '#2dd4bf',
  subcontracts: '#fbbf24',
  shipments: '#38bdf8',
  files: '#a78bfa',
  dies: '#fb7185',
}
const CATEGORY_ORDER: MindmapCategoryKey[] = [
  'components',
  'subcontracts',
  'shipments',
  'files',
  'dies',
]

const STATUS_DARK_BADGE: Record<OrderStatusBadgeVariant, string> = {
  secondary: 'border-slate-400/35 bg-slate-500/25 text-slate-200',
  destructive: 'border-rose-400/45 bg-rose-500/25 text-rose-200',
  success: 'border-emerald-400/40 bg-emerald-500/20 text-emerald-200',
  warn: 'border-amber-400/40 bg-amber-500/20 text-amber-200',
  info: 'border-sky-400/40 bg-sky-500/20 text-sky-200',
}

const THEME_STORAGE_KEY = 'boardgame-erp:mindmap-theme'

type DetailState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; detail: MindmapDetail }

type ContextMenuPayload =
  | { kind: 'group'; placement: MindmapGroupPlacement }
  | { kind: 'order'; order: MindmapOrder }
  | { kind: 'leaf'; leaf: MindmapLeaf }

type ContextMenuState = ContextMenuPayload & { x: number; y: number }

function formatLeafFullCopyText(leaf: MindmapLeaf): string {
  const head = `${leaf.title}：${leaf.sub}`
  if (!leaf.children?.length) return head
  const lines = [head]
  for (const child of leaf.children) {
    lines.push(`- ${child.title}：${child.sub}`)
    if (child.children?.length) {
      for (const grand of child.children) {
        lines.push(`  · ${grand.title}：${grand.sub}`)
      }
    }
  }
  return lines.join('\n')
}

function formatOrderSummary(order: MindmapOrder, showAmount: boolean): string {
  const parts = [
    `${order.code} · ${order.title}`,
    `客户：${order.customerName}`,
    `状态：${order.statusLabel}`,
    `发货：${order.shippedSets.toLocaleString()} / ${order.totalSets.toLocaleString()} 套`,
    `预计出货：${order.expectedShipDate ?? '未填'}`,
  ]
  if (showAmount && order.totalAmount != null) {
    parts.push(`金额：${order.currency ?? ''} ${order.totalAmount.toLocaleString()}`.trim())
  }
  return parts.join(' | ')
}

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
  selectedOrderIds?: string[]
  onToggleOrderSelect?: (order: MindmapOrder) => void
}

/**
 * 订单思维导图（共享组件：订单列表 / 助手查询 / 手机聊天）。
 * 中心 → 分组（客户/状态/出货月）→ 订单 → 五个分类分支 → 明细叶节点。
 * 全量展开不折叠不截断；支持 3D 深空/深海视差背景、2 级分组流光金边+开灯+心率脉冲选中态、
 * 迷你导航小地图、悬浮面包屑与完整规格速览。
 */
export function OrderMindmap({
  orders,
  centerTitle,
  centerSub,
  showAmount = false,
  height = 560,
  emptyText = '暂无订单，换个筛选条件试试。',
  onAskOrder,
  selectedOrderIds,
  onToggleOrderSelect,
}: OrderMindmapProps) {
  const today = useMemo(todayShanghai, [])
  const rawUid = useId()
  const glowFilterId = `mm-glow-${rawUid.replace(/[^a-zA-Z0-9_-]/g, '')}`

  const [theme, setTheme] = useState<MindmapTheme>('space')
  const [groupBy, setGroupBy] = useState<MindmapGroupBy>('customer')
  const [orderSort, setOrderSort] = useState<MindmapOrderSort>('default')
  const [groupOverdueOnly, setGroupOverdueOnly] = useState(false)
  const [searchKeyword, setSearchKeyword] = useState('')
  const [overdueOnly, setOverdueOnly] = useState(false)

  const [selectedGroupKey, setSelectedGroupKey] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [openCategory, setOpenCategory] = useState<MindmapOpenCategory>('components')
  const [openLeafIds, setOpenLeafIds] = useState<Set<string>>(() => new Set())
  const [selectedLeaf, setSelectedLeaf] = useState<string | null>(null)
  const [hoveredLeaf, setHoveredLeaf] = useState<{
    leaf: MindmapLeaf
    categoryName: string
    color: string
  } | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [details, setDetails] = useState<Record<string, DetailState>>({})
  const [transform, setTransform] = useState<MindmapTransform | null>(null)
  const [dragging, setDragging] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [wheelZoomDirect, setWheelZoomDirect] = useState(false)
  const [isCompact, setIsCompact] = useState(false)
  const [showMinimap, setShowMinimap] = useState(true)
  const [viewSize, setViewSize] = useState({ w: 960, h: height })

  const viewRef = useRef<HTMLDivElement | null>(null)
  const minimapRef = useRef<HTMLDivElement | null>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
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
  const pointerParallaxRef = useRef<{ nx: number; ny: number }>({ nx: 0, ny: 0 })
  const wheelDirectRef = useRef(wheelZoomDirect || isFullscreen)

  // 读取用户上次选择的 3D 主题偏好（异步更新避免 hydration 不一致）
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(THEME_STORAGE_KEY)
      if (saved === 'space' || saved === 'ocean') {
        queueMicrotask(() => setTheme(saved))
      }
    } catch {
      // ignore storage errors
    }
  }, [])

  const toggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next: MindmapTheme = prev === 'space' ? 'ocean' : 'space'
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next)
      } catch {
        // ignore storage errors
      }
      return next
    })
  }, [])

  useEffect(() => {
    transformRef.current = transform
  }, [transform])

  useEffect(() => {
    wheelDirectRef.current = wheelZoomDirect || isFullscreen
  }, [wheelZoomDirect, isFullscreen])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  const copyText = useCallback(async (text: string, label: string, key?: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
      } else {
        const ta = document.createElement('textarea')
        ta.value = text
        ta.setAttribute('readonly', '')
        ta.style.position = 'fixed'
        ta.style.opacity = '0'
        document.body.appendChild(ta)
        ta.select()
        document.execCommand('copy')
        ta.remove()
      }
      toast.success(`已复制${label}`)
      if (key) {
        setCopiedKey(key)
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
        copyTimerRef.current = setTimeout(() => setCopiedKey(null), 1800)
      }
    } catch {
      toast.error('复制失败，请手动复制')
    }
  }, [])

  const openContextMenu = useCallback(
    (e: React.MouseEvent, menu: ContextMenuPayload) => {
      e.preventDefault()
      e.stopPropagation()
      const view = viewRef.current
      if (!view) return
      const rect = view.getBoundingClientRect()
      const rawX = e.clientX - rect.left
      const rawY = e.clientY - rect.top
      const x = Math.max(8, Math.min(Math.max(8, rect.width - 208), rawX))
      const y = Math.max(8, Math.min(Math.max(8, rect.height - 204), rawY))
      setContextMenu({ ...menu, x, y })
    },
    [],
  )

  const overdueTotal = useMemo(
    () => orders.filter((o) => isMindmapOrderOverdue(o, today)).length,
    [orders, today],
  )
  const filteredOrders = useMemo(
    () => filterMindmapOrders(orders, { keyword: searchKeyword, overdueOnly, today }),
    [orders, searchKeyword, overdueOnly, today],
  )
  const baseGroups = useMemo(
    () => groupMindmapOrders(filteredOrders, groupBy),
    [filteredOrders, groupBy],
  )
  const groups = useMemo(
    () =>
      sortMindmapGroupsOrders(baseGroups, {
        sortBy: orderSort,
        today,
        groupKey: selectedGroupKey,
        groupOverdueOnly,
      }),
    [baseGroups, orderSort, today, selectedGroupKey, groupOverdueOnly],
  )
  const selectedBaseGroup = baseGroups.find((g) => g.key === selectedGroupKey) ?? null
  const selectedGroupBaseOverdueCount = useMemo(
    () => (selectedBaseGroup ? summarizeMindmapGroup(selectedBaseGroup, today).overdueCount : 0),
    [selectedBaseGroup, today],
  )

  // 订单集合变化（新查询/新筛选）时重置聚焦，全部展开无折叠
  const signature = orders.map((o) => o.id).join(',')
  const lastSignatureRef = useRef(signature)
  useEffect(() => {
    if (lastSignatureRef.current === signature) return
    lastSignatureRef.current = signature
    setSelectedGroupKey(null)
    setSelectedId(null)
    setOpenLeafIds(new Set())
    setSelectedLeaf(null)
    setHoveredLeaf(null)
    setContextMenu(null)
    setOrderSort('default')
    setGroupOverdueOnly(false)
    setSearchKeyword('')
    setOverdueOnly(false)
    setTransform(null)
  }, [signature])

  const selectedDetailState = selectedId ? details[selectedId] : undefined
  const selectedDetail =
    selectedDetailState?.status === 'ready' ? selectedDetailState.detail : null

  // 明细加载后只展开第一个游戏及其第一个配件，其余折叠淡化，点选切换
  const detailFirstOpenKey = selectedDetail
    ? `${selectedDetail.orderId}:${[...firstMindmapOpenLeafIds(selectedDetail)].join(',')}`
    : ''
  const lastDetailFirstOpenRef = useRef('')
  useEffect(() => {
    if (!detailFirstOpenKey || lastDetailFirstOpenRef.current === detailFirstOpenKey) return
    lastDetailFirstOpenRef.current = detailFirstOpenKey
    setOpenLeafIds(firstMindmapOpenLeafIds(selectedDetail))
    setSelectedLeaf(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailFirstOpenKey])
  const layout = useMemo(
    () =>
      computeMindmapLayout({
        groups,
        selectedId,
        detail: selectedDetail,
        openCategory,
        openLeafIds,
      }),
    [groups, selectedId, selectedDetail, openCategory, openLeafIds],
  )

  const toggleLeaf = useCallback((leaf: MindmapLeaf, siblings: readonly MindmapLeaf[] = []) => {
    if (!leaf.children?.length) return
    setSelectedLeaf(leaf.id)
    setOpenLeafIds((prev) => toggleMindmapOpenLeafIds(prev, leaf, siblings))
  }, [])

  const selectedOrder = filteredOrders.find((o) => o.id === selectedId) ?? null
  const selectedGroupPlacement =
    layout.groups.find((gp) => gp.group.key === selectedGroupKey) ?? null
  const focusingOrder = selectedId !== null
  const focusingGroup = !focusingOrder && selectedGroupPlacement !== null
  const focusing = focusingOrder || focusingGroup

  const fit = useCallback(
    (expanded: boolean) => {
      const view = viewRef.current
      if (!view) return
      const contentW = expanded ? Math.max(G.expandedWidth, layout.contentW) : G.baseWidth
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
    [layout.totalH, layout.contentW],
  )

  const focusGroup = useCallback((groupPlacement: MindmapGroupPlacement) => {
    const view = viewRef.current
    if (!view) return
    setTransform(
      computeGroupFocusTransform({
        viewW: view.clientWidth,
        viewH: view.clientHeight,
        group: groupPlacement,
      }),
    )
  }, [])

  const focusSelected = useCallback(() => {
    const view = viewRef.current
    if (!view || !layout.selected) return
    const focusLeft =
      layout.maxLeafDepth >= 2 && view.clientWidth < 1380 ? G.categoryX - 16 : G.orderX - 8
    setTransform(
      computeFocusTransform({
        viewW: view.clientWidth,
        viewH: view.clientHeight,
        selected: layout.selected,
        isCompact,
        contentW: layout.contentW,
        focusLeft,
      }),
    )
  }, [layout.selected, layout.contentW, layout.maxLeafDepth, isCompact])

  // 监听画布尺寸变化（侧边栏折叠、手机横竖屏、切换全屏）
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const updateSize = () => {
      const w = view.clientWidth
      const h = view.clientHeight
      setIsCompact(w < 640)
      setViewSize({ w, h })
    }
    updateSize()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      const { width: w, height: h } = entry.contentRect
      setIsCompact(w < 640)
      setViewSize({ w, h })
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
      else if (selectedGroupPlacement) focusGroup(selectedGroupPlacement)
      else fit(false)
    })
    return () => cancelAnimationFrame(id)
  }, [isFullscreen, selectedId, layout.selected, selectedGroupPlacement, focusSelected, focusGroup, fit])

  // 全屏时锁定背景滚动
  useEffect(() => {
    if (!isFullscreen) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prevOverflow
    }
  }, [isFullscreen])

  // 选中/明细加载完成/切换分类/展开深度变化后自动居中聚焦
  const focusKey = selectedId
    ? `${selectedId}:${selectedDetailState?.status ?? 'none'}:${openCategory}:${layout.maxLeafDepth}:${isCompact ? 'c' : 'w'}`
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
    setSelectedGroupKey(null)
    setOpenLeafIds(new Set())
    setSelectedLeaf(null)
    setHoveredLeaf(null)
    setContextMenu(null)
    setGroupOverdueOnly(false)
    lastFocusKeyRef.current = null
    fit(false)
  }, [fit])

  const clearOrderOnly = useCallback(() => {
    setSelectedId(null)
    setOpenLeafIds(new Set())
    setSelectedLeaf(null)
    setHoveredLeaf(null)
    setContextMenu(null)
    lastFocusKeyRef.current = null
    if (selectedGroupPlacement) {
      focusGroup(selectedGroupPlacement)
    } else {
      fit(false)
    }
  }, [selectedGroupPlacement, focusGroup, fit])

  const selectGroup = useCallback(
    (placement: MindmapGroupPlacement) => {
      setContextMenu(null)
      if (selectedGroupKey === placement.group.key && !selectedId) {
        exitFocus()
        return
      }
      setSelectedId(null)
      setOpenLeafIds(new Set())
      setSelectedLeaf(null)
      setHoveredLeaf(null)
      setGroupOverdueOnly(false)
      lastFocusKeyRef.current = null
      setSelectedGroupKey(placement.group.key)
      focusGroup(placement)
    },
    [selectedGroupKey, selectedId, exitFocus, focusGroup],
  )

  const selectOrder = useCallback(
    (orderId: string, toggleIfSelected = true) => {
      setContextMenu(null)
      if (toggleIfSelected && onToggleOrderSelect) {
        const ord = groups.flatMap((g) => g.orders).find((o) => o.id === orderId)
        if (ord) onToggleOrderSelect(ord)
      }
      if (toggleIfSelected && selectedId === orderId) {
        exitFocus()
        return
      }
      const parentGroup = groups.find((g) => g.orders.some((o) => o.id === orderId))
      if (parentGroup) setSelectedGroupKey(parentGroup.key)
      setGroupOverdueOnly(false)
      setSelectedId(orderId)
      setOpenCategory('components')
      setOpenLeafIds(new Set())
      setSelectedLeaf(null)
      setHoveredLeaf(null)
      lastFocusKeyRef.current = null
      loadDetail(orderId)
    },
    [selectedId, exitFocus, groups, loadDetail, onToggleOrderSelect],
  )

  const zoomAt = useCallback((factor: number, anchorX?: number, anchorY?: number) => {
    setContextMenu(null)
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

  // 键盘导航：Esc 逐级退出，↑/↓ 切换订单，←/→ 切换分类，0 适应屏幕，F 切换全屏
  const visibleOrderIds = useMemo(
    () => layout.groups.flatMap((gp) => gp.orders.map((op) => op.order.id)),
    [layout.groups],
  )
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return
      }
      if (e.key === 'Escape') {
        if (contextMenu) {
          e.preventDefault()
          setContextMenu(null)
        } else if (openLeafIds.size > 0) {
          e.preventDefault()
          setOpenLeafIds(new Set())
        } else if (selectedId) {
          e.preventDefault()
          exitFocus()
        } else if (selectedGroupKey) {
          e.preventDefault()
          exitFocus()
        } else if (isFullscreen) {
          e.preventDefault()
          setIsFullscreen(false)
        }
        return
      }
      if (e.key === '0') {
        e.preventDefault()
        fit(focusingOrder)
        return
      }
      if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault()
        setIsFullscreen((v) => !v)
        return
      }
      if (
        (e.key === 'ArrowDown' || e.key === 'ArrowUp') &&
        visibleOrderIds.length > 0 &&
        (selectedId || selectedGroupKey || isFullscreen)
      ) {
        e.preventDefault()
        const idx = selectedId ? visibleOrderIds.indexOf(selectedId) : -1
        const nextIdx =
          e.key === 'ArrowDown'
            ? (idx + 1) % visibleOrderIds.length
            : (idx - 1 + visibleOrderIds.length) % visibleOrderIds.length
        selectOrder(visibleOrderIds[nextIdx], false)
        return
      }
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && selectedId) {
        e.preventDefault()
        const curIdx =
          openCategory === 'all' ? 0 : CATEGORY_ORDER.indexOf(openCategory)
        const nextIdx =
          e.key === 'ArrowRight'
            ? (curIdx + 1) % CATEGORY_ORDER.length
            : (curIdx - 1 + CATEGORY_ORDER.length) % CATEGORY_ORDER.length
        setOpenCategory(CATEGORY_ORDER[nextIdx])
        setSelectedLeaf(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    contextMenu,
    openLeafIds.size,
    selectedId,
    selectedGroupKey,
    isFullscreen,
    visibleOrderIds,
    openCategory,
    focusingOrder,
    exitFocus,
    selectOrder,
    fit,
  ])

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('[data-mm-node],[data-mm-hud],button,a,input')) return
    setContextMenu(null)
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
    const view = viewRef.current
    if (view) {
      const rect = view.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        pointerParallaxRef.current = {
          nx: ((e.clientX - rect.left) / rect.width - 0.5) * 2,
          ny: ((e.clientY - rect.top) / rect.height - 0.5) * 2,
        }
      }
    }

    const prevPoint = pointersRef.current.get(e.pointerId)
    if (!prevPoint) return
    const dx = e.clientX - prevPoint.x
    const dy = e.clientY - prevPoint.y
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })

    if (pointersRef.current.size === 2 && pinchStartRef.current && view) {
      const rect = view.getBoundingClientRect()
      const [a, b] = [...pointersRef.current.values()]
      const next = pinchTransform(pinchStartRef.current, {
        distance: Math.hypot(a.x - b.x, a.y - b.y),
        midX: (a.x + b.x) / 2 - rect.left,
        midY: (a.y + b.y) / 2 - rect.top,
      })
      setTransform(next)
      return
    }

    if (
      panStartRef.current &&
      Math.hypot(e.clientX - panStartRef.current.x, e.clientY - panStartRef.current.y) > 5
    ) {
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
      if (wasSingleTapBlank && (selectedId || selectedGroupKey)) {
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
      selectedGroupKey,
      detail: selectedDetail,
      openCategory,
      openLeafIds,
      showAmount,
      theme,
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
        ctx.fillStyle = theme === 'ocean' ? '#020b16' : '#030714'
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
  }, [
    centerTitle,
    centerSub,
    layout,
    today,
    selectedId,
    selectedGroupKey,
    selectedDetail,
    openCategory,
    openLeafIds,
    showAmount,
    theme,
  ])

  if (orders.length === 0) {
    return (
      <div className="flex items-center justify-center rounded-xl border border-slate-700/60 bg-slate-950/90 px-4 py-14 text-center text-sm text-slate-300">
        {emptyText}
      </div>
    )
  }

  const canvasHeight = isFullscreen ? 'calc(100vh - 112px)' : `${height}px`

  const paths: React.ReactNode[] = []
  const nodes: React.ReactNode[] = []

  if (filteredOrders.length > 0) {
    nodes.push(
      <div
        key="center"
        data-mm-node
        onClick={exitFocus}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            exitFocus()
          }
        }}
        className={cn(
          'absolute flex cursor-pointer flex-col justify-center rounded-2xl border border-sky-400/45 bg-gradient-to-br from-slate-900/95 via-indigo-950/90 to-slate-900/95 px-3.5 text-slate-50 shadow-[0_0_26px_rgba(56,189,248,0.22),inset_0_1px_0_rgba(255,255,255,0.22)] backdrop-blur-md transition-all duration-300 hover:border-sky-300/70',
          focusing && 'scale-[0.96] opacity-40',
        )}
        style={{
          left: G.centerX,
          top: layout.centerY - G.centerH / 2,
          width: G.centerW,
          height: G.centerH,
        }}
        title="点击回到全览视图"
      >
        <div className="truncate text-[15px] font-extrabold tracking-tight text-white">
          {centerTitle}
        </div>
        <div className="mt-1 truncate text-[11px] text-sky-200/80">{centerSub}</div>
      </div>,
    )
  }

  layout.groups.forEach((placement, groupIndex) => {
    const color = GROUP_COLORS[groupIndex % GROUP_COLORS.length]
    const { group } = placement
    const hasSelectedOrder = group.orders.some((o) => o.id === selectedId)
    const isGroupSelected = group.key === selectedGroupKey && !focusingOrder
    const isFirstGroup = groupIndex === 0 && !focusing
    const isGroupHighlighted = isGroupSelected || hasSelectedOrder || isFirstGroup
    const summary = summarizeMindmapGroup(group, today)
    const pathToGroupD = bezier(G.centerX + G.centerW, layout.centerY, G.groupX, placement.centerY)

    paths.push(
      <g key={`p-center-wrap-${group.key}`}>
        <path
          d={pathToGroupD}
          fill="none"
          stroke={isGroupSelected ? '#fbbf24' : color}
          strokeWidth={isGroupHighlighted ? 3.5 : 2.4}
          opacity={focusing && !isGroupHighlighted ? 0.16 : isGroupHighlighted ? 0.95 : 0.72}
          filter={isGroupHighlighted ? `url(#${glowFilterId})` : undefined}
        />
        {isGroupHighlighted ? (
          <path
            d={pathToGroupD}
            fill="none"
            stroke="#fef3c7"
            strokeWidth={2}
            strokeLinecap="round"
            className="mm-path-flow"
            opacity={0.9}
          />
        ) : null}
      </g>,
    )

    nodes.push(
      <button
        key={`group-${group.key}`}
        type="button"
        data-mm-node
        aria-pressed={isGroupSelected}
        onClick={() => selectGroup(placement)}
        onContextMenu={(e) => openContextMenu(e, { kind: 'group', placement })}
        className={cn(
          'group absolute flex flex-col justify-center overflow-hidden rounded-2xl border-[1.5px] px-3 text-left backdrop-blur-md transition-all duration-300',
          isGroupSelected
            ? 'mm-group-selected z-[8] scale-[1.07] text-amber-50'
            : hasSelectedOrder
              ? 'z-[6] scale-[1.02] border-2 bg-slate-900/90 text-white shadow-[0_0_22px_rgba(56,189,248,0.22)]'
              : focusing
                ? 'scale-[0.96] bg-slate-900/65 text-slate-300 opacity-30'
                : 'bg-slate-900/80 text-slate-100 shadow-[0_8px_24px_rgba(2,6,23,0.45),inset_0_1px_0_rgba(255,255,255,0.12)] hover:-translate-y-0.5 hover:bg-slate-900/95 hover:shadow-[0_12px_28px_rgba(2,6,23,0.6)]',
        )}
        style={{
          left: G.groupX,
          top: placement.centerY - G.groupH / 2,
          width: G.groupW,
          height: G.groupH,
          borderColor: isGroupSelected
            ? undefined
            : summary.overdueCount > 0 && !isGroupHighlighted
              ? 'rgba(244, 63, 94, 0.72)'
              : color,
        }}
        title={isGroupSelected ? '再点一次退出分组选中' : '点击高亮选中此分组并聚焦全部订单'}
      >
        {/* 左侧彩色能量竖条 */}
        <span
          aria-hidden
          className="absolute inset-y-1.5 left-0 w-[3px] rounded-r-full"
          style={{ background: isGroupSelected ? '#fbbf24' : color }}
        />

        <div className="flex items-center gap-2 pl-1">
          <span className="relative flex size-2.5 shrink-0 items-center justify-center">
            {isGroupSelected ? (
              <span
                aria-hidden
                className="mm-beacon-ring absolute inset-0 rounded-full bg-amber-300"
              />
            ) : null}
            <span
              className="relative size-2.5 rounded-full"
              style={{
                background: isGroupSelected ? '#fde047' : color,
                boxShadow: `0 0 10px ${isGroupSelected ? '#fbbf24' : color}`,
              }}
            />
          </span>
          <span className="min-w-0 flex-1 truncate text-[13px] font-bold tracking-tight">
            <span className="mr-1 text-[10px] font-medium text-slate-400">
              {groupBy === 'customer' ? '客户' : groupBy === 'status' ? '状态' : '出货月'}
            </span>
            {group.name}
          </span>
          {isGroupSelected ? (
            <span className="shrink-0 rounded-full border border-amber-300/60 bg-amber-400/20 px-1.5 py-px text-[9.5px] font-bold text-amber-200">
              已选中
            </span>
          ) : summary.overdueCount > 0 ? (
            <span className="shrink-0 rounded-full border border-rose-400/50 bg-rose-500/25 px-1.5 py-px text-[10px] font-bold text-rose-200">
              {summary.overdueCount} 逾期
            </span>
          ) : null}
        </div>
        <div
          className={cn(
            'mt-0.5 flex items-center justify-between pl-5 text-[10.5px]',
            isGroupSelected ? 'text-amber-100/85' : 'text-slate-300/80',
          )}
        >
          <span className="truncate">
            {group.orders.length} 单 · {group.totalSets.toLocaleString()} 套
          </span>
          <span className="ml-1 shrink-0 font-mono text-[10px] opacity-75">
            {summary.shipProgressPct}%
          </span>
        </div>
        <div className="absolute bottom-0 left-0 right-0 h-[2.5px] bg-slate-800/80">
          <div
            className="h-full transition-all duration-300"
            style={{
              width: `${summary.shipProgressPct}%`,
              background: isGroupSelected
                ? 'linear-gradient(90deg, #f59e0b, #fde047)'
                : color,
            }}
          />
        </div>
      </button>,
    )

    for (const [orderIndex, orderPlacement] of placement.orders.entries()) {
      const order = orderPlacement.order
      const isSelected = order.id === selectedId
      const isFirstOrder = orderIndex === 0 && (isGroupSelected || isFirstGroup) && !isSelected
      const isOrderHighlighted = isSelected || isGroupSelected || isFirstOrder
      const overdue = isMindmapOrderOverdue(order, today)
      const health = mindmapOrderHealth(order, today)
      const pathToOrderD = bezier(
        G.groupX + G.groupW,
        placement.centerY,
        G.orderX,
        isSelected ? orderPlacement.centerY : orderPlacement.blockY + G.orderH / 2,
      )

      paths.push(
        <g key={`p-order-wrap-${order.id}`}>
          <path
            d={pathToOrderD}
            fill="none"
            stroke={isGroupSelected ? '#fbbf24' : color}
            strokeWidth={isOrderHighlighted ? 3.2 : 2}
            opacity={focusing && !isOrderHighlighted ? 0.14 : isOrderHighlighted ? 0.92 : 0.68}
            filter={isOrderHighlighted ? `url(#${glowFilterId})` : undefined}
          />
          {isOrderHighlighted ? (
            <path
              d={pathToOrderD}
              fill="none"
              stroke={isGroupSelected ? '#fef3c7' : '#e0f2fe'}
              strokeWidth={1.8}
              strokeLinecap="round"
              className="mm-path-flow"
              opacity={0.85}
            />
          ) : null}
        </g>,
      )

      if (isSelected) {
        const cy = orderPlacement.centerY
        if (selectedDetailState?.status === 'loading' || !selectedDetailState) {
          nodes.push(
            <div
              key="detail-loading"
              data-mm-node
              className="absolute flex items-center gap-2 rounded-2xl border border-sky-400/35 bg-slate-900/90 px-3.5 text-sm text-slate-200 shadow-lg backdrop-blur-md"
              style={{ left: G.categoryX, top: cy - 24, width: 220, height: 48 }}
            >
              <Loader2 className="size-4 animate-spin text-sky-400" /> 加载订单明细…
            </div>,
          )
          paths.push(
            <path
              key="p-loading"
              d={bezier(G.orderX + G.orderW, cy, G.categoryX, cy)}
              fill="none"
              stroke="#38bdf8"
              strokeWidth={2.5}
              opacity={0.7}
            />,
          )
        } else if (selectedDetailState.status === 'error') {
          nodes.push(
            <div
              key="detail-error"
              data-mm-node
              className="absolute rounded-2xl border border-rose-500/60 bg-slate-900/95 px-3.5 py-2.5 text-slate-100 shadow-lg backdrop-blur-md"
              style={{ left: G.categoryX, top: cy - 38, width: 250 }}
            >
              <p className="text-sm text-rose-300">{selectedDetailState.message}</p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="mt-2 h-7 border-rose-400/40 bg-rose-500/15 text-xs text-rose-100 hover:bg-rose-500/25"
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
              stroke="#fb7185"
              strokeWidth={2.5}
              opacity={0.75}
            />,
          )
        } else if (selectedDetail) {
          const catPlacements = computeCategoryPlacements(
            selectedDetail,
            openCategory,
            cy,
            openLeafIds,
          )
          const renderLeafSubtree = (
            lp: MindmapCategoryLeafPlacement,
            parentRightX: number,
            parentCenterY: number,
            categoryName: string,
            catColor: string,
            siblings: readonly MindmapLeaf[] = [],
          ) => {
            const leaf = lp.leaf
            const leafCopyId = `leaf:${leaf.id}`
            const leafCopied = copiedKey === leafCopyId
            const hasChildren = Boolean(leaf.children?.length)
            const isPaper = leaf.tone === 'paper_order' || leaf.tone === 'paper_metric'
            const isSpec = leaf.tone === 'spec'
            const lineStroke = isPaper ? '#fbbf24' : leaf.warn ? '#fb7185' : catColor
            const pathD = bezier(parentRightX, parentCenterY, lp.x, lp.centerY)

            paths.push(
              <g key={`p-leaf-wrap-${leaf.id}`}>
                <path
                  d={pathD}
                  fill="none"
                  stroke={lineStroke}
                  strokeWidth={lp.isExpanded ? 2.5 : 1.9}
                  opacity={lp.isExpanded ? 0.92 : 0.72}
                />
                {lp.isExpanded ? (
                  <path
                    d={pathD}
                    fill="none"
                    stroke="#ffffff"
                    strokeWidth={1.3}
                    strokeLinecap="round"
                    className="mm-path-flow"
                    opacity={0.55}
                  />
                ) : null}
              </g>,
            )

            const cardClass = cn(
              'group absolute overflow-hidden rounded-xl border text-slate-100 shadow-[0_6px_18px_rgba(2,6,23,0.45),inset_0_1px_0_rgba(255,255,255,0.1)] backdrop-blur-md transition-all duration-200 hover:translate-x-0.5',
              isPaper
                ? 'bg-amber-950/35 hover:border-amber-300'
                : isSpec
                  ? 'bg-slate-900/90 hover:border-sky-400/80'
                  : 'bg-slate-900/85 hover:border-sky-400/80 hover:bg-slate-900/95',
              selectedLeaf === leaf.id &&
                !lp.isExpanded &&
                'z-[5] scale-[1.02] border-2 border-sky-400 shadow-[0_0_20px_rgba(56,189,248,0.28)]',
              lp.isExpanded &&
                (isPaper
                  ? 'z-[6] border-2 border-amber-400 shadow-[0_0_22px_rgba(251,191,36,0.25)]'
                  : 'z-[6] border-2 border-teal-400 shadow-[0_0_22px_rgba(45,212,191,0.24)]'),
              leaf.warn &&
                !lp.isExpanded &&
                'border-rose-400/75 bg-rose-950/35 hover:border-rose-300',
              !leaf.warn &&
                !lp.isExpanded &&
                selectedLeaf !== leaf.id &&
                (isPaper ? 'border-amber-400/55' : 'border-slate-600/70'),
              siblings.some((sib) => sib.id !== leaf.id && openLeafIds.has(sib.id)) &&
                !lp.isExpanded &&
                'opacity-45',
            )

            const titleClass = cn(
              'block truncate',
              lp.depth > 0
                ? isPaper
                  ? 'text-[10.5px] font-semibold text-amber-200'
                  : 'text-[10.5px] font-semibold text-sky-300/90'
                : isPaper
                  ? 'text-xs font-semibold text-amber-100'
                  : 'text-xs font-semibold text-slate-50',
              leaf.warn && 'text-rose-200',
            )
            const subClass = cn(
              'mt-px block truncate',
              lp.depth > 0 ? 'text-[11.5px] font-medium text-slate-100' : 'text-[11px] text-slate-300/85',
            )

            nodes.push(
              <div
                key={`leaf-${leaf.id}`}
                data-mm-node
                onContextMenu={(e) => openContextMenu(e, { kind: 'leaf', leaf })}
                onMouseEnter={() =>
                  setHoveredLeaf({ leaf, categoryName, color: isPaper ? '#fbbf24' : catColor })
                }
                onMouseLeave={() => setHoveredLeaf(null)}
                className={cardClass}
                style={{ left: lp.x, top: lp.y, width: lp.w, height: lp.h }}
              >
                {hasChildren ? (
                  <button
                    type="button"
                    onClick={() => toggleLeaf(leaf, siblings)}
                    aria-expanded={lp.isExpanded}
                    className="block h-full w-full px-3 py-1.5 pr-16 text-left"
                    title={lp.isExpanded ? '点击收起详情' : '点击向右展开详情'}
                  >
                    <span className={cn(titleClass, 'flex items-center gap-1.5')}>
                      <span className="truncate">{leaf.title}</span>
                      {leaf.badge ? (
                        <span className="shrink-0 rounded border border-amber-400/45 bg-amber-500/20 px-1 py-px text-[9.5px] font-semibold text-amber-100">
                          {leaf.badge}
                        </span>
                      ) : null}
                      {leaf.warn ? (
                        <span className="shrink-0 rounded bg-rose-500/25 px-1 py-px text-[9.5px] font-bold text-rose-200">
                          注意
                        </span>
                      ) : null}
                    </span>
                    <span className={subClass}>{leaf.sub}</span>
                  </button>
                ) : (
                  <Link
                    href={leaf.href}
                    onClick={() => setSelectedLeaf(leaf.id)}
                    className="block h-full w-full px-3 py-1.5 pr-8"
                    title={`${leaf.title} — ${leaf.sub}`}
                  >
                    <span className={titleClass}>
                      {leaf.title}
                      {leaf.warn ? (
                        <span className="ml-1.5 rounded bg-rose-500/25 px-1 py-px text-[10px] font-bold text-rose-200">
                          注意
                        </span>
                      ) : null}
                    </span>
                    <span className={subClass}>{leaf.sub}</span>
                  </Link>
                )}

                {hasChildren ? (
                  <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-1">
                    <Link
                      href={leaf.href}
                      onClick={(e) => e.stopPropagation()}
                      title="跳转到对应页面"
                      aria-label="跳转到对应页面"
                      className="flex size-5 items-center justify-center rounded border border-slate-600/70 bg-slate-800/90 text-slate-300 opacity-0 transition hover:border-sky-400 hover:text-white group-hover:opacity-100 focus-visible:opacity-100"
                    >
                      <ExternalLink className="size-3" />
                    </Link>
                    <button
                      type="button"
                      aria-label="复制该条明细"
                      title="复制全部明细"
                      onClick={(e) => {
                        e.stopPropagation()
                        void copyText(formatLeafFullCopyText(leaf), '明细内容', leafCopyId)
                      }}
                      className={cn(
                        'flex size-5 items-center justify-center rounded border border-slate-600/70 bg-slate-800/90 text-slate-300 transition hover:border-sky-400 hover:text-white',
                        leafCopied
                          ? 'border-emerald-400/70 bg-emerald-500/25 text-emerald-200 opacity-100'
                          : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
                      )}
                    >
                      {leafCopied ? <Check className="size-3" /> : <Copy className="size-3" />}
                    </button>
                    <span
                      onClick={() => toggleLeaf(leaf, siblings)}
                      className={cn(
                        'flex size-5 cursor-pointer items-center justify-center rounded border text-slate-200 transition',
                        lp.isExpanded
                          ? 'border-teal-400/70 bg-teal-500/25 text-teal-100'
                          : 'border-slate-600/70 bg-slate-800/80 text-slate-300',
                      )}
                    >
                      <ChevronRight
                        className={cn('size-3.5 transition-transform duration-200', lp.isExpanded && 'rotate-90')}
                      />
                    </span>
                  </div>
                ) : (
                  <button
                    type="button"
                    aria-label="复制该条明细"
                    title="复制标题与规格"
                    onClick={(e) => {
                      e.stopPropagation()
                      void copyText(`${leaf.title}：${leaf.sub}`, '明细内容', leafCopyId)
                    }}
                    className={cn(
                      'absolute right-1.5 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-md border border-slate-600/70 bg-slate-800/90 text-slate-300 transition hover:border-sky-400 hover:text-white',
                      leafCopied
                        ? 'border-emerald-400/70 bg-emerald-500/25 text-emerald-200 opacity-100'
                        : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
                    )}
                  >
                    {leafCopied ? <Check className="size-3" /> : <Copy className="size-3" />}
                  </button>
                )}
              </div>,
            )

            for (const childPlacement of lp.children) {
              renderLeafSubtree(childPlacement, lp.x + lp.w, lp.centerY, categoryName, catColor, lp.children.map((c) => c.leaf))
            }
          }

          for (const cp of catPlacements) {
            const category = cp.category
            const catColor = CATEGORY_COLORS[category.key]
            const warnCount = countCategoryWarnings(category)
            const catPathD = bezier(G.orderX + G.orderW, cy, G.categoryX, cp.centerY)

            paths.push(
              <g key={`p-cat-wrap-${category.key}`}>
                <path
                  d={catPathD}
                  fill="none"
                  stroke={catColor}
                  strokeWidth={cp.isOpen ? 3.5 : 2.2}
                  opacity={cp.isOpen ? 0.95 : 0.55}
                  filter={cp.isOpen ? `url(#${glowFilterId})` : undefined}
                />
                {cp.isOpen ? (
                  <path
                    d={catPathD}
                    fill="none"
                    stroke="#ffffff"
                    strokeWidth={1.6}
                    strokeLinecap="round"
                    className="mm-path-flow"
                    opacity={0.7}
                  />
                ) : null}
              </g>,
            )

            nodes.push(
              <button
                key={`cat-${category.key}`}
                type="button"
                data-mm-node
                onClick={() => {
                  setOpenCategory(category.key)
                  setOpenLeafIds(new Set(firstMindmapLeafChain(category.leaves[0])))
                  setSelectedLeaf(null)
                  setHoveredLeaf(null)
                }}
                className={cn(
                  'absolute flex items-center gap-2 rounded-2xl border-[1.5px] px-3 text-left backdrop-blur-md transition-all duration-300',
                  cp.isOpen
                    ? 'z-[5] scale-[1.04] border-2 bg-slate-900/95 text-white shadow-[0_0_24px_rgba(56,189,248,0.2)]'
                    : 'bg-slate-900/78 text-slate-200 opacity-55 hover:bg-slate-900/92 hover:opacity-100',
                )}
                style={{
                  left: G.categoryX,
                  top: cp.y,
                  width: G.categoryW,
                  height: G.categoryH,
                  borderColor: warnCount > 0 && !cp.isOpen ? '#fb7185' : catColor,
                }}
              >
                <span
                  className="size-2.5 shrink-0 rounded-full"
                  style={{ background: catColor, boxShadow: `0 0 8px ${catColor}` }}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-1">
                    <span className="truncate text-[13px] font-bold">{category.name}</span>
                    {warnCount > 0 ? (
                      <span className="shrink-0 rounded-full border border-rose-400/45 bg-rose-500/20 px-1.5 text-[10px] font-bold text-rose-200">
                        {warnCount} 注意
                      </span>
                    ) : null}
                  </span>
                  <span className="block truncate text-[11px] text-slate-300/80">
                    {category.summary}
                  </span>
                </span>
              </button>,
            )

            for (const lp of cp.leaves) {
              renderLeafSubtree(lp, G.categoryX + G.categoryW, cp.centerY, category.name, catColor, category.leaves)
            }
          }
        }
      }

      const pct =
        order.totalSets > 0
          ? Math.min(100, Math.round((order.shippedSets / order.totalSets) * 100))
          : 0
      const statusVariant = orderStatusBadgeVariant(order.status as OrderStatus)
      nodes.push(
        <div
          key={`order-${order.id}`}
          data-mm-node
          role="button"
          tabIndex={0}
          onClick={() => selectOrder(order.id)}
          onContextMenu={(e) => openContextMenu(e, { kind: 'order', order })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              selectOrder(order.id)
            }
          }}
          className={cn(
            'absolute cursor-pointer overflow-hidden rounded-2xl border-[1.5px] px-3 py-2 text-slate-100 backdrop-blur-md transition-all duration-300',
            isSelected
              ? 'z-[7] scale-[1.05] border-2 border-sky-400 bg-slate-900/95 shadow-[0_0_32px_rgba(56,189,248,0.28),inset_0_1px_0_rgba(255,255,255,0.22)]'
              : isGroupSelected
                ? 'border-amber-300/60 bg-slate-900/88 shadow-[0_0_18px_rgba(251,191,36,0.16),inset_0_1px_0_rgba(254,243,199,0.16)] hover:-translate-y-0.5 hover:border-amber-300'
                : focusing
                  ? 'scale-[0.96] border-slate-700/60 bg-slate-900/60 opacity-28'
                  : 'border-slate-600/70 bg-slate-900/82 shadow-[0_8px_22px_rgba(2,6,23,0.45),inset_0_1px_0_rgba(255,255,255,0.1)] hover:-translate-y-0.5 hover:border-sky-400/75 hover:bg-slate-900/95',
            isFirstOrder && 'border-sky-400/80 shadow-[0_0_18px_rgba(56,189,248,0.25)]',
            selectedOrderIds?.includes(order.id) && 'ring-4 ring-emerald-400 border-emerald-300',
            overdue && !isSelected && 'mm-overdue-pulse border-rose-500/80',
            health === 'amber' && !isSelected && 'border-amber-500/80',
            health === 'green' && !isSelected && !isGroupSelected && 'border-emerald-600/50',
          )}
          style={{
            left: G.orderX,
            top: orderPlacement.nodeY,
            width: G.orderW,
            height: orderPlacement.nodeH,
          }}
          title={isSelected ? '再点一次退出聚焦' : '点选聚焦展开五大分支'}
        >
          <div className="flex items-center gap-1.5">
            <span className="rounded bg-slate-800/90 px-1.5 py-px font-mono text-[10px] text-slate-300">
              {selectedOrderIds?.includes(order.id) ? '✓ ' : ''}{order.code}
            </span>
            {isSelected ? (
              <button
                type="button"
                aria-label="复制单号"
                title="复制单号"
                onClick={(e) => {
                  e.stopPropagation()
                  void copyText(order.code, '订单号', `code:${order.id}`)
                }}
                className="inline-flex size-4 items-center justify-center rounded border border-slate-700 bg-slate-800/90 text-slate-300 transition hover:border-sky-400 hover:text-white"
              >
                {copiedKey === `code:${order.id}` ? (
                  <Check className="size-2.5 text-emerald-300" />
                ) : (
                  <Copy className="size-2.5" />
                )}
              </button>
            ) : null}
            <span
              className={cn(
                'inline-flex items-center rounded-md border px-1.5 py-px text-[10px] font-medium',
                STATUS_DARK_BADGE[statusVariant],
              )}
            >
              {order.statusLabel}
            </span>
            {overdue ? (
              <span className="inline-flex items-center rounded-md border border-rose-400/50 bg-rose-500/30 px-1.5 py-px text-[10px] font-bold text-rose-100">
                逾期
              </span>
            ) : health === 'amber' ? (
              <span className="inline-flex items-center rounded-md border border-amber-400/50 bg-amber-500/25 px-1.5 py-px text-[10px] font-bold text-amber-100">
                需关注
              </span>
            ) : null}
          </div>
          <div className="mt-0.5 truncate text-[13px] font-bold text-white">{order.title}</div>
          {isSelected ? (
            <div className="mt-1.5 border-t border-dashed border-slate-700 pt-1.5 text-[11.5px] leading-[1.65] text-slate-200">
              <span className="text-slate-400">客户</span> {order.customerName}
              {showAmount && order.totalAmount != null ? (
                <>
                  {'　'}
                  <span className="text-slate-400">金额</span> {order.currency ?? ''}{' '}
                  {order.totalAmount.toLocaleString()}
                </>
              ) : null}
              <br />
              <span className="text-slate-400">发货</span>{' '}
              {order.shippedSets.toLocaleString()} / {order.totalSets.toLocaleString()} 套（
              {pct}%）
              <div className="my-1 h-1.5 overflow-hidden rounded-full bg-slate-800">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-sky-400 to-teal-300 transition-all"
                  style={{ width: `${pct}%` }}
                />
              </div>
              {order.subContractCount !== undefined ? (
                <>
                  <span className="text-slate-400">拆单</span>{' '}
                  {order.subContractsDelivered ?? 0}/{order.subContractCount} 已交付{'　'}
                </>
              ) : null}
              <span className="text-slate-400">预计出货</span>{' '}
              {order.expectedShipDate ?? '未填'}
              {overdue ? <span className="ml-1 font-bold text-rose-300">已逾期</span> : null}
              <div className="mt-2 flex items-center gap-1.5">
                <Link
                  href={`/orders/${order.id}`}
                  onClick={(e) => e.stopPropagation()}
                  className="inline-block rounded-lg bg-sky-500 px-2.5 py-1 text-xs font-semibold text-slate-950 transition hover:bg-sky-400"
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
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-600 bg-slate-800/80 px-2 py-1 text-xs font-medium text-slate-100 transition hover:bg-slate-700"
                  >
                    <Sparkles className="size-3 text-amber-300" /> 问 AI
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    void copyText(
                      formatOrderSummary(order, showAmount),
                      '订单摘要',
                      `summary:${order.id}`,
                    )
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-600 bg-slate-800/80 px-2 py-1 text-xs font-medium text-slate-100 transition hover:bg-slate-700"
                  title="复制订单完整摘要"
                >
                  {copiedKey === `summary:${order.id}` ? (
                    <Check className="size-3 text-emerald-300" />
                  ) : (
                    <Copy className="size-3 text-sky-300" />
                  )}{' '}
                  复制
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-0.5 truncate text-[11px] text-slate-300/75">
              {order.customerName} · {order.totalSets.toLocaleString()} 套 · 已发{' '}
              {order.shippedSets.toLocaleString()} · 预计 {order.expectedShipDate ?? '未填'}
            </div>
          )}
        </div>,
      )
    }
  })

  const openCategoryObj =
    openCategory === 'all'
      ? null
      : selectedDetail?.categories.find((c) => c.key === openCategory) ??
        selectedDetail?.categories[0]

  // 迷你小地图计算
  const minimapW = 164
  const minimapH = 98
  const mapContentW = focusingOrder ? Math.max(G.expandedWidth, layout.contentW) : G.baseWidth
  const mapContentH = Math.max(120, layout.totalH)
  const mapScale = Math.min((minimapW - 12) / mapContentW, (minimapH - 12) / mapContentH)
  const mapOffsetX = (minimapW - mapContentW * mapScale) / 2
  const mapOffsetY = (minimapH - mapContentH * mapScale) / 2

  const panToMinimapPoint = (clientX: number, clientY: number) => {
    const box = minimapRef.current
    if (!box || !transform) return
    const rect = box.getBoundingClientRect()
    const mx = clientX - rect.left
    const my = clientY - rect.top
    const canvasX = (mx - mapOffsetX) / mapScale
    const canvasY = (my - mapOffsetY) / mapScale
    setTransform({
      scale: transform.scale,
      tx: viewSize.w / 2 - canvasX * transform.scale,
      ty: viewSize.h / 2 - canvasY * transform.scale,
    })
  }

  return (
    <div
      className={cn(
        'overflow-hidden rounded-2xl border border-slate-700/70 bg-slate-950 text-slate-100 shadow-2xl',
        isFullscreen && 'fixed inset-2 z-50 flex flex-col sm:inset-4',
      )}
    >
      {/* 深色玻璃座舱工具栏 */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-800/90 bg-slate-900/90 px-3 py-2 backdrop-blur-md">
        <div className="flex overflow-hidden rounded-full border border-slate-700/80 bg-slate-950/60">
          {(Object.keys(MINDMAP_GROUP_BY_LABELS) as MindmapGroupBy[]).map((by) => (
            <button
              key={by}
              type="button"
              onClick={() => {
                setGroupBy(by)
                setOrderSort('default')
                setGroupOverdueOnly(false)
                setSelectedGroupKey(null)
                setSelectedId(null)
                setOpenLeafIds(new Set())
                setSelectedLeaf(null)
                setHoveredLeaf(null)
                setContextMenu(null)
                lastFocusKeyRef.current = null
                setTransform(null)
              }}
              className={cn(
                'px-2.5 py-1 text-xs transition',
                groupBy === by
                  ? 'bg-sky-500 font-semibold text-slate-950'
                  : 'text-slate-300 hover:bg-slate-800 hover:text-white',
              )}
            >
              {MINDMAP_GROUP_BY_LABELS[by]}
            </button>
          ))}
        </div>

        <div className="relative w-36 sm:w-44">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-slate-400" />
          <Input
            value={searchKeyword}
            onChange={(e) => {
              setSearchKeyword(e.target.value)
              setSelectedGroupKey(null)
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
            className="h-7 rounded-full border-slate-700/80 bg-slate-950/70 pl-7 pr-6 text-xs text-slate-100 placeholder:text-slate-400"
          />
          {searchKeyword ? (
            <button
              type="button"
              aria-label="清空搜索"
              onClick={() => {
                setSearchKeyword('')
                setTransform(null)
              }}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
            >
              <X className="size-3" />
            </button>
          ) : null}
        </div>

        {overdueTotal > 0 ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className={cn(
              'h-7 rounded-full border-slate-700/80 bg-slate-950/60 px-2.5 text-xs text-slate-200 hover:bg-slate-800',
              overdueOnly &&
                'border-rose-400/70 bg-rose-500/25 text-rose-100 hover:bg-rose-500/35',
            )}
            onClick={() => {
              setOverdueOnly((v) => !v)
              setSelectedGroupKey(null)
              setSelectedId(null)
              setTransform(null)
            }}
          >
            <AlertTriangle className="size-3.5 text-rose-400" /> 仅逾期 ({overdueTotal})
          </Button>
        ) : null}

        {/* 3D 深空 / 3D 深海一键切换 */}
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 rounded-full border-slate-700/80 bg-slate-950/60 px-2.5 text-xs text-sky-200 hover:bg-slate-800 hover:text-white"
          onClick={toggleTheme}
          title="切换 3D 深空 / 3D 深海场景"
        >
          {theme === 'space' ? (
            <>
              <Sparkles className="size-3.5 text-amber-300" /> 3D 深空
            </>
          ) : (
            <>
              <Waves className="size-3.5 text-teal-300" /> 3D 深海
            </>
          )}
        </Button>

        {selectedGroupPlacement && !selectedOrder ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 rounded-full border-amber-400/60 bg-amber-500/20 px-2.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/30"
            onClick={exitFocus}
          >
            <X className="size-3.5" /> 取消选中：{selectedGroupPlacement.group.name}
          </Button>
        ) : null}

        {selectedOrder ? (
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className={cn(
                'h-7 rounded-full border-slate-700/80 bg-slate-950/60 px-2.5 text-xs text-slate-200 hover:bg-slate-800',
                openCategory === 'all' && 'border-teal-400/60 bg-teal-500/20 text-teal-100',
              )}
              onClick={() => {
                setOpenCategory((prev) => (prev === 'all' ? 'components' : 'all'))
                setSelectedLeaf(null)
              }}
              title="同时展开或收起五大分类的全部明细"
            >
              <Layers className="size-3.5" />{' '}
              {openCategory === 'all' ? '单分类聚焦' : '展开全部分类'}
            </Button>
            {openLeafIds.size > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 rounded-full border-teal-400/60 bg-teal-500/20 px-2.5 text-xs text-teal-100 hover:bg-teal-500/30"
                onClick={() => setOpenLeafIds(new Set())}
                title="收起所有已展开的配件详细规格与订纸工单"
              >
                <Minimize2 className="size-3.5" /> 收起详情
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 rounded-full border-rose-400/60 bg-rose-500/20 px-2.5 text-xs text-rose-100 hover:bg-rose-500/30"
              onClick={exitFocus}
            >
              <X className="size-3.5" /> 退出聚焦：{selectedOrder.code}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 rounded-full border-slate-700/80 bg-slate-950/60 px-2 text-xs text-slate-200 hover:bg-slate-800"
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
            className="h-7 rounded-full border-slate-700/80 bg-slate-950/60 px-2 text-xs text-slate-200 hover:bg-slate-800"
            onClick={() => zoomAt(0.83)}
            aria-label="缩小"
          >
            <Minus className="size-3.5" />
          </Button>
          <span className="min-w-10 text-center font-mono text-[11px] text-slate-300">
            {transform ? `${Math.round(transform.scale * 100)}%` : '—'}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 rounded-full border-slate-700/80 bg-slate-950/60 px-2 text-xs text-slate-200 hover:bg-slate-800"
            onClick={() => zoomAt(1.2)}
            aria-label="放大"
          >
            <Plus className="size-3.5" />
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 rounded-full border-slate-700/80 bg-slate-950/60 px-2.5 text-xs text-slate-200 hover:bg-slate-800"
            onClick={() => fit(focusingOrder)}
          >
            <Maximize className="size-3.5" /> 适应屏幕
          </Button>
          {!isFullscreen ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className={cn(
                'hidden h-7 rounded-full border-slate-700/80 bg-slate-950/60 px-2 text-xs text-slate-200 hover:bg-slate-800 sm:inline-flex',
                wheelZoomDirect && 'border-sky-400/70 bg-sky-500/20 text-sky-100',
              )}
              onClick={() => setWheelZoomDirect((v) => !v)}
              title={
                wheelZoomDirect
                  ? '当前：直接滚轮缩放画布'
                  : '当前：Ctrl/⌘ + 滚轮缩放，不挡页面滚动'
              }
            >
              <MousePointerClick className="size-3.5" /> {wheelZoomDirect ? '直接滚轮' : 'Ctrl+滚轮'}
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 rounded-full border-slate-700/80 bg-slate-950/60 px-2 text-xs text-slate-200 hover:bg-slate-800"
            onClick={exportImage}
            title="导出当前思维导图图片"
          >
            <Download className="size-3.5" /> <span className="hidden sm:inline">导出图</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className={cn(
              'h-7 rounded-full border-slate-700/80 bg-slate-950/60 px-2 text-xs text-slate-200 hover:bg-slate-800',
              isFullscreen && 'border-sky-400/70 bg-sky-500/20 text-sky-100',
            )}
            onClick={() => setIsFullscreen((v) => !v)}
            title={isFullscreen ? '退出全屏 (Esc)' : '全屏查看 (F)'}
          >
            {isFullscreen ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
          </Button>
        </div>

        <p className="w-full text-[11px] text-slate-400">
          层级：客户名称 → 订单 → 游戏名称 → 配件名称；点击订单展开游戏与配件，点击配件向右展开详细规格与订纸工单；双击空白适应屏幕，
          {wheelZoomDirect || isFullscreen ? '滚轮/双指缩放' : 'Ctrl+滚轮 / 双指缩放'}（Esc 退出，0 复位，F 全屏）。
        </p>
      </div>

      {filteredOrders.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 px-4 py-16 text-center text-sm text-slate-300">
          <span>没有匹配当前过滤条件的订单。</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="border-slate-700 bg-slate-900 text-slate-100 hover:bg-slate-800"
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
          }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endPointer}
          onPointerCancel={endPointer}
          onDoubleClick={(e) => {
            if ((e.target as HTMLElement).closest('[data-mm-node],[data-mm-hud],button,a,input')) {
              return
            }
            fit(focusingOrder)
          }}
        >
          {/* 3D 深空 / 3D 深海视差背景 */}
          <MindmapBackdrop
            theme={theme}
            transformRef={transformRef}
            pointerRef={pointerParallaxRef}
          />

          {/* 顶部悬浮面包屑导航 + 分组内排序筛选控制条 */}
          {(selectedGroupPlacement || selectedOrder) ? (
            <div
              data-mm-hud
              className="absolute left-3 top-3 z-20 flex max-w-[calc(100%-24px)] flex-wrap items-center gap-2"
            >
              <div className="flex flex-wrap items-center gap-1 rounded-full border border-slate-700/75 bg-slate-900/80 px-3 py-1 text-[11px] text-slate-200 shadow-lg backdrop-blur-md">
                {mindmapHierarchyTrail({
                  centerTitle,
                  groupBy,
                  groupName: selectedGroupPlacement?.group.name,
                  order: selectedOrder,
                  categoryName:
                    openCategory === 'all' ? '全部分类' : openCategoryObj?.name ?? '游戏名称',
                }).map((segment, i) => (
                  <span key={`${segment.kind}-${i}`} className="flex items-center gap-1">
                    {i > 0 ? <ChevronRight className="size-3 text-slate-500" /> : null}
                    {segment.kind === 'center' ? (
                      <button
                        type="button"
                        onClick={exitFocus}
                        className="flex items-center gap-1 font-medium text-sky-300 hover:text-sky-200"
                      >
                        <Compass className="size-3" /> {segment.label}
                      </button>
                    ) : segment.kind === 'group' || (segment.kind === 'customer' && selectedGroupPlacement && groupBy === 'customer') ? (
                      <button
                        type="button"
                        onClick={() => {
                          if (!selectedGroupPlacement) return
                          if (selectedOrder) clearOrderOnly()
                          else focusGroup(selectedGroupPlacement)
                        }}
                        className={cn(
                          'max-w-[140px] truncate hover:text-amber-200',
                          !selectedOrder ? 'font-bold text-amber-300' : 'text-slate-200',
                        )}
                      >
                        {segment.label}
                      </button>
                    ) : segment.kind === 'order' ? (
                      <span className="font-mono font-bold text-sky-200">{segment.label}</span>
                    ) : (
                      <span className="max-w-[140px] truncate text-slate-300">{segment.label}</span>
                    )}
                  </span>
                ))}
              </div>

              {selectedGroupPlacement && !selectedOrder ? (
                <div className="flex flex-wrap items-center gap-1.5 rounded-full border border-amber-400/35 bg-slate-900/85 px-2.5 py-1 text-[11px] text-slate-200 shadow-lg backdrop-blur-md">
                  <ArrowUpDown className="size-3 text-amber-300" />
                  {(Object.keys(MINDMAP_ORDER_SORT_LABELS) as MindmapOrderSort[]).map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setOrderSort(s)}
                      className={cn(
                        'rounded-full px-2 py-0.5 transition',
                        orderSort === s
                          ? 'bg-amber-400 font-semibold text-slate-950'
                          : 'text-slate-300 hover:bg-slate-800 hover:text-white',
                      )}
                    >
                      {MINDMAP_ORDER_SORT_LABELS[s]}
                    </button>
                  ))}
                  {selectedGroupBaseOverdueCount > 0 ? (
                    <button
                      type="button"
                      onClick={() => setGroupOverdueOnly((v) => !v)}
                      className={cn(
                        'ml-0.5 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 transition',
                        groupOverdueOnly
                          ? 'border-rose-400 bg-rose-500/30 font-semibold text-rose-100'
                          : 'border-rose-500/40 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20',
                      )}
                    >
                      <AlertTriangle className="size-3" /> 仅看本组逾期 ({selectedGroupBaseOverdueCount})
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 主思维导图画布层 */}
          <div
            className="absolute left-0 top-0 origin-top-left"
            style={{
              width: Math.max(G.expandedWidth, layout.contentW),
              height: layout.totalH,
              transform: transform
                ? `translate(${transform.tx}px, ${transform.ty}px) scale(${transform.scale})`
                : undefined,
              transition: dragging ? 'none' : 'transform 0.35s cubic-bezier(0.22, 1, 0.36, 1)',
              visibility: transform ? 'visible' : 'hidden',
            }}
          >
            <svg
              width={Math.max(G.expandedWidth, layout.contentW)}
              height={layout.totalH}
              className="absolute left-0 top-0"
              aria-hidden
            >
              <defs>
                <filter id={glowFilterId} x="-20%" y="-20%" width="140%" height="140%">
                  <feGaussianBlur stdDeviation="3" result="blur" />
                  <feMerge>
                    <feMergeNode in="blur" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
              </defs>
              {paths}
            </svg>
            {nodes}
          </div>

          {/* 悬停叶节点完整信息速览浮卡 */}
          {hoveredLeaf && !isCompact ? (
            <div
              data-mm-hud
              className="pointer-events-none absolute bottom-3 left-3 z-20 max-w-sm rounded-xl border border-slate-600/80 bg-slate-900/90 px-3 py-2 text-xs text-slate-100 shadow-xl backdrop-blur-md"
            >
              <div className="flex items-center gap-1.5 text-[10.5px] text-slate-400">
                <span
                  className="size-2 rounded-full"
                  style={{ background: hoveredLeaf.color }}
                />
                <span>{hoveredLeaf.categoryName}</span>
                {hoveredLeaf.leaf.warn ? (
                  <span className="rounded bg-rose-500/25 px-1 text-rose-200">注意</span>
                ) : null}
              </div>
              <div className="mt-0.5 font-semibold text-white">{hoveredLeaf.leaf.title}</div>
              <div className="mt-0.5 break-words text-[11px] leading-relaxed text-slate-300">
                {hoveredLeaf.leaf.sub}
              </div>
            </div>
          ) : null}

          {/* 右下角迷你导航小地图（Mini-Map） */}
          {!isCompact ? (
            <div data-mm-hud className="absolute bottom-3 right-3 z-20 flex flex-col items-end gap-1">
              {showMinimap ? (
                <div className="overflow-hidden rounded-xl border border-slate-700/80 bg-slate-900/85 shadow-xl backdrop-blur-md">
                  <div className="flex items-center justify-between border-b border-slate-800 px-2 py-0.5 text-[10px] text-slate-400">
                    <span>导图缩略导航</span>
                    <button
                      type="button"
                      onClick={() => setShowMinimap(false)}
                      className="hover:text-white"
                      aria-label="隐藏缩略图"
                    >
                      <X className="size-3" />
                    </button>
                  </div>
                  <div
                    ref={minimapRef}
                    className="relative cursor-crosshair"
                    style={{ width: minimapW, height: minimapH }}
                    onPointerDown={(e) => {
                      e.stopPropagation()
                      panToMinimapPoint(e.clientX, e.clientY)
                    }}
                  >
                    <svg width={minimapW} height={minimapH} className="block">
                      <rect
                        x={mapOffsetX + G.centerX * mapScale}
                        y={mapOffsetY + (layout.centerY - G.centerH / 2) * mapScale}
                        width={Math.max(4, G.centerW * mapScale)}
                        height={Math.max(3, G.centerH * mapScale)}
                        rx={1}
                        fill="#38bdf8"
                        opacity={0.7}
                      />
                      {layout.groups.map((gp, gi) => {
                        const c = GROUP_COLORS[gi % GROUP_COLORS.length]
                        const isSelG = gp.group.key === selectedGroupKey
                        return (
                          <g key={`mm-${gp.group.key}`}>
                            <rect
                              x={mapOffsetX + G.groupX * mapScale}
                              y={mapOffsetY + (gp.centerY - G.groupH / 2) * mapScale}
                              width={Math.max(4, G.groupW * mapScale)}
                              height={Math.max(2.5, G.groupH * mapScale)}
                              rx={1}
                              fill={isSelG ? '#fbbf24' : c}
                              opacity={0.85}
                            />
                            {gp.orders.map((op) => (
                              <rect
                                key={`mmo-${op.order.id}`}
                                x={mapOffsetX + G.orderX * mapScale}
                                y={mapOffsetY + op.nodeY * mapScale}
                                width={Math.max(4, G.orderW * mapScale)}
                                height={Math.max(2, op.nodeH * mapScale)}
                                rx={1}
                                fill={op.order.id === selectedId ? '#38bdf8' : '#94a3b8'}
                                opacity={op.order.id === selectedId ? 0.95 : 0.45}
                              />
                            ))}
                          </g>
                        )
                      })}
                      {transform ? (
                        <rect
                          x={mapOffsetX + (-transform.tx / transform.scale) * mapScale}
                          y={mapOffsetY + (-transform.ty / transform.scale) * mapScale}
                          width={Math.max(8, (viewSize.w / transform.scale) * mapScale)}
                          height={Math.max(6, (viewSize.h / transform.scale) * mapScale)}
                          fill="rgba(56, 189, 248, 0.12)"
                          stroke="#38bdf8"
                          strokeWidth={1}
                        />
                      ) : null}
                    </svg>
                  </div>
                </div>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 rounded-full border-slate-700/80 bg-slate-900/85 px-2.5 text-[11px] text-slate-200 backdrop-blur-md hover:bg-slate-800"
                  onClick={() => setShowMinimap(true)}
                >
                  <MapIcon className="size-3.5" /> 缩略图
                </Button>
              )}
            </div>
          ) : null}

          {/* 节点右键快捷菜单 */}
          {contextMenu ? (
            <div
              data-mm-hud
              role="menu"
              onClick={(e) => e.stopPropagation()}
              className="absolute z-30 min-w-[192px] overflow-hidden rounded-xl border border-slate-600/85 bg-slate-900/95 p-1 text-xs text-slate-100 shadow-2xl backdrop-blur-md"
              style={{ left: contextMenu.x, top: contextMenu.y }}
            >
              {contextMenu.kind === 'group' ? (
                <>
                  <div className="truncate border-b border-slate-800 px-2.5 py-1.5 text-[11px] font-semibold text-amber-300">
                    分组：{contextMenu.placement.group.name}
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      void copyText(contextMenu.placement.group.name, '分组名称')
                      setContextMenu(null)
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-800"
                  >
                    <Copy className="size-3.5 text-sky-300" /> 复制分组名称
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const g = contextMenu.placement.group
                      const s = summarizeMindmapGroup(g, today)
                      void copyText(
                        `${g.name}：${g.orders.length} 单 · ${g.totalSets.toLocaleString()} 套 · 出货进度 ${s.shipProgressPct}%${s.overdueCount > 0 ? ` · ${s.overdueCount} 逾期` : ''}`,
                        '分组统计摘要',
                      )
                      setContextMenu(null)
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-800"
                  >
                    <Copy className="size-3.5 text-teal-300" /> 复制统计摘要
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => selectGroup(contextMenu.placement)}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-800"
                  >
                    <Sparkles className="size-3.5 text-amber-300" />{' '}
                    {selectedGroupKey === contextMenu.placement.group.key && !selectedId
                      ? '取消选中分组'
                      : '高亮选中并聚焦'}
                  </button>
                </>
              ) : null}

              {contextMenu.kind === 'order' ? (
                <>
                  <div className="truncate border-b border-slate-800 px-2.5 py-1.5 font-mono text-[11px] font-semibold text-sky-300">
                    {contextMenu.order.code}
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      void copyText(contextMenu.order.code, '订单号')
                      setContextMenu(null)
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-800"
                  >
                    <Copy className="size-3.5 text-sky-300" /> 复制订单号
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      void copyText(contextMenu.order.title, '订单标题')
                      setContextMenu(null)
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-800"
                  >
                    <Copy className="size-3.5 text-indigo-300" /> 复制订单标题
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      void copyText(
                        formatOrderSummary(contextMenu.order, showAmount),
                        '订单摘要',
                      )
                      setContextMenu(null)
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-800"
                  >
                    <Copy className="size-3.5 text-teal-300" /> 复制完整摘要
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => selectOrder(contextMenu.order.id, false)}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-800"
                  >
                    <Layers className="size-3.5 text-amber-300" /> 聚焦展开五大分支
                  </button>
                  <Link
                    href={`/orders/${contextMenu.order.id}`}
                    onClick={() => setContextMenu(null)}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sky-200 hover:bg-slate-800"
                  >
                    <ExternalLink className="size-3.5" /> 打开订单详情
                  </Link>
                </>
              ) : null}

              {contextMenu.kind === 'leaf' ? (
                <>
                  <div className="truncate border-b border-slate-800 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200">
                    {contextMenu.leaf.title}
                  </div>
                  {contextMenu.leaf.children?.length ? (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        toggleLeaf(contextMenu.leaf)
                        setContextMenu(null)
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-teal-200 hover:bg-slate-800"
                    >
                      <ChevronRight
                        className={cn(
                          'size-3.5 transition-transform',
                          openLeafIds.has(contextMenu.leaf.id) && 'rotate-90',
                        )}
                      />
                      {openLeafIds.has(contextMenu.leaf.id) ? '收起子分支详情' : '展开子分支详情'}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      void copyText(contextMenu.leaf.title, '节点标题')
                      setContextMenu(null)
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-800"
                  >
                    <Copy className="size-3.5 text-sky-300" /> 复制标题
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      void copyText(contextMenu.leaf.sub, '规格文本')
                      setContextMenu(null)
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-800"
                  >
                    <Copy className="size-3.5 text-teal-300" /> 复制摘要文本
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      void copyText(formatLeafFullCopyText(contextMenu.leaf), '完整条目')
                      setContextMenu(null)
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-800"
                  >
                    <Copy className="size-3.5 text-amber-300" /> 复制完整条目
                  </button>
                  <Link
                    href={contextMenu.leaf.href}
                    onClick={() => setContextMenu(null)}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sky-200 hover:bg-slate-800"
                  >
                    <ExternalLink className="size-3.5" /> 跳转到对应页面
                  </Link>
                </>
              ) : null}
            </div>
          ) : null}
        </div>
      )}

      {/* 手机/窄屏底部正常字号明细抽屉：避免缩放后叶节点文字太小看不清 */}
      {isCompact && selectedOrder ? (
        <div className="space-y-2.5 border-t border-slate-800 bg-slate-900/95 p-3 text-slate-100">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-mono text-xs text-slate-400">{selectedOrder.code}</span>
                <button
                  type="button"
                  aria-label="复制单号"
                  onClick={() => void copyText(selectedOrder.code, '订单号', `mcode:${selectedOrder.id}`)}
                  className="inline-flex size-5 items-center justify-center rounded border border-slate-700 bg-slate-800 text-slate-300 hover:text-white"
                >
                  {copiedKey === `mcode:${selectedOrder.id}` ? (
                    <Check className="size-3 text-emerald-300" />
                  ) : (
                    <Copy className="size-3" />
                  )}
                </button>
                <span
                  className={cn(
                    'inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium',
                    STATUS_DARK_BADGE[orderStatusBadgeVariant(selectedOrder.status as OrderStatus)],
                  )}
                >
                  {selectedOrder.statusLabel}
                </span>
                {isMindmapOrderOverdue(selectedOrder, today) ? (
                  <span className="inline-flex items-center rounded-md border border-rose-400/50 bg-rose-500/25 px-1.5 py-0.5 text-[11px] font-bold text-rose-100">
                    逾期
                  </span>
                ) : null}
              </div>
              <div className="mt-0.5 truncate text-sm font-bold text-white">
                {selectedOrder.title}
              </div>
              <div className="text-xs text-slate-400">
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
                  className="h-7 border-slate-700 bg-slate-800 px-2 text-xs text-slate-100 hover:bg-slate-700"
                  onClick={() => onAskOrder(selectedOrder)}
                >
                  <Sparkles className="size-3.5 text-amber-300" /> 问 AI
                </Button>
              ) : null}
              <Link
                href={`/orders/${selectedOrder.id}`}
                className="inline-flex h-7 items-center rounded-md bg-sky-500 px-2.5 text-xs font-semibold text-slate-950"
              >
                详情 →
              </Link>
            </div>
          </div>

          {selectedDetailState?.status === 'loading' ? (
            <div className="flex items-center gap-2 py-2 text-xs text-slate-400">
              <Loader2 className="size-3.5 animate-spin text-sky-400" /> 正在加载订单明细…
            </div>
          ) : selectedDetailState?.status === 'error' ? (
            <div className="flex items-center justify-between rounded-lg border border-rose-500/50 bg-rose-950/30 px-2.5 py-2 text-xs text-rose-200">
              <span>{selectedDetailState.message}</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 border-rose-400/40 bg-rose-500/15 text-xs text-rose-100"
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
                      onClick={() => { setOpenCategory(cat.key); setOpenLeafIds(new Set(firstMindmapLeafChain(cat.leaves[0]))); setSelectedLeaf(null) }}
                      className={cn(
                        'flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition',
                        active
                          ? 'border-sky-400 bg-sky-500 font-semibold text-slate-950'
                          : 'border-slate-700 bg-slate-950/70 text-slate-200',
                      )}
                    >
                      <span>{cat.name}</span>
                      {warnCount > 0 ? (
                        <span
                          className={cn(
                            'rounded-full px-1 text-[10px] font-bold',
                            active
                              ? 'bg-rose-600 text-white'
                              : 'bg-rose-500/25 text-rose-200',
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
                <ul className="max-h-60 divide-y divide-slate-800 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950/70">
                  {openCategoryObj.leaves.map((leaf) => {
                    const hasChildren = Boolean(leaf.children?.length)
                    const isOpen = openLeafIds.has(leaf.id)
                    return (
                      <li key={leaf.id} className={cn('py-1', openCategoryObj.leaves.some((sib) => sib.id !== leaf.id && openLeafIds.has(sib.id)) && !isOpen && 'opacity-45')}>
                        <div className="flex items-center justify-between gap-2 pr-2">
                          {hasChildren ? (
                            <button
                              type="button"
                              onClick={() => toggleLeaf(leaf, openCategoryObj.leaves)}
                              className="flex min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left text-xs hover:bg-slate-800/70"
                            >
                              <ChevronRight
                                className={cn(
                                  'size-3.5 shrink-0 text-teal-300 transition-transform',
                                  isOpen && 'rotate-90',
                                )}
                              />
                              <span className="min-w-0 flex-1">
                                <span
                                  className={cn(
                                    'block truncate font-semibold text-slate-100',
                                    leaf.warn && 'text-rose-300',
                                  )}
                                >
                                  {leaf.title}
                                </span>
                                <span className="block truncate text-[11px] text-slate-400">
                                  {leaf.sub}
                                </span>
                              </span>
                            </button>
                          ) : (
                            <Link
                              href={leaf.href}
                              className="min-w-0 flex-1 px-3 py-1.5 text-xs hover:bg-slate-800/70"
                            >
                              <div
                                className={cn(
                                  'font-semibold text-slate-100',
                                  leaf.warn && 'text-rose-300',
                                )}
                              >
                                {leaf.title}
                              </div>
                              <div className="truncate text-[11px] text-slate-400">{leaf.sub}</div>
                            </Link>
                          )}
                          <button
                            type="button"
                            aria-label="复制明细"
                            onClick={() =>
                              void copyText(
                                formatLeafFullCopyText(leaf),
                                '明细内容',
                                `mleaf:${leaf.id}`,
                              )
                            }
                            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-slate-700/80 bg-slate-900 text-slate-300 hover:text-white"
                          >
                            {copiedKey === `mleaf:${leaf.id}` ? (
                              <Check className="size-3.5 text-emerald-300" />
                            ) : (
                              <Copy className="size-3.5" />
                            )}
                          </button>
                        </div>
                        {hasChildren && isOpen ? (
                          <div className="ml-6 mr-2 mt-1 space-y-1 border-l border-slate-700/80 pl-2.5 pb-1">
                            {leaf.children!.map((child) => {
                              const isPo = child.tone === 'paper_order'
                              return (
                                <div
                                  key={child.id}
                                  className={cn(
                                    'rounded-md border px-2 py-1 text-[11px]',
                                    isPo
                                      ? 'border-amber-400/45 bg-amber-950/30 text-amber-100'
                                      : 'border-slate-800 bg-slate-900/80 text-slate-200',
                                  )}
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="font-semibold">{child.title}</span>
                                    {isPo ? (
                                      <Link
                                        href={child.href}
                                        className="shrink-0 text-[10px] text-amber-300 underline"
                                      >
                                        查看工单
                                      </Link>
                                    ) : null}
                                  </div>
                                  <div className="text-[11px] text-slate-300">{child.sub}</div>
                                  {child.children?.length ? (
                                    <ul className="mt-1 space-y-0.5 border-t border-amber-400/20 pt-1 text-[10.5px] text-amber-100/90">
                                      {child.children.map((m) => (
                                        <li key={m.id}>
                                          <span className="text-amber-300">{m.title}：</span>
                                          {m.sub}
                                        </li>
                                      ))}
                                    </ul>
                                  ) : null}
                                </div>
                              )
                            })}
                          </div>
                        ) : null}
                      </li>
                    )
                  })}
                </ul>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
