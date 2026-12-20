/**
 * 订单思维导图纯逻辑：分组、逾期判定、左→右树布局、订单明细 → 五个分类分支映射。
 * 无 DB / 无框架依赖，可单测。界面在 src/components/order-mindmap/OrderMindmap.tsx，
 * 明细数据由 src/server/order-mindmap.ts 按需组装后传入 buildMindmapDetail。
 */

import { isOrderOverdue } from './delivery-board'
import { ORDER_STATUS_LABELS, type OrderStatus } from './order-status-workflow'

/** 导图订单节点所需的最小字段（订单列表与助手查询卡片都能映射过来） */
export type MindmapOrder = {
  id: string
  code: string
  title: string
  customerName: string
  status: string
  statusLabel: string
  totalSets: number
  shippedSets: number
  expectedShipDate: string | null
  subContractCount?: number
  subContractsDelivered?: number
  /** 金额仅订单列表场景传入（列表本来就显示）；助手场景不传，导图不显示 */
  currency?: string
  totalAmount?: number | null
}

/** 助手查询卡片 → 导图节点（不带金额；旧缓存卡片缺 status 时逾期判定自动跳过） */
export function assistantCardToMindmapOrder(card: {
  id: string
  code: string
  title: string
  customerName: string
  status?: string
  statusLabel: string
  expectedShipDate: string | null
  totalSets: number
  shippedSets: number
  subContractCount?: number
  subContractsDelivered?: number
}): MindmapOrder {
  return {
    id: card.id,
    code: card.code,
    title: card.title,
    customerName: card.customerName,
    status: card.status ?? '',
    statusLabel: card.statusLabel,
    totalSets: card.totalSets,
    shippedSets: card.shippedSets,
    expectedShipDate: card.expectedShipDate,
    subContractCount: card.subContractCount,
    subContractsDelivered: card.subContractsDelivered,
  }
}

export type MindmapGroupBy = 'customer' | 'status' | 'month'

export const MINDMAP_GROUP_BY_LABELS: Record<MindmapGroupBy, string> = {
  customer: '按客户',
  status: '按状态',
  month: '按出货月',
}

export type MindmapGroup = {
  key: string
  name: string
  orders: MindmapOrder[]
  totalSets: number
}

const NO_SHIP_DATE_KEY = '__no_ship_date__'

function groupKeyOf(order: MindmapOrder, by: MindmapGroupBy): { key: string; name: string } {
  if (by === 'customer') return { key: `c:${order.customerName}`, name: order.customerName }
  if (by === 'status') return { key: `s:${order.status}`, name: order.statusLabel }
  const d = order.expectedShipDate
  if (d && /^\d{4}-\d{2}/.test(d)) return { key: `m:${d.slice(0, 7)}`, name: `${d.slice(0, 7)} 出货` }
  return { key: NO_SHIP_DATE_KEY, name: '未填预计出货' }
}

/** 分组：客户按首次出现顺序，状态按状态机顺序，出货月按月份升序（未填日期最后） */
export function groupMindmapOrders(
  orders: readonly MindmapOrder[],
  by: MindmapGroupBy,
): MindmapGroup[] {
  const groups: MindmapGroup[] = []
  const byKey = new Map<string, MindmapGroup>()
  for (const order of orders) {
    const { key, name } = groupKeyOf(order, by)
    let g = byKey.get(key)
    if (!g) {
      g = { key, name, orders: [], totalSets: 0 }
      byKey.set(key, g)
      groups.push(g)
    }
    g.orders.push(order)
    g.totalSets += order.totalSets
  }
  if (by === 'status') {
    const rank = new Map(Object.keys(ORDER_STATUS_LABELS).map((s, i) => [s, i]))
    groups.sort(
      (a, b) =>
        (rank.get(a.key.slice(2)) ?? Number.MAX_SAFE_INTEGER) -
        (rank.get(b.key.slice(2)) ?? Number.MAX_SAFE_INTEGER),
    )
  } else if (by === 'month') {
    groups.sort((a, b) => {
      if (a.key === NO_SHIP_DATE_KEY) return 1
      if (b.key === NO_SHIP_DATE_KEY) return -1
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0
    })
  }
  return groups
}

/** 逾期口径与交期看板一致（已确认未发完 + 预计出货日已过；草稿不算） */
export function isMindmapOrderOverdue(order: MindmapOrder, today: string): boolean {
  return isOrderOverdue(
    {
      status: order.status as OrderStatus,
      expectedShipDate: order.expectedShipDate,
      totalSets: order.totalSets,
      shippedSets: order.shippedSets,
    },
    today,
  )
}

export type MindmapOrderSort = 'default' | 'overdue_first' | 'ship_date' | 'sets_desc'

export const MINDMAP_ORDER_SORT_LABELS: Record<MindmapOrderSort, string> = {
  default: '默认',
  overdue_first: '逾期优先',
  ship_date: '按交期',
  sets_desc: '套数最多',
}

function compareExpectedShipDateAsc(a: MindmapOrder, b: MindmapOrder): number {
  const da = a.expectedShipDate
  const db = b.expectedShipDate
  if (da && db) return da < db ? -1 : da > db ? 1 : 0
  if (da) return -1
  if (db) return 1
  return 0
}

