import { describe, expect, it } from 'vitest'

import {
  invoiceLineCents,
  invoiceTotalAmount,
  normalizeContractJson,
  round2,
} from '@/lib/invoice-contract'

/**
 * 发票金额整数分精确运算：行小计先四舍五入到分，总计 = 行小计之和，
 * 不再出现浮点误差或行合计与总计差几分。
 */
describe('round2（十进制精确四舍五入）', () => {
  it('2.675 → 2.68（浮点 Math.round(2.675*100)/100 会得到 2.67）', () => {
    expect(round2(2.675)).toBe(2.68)
  })

  it('1.005 → 1.01，0.125 → 0.13', () => {
    expect(round2(1.005)).toBe(1.01)
    expect(round2(0.125)).toBe(0.13)
  })

  it('普通值不受影响', () => {
    expect(round2(250)).toBe(250)
    expect(round2(10.1)).toBe(10.1)
    expect(round2(0)).toBe(0)
  })
})

describe('invoiceLineCents（行金额精确到分）', () => {
  it('3 × 10.005 = 3002 分（30.02 元）', () => {
    expect(invoiceLineCents(3, 10.005)).toBe(3002)
  })

  it('1 × 0.125 = 13 分（半分进位）', () => {
    expect(invoiceLineCents(1, 0.125)).toBe(13)
  })

  it('2.5 × 33.333 = 8333 分', () => {
    expect(invoiceLineCents(2.5, 33.333)).toBe(8333)
  })

  it('数量/单价先精确到 4 位小数（与 numeric(14,4) 落库舍入一致）', () => {
    // 数量 1.00005 落库为 1.0001，金额应按 1.0001 × 100 = 100.01
    expect(invoiceLineCents(1.00005, 100)).toBe(10001)
  })
})

describe('invoiceTotalAmount（总计 = 行小计之和）', () => {
  it('三行各 0.125：每行 0.13，总计 0.39（不是浮点总和的 0.38）', () => {
    const lines = [
      { quantity: 1, unitPrice: 0.125 },
      { quantity: 1, unitPrice: 0.125 },
      { quantity: 1, unitPrice: 0.125 },
    ]
    expect(invoiceTotalAmount(lines)).toBe(0.39)
    const lineSum = lines.reduce((s, ln) => s + invoiceLineCents(ln.quantity, ln.unitPrice), 0)
    expect(invoiceTotalAmount(lines)).toBe(lineSum / 100)
  })

  it('合同总金额由各行小计求和，不采用调用方传入的 total', () => {
    const out = normalizeContractJson({
      client: null,
      buyerName: '需方',
      supplierName: '供方',
      supplierCode: 'SUP001',
      signedAtFallback: '2026-12-15',
      lines: [
        { itemName: 'A', unit: '盒', quantity: 1, unitPrice: 0.125 },
        { itemName: 'B', unit: '盒', quantity: 1, unitPrice: 0.125 },
      ],
      total: 999,
      confirmedAt: null,
      confirmedBy: null,
      defaultClauses: false,
    })
    expect(out.totalAmount).toBe(0.26)
  })
})
