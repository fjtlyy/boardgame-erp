import { describe, expect, it } from 'vitest'

import {
  assistantCardToMindmapOrder,
  buildMindmapDetail,
  computeMindmapLayout,
  groupMindmapOrders,
  isMindmapOrderOverdue,
  MINDMAP_GEOMETRY,
  type MindmapDetailInput,
  type MindmapOrder,
} from '@/lib/order-mindmap'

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
    expect(components.leaves.map((l) => l.title)).toEqual([
      '游戏A · 盒子（外彩盒）',
      '游戏A · 卡牌（主牌组）',
      '游戏B · 说明书',
    ])
    expect(components.leaves[0].href).toBe('/orders/order-1#components')
    expect(components.leaves[1].sub).toContain('单套用量 110')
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

  it('部件过多时截断并给出更多入口', () => {
    const many = Array.from({ length: 15 }, (_, i) => ({
      id: `c${i}`,
      label: `部件${i}`,
      productName: null,
      spec: '—',
      quantityPerSet: 1,
      productSets: 100,
    }))
    const detail = buildMindmapDetail(detailInput({ components: many }))
    const leaves = detail.categories[0].leaves
    expect(leaves).toHaveLength(13)
    expect(leaves[12].title).toBe('另有 3 项')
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
