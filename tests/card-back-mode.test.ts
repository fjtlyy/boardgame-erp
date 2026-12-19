import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { getAccessorySchema, validateBom } from '@/config/accessoryConfig'
import {
  cardBackModeSpecText,
  parseCardBackModeFromText,
  resolveCardBackMode,
} from '@/lib/card-back-mode'
import { calcCardCost } from '@/lib/card-cost-calc'
import { calcMakereadySheets, parseSpotColorCounts } from '@/lib/print-makeready'
import { subcontractAccessorySpecPlainText } from '@/lib/accessory-spec-summary'
import {
  cardSpecFromComponent,
  costCalcCandidates,
} from '@/lib/paper-order-card-link'
import {
  buildProductsDraft,
  parseOrderTextByRules,
} from '@/lib/smart-order-entry'

const rates = {
  paperGsm: 300,
  paperTonPrice: 6100,
  printSetupFee: 450,
  printPriceMid: 0.08,
  printPriceHigh: 0.09,
  surfacePricePerSqm: 0.44,
  slitPricePerSheet: 0.25,
  dieCost: 0,
  laborCost: 0,
  transportCost: 0,
  finish: '哑膜',
}

const cardValues = (over: Record<string, unknown> = {}) => ({
  alias: '主牌组',
  quantity: 150,
  shape: 'rect',
  sizeMm: '63 x 88',
  paperType: '300g铜版纸',
  paperWeight: 300,
  colorMode: '4c-4c',
  roundedCorner: true,
  cornerRadiusMm: 3.5,
  independentPack: false,
  ...over,
})

describe('卡牌背面模式解析与存量推断', () => {
  it('自然语言：同一背面/通用牌背 vs 不同背面，未提及待确认', () => {
    expect(parseCardBackModeFromText('统一牌背')).toBe('same')
    expect(parseCardBackModeFromText('卡牌同一个背面')).toBe('same')
    expect(parseCardBackModeFromText('通用牌背')).toBe('same')
    expect(parseCardBackModeFromText('每张背面不同')).toBe('different')
    expect(parseCardBackModeFromText('双面不同图')).toBe('different')
    expect(parseCardBackModeFromText('63x88 双面彩印')).toBeNull()
  })

  it('存量推断只认明确标识，其余待确认不猜', () => {
    expect(resolveCardBackMode({ colorMode: '4c-1c' })).toBe('same')
    expect(resolveCardBackMode({ colorMode: '4c-4c', remark: '通用牌背' })).toBe('same')
    expect(resolveCardBackMode({ colorMode: '4c-4c' })).toBeNull()
    expect(cardBackModeSpecText({ colorMode: '4c-4c' })).toBe('背面待确认')
    expect(resolveCardBackMode({ cardBackMode: 'different', colorMode: '4c-1c' })).toBe(
      'different',
    )
  })
})

describe('卡牌背面必选校验', () => {
  it('未选不能保存，选了通过，非卡牌不受影响', () => {
    const schema = getAccessorySchema('card')
    const missing = schema.safeParse(cardValues())
    expect(missing.success).toBe(false)
    if (!missing.success) {
      expect(missing.error.issues.some((i) => i.path.join('.') === 'cardBackMode')).toBe(true)
    }
    expect(schema.safeParse(cardValues({ cardBackMode: 'same' })).success).toBe(true)
    expect(schema.safeParse(cardValues({ cardBackMode: 'different' })).success).toBe(true)
    expect(schema.safeParse(cardValues({ cardBackMode: 'bogus' })).success).toBe(false)

    const bom = validateBom({
      items: [
        { id: 'c1', type: 'card', values: cardValues() },
        {
          id: 'b1',
          type: 'box',
          values: {
            alias: '外盒', quantity: 1, boxType: '插盒', outerSizeMm: '100x80x40',
            outerPaper: '300g白卡纸', innerCardboard: '无', hasInsert: false,
          },
        },
      ],
    })
    expect(bom.ok).toBe(false)
    if (!bom.ok) {
      expect(bom.errors).toHaveLength(1)
      expect(bom.errors[0].path).toEqual(['cardBackMode'])
    }
  })
})