/** 分组内订单排序与本组逾期过滤（纯不可变变换） */
export function sortMindmapGroupsOrders(
  groups: readonly MindmapGroup[],
  options: {
    sortBy: MindmapOrderSort
    today: string
    groupKey?: string | null
    groupOverdueOnly?: boolean
  },
): MindmapGroup[] {
  const { sortBy, today, groupKey, groupOverdueOnly = false } = options
  const hasTargetGroup = Boolean(groupKey)
  return groups.map((group) => {
    const isTarget = !hasTargetGroup || group.key === groupKey
    if (!isTarget) return group

    let nextOrders =
      hasTargetGroup && groupOverdueOnly
        ? group.orders.filter((o) => isMindmapOrderOverdue(o, today))
        : [...group.orders]

    if (sortBy === 'overdue_first') {
      nextOrders = [...nextOrders].sort((a, b) => {
        const oa = isMindmapOrderOverdue(a, today) ? 0 : 1
        const ob = isMindmapOrderOverdue(b, today) ? 0 : 1
        if (oa !== ob) return oa - ob
        return compareExpectedShipDateAsc(a, b)
      })
    } else if (sortBy === 'ship_date') {
      nextOrders = [...nextOrders].sort(compareExpectedShipDateAsc)
    } else if (sortBy === 'sets_desc') {
      nextOrders = [...nextOrders].sort((a, b) => b.totalSets - a.totalSets)
    }

    const totalSets =
      hasTargetGroup && groupOverdueOnly
        ? nextOrders.reduce((sum, o) => sum + o.totalSets, 0)
        : group.totalSets

    return {
      ...group,
      orders: nextOrders,
      totalSets,
    }
  })
}

// ─── 明细分支 ────────────────────────────────────────────────────────────────

export type MindmapTheme = 'space' | 'ocean'

export type MindmapCategoryKey = 'components' | 'subcontracts' | 'shipments' | 'files' | 'dies'

export type MindmapOpenCategory = MindmapCategoryKey | 'all'

export type MindmapLeaf = {
  id: string
  title: string
  sub: string
  warn?: boolean
  /** 点击叶节点跳转（订单详情锚点 / 订单文件筛选 / 刀线工具等） */
  href: string
  /** 游戏节点下挂的配件叶节点（先按游戏名称分类，再按配件） */
  children?: MindmapLeaf[]
}

export type MindmapCategory = {
  key: MindmapCategoryKey
  name: string
  summary: string
  leaves: MindmapLeaf[]
}

export type MindmapDetail = {
  orderId: string
  categories: MindmapCategory[]
}

/** 服务端组装的原始明细（纯数据，映射规则在本文件，便于单测） */
export type MindmapDetailInput = {
  orderId: string
  orderCode: string
  components: Array<{
    id: string
    /** 已按游戏/部件口径拼好的标签，如「盒子（外彩盒）」 */
    label: string
    productName: string | null
    spec: string
    quantityPerSet: number | null
    productSets: number | null
  }>
  subcontracts: Array<{
    id: string
    code: string
    supplierName: string
    statusLabel: string
    expectedDelivery: string | null
    /** 该拆单覆盖的部件标签（工序口径） */
    componentLabels: string[]
    overdue: boolean
  }>
  shipments: Array<{
    id: string
    code: string
    batchNo: number
    statusLabel: string
    shipDate: string | null
    carrier: string | null
    trackingNo: string | null
    /** 本批件数合计（shipment_items 数量和，非套数口径时如实标注「件」） */
    totalQuantity: number
  }>
  files: {
    /** 文件表是否已迁移；未迁移时界面显示空状态提示 */
    migrated: boolean
    /** 当前版本文件按类别计数 */
    countsByCategory: Array<{ category: string; label: string; count: number }>
    totalCurrent: number
    /** 缺图稿等提醒（按游戏/部件） */
    missingLabels: string[]
  }
  /** 刀模叶节点由服务端组装（刀线项目部件 / 刀模文件 / 卡牌刀模匹配，来源不同 href 不同） */
  dieLeaves: MindmapLeaf[]
  dieSummary: string
}

