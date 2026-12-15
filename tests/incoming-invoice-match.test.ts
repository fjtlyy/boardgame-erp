import { describe, expect, it } from 'vitest'

import {
  defaultClassification,
  isAmountClose,
  rankOrderCandidates,
  statusOnSave,
  type OrderCandidateInput,
} from '@/lib/incoming-invoice-match'

// 合成候选订单（数据均为虚构）
function candidate(patch: Partial<OrderCandidateInput>): OrderCandidateInput {
  return {
    orderId: 'order-1',
    orderCode: 'ORD-2026-0001',
    orderTitle: '示例订单',
    orderStatus: 'in_production',
    orderCreatedAt: '2026-01-01T00:00:00Z',
    expectedShipDate: null,
    subcontractId: 'sub-1',
    subcontractCode: 'SUB-ORD-2026-0001-01',
    subcontractStatus: 'in_production',
    subcontractAmountCents: 100000, // ¥1000.00
    subcontractCurrency: 'CNY',
    expectedDelivery: '2026-01-10',
    deliveredAt: null,
    ...patch,
  }
}

const INVOICE = { totalCents: 100000, invoiceDate: '2026-01-15' }

describe('defaultClassification / statusOnSave（默认分类规则）', () => {
  it('匹配到供应商 → 供应商发票，核对保存即确认', () => {
    expect(defaultClassification(true)).toEqual({ type: 'supplier', status: 'confirmed' })
    expect(statusOnSave('supplier')).toBe('confirmed')
  })

  it('未匹配供应商 → 默认费用发票，待确认', () => {
    expect(defaultClassification(false)).toEqual({ type: 'expense', status: 'pending' })
    expect(statusOnSave('expense')).toBe('pending')
  })
})

describe('isAmountClose（金额接近判定）', () => {
  it('差额 1 元内算接近', () => {
    expect(isAmountClose(9500, 9599)).toBe(true)
    expect(isAmountClose(9500, 9601)).toBe(false)
  })

  it('大额发票按 1% 判定', () => {
    expect(isAmountClose(1000000, 1009000)).toBe(true) // 差 90 元 < 1%
    expect(isAmountClose(1000000, 1020000)).toBe(false) // 差 200 元 > 1%
  })
})

describe('rankOrderCandidates（自动匹配订单）', () => {
  it('恰好一个强候选（金额一致+未完结）→ 自动选中，依据含供应商+金额', () => {
    const r = rankOrderCandidates([candidate({})], INVOICE)
    expect(r.autoMatched?.orderCode).toBe('ORD-2026-0001')
    expect(r.confidence).toBe('strong')
    expect(r.basis).toContain('供应商')
    expect(r.basis).toContain('金额完全一致')
  })

  it('多候选按匹配度排序，预选最强', () => {
    const weak = candidate({
      orderId: 'order-2',
      orderCode: 'ORD-2026-0002',
      subcontractId: 'sub-2',
      subcontractAmountCents: 500000, // 金额差很多
      orderStatus: 'shipped',
      expectedDelivery: '2025-01-01',
      orderCreatedAt: '2025-01-01T00:00:00Z',
    })
    const r = rankOrderCandidates([weak, candidate({})], INVOICE)
    expect(r.candidates.map((c) => c.orderCode)).toEqual([
      'ORD-2026-0001',
      'ORD-2026-0002',
    ])
    expect(r.autoMatched?.orderCode).toBe('ORD-2026-0001')
    expect(r.confidence).toBe('strong') // 领先第二名足够多
  })

  it('两个接近的强候选 → 预选最强但置信度 weak，需人工确认', () => {
    const a = candidate({})
    const b = candidate({
      orderId: 'order-2',
      orderCode: 'ORD-2026-0002',
      subcontractId: 'sub-2',
      subcontractAmountCents: 100050, // 金额接近
    })
    const r = rankOrderCandidates([a, b], INVOICE)
    expect(r.candidates).toHaveLength(2)
    expect(r.autoMatched?.orderCode).toBe('ORD-2026-0001')
    expect(r.confidence).toBe('weak')
  })

  it('无候选 → 不强行关联', () => {
    const r = rankOrderCandidates([], INVOICE)
    expect(r.autoMatched).toBeNull()
    expect(r.confidence).toBeNull()
    expect(r.candidates).toEqual([])
  })

  it('金额不接近的单候选 → 预选但 weak', () => {
    const r = rankOrderCandidates(
      [candidate({ subcontractAmountCents: 999999 })],
      INVOICE,
    )
    expect(r.autoMatched?.orderCode).toBe('ORD-2026-0001')
    expect(r.confidence).toBe('weak')
    expect(r.autoMatched?.amountClose).toBe(false)
  })

  it('同一订单多个子合同只保留得分最高一条', () => {
    const low = candidate({ subcontractId: 'sub-low', subcontractAmountCents: 500000 })
    const high = candidate({ subcontractId: 'sub-high' })
    const r = rankOrderCandidates([low, high], INVOICE)
    expect(r.candidates).toHaveLength(1)
    expect(r.candidates[0].subcontractId).toBe('sub-high')
  })

  it('外币子合同金额不参与金额比较', () => {
    const r = rankOrderCandidates(
      [candidate({ subcontractCurrency: 'USD', subcontractAmountCents: 100000 })],
      INVOICE,
    )
    expect(r.autoMatched?.amountClose).toBe(false)
    expect(r.autoMatched?.amountDiffCents).toBeNull()
    expect(r.confidence).toBe('weak')
  })

  it('已关闭订单不算强候选', () => {
    const r = rankOrderCandidates([candidate({ orderStatus: 'closed' })], INVOICE)
    expect(r.confidence).toBe('weak')
  })
})