describe('拼版背面口径', () => {
  it('150张/套同一背面：正面多版、背面1版、背面印数=正面之和、纸规一致', () => {
    const same = calcCardCost({
      ...rates, cardWidthMm: 63, cardHeightMm: 88,
      cardsPerSet: 150, orderSets: 1000, cardBackMode: 'same',
    })
    expect(same.frontPlates).toBeGreaterThan(1)
    expect(same.backPlates).toBe(1)
    const frontImpressions = same.printFaces
      .filter((f) => f.label.includes('正面'))
      .reduce((a, f) => a + f.impressions, 0)
    expect(same.backImpressions).toBe(frontImpressions)
    expect(same.backSheetSize).toBe(`${same.scheme.reelWidthMm}×${same.scheme.cutLengthMm}`)
    // 调机纸按 正面版数+1 个背面版 计
    expect(same.debugSheets).toBe((same.frontPlates + 1) * 150)

    const different = calcCardCost({
      ...rates, cardWidthMm: 63, cardHeightMm: 88,
      cardsPerSet: 150, orderSets: 1000, cardBackMode: 'different',
      schemeId: same.scheme.id,
    })
    expect(different.backPlates).toBe(different.frontPlates)
    expect(different.debugSheets).toBe(different.frontPlates * 2 * 150)
    expect(different.printCost).toBeGreaterThan(same.printCost)
  })

  it('订纸候选带入背面模式与版数，待确认明确警告', () => {
    const spec = cardSpecFromComponent({
      componentId: 'c1', alias: '主牌组', productName: 'GAME-A', productId: 'p1',
      sets: 1000, perSetQuantity: 150, supplierId: null,
      values: {
        sizeMm: '63 x 88', paperType: '300g铜版纸', paperWeight: 300,
        colorMode: '4c-4c', cardBackMode: 'same', finish: '哑膜', shape: 'rect',
      },
    })
    expect(spec.cardBackMode).toBe('same')
    const { candidates } = costCalcCandidates(spec)
    expect(candidates.length).toBeGreaterThan(0)
    expect(candidates[0].cardBackMode).toBe('same')
    expect(candidates[0].backPlates).toBe(1)
    expect(candidates[0].basis).toContain('同一背面')

    const pending = cardSpecFromComponent({
      componentId: 'c1', alias: '主牌组', productName: 'GAME-A', productId: 'p1',
      sets: 1000, perSetQuantity: 150, supplierId: null,
      values: {
        sizeMm: '63 x 88', paperType: '300g铜版纸', paperWeight: 300,
        colorMode: '4c-4c', finish: '哑膜', shape: 'rect',
      },
    })
    expect(pending.cardBackMode).toBeNull()
    const pendingCandidates = costCalcCandidates(pending).candidates
    expect(pendingCandidates[0].warnings.join('')).toContain('背面未补选')
  })
})

describe('AI 草拟背面识别', () => {
  it('原文同一背面/不同背面识别，未提及草稿待确认警告', () => {
    const same = parseOrderTextByRules(
      '给示例客户做 GAME-A 1000套，卡牌150张 63x88 统一牌背',
      {},
    )
    expect(same.fields.card.cardBackMode).toBe('same')

    const different = parseOrderTextByRules(
      '给示例客户做 GAME-A 1000套，卡牌150张 63x88 每张背面不同',
      {},
    )
    expect(different.fields.card.cardBackMode).toBe('different')

    const pending = parseOrderTextByRules(
      '给示例客户做 GAME-A 1000套，卡牌150张 63x88 双面彩印',
      {},
    )
    expect(pending.fields.card.cardBackMode).toBeNull()
    const draft = buildProductsDraft(pending.fields, pending.sources, null)
    expect(draft.warnings.join('')).toContain('卡牌背面未确认')
    const card = draft.products[0].components.find((c) => c.type === 'card')
    expect(card?.values.cardBackMode).toBeUndefined()
  })
})