export function buildMindmapDetail(input: MindmapDetailInput): MindmapDetail {
  const detailHref = (anchor: string) => `/orders/${input.orderId}#${anchor}`

  // 游戏/部件：先按游戏名称分类（游戏节点），再按配件挂在游戏下，全量展示不截断
  const gameGroups = new Map<string, typeof input.components>()
  for (const c of input.components) {
    const game = c.productName?.trim() || '未归属游戏'
    const arr = gameGroups.get(game) ?? []
    arr.push(c)
    gameGroups.set(game, arr)
  }
  const productNames = [...gameGroups.keys()].filter((n) => n !== '未归属游戏')
  const componentLeaves: MindmapLeaf[] = [...gameGroups.entries()].map(([game, comps]) => {
    const sets = comps.find((c) => c.productSets !== null)?.productSets ?? null
    return {
      id: `game:${game}`,
      title: game,
      sub: `${comps.length} 项配件${sets !== null ? ` · ${sets.toLocaleString()} 套` : ''}`,
      href: detailHref('components'),
      children: comps.map((c) => {
        const qtyParts: string[] = []
        if (c.quantityPerSet !== null) qtyParts.push(`单套用量 ${c.quantityPerSet}`)
        if (c.productSets !== null) qtyParts.push(`${c.productSets.toLocaleString()} 套`)
        return {
          id: `comp:${c.id}`,
          title: c.label,
          sub:
            [c.spec !== '—' ? c.spec : '', qtyParts.join(' · ')].filter(Boolean).join(' · ') ||
            '未填规格',
          href: detailHref('components'),
        }
      }),
    }
  })
  const componentsCategory: MindmapCategory = {
    key: 'components',
    name: '游戏 / 部件',
    summary:
      input.components.length === 0
        ? '暂无部件'
        : `${productNames.length || gameGroups.size} 个游戏 · ${input.components.length} 项配件`,
    leaves:
      componentLeaves.length > 0
        ? componentLeaves
        : [{ id: 'comp:empty', title: '暂无部件', sub: '订单 BOM 为空，先在订单详情补配件', href: detailHref('components') }],
  }

  const delivered = input.subcontracts.filter((s) => s.statusLabel === '已交付').length
  const subcontractLeaves: MindmapLeaf[] = input.subcontracts.map((s) => ({
    id: `sub:${s.id}`,
    title: `${s.code} · ${s.supplierName}`,
    sub: [
      s.componentLabels.length ? s.componentLabels.join('、') : '未分配部件',
      s.statusLabel,
      s.expectedDelivery ? `计划交付 ${s.expectedDelivery}` : '未填交付日',
    ].join(' · '),
    warn: s.overdue,
    href: detailHref('subcontracts'),
  }))
  const subcontractsCategory: MindmapCategory = {
    key: 'subcontracts',
    name: '拆单',
    summary:
      input.subcontracts.length === 0
        ? '未拆单'
        : `已交付 ${delivered} / ${input.subcontracts.length}`,
    leaves:
      subcontractLeaves.length > 0
        ? subcontractLeaves
        : [{ id: 'sub:empty', title: '暂无拆单', sub: '确认订单后按部件/供应商拆单', href: detailHref('subcontracts') }],
  }

  const shipmentLeaves: MindmapLeaf[] = input.shipments.map((s) => ({
    id: `ship:${s.id}`,
    title: `批次 ${s.batchNo} · ${s.code}`,
    sub: [
      s.statusLabel,
      s.totalQuantity > 0 ? `${s.totalQuantity.toLocaleString()} 件` : '',
      s.shipDate ? `发货 ${s.shipDate}` : '未填发货日',
      s.carrier ?? '',
      s.trackingNo ? `单号 ${s.trackingNo}` : '',
    ]
      .filter(Boolean)
      .join(' · '),
    warn: s.statusLabel === '异常',
    href: detailHref('shipments'),
  }))
  const shipmentsCategory: MindmapCategory = {
    key: 'shipments',
    name: '发货批次',
    summary: input.shipments.length === 0 ? '暂无批次' : `${input.shipments.length} 批`,
    leaves:
      shipmentLeaves.length > 0
        ? shipmentLeaves
        : [{ id: 'ship:empty', title: '暂无发货批次', sub: '入库待发货后创建批次', href: detailHref('shipments') }],
  }

  const fileLeaves: MindmapLeaf[] = []
  if (!input.files.migrated) {
    fileLeaves.push({
      id: 'file:unmigrated',
      title: '文件功能未迁移',
      sub: '先跑订单文件迁移后再看文件汇总',
      warn: true,
      href: detailHref('files'),
    })
  } else {
    if (input.files.countsByCategory.length === 0 && input.files.missingLabels.length === 0) {
      fileLeaves.push({
        id: 'file:empty',
        title: '暂无文件',
        sub: '到订单详情文件区上传图稿/合同/刀模',
        href: detailHref('files'),
      })
    }
    for (const c of input.files.countsByCategory) {
      fileLeaves.push({
        id: `file:${c.category}`,
        title: `${c.label}文件`,
        sub: c.count > 0 ? `当前版本 ${c.count} 个` : '暂无',
        href: `/order-files?q=${encodeURIComponent(input.orderCode)}&category=${encodeURIComponent(c.category)}`,
      })
    }
    for (const label of input.files.missingLabels) {
      fileLeaves.push({
        id: `file:missing:${label}`,
        title: '缺文件提醒',
        sub: label,
        warn: true,
        href: detailHref('files'),
      })
    }
  }
  const filesCategory: MindmapCategory = {
    key: 'files',
    name: '文件',
    summary: !input.files.migrated
      ? '未迁移'
      : input.files.missingLabels.length > 0
        ? `缺 ${input.files.missingLabels.length} 项`
        : `当前版本 ${input.files.totalCurrent} 个`,
    leaves: fileLeaves,
  }

  const diesCategory: MindmapCategory = {
    key: 'dies',
    name: '刀模',
    summary: input.dieSummary,
    leaves:
      input.dieLeaves.length > 0
        ? input.dieLeaves
        : [
            {
              id: 'die:empty',
              title: '暂无刀模信息',
              sub: '关联刀线项目、上传刀模文件或采用卡牌刀模后显示',
              href: '/tools/box-3d',
            },
          ],
  }

  return {
    orderId: input.orderId,
    categories: [componentsCategory, subcontractsCategory, shipmentsCategory, filesCategory, diesCategory],
  }
}

// ─── 布局（左→右树，坐标单位 px，画布整体缩放/平移由界面层做）──────────────

export const MINDMAP_GEOMETRY = {
  centerX: 16,
  centerW: 166,
  centerH: 76,
  groupX: 222,
  groupW: 186,
  groupH: 52,
  orderX: 448,
  orderW: 272,
  orderH: 60,
  selectedOrderH: 214,
  categoryX: 766,
  categoryW: 184,
  categoryH: 48,
  categoryGap: 10,
  leafX: 996,
  leafW: 300,
  gameW: 220,
  childX: 1240,
  childW: 300,
  leafH: 46,
  leafGap: 8,
  rowGap: 12,
  groupGap: 24,
  /** 未选中时画布内容宽度（中心→订单） */
  baseWidth: 740,
  /** 选中展开后画布内容宽度（中心→叶节点） */
  expandedWidth: 1560,
} as const

