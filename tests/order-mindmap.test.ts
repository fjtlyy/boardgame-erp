import { describe, expect, it, vi } from 'vitest'

const serverMocks = vi.hoisted(() => ({
  getOrder: vi.fn(),
  listOrderFiles: vi.fn(),
  missingComponentLabelsForOrder: vi.fn(),
  matchCardDies: vi.fn(),
  query: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/db', () => ({ query: serverMocks.query }))
vi.mock('@/server/auth', () => ({ requireUser: async () => ({ id: 'u1', role: 'staff' }) }))
vi.mock('@/server/orders', () => ({ getOrder: serverMocks.getOrder }))
vi.mock('@/server/order-files', () => ({
  listOrderFiles: serverMocks.listOrderFiles,
  missingComponentLabelsForOrder: serverMocks.missingComponentLabelsForOrder,
}))
vi.mock('@/server/card-dies', () => ({ matchCardDies: serverMocks.matchCardDies }))

import {
  accessorySpecEntries,
  accessorySpecPlainText,
} from '@/lib/accessory-spec-summary'
import {
  assistantCardToMindmapOrder,
  buildMindmapDetail,
  buildMindmapExportSvg,
  computeCategoryPlacements,
  computeFitTransform,
  computeFocusTransform,
  computeGroupFocusTransform,
  computeMindmapLayout,
  countCategoryWarnings,
  defaultCollapsedGroupKeys,
  filterMindmapOrders,
  groupMindmapOrders,
  isMindmapOrderOverdue,
  MINDMAP_GEOMETRY,
  firstMindmapOpenLeafIds,
  mindmapHierarchyTrail,
  toggleMindmapOpenLeafIds,
  mindmapSelectedBlockHeight,
  type MindmapDetailInput,
  type MindmapOrder,
  pinchTransform,
  sortMindmapGroupsOrders,
  summarizeMindmapGroup,
  zoomTransformAtPoint,
} from '@/lib/order-mindmap'
import { getOrderMindmapDetail } from '@/server/order-mindmap'

function order(partial: Partial<MindmapOrder> & { id: string }): MindmapOrder {
  return {
    code: `T-${partial.id}`,
    title: `游戏 ${partial.id}`,
    customerName: '客户甲',
    status: 'in_production',
    statusLabel: '生产中 / 备料中',
    totalSets: 1000,
    shippedSets: 0,
    expectedShipDate: '2027-01-15',
    ...partial,
  }
}

const ORDERS: MindmapOrder[] = [
  order({ id: '1', customerName: '客户甲', totalSets: 5000 }),
  order({
    id: '2',
    customerName: '客户乙',
    status: 'draft',
    statusLabel: '草稿',
    totalSets: 2000,
    expectedShipDate: null,
  }),
  order({
    id: '3',
    customerName: '客户甲',
    status: 'partially_shipped',
    statusLabel: '部分发货',
    totalSets: 8000,
    shippedSets: 3000,
    expectedShipDate: '2026-12-20',
  }),
  order({ id: '4', customerName: '客户丙', expectedShipDate: '2026-12-05', totalSets: 500 }),
]

describe('mindmapHierarchyTrail 客户—订单—游戏—配件', () => {
  const ord = order({ id: '9', code: 'ORD-9', customerName: '客户甲' })
  it('按客户分组：客户即分组，之后订单、游戏名称', () => {
    expect(
      mindmapHierarchyTrail({ centerTitle: '订单列表', groupBy: 'customer', groupName: '客户甲', order: ord }).map((x) => x.label),
    ).toEqual(['订单列表', '客户甲', 'ORD-9', '游戏名称'])
  })
  it('按状态/出货月分组：订单前仍补客户名称', () => {
    for (const [groupBy, groupName] of [['status', '生产中'], ['month', '2027-01 出货']] as const) {
      expect(
        mindmapHierarchyTrail({ centerTitle: '订单列表', groupBy, groupName, order: ord }).map((x) => x.label),
      ).toEqual(['订单列表', groupName, '客户甲', 'ORD-9', '游戏名称'])
    }
  })
  it('展开只点亮第一个：默认第一游戏第一配件，同级切换收起旧项', () => {
    const detail = buildMindmapDetail(detailInput())
    const games = detail.categories[0].leaves
    const open = firstMindmapOpenLeafIds(detail)
    expect([...open]).toEqual([games[0].id, games[0].children![0].id])
    if (games.length > 1) {
      const switched = toggleMindmapOpenLeafIds(open, games[1], games)
      expect(switched.has(games[0].id)).toBe(false)
      expect(switched.has(games[1].id)).toBe(true)
      expect(switched.has(games[1].children![0].id)).toBe(true)
      const closed = toggleMindmapOpenLeafIds(switched, games[1], games)
      expect(closed.size).toBe(0)
    }
  })
})

describe('groupMindmapOrders', () => {
  it('按客户分组并汇总套数，保持首次出现顺序', () => {
    const groups = groupMindmapOrders(ORDERS, 'customer')
    expect(groups.map((g) => g.name)).toEqual(['客户甲', '客户乙', '客户丙'])
    expect(groups[0].orders.map((o) => o.id)).toEqual(['1', '3'])
    expect(groups[0].totalSets).toBe(13000)
  })

  it('按状态分组按状态机顺序（草稿在生产中之前）', () => {
    const groups = groupMindmapOrders(ORDERS, 'status')
    expect(groups.map((g) => g.name)).toEqual(['草稿', '生产中 / 备料中', '部分发货'])
  })

  it('按出货月分组月份升序，未填日期最后', () => {
    const groups = groupMindmapOrders(ORDERS, 'month')
    expect(groups.map((g) => g.name)).toEqual(['2026-12 出货', '2027-01 出货', '未填预计出货'])
    expect(groups[0].orders.map((o) => o.id)).toEqual(['3', '4'])
  })

  it('空列表返回空分组', () => {
    expect(groupMindmapOrders([], 'customer')).toEqual([])
  })
})

describe('isMindmapOrderOverdue', () => {
  it('已确认未发完且预计出货日已过 → 逾期', () => {
    expect(isMindmapOrderOverdue(ORDERS[3], '2026-12-18')).toBe(true)
  })
  it('草稿不算逾期', () => {
    expect(
      isMindmapOrderOverdue(
        order({ id: 'x', status: 'draft', statusLabel: '草稿', expectedShipDate: '2026-01-01' }),
        '2026-12-18',
      ),
    ).toBe(false)
  })
  it('已发完不算逾期', () => {
    expect(
      isMindmapOrderOverdue(
        order({ id: 'y', totalSets: 100, shippedSets: 100, expectedShipDate: '2026-01-01' }),
        '2026-12-18',
      ),
    ).toBe(false)
  })
  it('旧缓存卡片缺 status 时不误报逾期', () => {
    const mapped = assistantCardToMindmapOrder({
      id: 'z',
      code: 'T-z',
      title: '旧卡片',
      customerName: '客户甲',
      statusLabel: '生产中 / 备料中',
      expectedShipDate: '2026-01-01',
      totalSets: 100,
      shippedSets: 0,
    })
    expect(mapped.status).toBe('')
    expect(isMindmapOrderOverdue(mapped, '2026-12-18')).toBe(false)
    expect('totalAmount' in mapped).toBe(false)
  })
})

function detailInput(partial: Partial<MindmapDetailInput> = {}): MindmapDetailInput {
  return {
    orderId: 'order-1',
    orderCode: 'T-001',
    components: [
      {
        id: 'c1',
        label: '盒子（外彩盒）',
        productName: '游戏A',
        spec: '外尺寸：300x300x80',
        quantityPerSet: 1,
        productSets: 5000,
      },
      {
        id: 'c2',
        label: '卡牌（主牌组）',
        productName: '游戏A',
        spec: '尺寸：63 x 88',
        quantityPerSet: 110,
        productSets: 5000,
      },
      {
        id: 'c3',
        label: '说明书',
        productName: '游戏B',
        spec: '—',
        quantityPerSet: 1,
        productSets: 2000,
      },
    ],
    subcontracts: [
      {
        id: 's1',
        code: 'SC-1',
        supplierName: '供应商甲',
        statusLabel: '已交付',
        expectedDelivery: '2026-12-01',
        componentLabels: ['卡牌（主牌组）'],
        overdue: false,
      },
      {
        id: 's2',
        code: 'SC-2',
        supplierName: '供应商乙',
        statusLabel: '生产中',
        expectedDelivery: '2026-12-10',
        componentLabels: ['盒子（外彩盒）'],
        overdue: true,
      },
    ],
    shipments: [
      {
        id: 'sh1',
        code: 'SH-1',
        batchNo: 1,
        statusLabel: '运输中',
        shipDate: '2026-12-12',
        carrier: '承运商甲',
        trackingNo: 'TRK123',
        totalQuantity: 3000,
      },
    ],
    files: {
      migrated: true,
      countsByCategory: [
        { category: 'artwork', label: '图稿', count: 6 },
        { category: 'die', label: '刀模', count: 3 },
        { category: 'contract', label: '合同', count: 1 },
      ],
      totalCurrent: 10,
      missingLabels: ['游戏B · 说明书 缺图稿'],
    },
    dieLeaves: [
      {
        id: 'die:card:63x88',
        title: '卡牌刀模 63×88',
        sub: '现有精确刀模',
        href: '/card-dies',
      },
    ],
    dieSummary: '刀线部件 2 · 刀模文件 3',
    ...partial,
  }
}

describe('buildMindmapDetail', () => {
  it('五个分类齐全，游戏/部件按游戏分开不合并', () => {
    const detail = buildMindmapDetail(detailInput())
    expect(detail.categories.map((c) => c.key)).toEqual([
      'components',
      'subcontracts',
      'shipments',
      'files',
      'dies',
    ])
    const components = detail.categories[0]
    expect(components.summary).toContain('2 个游戏')
    // 先按游戏名称分类，再按配件挂在游戏节点下
    expect(components.leaves.map((l) => l.title)).toEqual(['游戏A', '游戏B'])
    expect(components.leaves[0].children?.map((l) => l.title)).toEqual([
      '盒子（外彩盒）',
      '卡牌（主牌组）',
    ])
    expect(components.leaves[1].children?.map((l) => l.title)).toEqual(['说明书'])
    expect(components.leaves[0].href).toBe('/orders/order-1#components')
    expect(components.leaves[0].children?.[1].sub).toContain('单套用量 110')
  })

  it('拆单逾期标 warn，汇总已交付数；发货批次带承运商/单号', () => {
    const detail = buildMindmapDetail(detailInput())
    const subs = detail.categories[1]
    expect(subs.summary).toBe('已交付 1 / 2')
    expect(subs.leaves[1].warn).toBe(true)
    expect(subs.leaves[1].href).toBe('/orders/order-1#subcontracts')
    const ships = detail.categories[2]
    expect(ships.leaves[0].title).toBe('批次 1 · SH-1')
    expect(ships.leaves[0].sub).toContain('单号 TRK123')
    expect(ships.leaves[0].href).toBe('/orders/order-1#shipments')
  })

  it('文件按类别计数并深链订单文件筛选，缺文件标红', () => {
    const detail = buildMindmapDetail(detailInput())
    const files = detail.categories[3]
    expect(files.summary).toBe('缺 1 项')
    expect(files.leaves[0].href).toBe('/order-files?q=T-001&category=artwork')
    const missing = files.leaves.find((l) => l.title === '缺文件提醒')
    expect(missing?.warn).toBe(true)
    expect(missing?.sub).toContain('说明书')
  })

  it('空明细各分类都有空状态叶节点', () => {
    const detail = buildMindmapDetail(
      detailInput({
        components: [],
        subcontracts: [],
        shipments: [],
        files: { migrated: true, countsByCategory: [], totalCurrent: 0, missingLabels: [] },
        dieLeaves: [],
        dieSummary: '暂无刀模信息',
      }),
    )
    for (const category of detail.categories) {
      expect(category.leaves.length).toBeGreaterThan(0)
    }
    expect(detail.categories[0].leaves[0].title).toBe('暂无部件')
    expect(detail.categories[4].leaves[0].title).toBe('暂无刀模信息')
  })

  it('文件未迁移时明确提示而非假装为空', () => {
    const detail = buildMindmapDetail(
      detailInput({
        files: { migrated: false, countsByCategory: [], totalCurrent: 0, missingLabels: [] },
      }),
    )
    expect(detail.categories[3].summary).toBe('未迁移')
    expect(detail.categories[3].leaves[0].warn).toBe(true)
  })

  it('部件/拆单/发货批次/缺文件提醒均全量展示不截断', () => {
    const manyComponents = Array.from({ length: 15 }, (_, i) => ({
      id: `c${i}`,
      label: `部件${i}`,
      productName: null,
      spec: '—',
      quantityPerSet: 1,
      productSets: 100,
    }))
    const manySubcontracts = Array.from({ length: 12 }, (_, i) => ({
      id: `s${i}`,
      code: `SC-${i}`,
      supplierName: `供应商${i}`,
      statusLabel: '生产中',
      expectedDelivery: '2026-12-20',
      componentLabels: [`部件${i}`],
      overdue: false,
    }))
    const manyShipments = Array.from({ length: 10 }, (_, i) => ({
      id: `sh${i}`,
      code: `SH-${i}`,
      batchNo: i + 1,
      statusLabel: '已计划',
      shipDate: '2026-12-22',
      carrier: null,
      trackingNo: null,
      totalQuantity: 500,
    }))
    const manyMissing = Array.from({ length: 10 }, (_, i) => `游戏A · 部件${i} 缺图稿`)
    const detail = buildMindmapDetail(
      detailInput({
        components: manyComponents,
        subcontracts: manySubcontracts,
        shipments: manyShipments,
        files: {
          migrated: true,
          countsByCategory: [{ category: 'artwork', label: '图稿', count: 2 }],
          totalCurrent: 2,
          missingLabels: manyMissing,
        },
      }),
    )
    expect(detail.categories[0].leaves).toHaveLength(1)
    expect(detail.categories[0].leaves[0].children).toHaveLength(15)
    expect(detail.categories[1].leaves).toHaveLength(12)
    expect(detail.categories[2].leaves).toHaveLength(10)
    expect(detail.categories[3].leaves).toHaveLength(11)
    expect(detail.categories.flatMap((c) => c.leaves).some((l) => l.title.startsWith('另有'))).toBe(
      false,
    )
  })
})

describe('computeMindmapLayout', () => {
  it('未选中时行高固定，分组纵向排布不重叠', () => {
    const groups = groupMindmapOrders(ORDERS, 'customer')
    const layout = computeMindmapLayout({
      groups,
      collapsedKeys: new Set(),
      selectedId: null,
      detail: null,
      openCategory: 'components',
    })
    expect(layout.selected).toBeNull()
    expect(layout.groups).toHaveLength(3)
    const first = layout.groups[0]
    expect(first.orders[0].blockH).toBe(MINDMAP_GEOMETRY.orderH)
    expect(first.orders[1].blockY).toBeGreaterThan(first.orders[0].blockY)
    expect(layout.groups[1].y).toBeGreaterThan(first.y + first.h)
    expect(layout.totalH).toBeGreaterThan(layout.groups[2].y)
  })

  it('折叠分组只占分组行高且不排订单', () => {
    const groups = groupMindmapOrders(ORDERS, 'customer')
    const layout = computeMindmapLayout({
      groups,
      collapsedKeys: new Set([groups[0].key]),
      selectedId: null,
      detail: null,
      openCategory: 'components',
    })
    expect(layout.groups[0].collapsed).toBe(true)
    expect(layout.groups[0].orders).toEqual([])
    expect(layout.groups[0].h).toBe(MINDMAP_GEOMETRY.groupH)
  })

  it('选中订单行块按分类/叶节点高度展开，节点居中', () => {
    const groups = groupMindmapOrders(ORDERS, 'customer')
    const detail = buildMindmapDetail(detailInput())
    const layout = computeMindmapLayout({
      groups,
      collapsedKeys: new Set(),
      selectedId: '1',
      detail,
      openCategory: 'files',
    })
    expect(layout.selected?.order.id).toBe('1')
    expect(layout.selected!.blockH).toBeGreaterThan(MINDMAP_GEOMETRY.selectedOrderH)
    expect(layout.selected!.nodeH).toBe(MINDMAP_GEOMETRY.selectedOrderH)
    expect(layout.selected!.centerY).toBe(
      layout.selected!.blockY + layout.selected!.blockH / 2,
    )
  })

  it('明细未加载时选中行块有占位高度', () => {
    const groups = groupMindmapOrders(ORDERS, 'customer')
    const layout = computeMindmapLayout({
      groups,
      collapsedKeys: new Set(),
      selectedId: '1',
      detail: null,
      openCategory: 'components',
    })
    expect(layout.selected!.blockH).toBeGreaterThanOrEqual(280)
  })
})

describe('导图优化：风险汇总、筛选、默认折叠、缩放数学与导出 SVG', () => {
  it('summarizeMindmapGroup 统计逾期数与出货进度百分比', () => {
    const groups = groupMindmapOrders(ORDERS, 'customer')
    const s0 = summarizeMindmapGroup(groups[0], '2026-12-18')
    expect(s0.overdueCount).toBe(0)
    expect(s0.shippedSets).toBe(3000)
    expect(s0.shipProgressPct).toBe(Math.round((3000 / 13000) * 100))

    const s2 = summarizeMindmapGroup(groups[2], '2026-12-18')
    expect(s2.overdueCount).toBe(1)
  })

  it('countCategoryWarnings 准确统计分类内警告叶节点数', () => {
    const detail = buildMindmapDetail(detailInput())
    expect(countCategoryWarnings(detail.categories[0])).toBe(0)
    expect(countCategoryWarnings(detail.categories[1])).toBe(1) // SC-2 overdue
    expect(countCategoryWarnings(detail.categories[3])).toBe(1) // missing label
  })

  it('filterMindmapOrders 支持关键词定位与仅看逾期过滤', () => {
    expect(filterMindmapOrders(ORDERS, { keyword: '乙', today: '2026-12-18' }).map((o) => o.id)).toEqual([
      '2',
    ])
    expect(
      filterMindmapOrders(ORDERS, { overdueOnly: true, today: '2026-12-18' }).map((o) => o.id),
    ).toEqual(['4'])
  })

  it('defaultCollapsedGroupKeys 超过阈值时仅展开含逾期分组', () => {
    const many = [
      ...Array.from({ length: 10 }, (_, i) =>
        order({ id: `a${i}`, customerName: '正常客户', expectedShipDate: '2027-05-01' }),
      ),
      ...Array.from({ length: 10 }, (_, i) =>
        order({
          id: `b${i}`,
          customerName: '逾期客户',
          expectedShipDate: i === 0 ? '2026-12-01' : '2027-05-01',
        }),
      ),
    ]
    const groups = groupMindmapOrders(many, 'customer')
    const collapsed = defaultCollapsedGroupKeys(groups, '2026-12-18', 18)
    expect(collapsed.has('c:正常客户')).toBe(true)
    expect(collapsed.has('c:逾期客户')).toBe(false)
  })

  it('zoomTransformAtPoint 保持光标锚点下方画布坐标不变', () => {
    const prev = { scale: 0.8, tx: 20, ty: 30 }
    const anchorX = 300
    const anchorY = 200
    const canvasXBefore = (anchorX - prev.tx) / prev.scale
    const canvasYBefore = (anchorY - prev.ty) / prev.scale

    const next = zoomTransformAtPoint(prev, 1.25, anchorX, anchorY)
    const canvasXAfter = (anchorX - next.tx) / next.scale
    const canvasYAfter = (anchorY - next.ty) / next.scale

    expect(canvasXAfter).toBeCloseTo(canvasXBefore, 6)
    expect(canvasYAfter).toBeCloseTo(canvasYBefore, 6)
  })

  it('pinchTransform 保持双指中点下方画布坐标不变且跟随平移', () => {
    const start = { scale: 1, tx: 10, ty: 15, distance: 100, midX: 200, midY: 180 }
    const canvasXStart = (start.midX - start.tx) / start.scale
    const canvasYStart = (start.midY - start.ty) / start.scale

    const next = pinchTransform(start, { distance: 150, midX: 240, midY: 210 })
    expect(next.scale).toBeCloseTo(1.5, 6)
    const canvasXEnd = (240 - next.tx) / next.scale
    const canvasYEnd = (210 - next.ty) / next.scale
    expect(canvasXEnd).toBeCloseTo(canvasXStart, 6)
    expect(canvasYEnd).toBeCloseTo(canvasYStart, 6)
  })

  it('computeFitTransform 与 computeFocusTransform 正确适配宽高及窄屏模式', () => {
    const fit = computeFitTransform({ viewW: 1000, viewH: 600, contentW: 660, contentH: 300 })
    expect(fit.scale).toBeGreaterThan(0.5)
    expect(fit.ty).toBeGreaterThan(10) // 矮内容垂直居中

    const groups = groupMindmapOrders(ORDERS, 'customer')
    const detail = buildMindmapDetail(detailInput())
    const layout = computeMindmapLayout({
      groups,
      collapsedKeys: new Set(),
      selectedId: '1',
      detail,
      openCategory: 'components',
    })
    const wideFocus = computeFocusTransform({
      viewW: 1000,
      viewH: 600,
      selected: layout.selected!,
      isCompact: false,
    })
    const compactFocus = computeFocusTransform({
      viewW: 375,
      viewH: 440,
      selected: layout.selected!,
      isCompact: true,
    })
    expect(wideFocus.scale).toBeGreaterThan(0.6)
    expect(compactFocus.scale).toBeGreaterThan(0.5)
  })

  it('buildMindmapExportSvg 生成合法转义的完整矢量 SVG（支持深空/深海主题与 2 级选中态）', () => {
    const specialOrders = [order({ id: '1', title: '桌游 <A & B>' })]
    const groups = groupMindmapOrders(specialOrders, 'customer')
    const detail = buildMindmapDetail(detailInput())
    const layout = computeMindmapLayout({
      groups,
      collapsedKeys: new Set(),
      selectedId: '1',
      detail,
      openCategory: 'all',
    })
    const svg = buildMindmapExportSvg({
      centerTitle: '订单 & 进度',
      centerSub: '共 1 单',
      layout,
      today: '2026-12-18',
      selectedId: '1',
      selectedGroupKey: groups[0].key,
      detail,
      openCategory: 'all',
      showAmount: true,
      theme: 'ocean',
    })
    expect(svg).toContain('<svg xmlns="http://www.w3.org/2000/svg"')
    expect(svg).toContain('订单 &amp; 进度')
    expect(svg).toContain('桌游 &lt;A &amp; B&gt;')
    expect(svg).toContain('游戏名称')
    expect(svg).toContain('#020b16')
    expect(svg).toContain('#fbbf24')
  })

  it('computeCategoryPlacements 在 all 模式下展开全部 5 个分类且纵向不重叠', () => {
    const detail = buildMindmapDetail(detailInput())
    const placements = computeCategoryPlacements(detail, 'all', 400)
    expect(placements).toHaveLength(5)
    expect(placements.every((p) => p.isOpen)).toBe(true)
    const blockH = mindmapSelectedBlockHeight(detail, 'all')
    expect(blockH).toBeGreaterThan(mindmapSelectedBlockHeight(detail, 'components'))
    for (let i = 1; i < placements.length; i++) {
      expect(placements[i].y).toBeGreaterThan(placements[i - 1].y)
    }
  })

  it('computeGroupFocusTransform 正确聚焦 2 级分组及子订单区域', () => {
    const groups = groupMindmapOrders(ORDERS, 'customer')
    const layout = computeMindmapLayout({
      groups,
      selectedId: null,
      detail: null,
      openCategory: 'components',
    })
    const t = computeGroupFocusTransform({
      viewW: 1000,
      viewH: 600,
      group: layout.groups[0],
    })
    expect(t.scale).toBeGreaterThanOrEqual(0.28)
    expect(t.scale).toBeLessThanOrEqual(1.05)
  })
})

describe('sortMindmapGroupsOrders', () => {
  const sampleOrders: MindmapOrder[] = [
    order({ id: 'a1', customerName: '客户甲', totalSets: 2000, expectedShipDate: '2027-02-01' }),
    order({ id: 'a2', customerName: '客户甲', totalSets: 9000, expectedShipDate: null }),
    order({ id: 'a3', customerName: '客户甲', totalSets: 5000, expectedShipDate: '2026-12-01' }), // 逾期
    order({ id: 'b1', customerName: '客户乙', totalSets: 3000, expectedShipDate: '2027-01-10' }),
  ]

  it('default 保持原顺序且不修改原数组', () => {
    const groups = groupMindmapOrders(sampleOrders, 'customer')
    const sorted = sortMindmapGroupsOrders(groups, { sortBy: 'default', today: '2026-12-18' })
    expect(sorted[0].orders.map((o) => o.id)).toEqual(['a1', 'a2', 'a3'])
  })

  it('overdue_first 将逾期订单置顶并按交期升序', () => {
    const groups = groupMindmapOrders(sampleOrders, 'customer')
    const sorted = sortMindmapGroupsOrders(groups, {
      sortBy: 'overdue_first',
      today: '2026-12-18',
      groupKey: 'c:客户甲',
    })
    expect(sorted[0].orders.map((o) => o.id)).toEqual(['a3', 'a1', 'a2'])
  })

  it('ship_date 按预计出货日升序、未填排最后；sets_desc 按套数降序', () => {
    const groups = groupMindmapOrders(sampleOrders, 'customer')
    const byDate = sortMindmapGroupsOrders(groups, {
      sortBy: 'ship_date',
      today: '2026-12-18',
      groupKey: 'c:客户甲',
    })
    expect(byDate[0].orders.map((o) => o.id)).toEqual(['a3', 'a1', 'a2'])

    const bySets = sortMindmapGroupsOrders(groups, {
      sortBy: 'sets_desc',
      today: '2026-12-18',
      groupKey: 'c:客户甲',
    })
    expect(bySets[0].orders.map((o) => o.id)).toEqual(['a2', 'a3', 'a1'])
  })

  it('groupOverdueOnly 仅过滤目标分组逾期订单并重算 totalSets', () => {
    const groups = groupMindmapOrders(sampleOrders, 'customer')
    const filtered = sortMindmapGroupsOrders(groups, {
      sortBy: 'default',
      today: '2026-12-18',
      groupKey: 'c:客户甲',
      groupOverdueOnly: true,
    })
    expect(filtered[0].orders.map((o) => o.id)).toEqual(['a3'])
    expect(filtered[0].totalSets).toBe(5000)
    expect(filtered[1].orders.map((o) => o.id)).toEqual(['b1'])
  })
})

describe('服务端 getOrderMindmapDetail（kindCode 对齐与并行加载）', () => {
  it('能通过 kindCode=card 识别自定义卡牌部件并匹配刀模', async () => {
    serverMocks.getOrder.mockResolvedValue({
      id: 'ord-1',
      code: 'ORD-001',
      status: 'in_production',
      components: {
        items: [
          {
            id: 'comp-card-1',
            type: 'custom',
            kindCode: 'card',
            alias: '扩展牌组',
            productName: '桌游X',
            productSets: 1000,
            values: { sizeMm: '63x88', quantity: 54 },
          },
        ],
      },
      subContracts: [],
      shipments: [],
    })
    serverMocks.listOrderFiles.mockResolvedValue([])
    serverMocks.missingComponentLabelsForOrder.mockResolvedValue([])
    serverMocks.query.mockResolvedValue({ rows: [] })
    serverMocks.matchCardDies.mockResolvedValue({
      result: {
        kind: 'exact',
        widthMm: 63,
        heightMm: 88,
        sameOrientation: [{ model: 'DIE-6388' }],
        swapped: [],
      },
    })

    const detail = await getOrderMindmapDetail('ord-1')
    expect(detail).not.toBeNull()
    expect(serverMocks.matchCardDies).toHaveBeenCalledWith(
      expect.objectContaining({ widthMm: 63, heightMm: 88 }),
    )
    const dies = detail!.categories.find((c) => c.key === 'dies')
    expect(dies?.leaves.some((l) => l.id === 'die:card:63x88')).toBe(true)
  })

  it('刀线项目部件超过 6 个及卡牌尺寸超过 3 种时均不截断', async () => {
    serverMocks.getOrder.mockResolvedValue({
      id: 'ord-2',
      code: 'ORD-002',
      status: 'in_production',
      components: {
        items: ['57x87', '63x88', '70x120', '80x80'].map((sizeMm, idx) => ({
          id: `card-${idx}`,
          type: 'card',
          kindCode: 'card',
          alias: `牌组${idx}`,
          productName: '桌游Y',
          productSets: 500,
          values: { sizeMm, quantity: 40 },
        })),
      },
      subContracts: [],
      shipments: [],
    })
    serverMocks.listOrderFiles.mockResolvedValue([])
    serverMocks.missingComponentLabelsForOrder.mockResolvedValue([])
    serverMocks.query.mockResolvedValue({
      rows: Array.from({ length: 8 }, (_, i) => ({
        project_name: '刀线项目',
        name: `盒子${i}`,
        game_name: '桌游Y',
        template_id: 'tuck-box',
        params: null,
        quantity: 1,
      })),
    })
    serverMocks.matchCardDies.mockResolvedValue({
      result: {
        kind: 'exact',
        widthMm: 63,
        heightMm: 88,
        sameOrientation: [{ model: 'DIE' }],
        swapped: [],
      },
    })

    const detail = await getOrderMindmapDetail('ord-2')
    const dies = detail!.categories.find((c) => c.key === 'dies')!
    expect(dies.leaves.filter((l) => l.id.startsWith('die:project:'))).toHaveLength(8)
    expect(dies.leaves.filter((l) => l.id.startsWith('die:card:'))).toHaveLength(4)
  })

  it('卡牌关联订纸工单时挂接订纸工单与数量子分支且不含任何金额字段', async () => {
    serverMocks.getOrder.mockResolvedValue({
      id: 'ord-3',
      code: 'ORD-003',
      status: 'in_production',
      components: {
        items: [
          {
            id: 'comp-box-1',
            type: 'box',
            kindCode: 'box',
            alias: '抽屉盒',
            productName: '桌游Z',
            productSets: 3000,
            values: {
              quantity: 1,
              boxType: 'drawer',
              outerSizeMm: '200x150x50',
              finish: '哑膜',
            },
          },
          {
            id: 'comp-card-1',
            type: 'card',
            kindCode: 'card',
            alias: '主牌组',
            productName: '桌游Z',
            productSets: 3000,
            values: {
              quantity: 151,
              sizeMm: '63x88',
              paperType: '300g铜版纸',
              colorMode: '4c4c',
            },
          },
        ],
      },
      subContracts: [],
      shipments: [],
    })
    serverMocks.listOrderFiles.mockResolvedValue([])
    serverMocks.missingComponentLabelsForOrder.mockResolvedValue([])
    serverMocks.matchCardDies.mockResolvedValue({
      result: { kind: 'none', widthMm: 63, heightMm: 88, sameOrientation: [], swapped: [] },
    })
    serverMocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('paper_orders')) {
        return {
          rows: [
            {
              component_id: 'comp-card-1',
              id: 'po-1',
              code: 'PO-2026-001',
              plate_name: '桌游Z主牌组',
              status: 'confirmed',
              source: 'cost_calc',
              paper_name: '300g铜版纸',
              paper_weight_gsm: 300,
              sheet_size: '889x1194',
              cut_size: '440x590',
              imposition: 4,
              front_plates: 2,
              back_plates: 2,
              order_sets: 3000,
              cards_per_set: 151,
              total_cards: '453000',
              good_sheets: 12000,
              print_sheets: 12000,
              print_quantity: null,
              production_waste_sheets: 450,
              debug_sheets: 200,
              total_sheets: 12650,
              paper_total: 12650,
              order_quantity_sheets: 13000,
              order_reams: 26,
              paper_reams: '25.3',
              paper_weight_kg: '1950',
              delivery_date: '2026-12-28',
              is_stale: false,
              stale_reason: null,
              generation_basis: null,
            },
          ],
        }
      }
      return { rows: [] }
    })

    const detail = await getOrderMindmapDetail('ord-3')
    expect(detail).not.toBeNull()
    const compCat = detail!.categories.find((c) => c.key === 'components')!
    const boxLeaf = compCat.leaves[0].children![0]
    expect(boxLeaf.children?.some((c) => c.title === '外尺寸 (L×W×H mm)' || c.sub.includes('200x150x50'))).toBe(true)

    const cardLeaf = compCat.leaves[0].children![1]
    expect(cardLeaf.sub).toContain('含 1 张订纸工单')
    const poLeaf = cardLeaf.children?.find((c) => c.tone === 'paper_order')
    expect(poLeaf).toBeDefined()
    expect(poLeaf?.title).toContain('PO-2026-001')
    expect(poLeaf?.href).toBe('/paper-orders/po-1')
    expect(poLeaf?.badge).toBe('已确认')
    expect(poLeaf?.children?.map((m) => m.title)).toEqual([
      '订纸总数量',
      '印刷数量',
      '生产放数',
      '调机数量',
      '纸张与开数',
      '版数与交期',
    ])
    expect(poLeaf?.children?.[0].sub).toContain('12,650 张')
    expect(poLeaf?.children?.[0].sub).toContain('26 令')
    // 确认无任何金额字段泄露
    const serialized = JSON.stringify(detail)
    expect(serialized).not.toMatch(/costCents|estimated_cost|paper_cost|unitPrice|totalAmount/i)
  })

  it('订纸工单表未迁移（42P01）时安全降级不影响导图', async () => {
    serverMocks.getOrder.mockResolvedValue({
      id: 'ord-4',
      code: 'ORD-004',
      status: 'draft',
      components: {
        items: [
          {
            id: 'comp-card-x',
            type: 'card',
            kindCode: 'card',
            alias: '牌组',
            productName: '测试游戏',
            productSets: 500,
            values: { quantity: 54, sizeMm: '63x88' },
          },
        ],
      },
      subContracts: [],
      shipments: [],
    })
    serverMocks.listOrderFiles.mockResolvedValue([])
    serverMocks.missingComponentLabelsForOrder.mockResolvedValue([])
    serverMocks.matchCardDies.mockResolvedValue({
      result: { kind: 'none', widthMm: 63, heightMm: 88, sameOrientation: [], swapped: [] },
    })
    serverMocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('paper_orders')) {
        const err = new Error('relation does not exist') as Error & { code?: string }
        err.code = '42P01'
        throw err
      }
      return { rows: [] }
    })

    const detail = await getOrderMindmapDetail('ord-4')
    expect(detail).not.toBeNull()
    expect(detail!.categories[0].leaves[0].children?.length).toBeGreaterThan(0)
  })
})