describe('合同规格与迁移', () => {
  it('子合同规格带同一背面/不同背面/待确认', () => {
    expect(
      subcontractAccessorySpecPlainText('card', cardValues({ cardBackMode: 'same' })),
    ).toContain('卡牌背面：同一背面')
    expect(
      subcontractAccessorySpecPlainText('card', cardValues({ cardBackMode: 'different' })),
    ).toContain('卡牌背面：不同背面')
    expect(subcontractAccessorySpecPlainText('card', cardValues())).toContain(
      '卡牌背面：背面待确认',
    )
  })

  it('迁移 0058 只回填明确标识且幂等口径', () => {
    const sql = readFileSync(
      join(process.cwd(), 'db/migrations/0058_card_back_mode.sql'),
      'utf8',
    )
    expect(sql).toContain("lower(COALESCE(it -> 'values' ->> 'colorMode', '')) = '4c-1c'")
    expect(sql).toContain("NOT IN ('same', 'different')")
    expect(sql).toContain('erp.products')
  })
})


describe('上机跑纸规则', () => {
  it('算例：8000印CMYK=150，+1专色=250，15000=250，25000=350', () => {
    expect(calcMakereadySheets(8000, 0)).toBe(150)
    expect(calcMakereadySheets(8000, 1)).toBe(250)
    expect(calcMakereadySheets(10000, 0)).toBe(150)
    expect(calcMakereadySheets(15000, 0)).toBe(250)
    expect(calcMakereadySheets(20000, 0)).toBe(250)
    expect(calcMakereadySheets(20001, 0)).toBe(350)
    expect(calcMakereadySheets(25000, 0)).toBe(350)
    expect(calcMakereadySheets(25000, 2)).toBe(550)
  })

  it('专色数解析：手工字段/5c/文字数量/Pantone，只写专色待确认', () => {
    expect(parseSpotColorCounts({ spotColorCount: 2 }).front).toBe(2)
    expect(parseSpotColorCounts({ colorMode: '5c-4c' })).toMatchObject({ front: 1, back: 0 })
    expect(parseSpotColorCounts({ colorMode: '4c-4c', remark: '加2个专色' }).front).toBe(2)
    expect(
      parseSpotColorCounts({ colorMode: '4c-4c', remark: 'Pantone 185C + Pantone 293C' }).front,
    ).toBe(2)
    expect(parseSpotColorCounts({ colorMode: '4c-4c', remark: '牌背专色' }).pending).toBe(true)
    expect(parseSpotColorCounts({ colorMode: '4c-4c' })).toMatchObject({
      front: 0, back: 0, pending: false,
    })
  })

  it('同一背面跑纸只计一次且按背面总印数计档，专色逐面加', () => {
    const same = calcCardCost({
      ...rates, cardWidthMm: 63, cardHeightMm: 88,
      cardsPerSet: 150, orderSets: 5000, cardBackMode: 'same', spotColorCount: 1,
    })
    const backFaces = same.makereadyFaces.filter((f) => f.label.includes('背面'))
    expect(backFaces).toHaveLength(1)
    expect(backFaces[0].sheets).toBe(calcMakereadySheets(same.backImpressions, 1))
    expect(same.debugSheets).toBe(
      same.makereadyFaces.reduce((a, f) => a + f.sheets, 0),
    )
    const noSpot = calcCardCost({
      ...rates, cardWidthMm: 63, cardHeightMm: 88,
      cardsPerSet: 150, orderSets: 5000, cardBackMode: 'same',
      schemeId: same.scheme.id,
    })
    // 每上机面 +1 专色 = 每面多 100
    expect(same.debugSheets - noSpot.debugSheets).toBe(same.makereadyFaces.length * 100)
  })
})