export type MindmapCategoryLeafPlacement = {
  leaf: MindmapLeaf
  x: number
  w: number
  y: number
  centerY: number
  children: MindmapCategoryLeafPlacement[]
}

function leafBandHeight(leaf: MindmapLeaf): number {
  const g = MINDMAP_GEOMETRY
  if (!leaf.children?.length) return g.leafH
  return Math.max(g.leafH, leaf.children.length * (g.leafH + g.leafGap) - g.leafGap)
}

export function categoryLeavesHeight(category: MindmapCategory): number {
  const g = MINDMAP_GEOMETRY
  if (!category.leaves.length) return 0
  return category.leaves.reduce((sum, l) => sum + leafBandHeight(l), 0) + (category.leaves.length - 1) * g.leafGap
}

function placeLeaves(leaves: MindmapLeaf[], startY: number): MindmapCategoryLeafPlacement[] {
  const g = MINDMAP_GEOMETRY
  let cursor = startY
  return leaves.map((leaf) => {
    const bandH = leafBandHeight(leaf)
    const y = cursor + (bandH - g.leafH) / 2
    const childTotal = leaf.children?.length
      ? leaf.children.length * (g.leafH + g.leafGap) - g.leafGap
      : 0
    let childY = cursor + (bandH - childTotal) / 2
    const children = (leaf.children ?? []).map((child) => {
      const cy = childY
      childY += g.leafH + g.leafGap
      return { leaf: child, x: g.childX, w: g.childW, y: cy, centerY: cy + g.leafH / 2, children: [] }
    })
    cursor += bandH + g.leafGap
    return {
      leaf,
      x: g.leafX,
      w: leaf.children?.length ? g.gameW : g.leafW,
      y,
      centerY: y + g.leafH / 2,
      children,
    }
  })
}

export type MindmapCategoryPlacement = {
  category: MindmapCategory
  y: number
  centerY: number
  isOpen: boolean
  leaves: MindmapCategoryLeafPlacement[]
}

const ALL_CATEGORY_BAND_GAP = 16

/** 计算选中订单右侧五大分类与叶节点的位置（支持单分类或全部分类展开） */
export function computeCategoryPlacements(
  detail: MindmapDetail,
  openCategory: MindmapOpenCategory,
  centerY: number,
): MindmapCategoryPlacement[] {
  const g = MINDMAP_GEOMETRY
  const cats = detail.categories
  if (cats.length === 0) return []

  if (openCategory === 'all') {
    const bands = cats.map((category) => {
      const leavesH = categoryLeavesHeight(category)
      const bandH = Math.max(g.categoryH, leavesH)
      return { category, bandH, leavesH }
    })
    const totalH =
      bands.reduce((sum, b) => sum + b.bandH, 0) +
      Math.max(0, bands.length - 1) * ALL_CATEGORY_BAND_GAP
    let cursorY = centerY - totalH / 2
    return bands.map(({ category, bandH, leavesH }) => {
      const bandCenterY = cursorY + bandH / 2
      const catY = bandCenterY - g.categoryH / 2
      const leaves = placeLeaves(category.leaves, bandCenterY - leavesH / 2)
      cursorY += bandH + ALL_CATEGORY_BAND_GAP
      return {
        category,
        y: catY,
        centerY: bandCenterY,
        isOpen: true,
        leaves,
      }
    })
  }

  const categoryTotal = cats.length * (g.categoryH + g.categoryGap) - g.categoryGap
  let catY = centerY - categoryTotal / 2
  return cats.map((category) => {
    const y = catY
    const catCenterY = y + g.categoryH / 2
    catY += g.categoryH + g.categoryGap
    const isOpen = category.key === openCategory
    const leaves: MindmapCategoryLeafPlacement[] = []
    if (isOpen && category.leaves.length > 0) {
      leaves.push(...placeLeaves(category.leaves, centerY - categoryLeavesHeight(category) / 2))
    }
    return {
      category,
      y,
      centerY: catCenterY,
      isOpen,
      leaves,
    }
  })
}

export type MindmapOrderPlacement = {
  order: MindmapOrder
  /** 该订单行块顶部 y（含展开的分类/叶节点高度） */
  blockY: number
  blockH: number
  /** 订单节点本身顶部 y（在行块内垂直居中） */
  nodeY: number
  nodeH: number
  centerY: number
}

export type MindmapGroupPlacement = {
  group: MindmapGroup
  y: number
  h: number
  centerY: number
  collapsed: boolean
  orders: MindmapOrderPlacement[]
}

export type MindmapLayout = {
  groups: MindmapGroupPlacement[]
  totalH: number
  centerY: number
  selected: MindmapOrderPlacement | null
}

