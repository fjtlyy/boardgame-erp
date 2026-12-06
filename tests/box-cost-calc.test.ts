import { describe, expect, it } from 'vitest'

import { calcBoxCost } from '@/lib/box-cost-calc'

const size = { lengthCm: 20, widthCm: 15, heightCm: 8, quantity: 1000 }

describe('box cost', () => {
  it('厘米展开为平方米', () => {
    const r = calcBoxCost({ ...size, kind: 'white-card', foil: false, uv: false })
    expect(r.unfoldLengthCm).toBe(36)
    expect(r.unfoldWidthCm).toBe(31)
    expect(r.areaSqm).toBeCloseTo(0.1116, 6)
  })

  it('天地盒：材料 ×1.1×1.25×2，每只 +0.6，小批量上机费 300', () => {
    const r = calcBoxCost({ ...size, kind: 'lid-base', foil: false, uv: false })
    expect(r.unitPrice).toBe(13)
    expect(r.setupFee).toBe(300)
    expect(r.materialPerBox).toBeCloseTo(4.5897, 4)
    expect(r.materialCost).toBe(4589.7)
    expect(r.totalCost).toBe(4889.7)
  })

  it('天地盒：烫金与 UV 按两片展开面积计', () => {
    const r = calcBoxCost({ ...size, kind: 'lid-base', foil: true, uv: true })
    expect(r.foilCost).toBe(334.8)
    expect(r.uvCost).toBe(290.16)
    expect(r.totalCost).toBe(5514.66)
    expect(r.costPerBox).toBeCloseTo(5.51, 2)
  })

  it('天地盒数量分档', () => {
    expect(() =>
      calcBoxCost({ ...size, quantity: 499, kind: 'lid-base', foil: false, uv: false }),
    ).toThrow('天地盒起订 500 只')

    const at500 = calcBoxCost({
      ...size,
      quantity: 500,
      kind: 'lid-base',
      foil: false,
      uv: false,
    })
    expect(at500.unitPrice).toBe(13)
    expect(at500.setupFee).toBe(300)

    const at2999 = calcBoxCost({
      ...size,
      quantity: 2999,
      kind: 'lid-base',
      foil: false,
      uv: false,
    })
    expect(at2999.unitPrice).toBe(13)
    expect(at2999.setupFee).toBe(300)

    const at3000 = calcBoxCost({
      ...size,
      quantity: 3000,
      kind: 'lid-base',
      foil: false,
      uv: false,
    })
    expect(at3000.unitPrice).toBe(11)
    expect(at3000.setupFee).toBe(0)

    const at4999 = calcBoxCost({
      ...size,
      quantity: 4999,
      kind: 'lid-base',
      foil: false,
      uv: false,
    })
    expect(at4999.unitPrice).toBe(11)

    const at5000 = calcBoxCost({
      ...size,
      quantity: 5000,
      kind: 'lid-base',
      foil: false,
      uv: false,
    })
    expect(at5000.unitPrice).toBe(9)
    expect(at5000.setupFee).toBe(0)
  })

  it('白卡盒：展开面积 × 阶梯单价，工艺按单片', () => {
    const plain = calcBoxCost({ ...size, kind: 'white-card', foil: false, uv: false })
    expect(plain.unitPrice).toBe(6.5)
    expect(plain.materialCost).toBe(725.4)
    expect(plain.foilCost).toBe(0)
    expect(plain.uvCost).toBe(0)
    expect(plain.totalCost).toBe(725.4)

    const finished = calcBoxCost({ ...size, kind: 'white-card', foil: true, uv: true })
    expect(finished.foilCost).toBe(167.4)
    expect(finished.uvCost).toBe(145.08)
    expect(finished.totalCost).toBe(1037.88)
  })

  it('白卡盒数量分档', () => {
    expect(
      calcBoxCost({ ...size, quantity: 2999, kind: 'white-card', foil: false, uv: false })
        .unitPrice,
    ).toBe(6.5)
    expect(
      calcBoxCost({ ...size, quantity: 3000, kind: 'white-card', foil: false, uv: false })
        .unitPrice,
    ).toBe(5.5)
    expect(
      calcBoxCost({ ...size, quantity: 4999, kind: 'white-card', foil: false, uv: false })
        .unitPrice,
    ).toBe(5.5)
    expect(
      calcBoxCost({ ...size, quantity: 5000, kind: 'white-card', foil: false, uv: false })
        .unitPrice,
    ).toBe(5)
  })
})
