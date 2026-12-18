import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ query: vi.fn(), requireUser: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/db', () => ({ query: mocks.query }))
vi.mock('@/server/auth', () => ({ requireUser: mocks.requireUser }))

import {
  buildProductsDraft,
  mergeLlmOutput,
  parseOrderTextByRules,
  resolveProductHistoryContext,
  type HistoryCandidate,
} from '@/lib/smart-order-entry'

// 合成数据（客户/产品/订单均为虚构，结构与真实样本一致）
const NOW = new Date('2026-12-18T00:00:00Z')
const CUSTOMERS = [{ id: 'cust-a', code: 'CUSTA', name: '阿尔法游戏' }]

function fullComponents(tag: string, cardSize: string, cardQty: number): HistoryCandidate['components'] {
  return [
    {
      type: 'card',
      alias: '卡牌',
      values: {
        alias: '卡牌',
        quantity: cardQty,
        shape: 'rect',
        sizeMm: cardSize,
        paperType: `${tag}卡纸`,
        paperWeight: 300,
        colorMode: '4c-4c',
        finish: `${tag}膜`,
        roundedCorner: true,
        sku: `SKU-${tag}`,
      },
    },
    {
      type: 'box',
      alias: '外盒',
      values: {
        alias: '外盒',
        quantity: 1,
        boxType: `${tag}盒型`,
        outerSizeMm: `${tag}盒尺寸`,
        outerPaper: `${tag}外纸`,
        innerCardboard: '1200g灰板',
        finish: `${tag}盒工艺`,
        sku: `SKU-${tag}-BOX`,
      },
    },
    {
      type: 'custom',
      alias: '说明书',
      values: {
        alias: '说明书',
        kindLabel: '说明书',
        quantity: 1,
        sizeMm: `${tag}说明书尺寸`,
        paperType: `${tag}说明书纸`,
        paperWeight: 128,
        colorMode: '4c-4c',
        fold: `${tag}折法`,
        sku: `SKU-${tag}-MANUAL`,
      },
    },
  ]
}

function candidate(patch: Partial<HistoryCandidate>): HistoryCandidate {
  return {
    productName: 'REF',
    orderId: 'order-ref',
    orderCode: 'ORD-REF',
    orderTitle: 'REF 量产',
    orderDate: '2026-11-01',
    customerId: 'cust-a',
    customerName: '阿尔法游戏',
    sameCustomer: true,
    sets: 9999,
    currency: 'USD',
    totalAmount: 88888,
    components: fullComponents('REF', '63 x 88', 54),
    ...patch,
  }
}

const HISTORY: HistoryCandidate[] = [
  candidate({
    productName: 'ALPHA',
    orderId: 'order-alpha',
    orderCode: 'ORD-ALPHA',
    components: fullComponents('ALPHA', '57 x 87', 40),
  }),
  candidate({
    productName: 'BETA',
    orderId: 'order-beta',
    orderCode: 'ORD-BETA',
    components: fullComponents('BETA', '70 x 100', 60),
  }),
  candidate({}),
  // 其他客户同名产品不得被借用
  candidate({
    productName: 'GAMMA',
    orderId: 'order-other',
    orderCode: 'ORD-OTHER',
    customerId: 'cust-b',
    customerName: '贝塔出版',
    components: fullComponents('OTHER', '10 x 10', 9),
  }),
]

const TEXT =
  '给阿尔法游戏创建一个订单产品数量如下: ALPHA 1,024 units BETA: 2,080 units 。GAMMA: 3,000 units。DELTA 4,000 units 。EPSILON: 5,000 units 。ZETA: 6,032 units。所有产品的规格和 REF 一样，盒子、卡片、说明书的尺寸、印刷工艺都一样。'