/** 选中订单行块高度：分类列与叶节点列取高者，明细未加载时给占位高度 */
export function mindmapSelectedBlockHeight(
  detail: MindmapDetail | null,
  openCategory: MindmapOpenCategory,
): number {
  const g = MINDMAP_GEOMETRY
  if (!detail) return Math.max(g.selectedOrderH, 280)
  if (openCategory === 'all') {
    const bandsH = detail.categories.reduce((sum, cat) => {
      const leavesH = categoryLeavesHeight(cat)
      return sum + Math.max(g.categoryH, leavesH)
    }, 0)
    const gapsH = Math.max(0, detail.categories.length - 1) * ALL_CATEGORY_BAND_GAP
    return Math.max(bandsH + gapsH, g.selectedOrderH) + 24
  }
  const categoryH =
    detail.categories.length * (g.categoryH + g.categoryGap) - g.categoryGap
  const open = detail.categories.find((c) => c.key === openCategory) ?? detail.categories[0]
  const leafH = open ? categoryLeavesHeight(open) : 0
  return Math.max(categoryH, leafH, g.selectedOrderH) + 16
}

export function computeMindmapLayout(input: {
  groups: readonly MindmapGroup[]
  collapsedKeys?: ReadonlySet<string>
  selectedId: string | null
  detail: MindmapDetail | null
  openCategory: MindmapOpenCategory
}): MindmapLayout {
  const g = MINDMAP_GEOMETRY
  const collapsedKeys = input.collapsedKeys ?? new Set<string>()
  const placements: MindmapGroupPlacement[] = []
  let y = 10
  let selected: MindmapOrderPlacement | null = null
  for (const group of input.groups) {
    const collapsed = collapsedKeys.has(group.key)
    const orders: MindmapOrderPlacement[] = []
    let blockH: number = g.groupH
    if (!collapsed) {
      let oy = y
      for (const order of group.orders) {
        const isSelected = order.id === input.selectedId
        const bh = isSelected
          ? mindmapSelectedBlockHeight(input.detail, input.openCategory)
          : g.orderH
        const nodeH = isSelected ? g.selectedOrderH : g.orderH
        const placement: MindmapOrderPlacement = {
          order,
          blockY: oy,
          blockH: bh,
          nodeY: oy + (bh - nodeH) / 2,
          nodeH,
          centerY: oy + bh / 2,
        }
        if (isSelected) selected = placement
        orders.push(placement)
        oy += bh + g.rowGap
      }
      blockH = Math.max(g.groupH, oy - g.rowGap - y)
    }
    placements.push({
      group,
      y,
      h: blockH,
      centerY: y + blockH / 2,
      collapsed,
      orders,
    })
    y += blockH + g.groupGap
  }
  const totalH = placements.length ? y - g.groupGap + 10 : 120
  return { groups: placements, totalH, centerY: totalH / 2, selected }
}

// ─── 风险汇总、筛选、默认折叠与视口变换 ────────────────────────────────────────

export function summarizeMindmapGroup(
  group: MindmapGroup,
  today: string,
): { overdueCount: number; shippedSets: number; shipProgressPct: number } {
  let overdueCount = 0
  let shippedSets = 0
  for (const o of group.orders) {
    if (isMindmapOrderOverdue(o, today)) overdueCount += 1
    shippedSets += Math.max(0, o.shippedSets)
  }
  const shipProgressPct =
    group.totalSets > 0 ? Math.min(100, Math.round((shippedSets / group.totalSets) * 100)) : 0
  return { overdueCount, shippedSets, shipProgressPct }
}

export function countCategoryWarnings(category: MindmapCategory): number {
  let count = 0
  const walk = (leaves: MindmapLeaf[]) => {
    for (const leaf of leaves) {
      if (leaf.warn) count += 1
      if (leaf.children) walk(leaf.children)
    }
  }
  walk(category.leaves)
  return count
}

export function filterMindmapOrders(
  orders: readonly MindmapOrder[],
  options: { keyword?: string; overdueOnly?: boolean; today: string },
): MindmapOrder[] {
  const kw = options.keyword?.trim().toLowerCase() ?? ''
  return orders.filter((o) => {
    if (options.overdueOnly && !isMindmapOrderOverdue(o, options.today)) return false
    if (!kw) return true
    return (
      o.code.toLowerCase().includes(kw) ||
      o.title.toLowerCase().includes(kw) ||
      o.customerName.toLowerCase().includes(kw) ||
      o.statusLabel.toLowerCase().includes(kw)
    )
  })
}

/**
 * 订单较多时默认仅展开含逾期订单的分组（若全无逾期则保留首个分组展开），
 * 减少首屏视觉噪音；阈值以内全部展开。
 */
export function defaultCollapsedGroupKeys(
  groups: readonly MindmapGroup[],
  today: string,
  threshold = 18,
): ReadonlySet<string> {
  const totalOrders = groups.reduce((sum, g) => sum + g.orders.length, 0)
  if (totalOrders <= threshold || groups.length <= 1) return new Set()
  const hasAnyOverdue = groups.some((g) => g.orders.some((o) => isMindmapOrderOverdue(o, today)))
  const collapsed = new Set<string>()
  for (const [idx, g] of groups.entries()) {
    if (hasAnyOverdue) {
      const hasOverdue = g.orders.some((o) => isMindmapOrderOverdue(o, today))
      if (!hasOverdue) collapsed.add(g.key)
    } else if (idx > 0) {
      collapsed.add(g.key)
    }
  }
  return collapsed
}

export type MindmapTransform = { scale: number; tx: number; ty: number }

function clampScale(scale: number, minScale: number, maxScale: number): number {
  return Math.max(minScale, Math.min(maxScale, scale))
}

