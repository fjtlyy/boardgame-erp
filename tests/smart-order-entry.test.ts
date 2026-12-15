import { describe, expect, it } from 'vitest'

import {
  buildProductDraft,
  desensitizeForLlm,
  expandKeywordTokens,
  mergeLlmOutput,
  parseOrderTextByRules,
  rankHistoryProducts,
  type AliasEntry,
  type HistoryCandidate,
} from '@/lib/smart-order-entry'

// 合成数据（客户/订单均为虚构）
const NOW = new Date('2026-12-15T00:00:00Z')
const CUSTOMERS = [
  { id: 'cust-a', code: 'CUSTA', name: '阿尔法游戏' },
  { id: 'cust-b', code: 'CUSTB', name: '贝塔出版' },
]

function candidate(patch: Partial<HistoryCandidate>): HistoryCandidate {
  return {
    productName: '星际卡牌',
    orderId: 'order-1',
    orderCode: 'ORD-2026-0001',
    orderTitle: '星际卡牌量产',
    orderDate: '2026-11-01',
    customerId: 'cust-a',
    customerName: '阿尔法游戏',
    sameCustomer: true,
    sets: 5000,
    currency: 'USD',
    totalAmount: 12000,
    components: [
      {
        type: 'card',
        alias: '主牌组',
        values: {
          alias: '主牌组',
          quantity: 54,
          sizeMm: '63 x 88',
          paperType: '300g黑芯纸',
          finish: '哑膜',
        },
      },
    ],
    ...patch,
  }
}

describe('历史检索排序与别名展开', () => {
  it('同客户优先于其他客户（同客户规格命中也排在其他客户之前）', () => {
    const cards = rankHistoryProducts(
      [
        candidate({ orderId: 'o-other', orderCode: 'ORD-2', customerId: 'cust-b', customerName: '贝塔出版' }),
        candidate({ orderId: 'o-mine', orderCode: 'ORD-1' }),
        candidate({
          orderId: 'o-spec',
          orderCode: 'ORD-3',
          productName: '桌游配件包',
          orderTitle: '配件包',
        }),
      ],
      { customerId: 'cust-a', keyword: '卡牌', now: NOW },
    )
    expect(cards.map((c) => c.orderId)).toEqual(['o-mine', 'o-spec', 'o-other'])
    expect(cards[0].sameCustomer).toBe(true)
    expect(cards[0].summary).toContain('63 x 88')
    expect(cards[0].stale).toBe(false)
  })

  it('多关键词 AND：任一词不命中即排除', () => {
    const cards = rankHistoryProducts([candidate({})], {
      customerId: 'cust-a',
      keyword: '卡牌 蓝芯',
      now: NOW,
    })
    expect(cards).toHaveLength(0)
    const hit = rankHistoryProducts([candidate({})], {
      customerId: 'cust-a',
      keyword: '卡牌 黑芯',
      now: NOW,
    })
    expect(hit).toHaveLength(1)
  })

  it('别名展开：搜「卡组」命中「卡牌」，客户专属别名不串客户', () => {
    const aliases: AliasEntry[] = [
      { kind: 'product', alias: '卡组', target: '卡牌', customerId: 'cust-a', usageCount: 3 },
    ]
    expect(expandKeywordTokens('卡组', aliases, 'cust-a')).toEqual([['卡组', '卡牌']])
    expect(expandKeywordTokens('卡组', aliases, 'cust-b')).toEqual([['卡组']])

    const cards = rankHistoryProducts([candidate({})], {
      customerId: 'cust-a',
      keyword: '卡组',
      aliases,
      now: NOW,
    })
    expect(cards).toHaveLength(1)
    expect(cards[0].matchReasons.join()).toContain('别名')
  })

  it('无关键词按最近排序，超 6 个月标 stale', () => {
    const cards = rankHistoryProducts(
      [
        candidate({ orderId: 'o-old', orderDate: '2026-01-01' }),
        candidate({ orderId: 'o-new', orderDate: '2026-12-01' }),
      ],
      { customerId: 'cust-a', keyword: '', now: NOW, limit: 5 },
    )
    expect(cards.map((c) => c.orderId)).toEqual(['o-new', 'o-old'])
    expect(cards[1].stale).toBe(true)
  })
})

