import { describe, expect, it } from 'vitest'

import {
  decideGameNameAutoload,
  draftFromHistoryCard,
  gameNameSourceKey,
  normalizeProductName,
  resolveGameNameMatch,
  type AliasEntry,
  type HistoryCandidate,
} from '@/lib/smart-order-entry'

// 合成数据（客户/订单/游戏均为虚构）
const NOW = new Date('2026-12-15T00:00:00Z')

function fullComponents(): HistoryCandidate['components'] {
  return [
    {
      type: 'card',
      alias: '主牌组',
      values: {
        alias: '主牌组',
        quantity: 54,
        shape: 'rect',
        sizeMm: '63 x 88',
        paperType: '300g黑芯纸',
        paperWeight: 300,
        thicknessMm: 0.31,
        colorMode: '4c-4c',
        finish: '哑膜',
        roundedCorner: true,
        cornerRadiusMm: 3.5,
        independentPack: true,
        packMethod: '塑封',
        remark: '牌背专色',
        sku: 'SKU-OLD-1',
        extensions: [{ name: '烫金边', note: '仅牌背' }],
      },
    },
    {
      type: 'box',
      alias: '外盒',
      values: {
        alias: '外盒',
        quantity: 1,
        boxType: '天地盖',
        outerSizeMm: '200x200x60',
        innerSizeMm: '194x194x55',
        outerPaper: '157g铜版纸',
        innerCardboard: '1200g灰板',
        finish: '哑膜+局部UV',
        hasInsert: true,
        insertMaterial: 'EVA内衬',
        remark: '盒底印条码',
        sku: 'SKU-OLD-2',
      },
    },
    {
      type: 'custom',
      alias: '说明书',
      values: {
        alias: '说明书',
        kindLabel: '说明书',
        quantity: 1,
        sizeMm: '190 x 190',
        pages: 16,
        paperType: '128g铜版纸',
        colorMode: '4c-4c',
        binding: '骑马钉',
        remark: '中英双语',
        sku: 'SKU-OLD-3',
        extensions: [{ name: '折页', folds: 2 }],
      },
    },
  ]
}

function candidate(patch: Partial<HistoryCandidate>): HistoryCandidate {
  return {
    productName: '龙腾世界',
    orderId: 'order-1',
    orderCode: 'ORD-2026-0001',
    orderTitle: '龙腾世界量产',
    orderDate: '2026-11-01',
    customerId: 'cust-a',
    customerName: '阿尔法游戏',
    sameCustomer: false,
    sets: 5000,
    currency: 'USD',
    totalAmount: 12000,
    components: fullComponents(),
    ...patch,
  }
}

describe('游戏名自动加载解析', () => {
  it('精确同名自动加载最近一次（无客户时跨客户取最近）', () => {
    const match = resolveGameNameMatch(
      [
        candidate({ orderId: 'o-old', orderDate: '2026-03-01', sets: 3000 }),
        candidate({
          orderId: 'o-new',
          orderDate: '2026-12-01',
          customerId: 'cust-b',
          customerName: '贝塔出版',
          sets: 8000,
        }),
        candidate({ orderId: 'o-other', productName: '星际卡牌', orderDate: '2026-12-10' }),
      ],
      { name: '龙腾世界', now: NOW },
    )
    expect(match.kind).toBe('exact')
    expect(match.autoLoad?.orderId).toBe('o-new')
    expect(match.autoLoad?.sets).toBe(8000)
    expect(match.autoLoad?.customerName).toBe('贝塔出版')
    expect(match.candidates.map((c) => c.orderId)).toEqual(['o-new', 'o-old'])
  })

  it('选了客户则同客户最近一次优先于其他客户更新的订单', () => {
    const match = resolveGameNameMatch(
      [
        candidate({ orderId: 'o-mine-old', orderDate: '2026-06-01' }),
        candidate({ orderId: 'o-mine-new', orderDate: '2026-10-01' }),
        candidate({
          orderId: 'o-other-newer',
          orderDate: '2026-12-01',
          customerId: 'cust-b',
          customerName: '贝塔出版',
        }),
      ],
      { name: '龙腾世界', customerId: 'cust-a', now: NOW },
    )
    expect(match.autoLoad?.orderId).toBe('o-mine-new')
    expect(match.autoLoad?.sameCustomer).toBe(true)
    expect(match.candidates.map((c) => c.orderId)).toEqual([
      'o-mine-new',
      'o-mine-old',
      'o-other-newer',
    ])
  })

  it('名称归一与别名精确命中；客户专属别名不串客户', () => {
    expect(normalizeProductName('  龙腾 世界 ')).toBe('龙腾 世界')
    expect(normalizeProductName('Dragon　World')).toBe('dragon world')
    const aliases: AliasEntry[] = [
      { kind: 'product', alias: '龙腾', target: '龙腾世界', customerId: 'cust-a', usageCount: 2 },
    ]
    const mine = resolveGameNameMatch([candidate({})], {
      name: '龙腾',
      customerId: 'cust-a',
      aliases,
      now: NOW,
    })
    expect(mine.kind).toBe('exact')
    expect(mine.autoLoad?.productName).toBe('龙腾世界')

    const other = resolveGameNameMatch([candidate({})], {
      name: '龙腾',
      customerId: 'cust-b',
      aliases,
      now: NOW,
    })
    expect(other.kind).not.toBe('exact')
  })

  it('模板兜底：无历史订单时精确命中模板，有历史时历史优先', () => {
    const template = candidate({
      orderId: 'template:t1',
      orderCode: '商品模板',
      customerId: '',
      customerName: '通用模板',
      orderDate: '2026-12-10',
      source: 'template',
    })
    const onlyTemplate = resolveGameNameMatch([template], { name: '龙腾世界', now: NOW })
    expect(onlyTemplate.kind).toBe('exact')
    expect(onlyTemplate.autoLoad?.source).toBe('template')

    const withHistory = resolveGameNameMatch(
      [template, candidate({ orderId: 'o-hist', orderDate: '2026-05-01' })],
      { name: '龙腾世界', now: NOW },
    )
    expect(withHistory.autoLoad?.orderId).toBe('o-hist')
  })

  it('模糊候选：不自动加载，按同客户/相近度/最近排序', () => {
    const match = resolveGameNameMatch(
      [
        candidate({ orderId: 'o1', productName: '龙腾世界扩展包', orderDate: '2026-12-01' }),
        candidate({
          orderId: 'o2',
          productName: '龙腾世界',
          customerId: 'cust-b',
          customerName: '贝塔出版',
          orderDate: '2026-11-01',
        }),
        candidate({ orderId: 'o3', productName: '星际卡牌', orderDate: '2026-12-05' }),
      ],
      { name: '龙腾', customerId: 'cust-a', now: NOW },
    )
    expect(match.kind).toBe('fuzzy')
    expect(match.autoLoad).toBeNull()
    expect(match.candidates.map((c) => c.orderId)).toEqual(['o1', 'o2'])
  })

  it('无命中返回 none', () => {
    const match = resolveGameNameMatch([candidate({})], { name: '不存在的游戏', now: NOW })
    expect(match).toEqual({ kind: 'none', autoLoad: null, candidates: [] })
  })
})