/** 以视口内锚点 (anchorX, anchorY) 为中心缩放，锚点下方画布坐标保持不变 */
export function zoomTransformAtPoint(
  prev: MindmapTransform,
  factor: number,
  anchorX: number,
  anchorY: number,
  minScale = 0.2,
  maxScale = 2.0,
): MindmapTransform {
  const scale = clampScale(prev.scale * factor, minScale, maxScale)
  const ratio = scale / prev.scale
  return {
    scale,
    tx: anchorX - (anchorX - prev.tx) * ratio,
    ty: anchorY - (anchorY - prev.ty) * ratio,
  }
}

/** 双指捏合：绕双指中点缩放并跟随中点平移 */
export function pinchTransform(
  start: {
    scale: number
    tx: number
    ty: number
    distance: number
    midX: number
    midY: number
  },
  current: { distance: number; midX: number; midY: number },
  minScale = 0.2,
  maxScale = 2.0,
): MindmapTransform {
  if (start.distance <= 0 || current.distance <= 0) {
    return { scale: start.scale, tx: start.tx, ty: start.ty }
  }
  const scale = clampScale(start.scale * (current.distance / start.distance), minScale, maxScale)
  const ratio = scale / start.scale
  return {
    scale,
    tx: current.midX - (start.midX - start.tx) * ratio,
    ty: current.midY - (start.midY - start.ty) * ratio,
  }
}

/** 适配视口：兼顾画布宽高，内容较矮时自动垂直居中 */
export function computeFitTransform(input: {
  viewW: number
  viewH: number
  contentW: number
  contentH: number
  mode?: 'fit-all' | 'fit-width'
}): MindmapTransform {
  const viewW = Math.max(120, input.viewW)
  const viewH = Math.max(120, input.viewH)
  const contentW = Math.max(1, input.contentW)
  const contentH = Math.max(1, input.contentH)
  const scaleX = (viewW - 20) / contentW
  const scaleY = (viewH - 20) / contentH
  const rawScale = input.mode === 'fit-width' ? scaleX : Math.min(scaleX, scaleY)
  const scale = clampScale(rawScale, 0.2, 1.05)
  const scaledW = contentW * scale
  const scaledH = contentH * scale
  const tx = scaledW < viewW - 16 ? Math.round((viewW - scaledW) / 2) : 10
  const ty = scaledH < viewH - 16 ? Math.round((viewH - scaledH) / 2) : 10
  return { scale, tx, ty }
}

/** 聚焦 2 级分组及其全部子订单区域 */
export function computeGroupFocusTransform(input: {
  viewW: number
  viewH: number
  group: MindmapGroupPlacement
}): MindmapTransform {
  const g = MINDMAP_GEOMETRY
  const viewW = Math.max(160, input.viewW)
  const viewH = Math.max(160, input.viewH)
  const focusLeft = g.groupX - 24
  const focusW = g.orderX + g.orderW + 32 - focusLeft
  const focusH = Math.max(g.groupH, input.group.h) + 32
  const scaleByW = (viewW - 24) / focusW
  const scaleByH = (viewH - 24) / focusH
  const rawScale = Math.min(scaleByW, scaleByH)
  const minReadable = Math.min(scaleByW, 0.42)
  const scale = clampScale(Math.max(rawScale, minReadable), 0.28, 1.05)
  const scaledW = focusW * scale
  const tx = scaledW < viewW - 20 ? Math.round((viewW - scaledW) / 2 - focusLeft * scale) : 16 - focusLeft * scale
  const ty = viewH / 2 - input.group.centerY * scale
  return { scale, tx, ty }
}

/** 聚焦选中订单：桌面端展示订单→分类→叶节点，窄屏聚焦订单→分类（叶节点在底部抽屉可读） */
export function computeFocusTransform(input: {
  viewW: number
  viewH: number
  selected: MindmapOrderPlacement
  isCompact: boolean
}): MindmapTransform {
  const g = MINDMAP_GEOMETRY
  const viewW = Math.max(160, input.viewW)
  const viewH = Math.max(160, input.viewH)
  const focusW = input.isCompact
    ? g.categoryX + g.categoryW - g.orderX + 24
    : g.expandedWidth - g.orderX + 20
  const scaleByW = (viewW - 20) / focusW
  const scaleByH = (viewH - 24) / Math.max(g.selectedOrderH, input.selected.blockH)
  // 叶节点全量展开后可能较高，保证字体最小可读性（不小于 0.56，窄屏 0.45，且不超过宽度上限）
  const comfortFloor = Math.min(scaleByW, input.isCompact ? 0.45 : 0.56)
  const scale = clampScale(Math.max(Math.min(scaleByW, scaleByH), comfortFloor), 0.28, 1.08)
  return {
    scale,
    tx: 14 - (g.orderX - 8) * scale,
    ty: viewH / 2 - input.selected.centerY * scale,
  }
}

// ─── 矢量 SVG 导出 ───────────────────────────────────────────────────────────

