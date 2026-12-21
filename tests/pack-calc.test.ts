import { describe, expect, it } from 'vitest'

import { extractOrderBoxes, parseSizeMm, planPallet, suggestCartons } from '@/lib/pack-calc'

describe('parseSizeMm', () => {
  it('parses x, × and * separators', () => {
    expect(parseSizeMm('300x300x80')).toEqual({ l: 300, w: 300, h: 80 })
    expect(parseSizeMm('300 × 220 × 80')).toEqual({ l: 300, w: 220, h: 80 })
    expect(parseSizeMm('300*220*80')).toEqual({ l: 300, w: 220, h: 80 })
  })

  it('rejects a 2D size', () => {
    expect(parseSizeMm('63 x 88')).toBeNull()
  })
})

describe('extractOrderBoxes', () => {
  it('uses box outer size and multiplies sets', () => {
    const boxes = extractOrderBoxes([
      { id: 'c1', type: 'card', values: { sizeMm: '63x88', quantity: 100 } },
      {
        id: 'b1',
        type: 'box',
        alias: '外彩盒',
        productName: '限定版',
        productSets: 50,
        values: { outerSizeMm: '320x320x60', quantity: 1, alias: '外彩盒' },
      },
    ])
    expect(boxes).toHaveLength(1)
    expect(boxes[0]).toMatchObject({
      componentId: 'b1',
      label: '限定版 · 外彩盒',
      productName: '限定版',
      lengthMm: 320,
      widthMm: 320,
      heightMm: 60,
      quantity: 50,
    })
    expect(boxes[0].weightEstimate.totalG).toBeGreaterThan(0)
  })
})

describe('suggestCartons', () => {
  it('finds an exact 2×2×2 carton', () => {
    const options = suggestCartons({
      lengthMm: 100,
      widthMm: 100,
      heightMm: 100,
      quantity: 8,
      wallMm: 0,
    })
    const hit = options.find((option) => option.perCarton === 8 && option.outerL === 200)
    expect(hit).toBeTruthy()
    expect(hit?.cartonCount).toBe(1)
    expect(hit?.exact).toBe(true)
  })

  it('respects the kind limit and returns more when the limit is empty', () => {
    const query = { lengthMm: 300, widthMm: 220, heightMm: 80, quantity: 500, wallMm: 5 }
    const all = suggestCartons(query)
    const limited = suggestCartons({ ...query, maxKinds: 2 })
    expect(all.length).toBeGreaterThan(2)
    expect(limited).toHaveLength(2)
    expect(all[0]?.exact).toBe(true)
    const keys = all.map(
      (option) => `${[option.outerL, option.outerW, option.outerH].sort((a, b) => b - a).join('x')}|${option.perCarton}`,
    )
    expect(new Set(keys).size).toBe(all.length)
    expect(all.every((option) => option.outerL <= 1200 && option.outerW <= 1200 && option.outerH <= 1200)).toBe(true)
  })

  it('drops cartons outside size, count, and weight limits', () => {
    const base = { lengthMm: 100, widthMm: 100, heightMm: 100, quantity: 8, wallMm: 0 }
    const byHeight = suggestCartons({ ...base, maxHeightMm: 150 })
    expect(byHeight.length).toBeGreaterThan(0)
    expect(byHeight.every((option) => option.outerH <= 150)).toBe(true)
    expect(byHeight.some((option) => option.perCarton === 8 && option.outerH === 200)).toBe(false)

    const byCount = suggestCartons({ ...base, maxPerCarton: 4, minPerCarton: 2 })
    expect(byCount.every((option) => option.perCarton <= 4 && option.perCarton >= 2)).toBe(true)

    const byWeight = suggestCartons({ ...base, unitWeightG: 100, maxCartonWeightG: 500 })
    expect(byWeight.every((option) => option.perCarton <= 5 && option.weightG === option.perCarton * 100)).toBe(true)

    const byMinLength = suggestCartons({ ...base, minLengthMm: 300 })
    expect(byMinLength.length).toBeGreaterThan(0)
    expect(byMinLength.every((option) => option.outerL >= 300)).toBe(true)
  })
})

describe('planPallet', () => {
  it('fills a layer and stacks within the cargo height', () => {
    const plan = planPallet({
      palletL: 1100,
      palletW: 800,
      palletThickness: 150,
      maxCargoHeight: 600,
      cartonL: 400,
      cartonW: 300,
      cartonH: 200,
      cartonCount: 20,
    })
    expect(plan?.perPallet).toBe(20)
    expect(plan?.layers).toBe(2)
    expect(plan?.palletCount).toBe(1)
    expect(plan?.totalHeight).toBe((plan?.cargoHeight ?? 0) + 150)
  })

  it('caps cartons per pallet and rejects a stack that is too short or too small', () => {
    const base = {
      palletL: 1100,
      palletW: 800,
      palletThickness: 150,
      maxCargoHeight: 600,
      cartonL: 400,
      cartonW: 300,
      cartonH: 200,
      cartonCount: 20,
    }
    const capped = planPallet({ ...base, maxCartonsPerPallet: 12 })
    expect(capped?.perPallet).toBe(12)
    expect(capped?.layers).toBe(2)
    expect(capped?.topCount).toBe(2)

    expect(planPallet({ ...base, minCartonsPerPallet: 30 })).toBeNull()
    expect(planPallet({ ...base, minCargoHeight: 700 })).toBeNull()
    expect(planPallet({ ...base, minCargoHeight: 500 })?.cargoHeight).toBeGreaterThanOrEqual(500)
  })

  it('returns null when the carton cannot sit on the pallet', () => {
    expect(
      planPallet({
        palletL: 1200,
        palletW: 1000,
        palletThickness: 150,
        maxCargoHeight: 2100,
        cartonL: 2000,
        cartonW: 2000,
        cartonH: 2000,
        cartonCount: 1,
      }),
    ).toBeNull()
  })
})
