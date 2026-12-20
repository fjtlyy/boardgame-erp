import { describe, expect, it } from 'vitest'

import {
  buildProductDraft,
  buildProductsDraft,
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

describe('多商品一句话建单回归（合成客户/商品名）', () => {
  const TEXT =
    '给德国客人Synthetic Kunde，创建个订单，两个产品，分别叫SYNTH CONNECTION 30和SYNTH CONNECTION 25，各1000套。两个产品盒子是白卡两头插盒，尺寸为77×109×20mm，CMYK印刷，表面处理哑膜。两个产品卡牌尺寸一样：74×105mm，CMYK印刷，表面处理哑膜，SYNTH CONNECTION 30卡牌数量为30张，SYNTH CONNECTION 25卡牌数量为25张。两个产品都有一张说明书，尺寸为140×200MM，十字折，CMYK印刷。'
  const customers = [{ id: 'cust-syn', code: 'SYN', name: 'Synthetic Kunde' }]

  it('拆两商品、各1000套、共享规格分发、差异张数分别落、说明书自定义配件', () => {
    const { fields, sources } = parseOrderTextByRules(TEXT, { customers, now: NOW })
    expect(fields.customerId).toBe('cust-syn')
    expect(fields.products.map((p) => p.name)).toEqual([
      'SYNTH CONNECTION 30',
      'SYNTH CONNECTION 25',
    ])
    expect(fields.products.map((p) => p.sets)).toEqual([1000, 1000])
    expect(fields.products.map((p) => p.card.quantity)).toEqual([30, 25])
    for (const p of fields.products) {
      expect(p.box.boxType).toBe('白卡两头插盒')
      expect(p.box.outerSizeMm).toBe('77x109x20')
      expect(p.box.outerPaper).toBe('白卡纸')
      expect(p.box.finish).toBe('哑膜')
      expect(p.box.remark).toBe('CMYK印刷')
      expect(p.card.sizeMm).toBe('74 x 105')
      expect(p.card.finish).toBe('哑膜')
      expect(p.manual).toMatchObject({
        quantity: 1,
        sizeMm: '140 x 200',
        fold: '十字折',
        colorMode: 'CMYK',
      })
    }
    expect(sources['products[0].card.quantity']).toBe('原文')

    const { products, usedHistory } = buildProductsDraft(fields, sources, null)
    expect(usedHistory).toBe(false)
    expect(products).toHaveLength(2)
    for (const [i, prod] of products.entries()) {
      expect(prod.sets).toBe(1000)
      const card = prod.components.find((c) => c.type === 'card')
      const box = prod.components.find((c) => c.type === 'box')
      const manual = prod.components.find((c) => c.type === 'custom')
      expect(card?.values.quantity).toBe(i === 0 ? 30 : 25)
      expect(card?.values.sizeMm).toBe('74 x 105')
      expect(box?.values.outerSizeMm).toBe('77x109x20')
      expect(box?.values.finish).toBe('哑膜')
      expect(manual?.values.kindLabel).toBe('说明书')
      expect(manual?.values.quantity).toBe(1)
      const ext = manual?.values.extensions as Array<{ name: string; value: string }>
      expect(ext).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: '尺寸', value: '140 x 200mm' }),
          expect.objectContaining({ name: '折法', value: '十字折' }),
          expect.objectContaining({ name: '印刷', value: 'CMYK' }),
        ]),
      )
    }
  })

  it('明确规格不被其他客户历史覆盖，也不借历史配件', () => {
    const { fields, sources } = parseOrderTextByRules(TEXT, { customers, now: NOW })
    const otherHistory = rankHistoryProducts(
      [
        candidate({
          orderId: 'o-other',
          orderCode: 'ORD-OTHER',
          customerId: 'cust-b',
          customerName: '贝塔出版',
          productName: '卡牌',
          sets: 9999,
        }),
      ],
      { customerId: 'cust-syn', keyword: '卡牌', now: NOW },
    )[0]
    const { products, usedHistory } = buildProductsDraft(fields, sources, otherHistory)
    expect(usedHistory).toBe(false)
    expect(products[0].components.find((c) => c.type === 'card')?.values.sizeMm).toBe('74 x 105')
    expect(products[0].sets).toBe(1000)
  })

  it('AI 结构偏差容错：别名/数字字符串/嵌套解包部分采纳，不整段丢弃', () => {
    const base = parseOrderTextByRules('给阿尔法游戏做卡牌', { customers: CUSTOMERS, now: NOW })
    const merged = mergeLlmOutput(
      base,
      {
        data: {
          customer: '阿尔法游戏',
          items: [
            {
              product_name: '星际卡牌',
              quantity: '5,000套',
              specs: {
                cards: { count: '54张', size: '63x88mm', coating: '哑膜' },
                boxes: { type: '插盒', dimensions: '90x120x30mm' },
                instructions: { quantity: '1', size: '100x140mm', foldType: '对折' },
              },
            },
          ],
          total: '不存在的金额',
        },
      },
      '给阿尔法游戏做 5000 套星际卡牌，54张，63x88，哑膜，插盒 90x120x30，说明书1张 100x140 对折',
      CUSTOMERS,
    )
    expect(merged.warnings.join()).not.toContain('已忽略 AI 结果')
    expect(merged.fields.products).toHaveLength(1)
    expect(merged.fields.products[0]).toMatchObject({
      name: '星际卡牌',
      sets: 5000,
    })
    expect(merged.fields.products[0].card).toMatchObject({ quantity: 54, sizeMm: '63x88', finish: '哑膜' })
    expect(merged.fields.products[0].box.outerSizeMm).toBe('90x120x30')
    expect(merged.fields.products[0].manual).toMatchObject({ quantity: 1, sizeMm: '100x140', fold: '对折' })
  })

  it('AI 多商品拆分采纳，编造商品名丢弃', () => {
    const base = parseOrderTextByRules(TEXT, { customers, now: NOW })
    const merged = mergeLlmOutput(
      base,
      {
        products: [
          { name: 'SYNTH CONNECTION 30', sets: '1000套', card: { quantity: '30张' } },
          { name: 'SYNTH CONNECTION 25', sets: 1000, card: { quantity: 25 } },
          { name: '编造游戏', sets: 777 },
        ],
      },
      TEXT,
      customers,
    )
    expect(merged.fields.products.map((p) => p.name)).toEqual([
      'SYNTH CONNECTION 30',
      'SYNTH CONNECTION 25',
    ])
    expect(merged.warnings.join()).toContain('商品名在原文中找不到出处')
  })
})

