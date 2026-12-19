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
  it('测试 A：60×80，100张/套 → 门幅650×裁切长839，10×10，1版（调优纸规保留为候选）', () => {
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
    expect(plan.reelWidthMm).toBe(650)
    expect(plan.cutLengthMm).toBe(839)
    expect(plan.schemes.some((s) => s.tunedPreferred && s.reelWidthMm === 680)).toBe(true)
    expect(plan.wasteSheets).toBe(60)
    expect(plan.goodSheets).toBe(1000)
    expect(plan.orderSheets).toBe(1030)
    expect(plan.debugSheets).toBe(300)
    expect(plan.totalSheets).toBe(1360)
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
    expect(plan.goodSheets).toBe(2000)
    expect(plan.productionWasteSheets).toBe(74)
    expect(plan.orderSheets).toBe(2044)
    expect(plan.debugSheets).toBe(450)
    expect(plan.totalSheets).toBe(2524)
  })

  it('57×88，250张/套 → 门幅550×裁切长919，10×9，3版（不再硬选调优纸规）', () => {
    const plan = planImposition({
      cardWidthMm: 57,
      cardHeightMm: 88,
      cardsPerSet: 250,
      bleedPerSideMm: 1.5,
      orderSets: 1000,
      commonBack: false,
    })
    expect(plan.cols).toBe(10)
    expect(plan.rows).toBe(9)
    expect(plan.reelWidthMm).toBe(550)
    expect(plan.cutLengthMm).toBe(919)
    expect(plan.schemes.some((s) => s.tunedPreferred && s.reelWidthMm === 630)).toBe(true)
    expect(plan.numPlates).toBe(3)
    expect(plan.orderSheets).toBe(3066)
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
    expect(r.orderSheets).toBe(1030)
    expect(r.debugSheets).toBe(300)
    expect(r.totalSheets).toBe(1360)
    expect(r.printCost).toBeCloseTo(900, 1)
    expect(r.slitCost).toBeCloseTo(257.5, 1)
    expect(r.finishCost).toBeCloseTo(247.15, 1)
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
    expect(r.orderSheets).toBe(2044)
    expect(r.printCost).toBeCloseTo(1350, 1)
    expect(r.slitCost).toBeCloseTo(511, 1)
    expect(r.finishCost).toBeCloseTo(450.72, 1)
    expect(r.paperCost).toBeCloseTo(2314.82, 1)
    expect(r.totalCost).toBeCloseTo(4626.54, 1)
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
    expect(r22!.steps[0].impressions).toBe(5000)
    expect(r22!.steps[1].impressions).toBe(2500)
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
    expect(r22!.steps[1].impressions).toBe(1667)
    const oldUtil =
      (120 * 63 * 88) / (r22!.paperWidthMm * r22!.paperLengthMm * 2)
    expect(r22!.paperUtilization).toBeGreaterThan(oldUtil)
    expect(r22!.paperUtilization).toBeGreaterThan(0.85)
  })

  it('手动拼版：仅返回指定行列方案（纸规可多条比价）', () => {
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
    expect(schemes.length).toBeGreaterThan(0)
    expect(schemes.every((s) => s.cols === 8 && s.rows === 10)).toBe(true)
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

  it('通用牌背中档：正面2版+背面按各版正面印数之和', () => {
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
    expect(faces[2].impressions).toBe(plan.orderSheets)
    const cost = calcPrintCostTotal(faces, setup, mid, high)
    // 版1+版2 各 618 + 背面 10200*0.09=918
    expect(cost).toBeCloseTo(2154, 0)
  })
})