describe('一句话规则解析', () => {
  it('中文一句话：客户/套数/规格/交期全提取', () => {
    const { fields, sources } = parseOrderTextByRules(
      '给阿尔法游戏做 5000 套卡牌，63x88，300gsm 蓝芯纸，双面彩印哑膜，每套54张，下月15号交货',
      { customers: CUSTOMERS, now: NOW },
    )
    expect(fields.customerId).toBe('cust-a')
    expect(fields.sets).toBe(5000)
    expect(fields.productName).toBe('卡牌')
    expect(fields.card.sizeMm).toBe('63 x 88')
    expect(fields.card.paperWeight).toBe(300)
    expect(fields.card.paperType).toBe('300g蓝芯纸')
    expect(fields.card.colorMode).toBe('4c-4c')
    expect(fields.card.finish).toBe('哑膜')
    expect(fields.card.quantity).toBe(54)
    expect(fields.expectedShipDate).toBe('2027-01-15')
    expect(fields.totalAmount).toBeNull()
    expect(sources.sets).toBe('原文')
  })

  it('合同片段：PO/金额/币种/盒子尺寸提取，金额仅原文出现才填', () => {
    const { fields } = parseOrderTextByRules(
      'PO: AB-2026-88, product: 《星际卡牌》, 3,000 sets, tuck box 300x300x80mm, total USD 9,600.00, ship by 2027-03-01',
      { customers: CUSTOMERS, now: NOW },
    )
    expect(fields.poNumber).toBe('AB-2026-88')
    expect(fields.productName).toBe('星际卡牌')
    expect(fields.sets).toBe(3000)
    expect(fields.box.boxType).toBe('tuck box')
    expect(fields.box.outerSizeMm).toBe('300x300x80')
    expect(fields.totalAmount).toBe(9600)
    expect(fields.currency).toBe('USD')
    expect(fields.expectedShipDate).toBe('2027-03-01')
  })

  it('未匹配客户给警告与 hint，不乱填', () => {
    const { fields, warnings } = parseOrderTextByRules('给伽马贸易做 1000 套卡牌', {
      customers: CUSTOMERS,
      now: NOW,
    })
    expect(fields.customerId).toBeNull()
    expect(fields.customerNameHint).toContain('伽马贸易')
    expect(warnings.join()).toContain('未匹配到已有客户')
  })
})

describe('大模型输出防编造校验', () => {
  const text = '给阿尔法游戏做 5000 套卡牌，63x88'
  const base = parseOrderTextByRules(text, { customers: CUSTOMERS, now: NOW })

  it('金额/套数无出处丢弃并警告，有出处才采纳', () => {
    const merged = mergeLlmOutput(
      base,
      {
        customerName: '阿尔法游戏',
        productName: '星际卡牌',
        sets: 9999,
        totalAmount: 88888,
        expectedShipDate: '2027-05-01',
        poNumber: 'FAKE-001',
        card: { quantity: 108, finish: '光膜' },
      },
      text,
      CUSTOMERS,
    )
    expect(merged.fields.sets).toBe(5000) // 规则结果保留，AI 编的 9999 不覆盖
    expect(merged.fields.totalAmount).toBeNull()
    expect(merged.fields.expectedShipDate).toBeNull()
    expect(merged.fields.poNumber).toBeNull()
    expect(merged.fields.card.quantity).toBeNull()
    expect(merged.fields.card.finish).toBe('光膜')
    expect(merged.warnings.join()).toContain('防编造')
  })

  it('结构不合法的模型输出整体忽略', () => {
    const merged = mergeLlmOutput(base, { sets: '很多' }, text, CUSTOMERS)
    expect(merged.fields.sets).toBe(5000)
    expect(merged.warnings.join()).toContain('已忽略 AI 结果')
  })
})

describe('脱敏', () => {
  it('客户名换代号、金额默认遮蔽、邮箱电话遮蔽', () => {
    const { text, replacements } = desensitizeForLlm(
      '阿尔法游戏订单，金额 USD 12,000，联系 a@alpha.example 或 +86 138 0000 0000，5000套卡牌',
      { customers: CUSTOMERS },
    )
    expect(text).not.toContain('阿尔法游戏')
    expect(text).toContain('客户A')
    expect(text).not.toContain('12,000')
    expect(text).toContain('[金额]')
    expect(text).not.toContain('a@alpha.example')
    expect(text).toContain('5000套卡牌')
    expect(replacements[0].original).toBe('阿尔法游戏')
  })

  it('sendAmounts 时保留金额', () => {
    const { text } = desensitizeForLlm('金额 USD 12,000', {
      customers: CUSTOMERS,
      sendAmounts: true,
    })
    expect(text).toContain('12,000')
  })
})

describe('商品草稿组装', () => {
  it('历史补全：原文规格覆盖，缺失字段来自历史并标注来源', () => {
    const { fields, sources } = parseOrderTextByRules('做 2000 套卡牌，70x120', {
      customers: CUSTOMERS,
      now: NOW,
    })
    const history = rankHistoryProducts([candidate({})], {
      customerId: 'cust-a',
      keyword: '卡牌',
      now: NOW,
    })[0]
    const { product, sources: out } = buildProductDraft(fields, sources, history)
    expect(product?.sets).toBe(2000)
    expect(product?.components[0].values.sizeMm).toBe('70 x 120')
    expect(product?.components[0].values.paperType).toBe('300g黑芯纸')
    expect(product?.components[0].values.sku).toBeUndefined()
    expect(out.components).toContain('ORD-2026-0001')
  })

  it('无历史时默认值补齐必填并标注', () => {
    const { fields, sources } = parseOrderTextByRules('做 1000 套卡牌', {
      customers: CUSTOMERS,
      now: NOW,
    })
    const { product, sources: out } = buildProductDraft(fields, sources, null)
    expect(product?.components[0].type).toBe('card')
    expect(product?.components[0].values.sizeMm).toBe('63 x 88')
    expect(out['card.defaults']).toContain('默认值')
  })
})