describe('第二轮实测回归：游戏名称标签/连续逗号句式/材质默认值（合成名）', () => {
  const TEXT2 =
    '给德国客人Synthetic Kunde,创建个订单,两个产品,游戏名称:SYNTH CONNECTION 30和SYNTH CONNECTION 25,各1000套两个产品盒子是300克白卡纸两头插盒,尺寸为77x109x20mm,CMYK印刷,表面处理哑膜,两个产品卡牌尺寸一样为:74x105mm,300克铜版纸,CMYK两面印刷,表面处理哑膜,SYNTH CONNECTION 30卡牌数量为30张,SYNTH CONNECTION 25卡牌数量为25张。两个产品都有一张说明书,尺寸为140x200MM,十字折,CMYK印刷。'
  const customers = [{ id: 'cust-syn', code: 'SYN', name: 'Synthetic Kunde' }]

  it('名称干净、尺寸分段、数量逐商品、材质全字段落位', () => {
    const { fields, sources } = parseOrderTextByRules(TEXT2, { customers, now: NOW })
    expect(fields.products.map((p) => p.name)).toEqual([
      'SYNTH CONNECTION 30',
      'SYNTH CONNECTION 25',
    ])
    expect(fields.title).not.toContain('游戏名称')
    expect(fields.products.map((p) => p.sets)).toEqual([1000, 1000])
    expect(fields.products.map((p) => p.card.quantity)).toEqual([30, 25])
    for (const p of fields.products) {
      expect(p.box).toMatchObject({
        boxType: '两头插盒',
        outerSizeMm: '77x109x20',
        outerPaper: '300g白卡纸',
        paperWeight: 300,
        finish: '哑膜',
        remark: 'CMYK印刷',
      })
      expect(p.card).toMatchObject({
        sizeMm: '74 x 105',
        paperType: '300g铜版纸',
        paperWeight: 300,
        colorMode: '4c-4c',
        finish: '哑膜',
      })
      expect(p.manual).toMatchObject({
        quantity: 1,
        sizeMm: '140 x 200',
        fold: '十字折',
        colorMode: 'CMYK',
      })
    }
    const { products, sources: out } = buildProductsDraft(fields, sources, null)
    for (const [i, prod] of products.entries()) {
      expect(prod.name).toBe(i === 0 ? 'SYNTH CONNECTION 30' : 'SYNTH CONNECTION 25')
      expect(prod.components.find((c) => c.type === 'card')?.values).toMatchObject({
        quantity: i === 0 ? 30 : 25,
        sizeMm: '74 x 105',
        paperType: '300g铜版纸',
        paperWeight: 300,
      })
      expect(prod.components.find((c) => c.type === 'box')?.values).toMatchObject({
        outerSizeMm: '77x109x20',
        outerPaper: '300g白卡纸',
        paperWeight: 300,
      })
      // 说明书未注明材质：默认 128 克铜版纸并标注来源
      expect(prod.components.find((c) => c.type === 'custom')?.values).toMatchObject({
        paperType: '128g铜版纸',
        paperWeight: 128,
      })
      expect(out[`products[${i}].manual.paperType`]).toContain('默认值')
    }
  })

  it('未注明材质克重时三项默认值齐全并标注，注明时不被默认覆盖', () => {
    const plain = parseOrderTextByRules(
      '给阿尔法游戏做1000套卡牌，卡牌尺寸63x88，盒子是白卡两头插盒，尺寸90x120x30，说明书一张100x140对折',
      { customers: CUSTOMERS, now: NOW },
    )
    const draft = buildProductsDraft(plain.fields, plain.sources, null)
    const comps = draft.products[0].components
    expect(comps.find((c) => c.type === 'card')?.values).toMatchObject({
      paperType: '300g铜版纸',
      paperWeight: 300,
    })
    expect(comps.find((c) => c.type === 'box')?.values).toMatchObject({
      outerPaper: '300g白卡纸',
      paperWeight: 300,
    })
    expect(comps.find((c) => c.type === 'custom')?.values).toMatchObject({
      paperType: '128g铜版纸',
      paperWeight: 128,
    })
    expect(draft.sources['products[0].card.paperType']).toContain('默认值')
    expect(draft.sources['products[0].box.outerPaper']).toContain('默认值')
    expect(draft.sources['products[0].manual.paperType']).toContain('默认值')

    const specified = parseOrderTextByRules(
      '给阿尔法游戏做1000套卡牌，卡牌尺寸63x88，350克黑芯纸，盒子是250克白卡纸两头插盒，尺寸90x120x30，说明书一张100x140，157克铜版纸，对折',
      { customers: CUSTOMERS, now: NOW },
    )
    const draft2 = buildProductsDraft(specified.fields, specified.sources, null)
    const comps2 = draft2.products[0].components
    expect(comps2.find((c) => c.type === 'card')?.values).toMatchObject({
      paperType: '350g黑芯纸',
      paperWeight: 350,
    })
    expect(comps2.find((c) => c.type === 'box')?.values).toMatchObject({
      outerPaper: '250g白卡纸',
      paperWeight: 250,
    })
    expect(comps2.find((c) => c.type === 'custom')?.values).toMatchObject({
      paperType: '157g铜版纸',
      paperWeight: 157,
    })
    expect(draft2.sources['products[0].manual.paperType']).toBeUndefined()
  })

  it('AI 路径名称标签清洗，串位尺寸与错位数量被段内校验丢弃', () => {
    const base = parseOrderTextByRules(TEXT2, { customers, now: NOW })
    const merged = mergeLlmOutput(
      base,
      {
        products: [
          {
            name: '，游戏名称：SYNTH CONNECTION 30',
            card: { quantity: 54, sizeMm: '77x109' },
          },
          { name: '游戏名称：SYNTH CONNECTION 25', card: { quantity: 30 } },
        ],
      },
      TEXT2,
      customers,
    )
    expect(merged.fields.products.map((p) => p.name)).toEqual([
      'SYNTH CONNECTION 30',
      'SYNTH CONNECTION 25',
    ])
    // 规则已明确的值不被 AI 错位值覆盖
    expect(merged.fields.products.map((p) => p.card.quantity)).toEqual([30, 25])
    expect(merged.fields.products.map((p) => p.card.sizeMm)).toEqual(['74 x 105', '74 x 105'])
  })
})

