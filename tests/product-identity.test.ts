import { describe, expect, it } from 'vitest'

import {
  isSubcontractIntent,
  parseMiscQueryIntent,
  parseSubcontractCommand,
} from '@/lib/ai-control'
import {
  findSuspectedDuplicateProducts,
  groupAllocationsByProduct,
  looseProductNameKey,
  maxProductSplitSets,
  normalizeProductName,
  planComponentSplit,
  planProductSplit,
  type SplitAllocation,
  type SplitComponentRef,
} from '@/lib/product-identity'
import {
  buildProductsDraft,
  parseOrderTextByRules,
  resolveProductHistoryContext,
  type HistoryCandidate,
} from '@/lib/smart-order-entry'

// 合成数据（客户/产品/订单均为虚构）
const TODAY = '2026-12-18'
const NOW = new Date('2026-12-18T00:00:00Z')

describe('商品名归一化（身份唯一口径）', () => {
  it('全角转半角、合并空白、小写', () => {
    expect(normalizeProductName(' ８０Ｓ ')).toBe('80s')
    expect(normalizeProductName('Game   A')).toBe('game a')
    expect(normalizeProductName('ＧＡＭＥ－Ａ')).toBe('game-a')
  })

  it('弱归一只用于疑似重复报告', () => {
    expect(looseProductNameKey('80 S')).toBe(looseProductNameKey('80s'))
    expect(normalizeProductName('80 S')).not.toBe(normalizeProductName('80s'))
  })
})

describe('数据质量：疑似重复只报告不合并', () => {
  it('同客户弱归一相同列一组，跨客户同名不列', () => {
    const groups = findSuspectedDuplicateProducts([
      { customerId: 'c1', customerName: '甲客户', name: '80s' },
      { customerId: 'c1', customerName: '甲客户', name: '80 S' },
      { customerId: 'c2', customerName: '乙客户', name: '80s' },
      { customerId: 'c1', customerName: '甲客户', name: 'OBG' },
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0].customerName).toBe('甲客户')
    expect(groups[0].names).toEqual(['80 S', '80s'])
  })
})

// ─── 子订单拆分：商品级优先，配件级可选 ──────────────────────────────────────

const ALLOCATIONS: SplitAllocation[] = [
  { componentId: 'a-card', componentType: 'card', alias: '卡牌', bomQuantity: 54000, allocatedQuantity: 0, unallocatedQuantity: 54000 },
  { componentId: 'a-box', componentType: 'box', alias: '外盒', bomQuantity: 1000, allocatedQuantity: 200, unallocatedQuantity: 800 },
  { componentId: 'a-manual', componentType: 'custom', alias: '说明书', bomQuantity: 1000, allocatedQuantity: 0, unallocatedQuantity: 1000 },
  { componentId: 'b-card', componentType: 'card', alias: '卡牌', bomQuantity: 20000, allocatedQuantity: 0, unallocatedQuantity: 20000 },
  { componentId: 'solo-1', componentType: 'custom', alias: '散件贴纸', bomQuantity: 500, allocatedQuantity: 0, unallocatedQuantity: 500 },
]
const REFS: Record<string, SplitComponentRef> = {
  'a-card': { alias: '卡牌', type: 'card', perSetQty: 54, productGroup: 'g-a', productName: 'GAME-A' },
  'a-box': { alias: '外盒', type: 'box', perSetQty: 1, productGroup: 'g-a', productName: 'GAME-A' },
  'a-manual': { alias: '说明书', type: 'custom', perSetQty: 1, productGroup: 'g-a', productName: 'GAME-A' },
  'b-card': { alias: '卡牌', type: 'card', perSetQty: 40, productGroup: 'g-b', productName: 'GAME-B' },
  'solo-1': { alias: '散件贴纸', type: 'custom', perSetQty: 1, productGroup: null, productName: null },
}

