import { describe, expect, it } from 'vitest'

import { validateOrderDraft } from '@/lib/order-validation'

const card = (over: Record<string, unknown> = {}, comp: Record<string, unknown> = {}) => ({
  id: 'c1', type: 'card', alias: '主牌组', productName: 'OG', productSets: 5000,
  values: { sizeMm: '63x88', quantity: 54, paperType: '300g铜版纸', colorMode: '4c-4c', cardBackMode: 'same', ...over },
  ...comp,
})
const dies = [{ model: '63X88R3', widthMm: 63, heightMm: 88, cornerRadiusMm: 3, note: '', active: true }]

describe('订单 AI 校验', () => {
  it('正常订单绿通过', () => {
    const r = validateOrderDraft({ currency: 'USD', totalAmount: 10000, expectedShipDate: '2027-03-01', today: '2026-12-20', components: [card()], dies })
    expect(r.level).toBe('green')
  })
  it('卡尺寸按厘米填红阻断并建议 mm', () => {
    const r = validateOrderDraft({ components: [card({ sizeMm: '6.3x8.8' })], dies })
    expect(r.level).toBe('red')
    expect(r.issues[0].suggestion).toContain('63x88')
  })
  it('无刀模黄提醒给最接近', () => {
    const r = validateOrderDraft({ components: [card({ sizeMm: '64x90' })], dies })
    expect(r.level).toBe('yellow')
    expect(r.issues.some((i) => i.code === 'die-no-exact' && i.suggestion?.includes('63x88'))).toBe(true)
  })
  it('与历史同游戏尺寸张数差异黄提醒', () => {
    const r = validateOrderDraft({
      components: [card({ sizeMm: '88x63', quantity: 80 })], dies,
      historyProducts: [{ name: 'OG', sourceLabel: '历史订单 ORD-1', components: [{ type: 'card', alias: '主牌组', values: { sizeMm: '63x88', quantity: 54, paperType: '300g铜版纸', cardBackMode: 'same' } }] }],
    })
    expect(r.issues.some((i) => i.code === 'history-size-diff' && i.message.includes('横竖互换'))).toBe(true)
    expect(r.issues.some((i) => i.code === 'history-qty-diff')).toBe(true)
  })
  it('金额十倍异常黄提醒建议值', () => {
    const r = validateOrderDraft({ currency: 'USD', totalAmount: 100000, components: [card()], dies, historyUnitPrices: [2, 2.1, 1.9] })
    const i = r.issues.find((x) => x.code === 'amount-outlier')
    expect(i?.suggestion).toContain('10000')
  })
  it('交期过去与规格缺失黄提醒', () => {
    const r = validateOrderDraft({ expectedShipDate: '2025-01-15', today: '2026-12-20', components: [card({ paperType: '', cardBackMode: '' })], dies })
    expect(r.issues.some((i) => i.code === 'date-past')).toBe(true)
    expect(r.issues.some((i) => i.code === 'missing-cardBackMode')).toBe(true)
  })
  it('选中配件只校验选中', () => {
    const bad = card({ sizeMm: '6x9' }, { id: 'c2', productName: 'BCD' })
    const r = validateOrderDraft({ components: [card(), bad], dies, selectedComponentIds: ['c1'] })
    expect(r.level).toBe('green')
    expect(r.checkedComponents).toBe(1)
  })
})