describe('整句多游戏规格分段与防编造回归', () => {
  const TEXT =
    '创建一个订单，订单客人名字叫 Tiffany。游戏名称分别为 ABC 和 BCD。ABC 的盒子为天地盒，尺寸 100×100×100。四色印刷。表面哑膜，卡牌尺寸为55×55，四色印刷，每套卡牌张数为 80 张。统一背面，上卡牌亮油。说明书尺寸为 100×100。对折 128 克铜版纸，四色双面印刷。游戏 BCD 盒子为白卡插，两头插盒子，尺寸为 50×100×30。材质为 400 克白卡，四色印刷亮膜。卡牌为 45×95。每套数量为 40 张，材质为 300 克铜版纸。统一背面，卡牌亮油。金额 USD 3500，预计出货 2027-01-15。'
  const customers = [{ id: 'cust-t', code: 'TIF', name: 'Tiffany' }]

  it('按游戏绑定盒卡说明书，未给套数不编造，用户给金额交期保留', () => {
    const { fields, sources, warnings } = parseOrderTextByRules(TEXT, { customers, now: NOW })
    expect(fields.customerId).toBe('cust-t')
    expect(fields.products.map((p) => p.name)).toEqual(['ABC', 'BCD'])
    expect(fields.products.map((p) => p.sets)).toEqual([null, null])
    expect(fields.totalAmount).toBe(3500)
    expect(fields.currency).toBe('USD')
    expect(fields.expectedShipDate).toBe('2027-01-15')
    expect(fields.products[0].box).toMatchObject({ boxType: '天地盒', outerSizeMm: '100x100x100', finish: '哑膜' })
    expect(fields.products[0].card).toMatchObject({ sizeMm: '55 x 55', quantity: 80, finish: '亮油', cardBackMode: 'same' })
    expect(fields.products[0].manual).toMatchObject({ sizeMm: '100 x 100', fold: '对折', paperWeight: 128, paperType: '128g铜版纸' })
    expect(fields.products[1].box).toMatchObject({ outerSizeMm: '50x100x30', outerPaper: '400g白卡纸', paperWeight: 400, finish: '亮膜' })
    expect(fields.products[1].box.boxType).toContain('两头插')
    expect(fields.products[1].card).toMatchObject({ sizeMm: '45 x 95', quantity: 40, paperType: '300g铜版纸', paperWeight: 300, finish: '亮油', cardBackMode: 'same' })
    expect(fields.products[1].manual.sizeMm).toBeNull()

    const draft = buildProductsDraft(fields, sources, null)
    expect(draft.products.map((p) => p.sets)).toEqual([0, 0])
    expect(draft.warnings.join()).toContain('套数待填写')
    expect(draft.products[1].components.find((c) => c.type === 'card')?.values).toMatchObject({ quantity: 40, sizeMm: '45 x 95' })
    expect(draft.products[1].components.some((c) => c.kindCode === 'manual')).toBe(false)
    expect(warnings.join()).not.toContain('3500')
  })

  it('模型编造套数和串规格被丢弃，用户给的金额交期保留', () => {
    const base = parseOrderTextByRules(TEXT, { customers, now: NOW })
    const merged = mergeLlmOutput(base, {
      currency: 'USD', totalAmount: 3500, expectedShipDate: '2027-01-15',
      products: [
        { name: 'ABC', sets: 1000 },
        { name: 'BCD', sets: 1000, card: { quantity: 54, sizeMm: '55 x 55' }, box: { outerSizeMm: '100x100x100' }, manual: { sizeMm: '100 x 100' } },
      ],
    }, TEXT, customers)
    expect(merged.fields.totalAmount).toBe(3500)
    expect(merged.fields.currency).toBe('USD')
    expect(merged.fields.expectedShipDate).toBe('2027-01-15')
    expect(merged.fields.products.map((p) => p.sets)).toEqual([null, null])
    expect(merged.fields.products[1].card).toMatchObject({ quantity: 40, sizeMm: '45 x 95' })
    expect(merged.fields.products[1].box.outerSizeMm).toBe('50x100x30')
    expect(merged.fields.products[1].manual.sizeMm).toBeNull()
  })
})