describe('子订单按商品拆分规划', () => {
  it('按商品分组，散件自成组保持配件拆分', () => {
    const groups = groupAllocationsByProduct(ALLOCATIONS, REFS)
    expect(groups.map((g) => [g.productName, g.items.length, g.isSolo])).toEqual([
      ['GAME-A', 3, false],
      ['GAME-B', 1, false],
      [null, 1, true],
    ])
    // 整组上限受未分配最少的配件限制（外盒剩 800 套）
    expect(maxProductSplitSets(groups[0], REFS)).toBe(800)
  })

  it('整商品外发：全部部件按同一套数换算件数', () => {
    const group = groupAllocationsByProduct(ALLOCATIONS, REFS)[0]
    const plan = planProductSplit(group, REFS, 500)
    expect(plan.mode).toBe('product')
    expect(plan.missing).toEqual([])
    expect(plan.items.map((i) => [i.componentId, i.allocatedQuantity, i.unallocatedAfter])).toEqual([
      ['a-card', 27000, 27000],
      ['a-box', 500, 300],
      ['a-manual', 500, 500],
    ])
  })

  it('整商品外发超分配整单不可执行并逐项说明，不静默削减', () => {
    const group = groupAllocationsByProduct(ALLOCATIONS, REFS)[0]
    const plan = planProductSplit(group, REFS, 900)
    expect(plan.missing.join()).toContain('GAME-A·外盒')
    expect(plan.missing.join()).toContain('超分配会被拒绝')
    // 卡牌/说明书本身够分，但 missing 非空 = 确认卡不可执行
    expect(plan.items.map((i) => i.componentId)).toEqual(['a-card', 'a-manual'])
  })

  it('配件级拆分：只拆单个配件，套/件两种口径', () => {
    const alloc = ALLOCATIONS[0]
    const bySets = planComponentSplit(alloc, REFS['a-card'], 100)
    expect(bySets.mode).toBe('component')
    expect(bySets.items[0].allocatedQuantity).toBe(5400)
    const byPieces = planComponentSplit(alloc, REFS['a-card'], 10000 / 54, 10000)
    expect(byPieces.items[0].allocatedQuantity).toBe(10000)
    const over = planComponentSplit(alloc, REFS['a-card'], 2000)
    expect(over.missing.join()).toContain('超分配')
    expect(over.items).toEqual([])
  })

  it('未给套数 = 未分配量全部分出', () => {
    const group = groupAllocationsByProduct(ALLOCATIONS, REFS)[0]
    const plan = planProductSplit(group, REFS, null)
    expect(plan.items.map((i) => i.allocatedQuantity)).toEqual([54000, 800, 1000])
    expect(plan.items.every((i) => i.unallocatedAfter === 0)).toBe(true)
  })
})

describe('AI 外发说法解析', () => {
  it('整商品外发', () => {
    expect(isSubcontractIntent('把 GAME-A 整个外发给示例纸品厂 500 套')).toBe(true)
    const cmd = parseSubcontractCommand('把 GAME-A 整个外发给示例纸品厂 500 套', TODAY)
    expect(cmd).toMatchObject({
      mode: 'create',
      scope: 'product',
      productHint: 'GAME-A',
      supplierHint: '示例纸品厂',
      quantity: 500,
    })
  })

  it('只拆商品内单个配件', () => {
    const cmd = parseSubcontractCommand('只把 GAME-A 的卡牌外发给示例纸品厂 500 套', TODAY)
    expect(cmd).toMatchObject({
      mode: 'create',
      scope: 'component',
      productHint: 'GAME-A',
      componentType: 'card',
      supplierHint: '示例纸品厂',
      quantity: 500,
    })
  })

  it('旧说法不回归：把卡牌拆给…', () => {
    const cmd = parseSubcontractCommand('把卡牌拆给示例纸品厂 3000 套', TODAY)
    expect(cmd.scope).toBe('component')
    expect(cmd.componentType).toBe('card')
    expect(cmd.productHint).toBeNull()
  })

  it('商品查询意图', () => {
    expect(parseMiscQueryIntent('阿尔法游戏有哪些产品')).toBe('product_library')
    expect(parseMiscQueryIntent('GAME-A 的规格是什么')).toBe('product_library')
    expect(parseMiscQueryIntent('有哪些产品模板')).toBe('product_template')
  })
})