describe('成本确定性修复回归', () => {
  it('印刷费大档按原分段公式：10000印为900元，15000印为1350元', () => {
    expect(calcPrintCostForFace(9999, 450, 0.08, 0.09)).toBe(1009.92)
    expect(calcPrintCostForFace(10000, 450, 0.08, 0.09)).toBe(900)
    expect(calcPrintCostForFace(15000, 450, 0.08, 0.09)).toBe(1350)
  })

  it('54张/套候选池不截断，默认最低总成本且低于旧调优方案', () => {
    const r = calcCardCost({
      ...baseRates, cardWidthMm: 63, cardHeightMm: 88,
      cardsPerSet: 54, orderSets: 1000, commonBack: true, finish: '哑膜',
    })
    expect(r.totalCost).toBeLessThan(2325)
    expect(r.schemes[0].id).toBe(r.scheme.id)
    expect(r.schemes.some((s) => s.tunedPreferred)).toBe(true)
    expect(r.goodSheets).toBe(1000)
    expect(r.productionWasteSheets).toBe(110)
    expect(r.debugSheets).toBe(300)
    expect(r.totalSheets).toBe(1410)
  })

  it('20张/套默认 1出3 最低成本，利用率按实际成品面积', () => {
    const r = calcCardCost({
      ...baseRates, cardWidthMm: 63, cardHeightMm: 88,
      cardsPerSet: 20, orderSets: 1000, finish: '哑膜',
    })
    expect(r.scheme.steps[0].setsPerImpression).toBe(3)
    expect(r.totalCost).toBeCloseTo(1540.67, 1)
    expect(r.scheme.paperUtilization).toBeGreaterThan(0.79)
  })

  it('150张/套5000套默认大货拆版最低成本', () => {
    const r = calcCardCost({
      ...baseRates, cardWidthMm: 63, cardHeightMm: 88,
      cardsPerSet: 150, orderSets: 5000, commonBack: true, finish: '哑膜',
    })
    expect(r.scheme.ruleTag).toBe('multi_rule22')
    expect(r.totalCost).toBeLessThan(16000)
  })

  it('自动比较旋转方向，强制方向只出该方向', () => {
    const auto = enumerateImpositionSchemes({
      cardWidthMm: 63, cardHeightMm: 88, cardsPerSet: 54,
      bleedPerSideMm: 1.5, orderSets: 1000, commonBack: true,
    })
    expect(auto.some((s) => s.rotate90)).toBe(true)
    expect(auto.some((s) => !s.rotate90)).toBe(true)
    const normal = enumerateImpositionSchemes({
      cardWidthMm: 63, cardHeightMm: 88, cardsPerSet: 54,
      bleedPerSideMm: 1.5, orderSets: 1000, commonBack: true,
      rotationMode: 'normal',
    })
    expect(normal.every((s) => !s.rotate90)).toBe(true)
  })

  it('输入校验与不支持口径警告', () => {
    expect(() => calcCardCost({
      ...baseRates, cardWidthMm: 63, cardHeightMm: 88,
      cardsPerSet: 54.5, orderSets: 1000,
    })).toThrow('正整数')
    expect(() => calcCardCost({
      ...baseRates, paperTonPrice: -1, cardWidthMm: 63, cardHeightMm: 88,
      cardsPerSet: 54, orderSets: 1000,
    })).toThrow('不能为负数')
    const r = calcCardCost({
      ...baseRates, cardWidthMm: 63, cardHeightMm: 88,
      cardsPerSet: 54, orderSets: 1000,
      finish: '镭射膜', colorMode: '5c-5c', shape: 'hexagon',
    })
    expect(r.warnings.join('')).toContain('镭射膜')
    expect(r.warnings.join('')).toContain('5c-5c')
    expect(r.warnings.join('')).toContain('矩形占位')
  })

  it('通用牌背 1出N 与大货拆版 150张：背面印数等于 orderSheets', () => {
    const small = calcCardCost({
      ...baseRates,
      cardWidthMm: 63,
      cardHeightMm: 88,
      cardsPerSet: 20,
      orderSets: 10000,
      commonBack: true,
    })
    const smallBack = small.printFaces.find((f) => f.label === '背面')
    expect(smallBack?.impressions).toBe(small.orderSheets)
    expect(smallBack?.impressions).toBeLessThan(10000)

    const r22 = calcCardCost({
      ...baseRates,
      cardWidthMm: 63,
      cardHeightMm: 88,
      cardsPerSet: 150,
      orderSets: 5000,
      commonBack: true,
    })
    const r22Back = r22.printFaces.find((f) => f.label === '背面')
    expect(r22Back?.impressions).toBe(7650)
    expect(r22.scheme.sheetsPerSet).toBe(1.5)
  })

  it('未勾选通用牌背时，大货拆版 150张上机次数为 4（600张调机纸）', () => {
    const schemes = enumerateImpositionSchemes({
      cardWidthMm: 63,
      cardHeightMm: 88,
      cardsPerSet: 150,
      bleedPerSideMm: 1.5,
      orderSets: 5000,
      commonBack: false,
    })
    const r22 = schemes.find((s) => s.ruleTag === 'multi_rule22' && s.id.includes('150'))!
    expect(r22.commonBackMode).toBe('none')
    expect(r22.printRuns).toBe(4)
    expect(r22.debugSheets).toBe(600)
  })

  it('surfaceBothSides 双面自动×2 且 printFaces 分面费用之和等于 printCost', () => {
    const single = calcCardCost({
      ...baseRates,
      cardWidthMm: 60,
      cardHeightMm: 80,
      cardsPerSet: 100,
      orderSets: 1000,
      surfaceBothSides: false,
    })
    const dbl = calcCardCost({
      ...baseRates,
      cardWidthMm: 60,
      cardHeightMm: 80,
      cardsPerSet: 100,
      orderSets: 1000,
      surfaceBothSides: true,
    })
    expect(dbl.finishCost).toBeCloseTo(single.finishCost * 2, 1)
    const sumFaces = dbl.printFaces.reduce((s, f) => s + (f.cost ?? 0), 0)
    expect(dbl.printCost).toBeCloseTo(sumFaces, 2)
  })
})