const EXPORT_GROUP_COLORS = ['#2dd4bf', '#fbbf24', '#a78bfa', '#fb7185', '#38bdf8', '#a3e635']
const EXPORT_CATEGORY_COLORS: Record<MindmapCategoryKey, string> = {
  components: '#2dd4bf',
  subcontracts: '#fbbf24',
  shipments: '#38bdf8',
  files: '#a78bfa',
  dies: '#fb7185',
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function svgBezier(x1: number, y1: number, x2: number, y2: number): string {
  const mx = (x1 + x2) / 2
  return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`
}

function clipText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

export function buildMindmapExportSvg(input: {
  centerTitle: string
  centerSub: string
  layout: MindmapLayout
  today: string
  selectedId: string | null
  selectedGroupKey?: string | null
  detail: MindmapDetail | null
  openCategory: MindmapOpenCategory
  showAmount?: boolean
  theme?: MindmapTheme
}): string {
  const g = MINDMAP_GEOMETRY
  const theme: MindmapTheme = input.theme ?? 'space'
  const hasDetail = Boolean(input.selectedId && input.detail)
  const width = (hasDetail ? g.expandedWidth : g.baseWidth) + 28
  const height = Math.max(180, input.layout.totalH + 28)
  const focusingOrder = input.selectedId !== null
  const focusingGroup = !focusingOrder && Boolean(input.selectedGroupKey)
  const focusing = focusingOrder || focusingGroup
  const lines: string[] = []
  const boxes: string[] = []

  const bgFrom = theme === 'ocean' ? '#020b16' : '#030714'
  const bgMid = theme === 'ocean' ? '#041c2f' : '#08122b'
  const bgTo = theme === 'ocean' ? '#072e47' : '#0d193a'
  const cardBg = theme === 'ocean' ? '#071a2b' : '#0b142c'
  const goldStroke = '#fbbf24'

  // 中心节点
  const cyCenter = input.layout.centerY - g.centerH / 2
  boxes.push(
    `<g opacity="${focusing ? '0.45' : '1'}">` +
      `<rect x="${g.centerX}" y="${cyCenter}" width="${g.centerW}" height="${g.centerH}" rx="14" fill="#0f172a" stroke="#38bdf8" stroke-opacity="0.55" stroke-width="1.5"/>` +
      `<text x="${g.centerX + 14}" y="${cyCenter + 31}" fill="#f8fafc" font-size="15" font-weight="700">${escapeXml(clipText(input.centerTitle, 14))}</text>` +
      `<text x="${g.centerX + 14}" y="${cyCenter + 52}" fill="#94a3b8" font-size="11">${escapeXml(clipText(input.centerSub, 22))}</text>` +
      `</g>`,
  )

  input.layout.groups.forEach((gp, idx) => {
    const color = EXPORT_GROUP_COLORS[idx % EXPORT_GROUP_COLORS.length]
    const hasSelectedOrder = gp.group.orders.some((o) => o.id === input.selectedId)
    const isGroupSelected = gp.group.key === input.selectedGroupKey
    const isGroupActive = isGroupSelected || hasSelectedOrder
    const summary = summarizeMindmapGroup(gp.group, input.today)
    lines.push(
      `<path d="${svgBezier(g.centerX + g.centerW, input.layout.centerY, g.groupX, gp.centerY)}" fill="none" stroke="${isGroupSelected ? goldStroke : color}" stroke-width="${isGroupActive ? 3.2 : 2.2}" opacity="${focusing && !isGroupActive ? '0.18' : '0.85'}"/>`,
    )
    const gy = gp.centerY - g.groupH / 2
    const groupStroke = isGroupSelected
      ? goldStroke
      : summary.overdueCount > 0 && gp.collapsed
        ? '#f43f5e'
        : color
    boxes.push(
      `<g opacity="${focusing && !isGroupActive ? '0.35' : '1'}">` +
        (isGroupSelected
          ? `<rect x="${g.groupX - 3}" y="${gy - 3}" width="${g.groupW + 6}" height="${g.groupH + 6}" rx="14" fill="none" stroke="#f59e0b" stroke-opacity="0.45" stroke-width="4"/>`
          : '') +
        `<rect x="${g.groupX}" y="${gy}" width="${g.groupW}" height="${g.groupH}" rx="12" fill="${isGroupSelected ? '#271e0b' : cardBg}" stroke="${groupStroke}" stroke-width="${isGroupSelected ? 2.4 : 1.5}"/>` +
        `<circle cx="${g.groupX + 16}" cy="${gy + 19}" r="4.5" fill="${isGroupSelected ? goldStroke : color}"/>` +
        `<text x="${g.groupX + 27}" y="${gy + 23}" fill="${isGroupSelected ? '#fef3c7' : '#f8fafc'}" font-size="13" font-weight="700">${escapeXml(clipText(gp.group.name, 12))}</text>` +
        `<text x="${g.groupX + 27}" y="${gy + 40}" fill="${summary.overdueCount > 0 ? '#fda4af' : '#94a3b8'}" font-size="10.5">${gp.group.orders.length} 单 · ${gp.group.totalSets.toLocaleString()} 套${summary.overdueCount > 0 ? ` · ${summary.overdueCount} 逾期` : ''}</text>` +
        `</g>`,
    )
    if (gp.collapsed) return

    for (const op of gp.orders) {
      const o = op.order
      const isSelected = o.id === input.selectedId
      const isOrderHighlighted = isSelected || isGroupSelected
      const overdue = isMindmapOrderOverdue(o, input.today)
      lines.push(
        `<path d="${svgBezier(g.groupX + g.groupW, gp.centerY, g.orderX, isSelected ? op.centerY : op.blockY + g.orderH / 2)}" fill="none" stroke="${isGroupSelected ? goldStroke : color}" stroke-width="${isOrderHighlighted ? 2.8 : 1.8}" opacity="${focusing && !isOrderHighlighted ? '0.16' : '0.8'}"/>`,
      )
      const stroke = isSelected
        ? '#38bdf8'
        : isGroupSelected
          ? '#fcd34d'
          : overdue
            ? '#f43f5e'
            : '#334155'
      const oy = op.nodeY
      const amountLine =
        isSelected && input.showAmount && o.totalAmount != null
          ? `<text x="${g.orderX + 14}" y="${oy + 108}" fill="#cbd5e1" font-size="11">金额：${escapeXml(o.currency ?? '')} ${o.totalAmount.toLocaleString()}</text>`
          : ''
      boxes.push(
        `<g opacity="${focusing && !isOrderHighlighted ? '0.32' : '1'}">` +
          `<rect x="${g.orderX}" y="${oy}" width="${g.orderW}" height="${op.nodeH}" rx="12" fill="${cardBg}" stroke="${stroke}" stroke-width="${isSelected ? 2.2 : 1.3}"/>` +
          `<text x="${g.orderX + 14}" y="${oy + 21}" fill="#94a3b8" font-size="10.5">${escapeXml(o.code)} · ${escapeXml(o.statusLabel)}${overdue ? ' [逾期]' : ''}</text>` +
          `<text x="${g.orderX + 14}" y="${oy + 40}" fill="#f8fafc" font-size="13" font-weight="700">${escapeXml(clipText(o.title, 20))}</text>` +
          (isSelected
            ? `<text x="${g.orderX + 14}" y="${oy + 68}" fill="#cbd5e1" font-size="11">客户：${escapeXml(clipText(o.customerName, 18))}</text>` +
              `<text x="${g.orderX + 14}" y="${oy + 88}" fill="#cbd5e1" font-size="11">发货：${o.shippedSets.toLocaleString()} / ${o.totalSets.toLocaleString()} 套</text>` +
              amountLine +
              `<text x="${g.orderX + 14}" y="${oy + 128}" fill="#cbd5e1" font-size="11">预计出货：${escapeXml(o.expectedShipDate ?? '未填')}</text>`
            : `<text x="${g.orderX + 14}" y="${oy + 53}" fill="#94a3b8" font-size="10.5">${escapeXml(clipText(o.customerName, 10))} · ${o.totalSets.toLocaleString()} 套</text>`) +
          `</g>`,
      )

      if (isSelected && input.detail) {
        const cy = op.centerY
        const catPlacements = computeCategoryPlacements(input.detail, input.openCategory, cy)
        for (const cp of catPlacements) {
          const cat = cp.category
          const catColor = EXPORT_CATEGORY_COLORS[cat.key]
          const warnCount = countCategoryWarnings(cat)
          lines.push(
            `<path d="${svgBezier(g.orderX + g.orderW, cy, g.categoryX, cp.centerY)}" fill="none" stroke="${catColor}" stroke-width="${cp.isOpen ? 3 : 2}" opacity="${cp.isOpen ? '0.95' : '0.55'}"/>`,
          )
          boxes.push(
            `<g>` +
              `<rect x="${g.categoryX}" y="${cp.y}" width="${g.categoryW}" height="${g.categoryH}" rx="12" fill="${cardBg}" stroke="${warnCount > 0 && !cp.isOpen ? '#f43f5e' : catColor}" stroke-width="${cp.isOpen ? 2.2 : 1.4}"/>` +
              `<circle cx="${g.categoryX + 15}" cy="${cp.centerY}" r="4.5" fill="${catColor}"/>` +
              `<text x="${g.categoryX + 26}" y="${cp.y + 21}" fill="#f8fafc" font-size="12.5" font-weight="700">${escapeXml(cat.name)}${warnCount > 0 ? ` (${warnCount}注意)` : ''}</text>` +
              `<text x="${g.categoryX + 26}" y="${cp.y + 38}" fill="#94a3b8" font-size="10.5">${escapeXml(clipText(cat.summary, 18))}</text>` +
              `</g>`,
          )
          const exportLeaf = (lp: MindmapCategoryLeafPlacement, fromX: number, fromY: number) => {
            const leaf = lp.leaf
            lines.push(
              `<path d="${svgBezier(fromX, fromY, lp.x, lp.centerY)}" fill="none" stroke="${catColor}" stroke-width="1.8" opacity="0.7"/>`,
            )
            boxes.push(
              `<g>` +
                `<rect x="${lp.x}" y="${lp.y}" width="${lp.w}" height="${g.leafH}" rx="11" fill="${cardBg}" stroke="${leaf.warn ? '#f43f5e' : leaf.children?.length ? catColor : '#334155'}" stroke-width="${leaf.children?.length ? 1.8 : 1.3}"/>` +
                `<text x="${lp.x + 12}" y="${lp.y + 19}" fill="${leaf.warn ? '#fda4af' : '#f8fafc'}" font-size="11.5" font-weight="600">${escapeXml(clipText(leaf.title, 26))}</text>` +
                `<text x="${lp.x + 12}" y="${lp.y + 36}" fill="#94a3b8" font-size="10.5">${escapeXml(clipText(leaf.sub, 34))}</text>` +
                `</g>`,
            )
            for (const child of lp.children) exportLeaf(child, lp.x + lp.w, lp.centerY)
          }
          for (const lp of cp.leaves) exportLeaf(lp, g.categoryX + g.categoryW, cp.centerY)
        }
      }
    }
  })

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif">` +
    `<defs><linearGradient id="mm-export-bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${bgFrom}"/><stop offset="55%" stop-color="${bgMid}"/><stop offset="100%" stop-color="${bgTo}"/></linearGradient></defs>` +
    `<rect width="${width}" height="${height}" fill="url(#mm-export-bg)"/>` +
    lines.join('') +
    boxes.join('') +
    `</svg>`
  )
}
