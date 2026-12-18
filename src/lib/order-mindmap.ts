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

// ─── 明细分支 ────────────────────────────────────────────────────────────────

export type MindmapCategoryKey = 'components' | 'subcontracts' | 'shipments' | 'files' | 'dies'

export type MindmapLeaf = {
  id: string
  title: string
  sub: string
  warn?: boolean
  /** 点击叶节点跳转（订单详情锚点 / 订单文件筛选 / 刀线工具等） */
  href: string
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

const MAX_COMPONENT_LEAVES = 12
const MAX_SUBCONTRACT_LEAVES = 8
const MAX_SHIPMENT_LEAVES = 8
const MAX_MISSING_LEAVES = 6

function capLeaves(leaves: MindmapLeaf[], max: number, moreHref: string, moreLabel: string) {
  if (leaves.length <= max) return leaves
  return [
    ...leaves.slice(0, max),
    {
      id: 'more',
      title: `另有 ${leaves.length - max} 项`,
      sub: moreLabel,
      href: moreHref,
    },
  ]
}

export function buildMindmapDetail(input: MindmapDetailInput): MindmapDetail {
  const detailHref = (anchor: string) => `/orders/${input.orderId}#${anchor}`

  // 游戏/部件：按 productName 分游戏，标题带游戏名（多游戏不合并）
  const productNames = [
    ...new Set(input.components.map((c) => c.productName?.trim()).filter(Boolean)),
  ] as string[]
  const multiGame = productNames.length > 1
  const componentLeaves: MindmapLeaf[] = input.components.map((c) => {
    const qtyParts: string[] = []
    if (c.quantityPerSet !== null) qtyParts.push(`单套用量 ${c.quantityPerSet}`)
    if (c.productSets !== null) qtyParts.push(`${c.productSets.toLocaleString()} 套`)
    return {
      id: `comp:${c.id}`,
      title:
        multiGame && c.productName?.trim()
          ? `${c.productName.trim()} · ${c.label}`
          : c.label,
      sub: [c.spec !== '—' ? c.spec : '', qtyParts.join(' · ')].filter(Boolean).join(' · ') || '未填规格',
      href: detailHref('components'),
    }
  })
  const componentsCategory: MindmapCategory = {
    key: 'components',
    name: '游戏 / 部件',
    summary:
      input.components.length === 0
        ? '暂无部件'
        : `${input.components.length} 项${multiGame ? ` · ${productNames.length} 个游戏` : ''}`,
    leaves:
      componentLeaves.length > 0
        ? capLeaves(componentLeaves, MAX_COMPONENT_LEAVES, detailHref('components'), '点开订单详情查看全部部件')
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
        ? capLeaves(subcontractLeaves, MAX_SUBCONTRACT_LEAVES, detailHref('subcontracts'), '点开订单详情查看全部拆单')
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
        ? capLeaves(shipmentLeaves, MAX_SHIPMENT_LEAVES, detailHref('shipments'), '点开订单详情查看全部批次')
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
    for (const label of input.files.missingLabels.slice(0, MAX_MISSING_LEAVES)) {
      fileLeaves.push({
        id: `file:missing:${label}`,
        title: '缺文件提醒',
        sub: label,
        warn: true,
        href: detailHref('files'),
      })
    }
    if (input.files.missingLabels.length > MAX_MISSING_LEAVES) {
      fileLeaves.push({
        id: 'file:missing:more',
        title: `另有 ${input.files.missingLabels.length - MAX_MISSING_LEAVES} 条缺文件提醒`,
        sub: '点开订单详情文件区查看',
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
  centerX: 8,
  centerW: 158,
  centerH: 72,
  groupX: 196,
  groupW: 168,
  groupH: 46,
  orderX: 394,
  orderW: 252,
  orderH: 56,
  selectedOrderH: 208,
  categoryX: 690,
  categoryW: 172,
  categoryH: 44,
  categoryGap: 8,
  leafX: 904,
  leafW: 252,
  leafH: 42,
  leafGap: 8,
  rowGap: 10,
  groupGap: 20,
  /** 未选中时画布内容宽度（中心→订单） */
  baseWidth: 660,
  /** 选中展开后画布内容宽度（中心→叶节点） */
  expandedWidth: 1170,
} as const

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
  openCategory: MindmapCategoryKey,
): number {
  const g = MINDMAP_GEOMETRY
  if (!detail) return Math.max(g.selectedOrderH, 280)
  const categoryH =
    detail.categories.length * (g.categoryH + g.categoryGap) - g.categoryGap
  const open = detail.categories.find((c) => c.key === openCategory) ?? detail.categories[0]
  const leafH = open ? open.leaves.length * (g.leafH + g.leafGap) - g.leafGap : 0
  return Math.max(categoryH, leafH, g.selectedOrderH) + 16
}

export function computeMindmapLayout(input: {
  groups: readonly MindmapGroup[]
  collapsedKeys: ReadonlySet<string>
  selectedId: string | null
  detail: MindmapDetail | null
  openCategory: MindmapCategoryKey
}): MindmapLayout {
  const g = MINDMAP_GEOMETRY
  const placements: MindmapGroupPlacement[] = []
  let y = 10
  let selected: MindmapOrderPlacement | null = null
  for (const group of input.groups) {
    const collapsed = input.collapsedKeys.has(group.key)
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