describe('自动加载决策与全字段带入', () => {
  it('空白自动加载、已手填先确认、同一来源不重复触发', () => {
    const match = resolveGameNameMatch([candidate({})], { name: '龙腾世界', now: NOW })
    expect(
      decideGameNameAutoload({ match, loadedSourceKey: null, hasManualContent: false }),
    ).toBe('load')
    expect(
      decideGameNameAutoload({ match, loadedSourceKey: null, hasManualContent: true }),
    ).toBe('confirm')
    expect(
      decideGameNameAutoload({
        match,
        loadedSourceKey: gameNameSourceKey(match.autoLoad!),
        hasManualContent: false,
      }),
    ).toBe('skip')
    const fuzzy = resolveGameNameMatch([candidate({})], { name: '龙腾', now: NOW })
    expect(
      decideGameNameAutoload({ match: fuzzy, loadedSourceKey: null, hasManualContent: false }),
    ).toBe('none')
  })

  it('卡牌+盒子+说明书自定义配件全字段往返，仅去掉 SKU 且深拷贝隔离', () => {
    const source = candidate({})
    const match = resolveGameNameMatch([source], { name: '龙腾世界', now: NOW })
    const draft = draftFromHistoryCard(match.autoLoad!)
    expect(draft.name).toBe('龙腾世界')
    expect(draft.sets).toBe(5000)
    expect(draft.components).toHaveLength(3)

    const [card, box, manual] = draft.components
    expect(card.values).toMatchObject({
      quantity: 54,
      sizeMm: '63 x 88',
      paperType: '300g黑芯纸',
      paperWeight: 300,
      thicknessMm: 0.31,
      colorMode: '4c-4c',
      finish: '哑膜',
      roundedCorner: true,
      cornerRadiusMm: 3.5,
      independentPack: true,
      packMethod: '塑封',
      remark: '牌背专色',
    })
    expect(box.values).toMatchObject({
      quantity: 1,
      boxType: '天地盖',
      outerSizeMm: '200x200x60',
      innerSizeMm: '194x194x55',
      outerPaper: '157g铜版纸',
      innerCardboard: '1200g灰板',
      hasInsert: true,
      insertMaterial: 'EVA内衬',
    })
    expect(manual.type).toBe('custom')
    expect(manual.values).toMatchObject({
      kindLabel: '说明书',
      quantity: 1,
      sizeMm: '190 x 190',
      pages: 16,
      paperType: '128g铜版纸',
      binding: '骑马钉',
      remark: '中英双语',
    })
    for (const c of draft.components) expect(c.values.sku).toBeUndefined()

    // 深拷贝：改草稿不污染来源数据（含嵌套 extensions）
    ;(card.values.extensions as Array<Record<string, unknown>>)[0].name = '已改'
    card.values.quantity = 99
    const srcCard = source.components[0].values
    expect(srcCard.quantity).toBe(54)
    expect((srcCard.extensions as Array<Record<string, unknown>>)[0].name).toBe('烫金边')
  })
})