describe('AI 建单历史引用（自身历史优先 + 参照产品兜底）', () => {
  it('解析产品数量列表与参照产品', () => {
    const { fields } = parseOrderTextByRules(TEXT, { customers: CUSTOMERS, now: NOW })
    expect(fields.customerId).toBe('cust-a')
    expect(fields.referenceProductName).toBe('REF')
    expect(fields.products.map((p) => p.name)).toEqual([
      'ALPHA',
      'BETA',
      'GAMMA',
      'DELTA',
      'EPSILON',
      'ZETA',
    ])
    expect(fields.products.map((p) => p.sets)).toEqual([1024, 2080, 3000, 4000, 5000, 6032])
  })

  it('每产品三部件齐全：自身历史优先，无自身历史用参照，不带旧数量与金额', () => {
    const { fields, sources } = parseOrderTextByRules(TEXT, { customers: CUSTOMERS, now: NOW })
    const resolved = resolveProductHistoryContext(HISTORY, {
      customerId: fields.customerId,
      productNames: fields.products.map((p) => p.name ?? ''),
      referenceName: fields.referenceProductName,
      now: NOW,
    })
    expect(resolved.warnings).toEqual([])
    const { products, sources: out, usedHistory, historySources } = buildProductsDraft(
      fields,
      sources,
      resolved.context,
    )
    expect(usedHistory).toBe(true)
    expect(products).toHaveLength(6)
    expect(products.map((p) => p.sets)).toEqual([1024, 2080, 3000, 4000, 5000, 6032])
    expect(fields.totalAmount).toBeNull()

    const expectTag = (i: number, tag: string, cardSize: string, cardQty: number) => {
      const comps = products[i].components
      expect(comps.map((c) => c.type)).toEqual(['card', 'box', 'custom'])
      expect(comps[0].values).toMatchObject({
        sizeMm: cardSize,
        quantity: cardQty,
        paperType: `${tag}卡纸`,
        finish: `${tag}膜`,
      })
      expect(comps[0].values.sku).toBeUndefined()
      expect(comps[1].values).toMatchObject({
        boxType: `${tag}盒型`,
        outerSizeMm: `${tag}盒尺寸`,
        finish: `${tag}盒工艺`,
      })
      expect(comps[2].values).toMatchObject({
        kindLabel: '说明书',
        sizeMm: `${tag}说明书尺寸`,
        fold: `${tag}折法`,
      })
    }
    expectTag(0, 'ALPHA', '57 x 87', 40)
    expectTag(1, 'BETA', '70 x 100', 60)
    // GAMMA 只有其他客户历史，不得借用，走参照 REF
    for (const i of [2, 3, 4, 5]) expectTag(i, 'REF', '63 x 88', 54)

    expect(out['products[0].history']).toContain('自身历史订单 ORD-ALPHA')
    expect(out['products[0].history']).toContain('与参照 REF 规格不同')
    expect(out['products[2].history']).toContain('参照产品 REF')
    expect(out['products[2].history']).toContain('ORD-REF')
    expect(historySources.map((h) => h.kind)).toEqual([
      'own',
      'own',
      'reference',
      'reference',
      'reference',
      'reference',
    ])
  })

  it('明示规格覆盖历史，其余字段仍引用历史', () => {
    const text = `${TEXT}卡牌尺寸 80x120mm。`
    const { fields, sources } = parseOrderTextByRules(text, { customers: CUSTOMERS, now: NOW })
    const resolved = resolveProductHistoryContext(HISTORY, {
      customerId: fields.customerId,
      productNames: fields.products.map((p) => p.name ?? ''),
      referenceName: fields.referenceProductName,
      now: NOW,
    })
    const { products } = buildProductsDraft(fields, sources, resolved.context)
    for (const p of products) {
      const card = p.components.find((c) => c.type === 'card')
      expect(card?.values.sizeMm).toBe('80 x 120')
      // 盒子/说明书仍来自历史
      expect(p.components.find((c) => c.type === 'box')).toBeTruthy()
      expect(p.components.find((c) => c.type === 'custom')).toBeTruthy()
    }
    expect(products[0].components[0].values.quantity).toBe(40)
    expect(products[2].components[0].values.quantity).toBe(54)
  })

  it('参照产品找不到时明确追问，不静默蒙混', () => {
    const resolved = resolveProductHistoryContext(HISTORY, {
      customerId: 'cust-a',
      productNames: ['GAMMA'],
      referenceName: 'NOPE',
      now: NOW,
    })
    expect(resolved.context.reference).toBeNull()
    expect(resolved.warnings.join()).toContain('未找到参照产品「NOPE」')
  })

  it('参照/自身历史多候选时列候选追问，不乱猜', () => {
    const candidates = [
      candidate({ productName: 'REF-A', orderId: 'o-a', orderCode: 'ORD-A' }),
      candidate({ productName: 'REF-B', orderId: 'o-b', orderCode: 'ORD-B' }),
      candidate({ productName: 'GAME-A', orderId: 'o-ga', orderCode: 'ORD-GA' }),
      candidate({ productName: 'GAME-B', orderId: 'o-gb', orderCode: 'ORD-GB' }),
    ]
    const resolved = resolveProductHistoryContext(candidates, {
      customerId: 'cust-a',
      productNames: ['GAME'],
      referenceName: 'REF',
      now: NOW,
    })
    expect(resolved.context.reference).toBeNull()
    expect(resolved.warnings.join()).toContain('REF-A')
    expect(resolved.warnings.join()).toContain('REF-B')
    expect(resolved.warnings.join()).toContain('GAME-A')
    expect(resolved.warnings.join()).toContain('GAME-B')
  })

  it('模型路径保留参照产品与产品数量列表', () => {
    const base = parseOrderTextByRules(TEXT, { customers: CUSTOMERS, now: NOW })
    const merged = mergeLlmOutput(
      base,
      {
        referenceProductName: 'REF',
        products: [
          { name: 'ALPHA', sets: 1024 },
          { name: 'BETA', sets: 2080 },
          { name: 'GAMMA', sets: 3000 },
          { name: 'DELTA', sets: 4000 },
          { name: 'EPSILON', sets: 5000 },
          { name: 'ZETA', sets: 6032 },
        ],
      },
      TEXT,
      CUSTOMERS,
    )
    expect(merged.fields.referenceProductName).toBe('REF')
    expect(merged.fields.products.map((p) => p.sets)).toEqual([1024, 2080, 3000, 4000, 5000, 6032])
  })
})


