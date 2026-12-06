import { describe, expect, it } from 'vitest'

import {
  buildPrintFaces,
  calcCardCost,
  calcPrintCost,
  calcPrintCostForFace,
  calcPrintCostTotal,
} from '@/lib/card-cost-calc'
import { enumerateImpositionSchemes, planImposition } from '@/lib/card-imposition'

const baseRates = {
  paperGsm: 300,
  paperTonPrice: 6100,
  printSetupFee: 450,
  surfacePricePerSqm: 0.44,
  slitPricePerSheet: 0.25,
  dieCost: 0,
  laborCost: 0,
  transportCost: 0,
}

describe('card-imposition Core Rules', () => {
  it('测试 A：60×80，100张/套 → 839×680，10×10，1版', () => {
    const plan = planImposition({
      cardWidthMm: 60,
      cardHeightMm: 80,
      cardsPerSet: 100,
      bleedPerSideMm: 1.5,
      orderSets: 1000,
      commonBack: false,
    })
    expect(plan.cols).toBe(10)
    expect(plan.rows).toBe(10)
    expect(plan.capacity).toBe(100)
    expect(plan.numPlates).toBe(1)
    expect(plan.printRuns).toBe(2)
    expect(plan.paperWidthMm).toBe(680)
    expect(plan.paperLengthMm).toBe(839)
    expect(plan.wasteSheets).toBe(100)
    expect(plan.orderSheets).toBe(1100)
    expect(plan.debugSheets).toBe(300)
    expect(plan.totalSheets).toBe(1400)
  })

  it('测试 B：63×88，155张/套，通用牌背 → 737×680，8×10，2版', () => {
    const plan = planImposition({
      cardWidthMm: 63,
      cardHeightMm: 88,
      cardsPerSet: 155,
      bleedPerSideMm: 1.5,
      orderSets: 1000,
      commonBack: true,
    })
    expect(plan.cols).toBe(8)
    expect(plan.rows).toBe(10)
    expect(plan.capacity).toBe(80)
    expect(plan.numPlates).toBe(2)
    expect(plan.printRuns).toBe(3)
    expect(plan.paperWidthMm).toBe(680)
    expect(plan.paperLengthMm).toBe(737)
    expect(plan.orderSheets).toBe(2200)
    expect(plan.debugSheets).toBe(450)
    expect(plan.totalSheets).toBe(2650)
  })

  it('57×88，250张/套 → 828×630，9×10，3版', () => {
    const plan = planImposition({
      cardWidthMm: 57,
      cardHeightMm: 88,
      cardsPerSet: 250,
      bleedPerSideMm: 1.5,
      orderSets: 1000,
      commonBack: false,
    })
    expect(plan.cols).toBe(9)
    expect(plan.rows).toBe(10)
    expect(plan.paperWidthMm).toBe(630)
    expect(plan.paperLengthMm).toBe(828)
    expect(plan.numPlates).toBe(3)
    expect(plan.orderSheets).toBe(3300)
  })
})

describe('calcCardCost Core Rules', () => {
  it('测试用例 A — 费用', () => {
    const r = calcCardCost({
      ...baseRates,
      cardWidthMm: 60,
      cardHeightMm: 80,
      cardsPerSet: 100,
      orderSets: 1000,
      commonBack: false,
    })
    expect(r.plan.printRuns).toBe(2)
    expect(r.orderSheets).toBe(1100)
    expect(r.debugSheets).toBe(300)
    expect(r.totalSheets).toBe(1400)
    expect(r.printCost).toBeCloseTo(900, 1)
    expect(r.slitCost).toBeCloseTo(275, 1)
    expect(r.finishCost).toBeCloseTo(276.13, 1)
  })

  it('测试用例 B — 费用', () => {
    const r = calcCardCost({
      ...baseRates,
      cardWidthMm: 63,
      cardHeightMm: 88,
      cardsPerSet: 155,
      orderSets: 1000,
      commonBack: true,
    })
    expect(r.plan.numPlates).toBe(2)
    expect(r.orderSheets).toBe(2200)
    expect(r.printCost).toBeCloseTo(1350, 1)
    expect(r.slitCost).toBeCloseTo(550, 1)
    expect(r.finishCost).toBeCloseTo(485.12, 1)
    expect(r.paperCost).toBeCloseTo(2430.38, 1)
    expect(r.totalCost).toBeCloseTo(4815.5, 1)
  })
})

