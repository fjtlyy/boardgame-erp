import { describe, expect, it } from 'vitest'

import { extractOrderBoxes } from '@/lib/pack-calc'
import {
  cartonNetKgFromUnit,
  estimateOrderProductWeight,
  estimateUnitWeight,
  parseGreyboardGsm,
  parsePaperGsm,
  resolveUnitWeightG,
  type WeightComponentInput,
} from '@/lib/unit-weight'

/** 回归算例：137×137×35 天地盒（2.0 灰板）+ 127×127 300g 50 张卡 + 说明书 125×250 128g */
const sample: WeightComponentInput[] = [
  {
    type: 'box',
    alias: '外盒',
    productName: '样例游戏',
    values: {
      quantity: 1,
      outerSizeMm: '137x137x35',
      boxType: '天地盒',
      outerPaper: '157g铜版纸',
      innerCardboard: '2.0灰板',
    },
  },
  {
    type: 'card',
    alias: '卡牌',
    productName: '样例游戏',
    values: { quantity: 50, sizeMm: '127x127', paperType: '300g铜版纸', paperWeight: 300 },
  },
  {
    type: 'custom',
    kindCode: 'manual',
    alias: '说明书',
    productName: '样例游戏',
    values: {
      quantity: 1,
      paperType: '128g铜版纸',
      paperWeight: 128,
      extensions: [{ id: 'sizeMm', name: '尺寸', value: '125x250mm' }],
    },
  },
]

describe('estimateUnitWeight 回归算例', () => {
  it('137 天地盒 + 50 张卡 + 说明书估算约 395g（±10% 区间）', () => {
    const estimate = estimateUnitWeight(sample)
    expect(estimate.missing).toEqual([])
    expect(estimate.totalG).not.toBeNull()
    expect(estimate.totalG!).toBeGreaterThanOrEqual(356)
    expect(estimate.totalG!).toBeLessThanOrEqual(435)
    const card = estimate.lines.find((l) => l.kindCode === 'card')
    expect(card?.grams).toBeCloseTo(242, 0)
    const box = estimate.lines.find((l) => l.kindCode === 'box')
    expect(box?.grams).toBeGreaterThan(120)
    expect(box?.grams).toBeLessThan(160)
    const manual = estimate.lines.find((l) => l.kindCode === 'manual')
    expect(manual?.grams).toBeCloseTo(4, 0)
  })

  it('订单带入：extractOrderBoxes 带估算，实称优先', () => {
    const boxes = extractOrderBoxes(
      sample.map((c, i) => ({ ...c, id: `c${i}`, productSets: 2000 })),
    )
    expect(boxes).toHaveLength(1)
    expect(boxes[0].quantity).toBe(2000)
    expect(boxes[0].weightEstimate.totalG).toBeGreaterThanOrEqual(356)
    const resolved = resolveUnitWeightG({ actualG: 410, estimate: boxes[0].weightEstimate })
    expect(resolved).toEqual({ grams: 410, source: 'actual', label: '实际重量（实称）' })
    const estimated = resolveUnitWeightG({ actualG: null, estimate: boxes[0].weightEstimate })
    expect(estimated.source).toBe('estimate')
    expect(estimated.grams).toBe(boxes[0].weightEstimate.totalG)
  })
})

describe('默认值标注与缺规格提示', () => {
  it('卡牌/说明书未填克重套默认 300/128 并标注', () => {
    const estimate = estimateUnitWeight([
      { type: 'card', alias: '卡牌', values: { quantity: 54, sizeMm: '63x88' } },
      {
        type: 'custom',
        kindCode: 'manual',
        alias: '说明书',
        values: { quantity: 1, extensions: [{ id: 'sizeMm', name: '尺寸', value: '100x200' }] },
      },
    ])
    expect(estimate.usedDefault).toBe(true)
    expect(estimate.lines.every((l) => l.usedDefault)).toBe(true)
    expect(estimate.lines[0].basis).toContain('300g')
    expect(estimate.lines[1].basis).toContain('128g')
  })

  it('白卡盒未填克重套默认 300g 并标注', () => {
    const estimate = estimateUnitWeight([
      {
        type: 'box',
        alias: '外盒',
        values: { quantity: 1, outerSizeMm: '100x100x30', boxType: '白卡两头插盒' },
      },
    ])
    expect(estimate.lines[0].usedDefault).toBe(true)
    expect(estimate.lines[0].basis).toContain('300g')
  })

  it('缺尺寸进 missing 提示补录，不静默当 0', () => {
    const estimate = estimateUnitWeight([
      { type: 'card', alias: '卡牌', values: { quantity: 50 } },
      { type: 'box', alias: '外盒', values: { quantity: 1, boxType: '天地盒' } },
    ])
    expect(estimate.totalG).toBeNull()
    expect(estimate.missing).toHaveLength(2)
    expect(estimate.missing.join('')).toContain('请补录')
    expect(resolveUnitWeightG({ estimate }).grams).toBeNull()
  })

  it('配件默认单重可按数量计，声明单重优先', () => {
    const estimate = estimateUnitWeight([
      { type: 'custom', kindCode: 'dice', alias: '骰子', values: { quantity: 6 } },
      { type: 'custom', kindCode: 'pawn', alias: '棋子', values: { quantity: 4, unitWeightG: 10 } },
    ])
    expect(estimate.lines[0].grams).toBe(30)
    expect(estimate.lines[0].usedDefault).toBe(true)
    expect(estimate.lines[1].grams).toBe(40)
    expect(estimate.lines[1].usedDefault).toBe(false)
  })

  it('多商品订单只算同名商品，不串重', () => {
    const items: WeightComponentInput[] = [
      ...sample,
      {
        type: 'card',
        alias: '卡牌',
        productName: '另一游戏',
        values: { quantity: 200, sizeMm: '63x88', paperWeight: 300 },
      },
    ]
    const estimate = estimateOrderProductWeight(items, '样例游戏')
    expect(estimate.totalG).toBe(estimateUnitWeight(sample).totalG)
  })
})

describe('规格解析与净重口径', () => {
  it('克重与灰板厚度解析', () => {
    expect(parsePaperGsm('300g铜版纸')).toBe(300)
    expect(parsePaperGsm('128克')).toBe(128)
    expect(parseGreyboardGsm('1200g灰板')).toBe(1200)
    expect(parseGreyboardGsm('2.0灰板')).toBe(1400)
    expect(parseGreyboardGsm('1.5mm灰板')).toBe(1050)
  })

  it('单箱净重 = 每箱套数 × 单盒重（装箱/报关同口径）', () => {
    expect(cartonNetKgFromUnit(40, 395)).toBe(15.8)
    expect(cartonNetKgFromUnit(40, null)).toBeNull()
  })
})