describe('配件规格结构化提取与多级展开布局/SVG导出', () => {
  it('accessorySpecEntries 提取结构化键值对且与 accessorySpecPlainText 口径一致', () => {
    const values = {
      quantity: 1,
      boxType: 'drawer',
      outerSizeMm: '210x160x55',
      finish: '触感膜',
    }
    const entries = accessorySpecEntries('box', values)
    expect(entries.length).toBeGreaterThanOrEqual(4)
    expect(entries.map((e) => `${e.label}：${e.value}`).join('；')).toBe(
      accessorySpecPlainText('box', values),
    )
  })

  it('点击配件与订纸工单展开后，树形布局不重叠且扩展画布与 SVG 导出内容完整', () => {
    const detail = buildMindmapDetail(
      detailInput({
        components: [
          {
            id: 'c1',
            label: '盒子（抽屉盒）',
            productName: '游戏A',
            spec: '外尺寸：200x150x50；表面处理：哑膜',
            specItems: [
              { label: '盒型', value: '抽屉盒' },
              { label: '外尺寸', value: '200x150x50' },
              { label: '表面处理', value: '哑膜' },
            ],
            quantityPerSet: 1,
            productSets: 2000,
          },
          {
            id: 'c2',
            label: '卡牌（主牌组）',
            productName: '游戏A',
            spec: '尺寸：63x88；纸张：300g铜版纸',
            specItems: [
              { label: '尺寸 (mm)', value: '63x88' },
              { label: '纸张', value: '300g铜版纸' },
            ],
            quantityPerSet: 151,
            productSets: 2000,
            paperOrders: [
              {
                id: 'po-99',
                code: 'PO-099',
                plateName: '主牌组',
                status: 'ordered',
                statusLabel: '已下单',
                sourceLabel: '成本计算生成',
                paperName: '铜版纸',
                paperWeightGsm: 300,
                sheetSize: '889x1194',
                cutSize: '440x590',
                imposition: 4,
                frontPlates: 2,
                backPlates: 1,
                orderSets: 2000,
                cardsPerSet: 151,
                totalCards: 302000,
                goodSheets: 8000,
                printQuantityText: null,
                productionWasteSheets: 320,
                productionWasteDetail: '印刷放数 200 + 表面处理 120',
                debugSheets: 150,
                totalSheets: 8470,
                orderQuantitySheets: 8500,
                orderReams: 17,
                paperReams: 16.94,
                paperWeightKg: 1300,
                deliveryDate: '2026-12-30',
                isStale: false,
                staleReason: null,
              },
            ],
          },
        ],
      }),
    )

    const gameLeaf = detail.categories[0].leaves[0]
    const compLeaves = gameLeaf.children!
    const openLeafIds = new Set([gameLeaf.id, compLeaves[0].id, compLeaves[1].id, compLeaves[1].children!.find((c) => c.tone === 'paper_order')!.id])
    const groups = groupMindmapOrders(ORDERS, 'customer')
    const collapsedLayout = computeMindmapLayout({
      groups,
      selectedId: '1',
      detail,
      openCategory: 'components',
    })
    const expandedLayout = computeMindmapLayout({
      groups,
      selectedId: '1',
      detail,
      openCategory: 'components',
      openLeafIds,
    })

    expect(expandedLayout.maxLeafDepth).toBe(3)
    expect(expandedLayout.contentW).toBeGreaterThan(collapsedLayout.contentW)
    expect(expandedLayout.selected!.blockH).toBeGreaterThan(collapsedLayout.selected!.blockH)

    const placements = computeCategoryPlacements(
      detail,
      'components',
      expandedLayout.selected!.centerY,
      openLeafIds,
    )
    const gamePlacement = placements[0].leaves[0]
    const leafPlacements = gamePlacement.children
    expect(leafPlacements[1].y).toBeGreaterThanOrEqual(
      leafPlacements[0].y + leafPlacements[0].h,
    )
    const l6 = leafPlacements[1].children
    for (let i = 1; i < l6.length; i++) {
      expect(l6[i].y).toBeGreaterThanOrEqual(l6[i - 1].y + l6[i - 1].h)
    }
    const poPlacement = l6.find((c) => c.leaf.tone === 'paper_order')!
    expect(poPlacement.children.length).toBeGreaterThanOrEqual(5)
    for (let i = 1; i < poPlacement.children.length; i++) {
      expect(poPlacement.children[i].y).toBeGreaterThanOrEqual(
        poPlacement.children[i - 1].y + poPlacement.children[i - 1].h,
      )
    }

    const svg = buildMindmapExportSvg({
      centerTitle: '订单导图',
      centerSub: '测试',
      layout: expandedLayout,
      today: '2026-12-20',
      selectedId: '1',
      detail,
      openCategory: 'components',
      openLeafIds,
    })
    expect(svg).toContain('PO-099')
    expect(svg).toContain('订纸总数量')
    expect(svg).toContain('8,470 张')
    expect(svg).toContain('抽屉盒')
  })
})