describe('imposition rules', () => {
  it('规则1：小套 20张 63×88 存在 1出N 方案', () => {
    const schemes = enumerateImpositionSchemes({
      cardWidthMm: 63,
      cardHeightMm: 88,
      cardsPerSet: 20,
      bleedPerSideMm: 1.5,
      orderSets: 1000,
      commonBack: false,
    })
    const oneOutN = schemes.filter((s) => s.ruleTag === 'small_1outN')
    expect(oneOutN.length).toBeGreaterThan(0)
    expect(oneOutN.some((s) => s.steps[0].setsPerImpression >= 2)).toBe(true)
  })

  it('规则2.1：155张 两套版 白牌合计5', () => {
    const plan = planImposition({
      cardWidthMm: 63,
      cardHeightMm: 88,
      cardsPerSet: 155,
      bleedPerSideMm: 1.5,
      orderSets: 1000,
      commonBack: true,
    })
    expect(plan.steps).toHaveLength(2)
    expect(plan.blankCardsPerSet).toBe(5)
    expect(plan.steps[0].cardsOnPlate + plan.steps[1].cardsOnPlate).toBe(155)
  })

  it('规则2.2：150张 @5000套 存在 100+50×2 方案', () => {
    const schemes = enumerateImpositionSchemes({
      cardWidthMm: 63,
      cardHeightMm: 88,
      cardsPerSet: 150,
      bleedPerSideMm: 1.5,
      orderSets: 5000,
      commonBack: true,
    })
    const r22 = schemes.find((s) => s.ruleTag === 'multi_rule22' && s.id.includes('150'))
    expect(r22).toBeDefined()
    expect(r22!.steps[0].cardsOnPlate).toBe(100)
    expect(r22!.steps[1].setsPerImpression).toBe(2)
    expect(r22!.steps[0].impressions).toBe(5100)
    expect(r22!.steps[1].impressions).toBe(2550)
    expect(r22!.steps[1].blankCards).toBe(0)
  })

  it('规则2.2：120张 @5000套 90+30×3 无白牌、利用率按印次', () => {
    const schemes = enumerateImpositionSchemes({
      cardWidthMm: 63,
      cardHeightMm: 88,
      cardsPerSet: 120,
      bleedPerSideMm: 1.5,
      orderSets: 5000,
      commonBack: true,
    })
    const r22 = schemes.find((s) => s.ruleTag === 'multi_rule22' && s.id.includes('120'))
    expect(r22).toBeDefined()
    expect(r22!.steps[1].blankCards).toBe(0)
    expect(r22!.blankCardsPerSet).toBe(0)
    expect(r22!.steps[1].impressions).toBe(1700)
    const oldUtil =
      (120 * 63 * 88) / (r22!.paperWidthMm * r22!.paperLengthMm * 2)
    expect(r22!.paperUtilization).toBeGreaterThan(oldUtil)
    expect(r22!.paperUtilization).toBeGreaterThan(0.85)
  })

  it('手动拼版：仅返回指定行列方案', () => {
    const schemes = enumerateImpositionSchemes({
      cardWidthMm: 63,
      cardHeightMm: 88,
      cardsPerSet: 155,
      bleedPerSideMm: 1.5,
      orderSets: 1000,
      commonBack: true,
      manualLayout: true,
      manualCols: 8,
      manualRows: 10,
    })
    expect(schemes).toHaveLength(1)
    expect(schemes[0].ruleTag).toBe('manual')
    expect(schemes[0].cols).toBe(8)
    expect(schemes[0].rows).toBe(10)
  })
})

describe('calcPrintCost tiers', () => {
  const setup = 450
  const mid = 0.08
  const high = 0.09

  it('小批量：按上机次数（旧 API）', () => {
    expect(calcPrintCost(1100, 2, setup, mid, high)).toBe(900)
  })

  it('单面：中档起点', () => {
    expect(calcPrintCostForFace(3000, setup, mid, high)).toBe(450)
  })

  it('单面：中档', () => {
    expect(calcPrintCostForFace(5000, setup, mid, high)).toBe(610)
  })

  it('单面：大档起点', () => {
    expect(calcPrintCostForFace(10000, setup, mid, high)).toBe(900)
  })

  it('单面：大档', () => {
    expect(calcPrintCostForFace(15000, setup, mid, high)).toBe(1350)
  })

  it('按面求和：小批量 A/B 口径', () => {
    const facesA = [
      { label: '版1正面', impressions: 1100 },
      { label: '版1背面', impressions: 1100 },
    ]
    expect(calcPrintCostTotal(facesA, setup, mid, high)).toBe(900)

    const facesB = [
      { label: '版1正面', impressions: 1100 },
      { label: '版2正面', impressions: 1100 },
      { label: '背面', impressions: 2200 },
    ]
    expect(calcPrintCostTotal(facesB, setup, mid, high)).toBe(1350)
  })

  it('通用牌背中档：正面2版+背面 (orderSets+余放)×版数', () => {
    const plan = planImposition({
      cardWidthMm: 63,
      cardHeightMm: 88,
      cardsPerSet: 155,
      bleedPerSideMm: 1.5,
      orderSets: 5000,
      commonBack: true,
    })
    const faces = buildPrintFaces(plan, 5000, plan.wasteSheets, true)
    expect(faces).toHaveLength(3)
    expect(faces[2].label).toBe('背面')
    expect(faces[2].impressions).toBe((5000 + plan.wasteSheets) * plan.numPlates)
    const cost = calcPrintCostTotal(faces, setup, mid, high)
    // 版1+版2 各 618 + 背面 918
    expect(cost).toBeCloseTo(2154, 0)
  })
})