describe('服务端编排：样本端到端（mock DB，无模型规则路径）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.LLM_API_BASE_URL
    delete process.env.LLM_MODEL
    mocks.requireUser.mockResolvedValue({ id: 'user-1', role: 'admin' })
    const orderRow = (id: string, code: string, name: string, tag: string, size: string, qty: number) => ({
      id,
      code,
      title: `${name} 量产`,
      customer_id: 'cust-a',
      customer_name: '阿尔法游戏',
      currency: 'USD',
      total_amount: '88888',
      created_at: '2026-11-01T00:00:00Z',
      components: {
        items: fullComponents(tag, size, qty).map((c) => ({
          ...c,
          productGroup: `g-${name}`,
          productName: name,
          productSets: 9999,
        })),
      },
    })
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM erp.customers')) return { rows: CUSTOMERS }
      if (sql.includes('FROM erp.aliases')) return { rows: [] }
      if (sql.includes('FROM erp.orders')) {
        return {
          rows: [
            orderRow('o-alpha', 'ORD-ALPHA', 'ALPHA', 'ALPHA', '57 x 87', 40),
            orderRow('o-beta', 'ORD-BETA', 'BETA', 'BETA', '70 x 100', 60),
            orderRow('o-ref', 'ORD-REF', 'REF', 'REF', '63 x 88', 54),
          ],
        }
      }
      return { rows: [] }
    })
  })

  it('六产品草稿每产品盒子/卡片/说明书齐全并标注来源', async () => {
    const { parseSmartOrderEntry } = await import('@/server/smart-order-entry')
    const result = await parseSmartOrderEntry({ text: TEXT })
    expect(result.engine).toBe('rule')
    expect(result.products.map((p) => p.name)).toEqual([
      'ALPHA',
      'BETA',
      'GAMMA',
      'DELTA',
      'EPSILON',
      'ZETA',
    ])
    expect(result.products.map((p) => p.sets)).toEqual([1024, 2080, 3000, 4000, 5000, 6032])
    for (const prod of result.products) {
      expect(prod.components.map((c) => c.type)).toEqual(['card', 'box', 'custom'])
    }
    expect(result.products[0].components[0].values.sizeMm).toBe('57 x 87')
    expect(result.products[2].components[0].values.sizeMm).toBe('63 x 88')
    expect(result.historySources?.map((h) => h.kind)).toEqual([
      'own',
      'own',
      'reference',
      'reference',
      'reference',
      'reference',
    ])
    expect(result.fields.totalAmount).toBeNull()
  })
})