// ─── AI 建单引用顺序：商品库 → 自身历史 → 参照 ───────────────────────────────

function comps(tag: string): HistoryCandidate['components'] {
  return [
    { type: 'card', alias: '卡牌', values: { alias: '卡牌', quantity: 54, sizeMm: '63 x 88', paperType: `${tag}卡纸` } },
    { type: 'box', alias: '外盒', values: { alias: '外盒', quantity: 1, outerSizeMm: `${tag}盒尺寸` } },
    { type: 'custom', alias: '说明书', values: { alias: '说明书', kindLabel: '说明书', quantity: 1, sizeMm: `${tag}说明书尺寸` } },
  ]
}

function candidate(patch: Partial<HistoryCandidate>): HistoryCandidate {
  return {
    productName: 'GAME-A',
    orderId: 'o-1',
    orderCode: 'ORD-1',
    orderTitle: 'GAME-A',
    orderDate: '2026-11-01',
    customerId: 'cust-a',
    customerName: '阿尔法游戏',
    sameCustomer: true,
    sets: null,
    currency: '',
    totalAmount: null,
    components: comps('历史'),
    ...patch,
  }
}

describe('AI 建单商品库优先', () => {
  it('自身产品商品库优先于历史订单，参照同样先查商品库，来源标注区分', () => {
    const candidates: HistoryCandidate[] = [
      candidate({ source: 'history', orderCode: 'ORD-HIST', components: comps('历史') }),
      candidate({
        source: 'product',
        productId: 'prod-a',
        orderCode: 'ORD-LIB',
        orderDate: '2026-10-01',
        components: comps('商品库'),
      }),
      candidate({
        productName: 'REF',
        source: 'history',
        orderCode: 'ORD-REF-HIST',
        components: comps('参照历史'),
      }),
      candidate({
        productName: 'REF',
        source: 'product',
        productId: 'prod-ref',
        orderCode: 'ORD-REF-LIB',
        orderDate: '2026-09-01',
        components: comps('参照商品库'),
      }),
    ]
    const { fields, sources } = parseOrderTextByRules(
      '给阿尔法游戏创建一个订单产品数量如下: GAME-A 1,000 units NEWGAME: 2,000 units。所有产品的规格和 REF 一样，盒子、卡片、说明书的尺寸、印刷工艺都一样。',
      { customers: [{ id: 'cust-a', code: 'CUSTA', name: '阿尔法游戏' }], now: NOW },
    )
    const resolved = resolveProductHistoryContext(candidates, {
      customerId: 'cust-a',
      productNames: fields.products.map((p) => p.name ?? ''),
      referenceName: fields.referenceProductName,
      now: NOW,
    })
    const { products, sources: out, historySources } = buildProductsDraft(
      fields,
      sources,
      resolved.context,
    )
    expect(products).toHaveLength(2)
    // GAME-A 用商品库规格（不是更新的历史订单）
    expect(products[0].components[0].values.paperType).toBe('商品库卡纸')
    expect(out['products[0].history']).toContain('商品库 GAME-A')
    expect(out['products[0].history']).toContain('ORD-LIB')
    // NEWGAME 无自身记录，用参照 REF 的商品库规格
    expect(products[1].components[0].values.paperType).toBe('参照商品库卡纸')
    expect(out['products[1].history']).toContain('参照产品 REF 商品库')
    expect(historySources.map((h) => h.source)).toEqual(['product', 'product'])
    for (const p of products) {
      expect(p.components.map((c) => c.type)).toEqual(['card', 'box', 'custom'])
    }
  })

  it('商品库未命中时兜底自身历史订单', () => {
    const candidates: HistoryCandidate[] = [
      candidate({ source: 'history', orderCode: 'ORD-HIST', components: comps('历史') }),
    ]
    const resolved = resolveProductHistoryContext(candidates, {
      customerId: 'cust-a',
      productNames: ['GAME-A'],
      now: NOW,
    })
    expect(resolved.context.ownByProductName?.['game-a']?.orderCode).toBe('ORD-HIST')
    expect(resolved.context.ownByProductName?.['game-a']?.source).toBe('history')
  })
})
