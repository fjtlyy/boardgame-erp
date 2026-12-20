import { describe, expect, it } from 'vitest'
import { componentKey, orderKey, selectionScopeLabel, toggleByKey } from '../src/lib/ai-selection'

const a = { id: 'a', code: 'ORD-A', title: 'A', customerName: '甲' }
const b = { id: 'b', code: 'ORD-B', title: 'B', customerName: '乙' }

describe('对话选中集', () => {
  it('单选点新切换、再点取消；多选勾选多个', () => {
    expect(toggleByKey([a], b, orderKey, 'single')).toEqual([b])
    expect(toggleByKey([a], a, orderKey, 'single')).toEqual([])
    expect(toggleByKey([a], b, orderKey, 'multi')).toEqual([a, b])
    expect(toggleByKey([a, b], a, orderKey, 'multi')).toEqual([b])
  })
  it('配件同理且范围文案列明订单配件', () => {
    const c1 = { orderId: 'a', orderCode: 'ORD-A', componentId: 'c1', productName: 'OG', label: '卡牌' }
    const c2 = { orderId: 'a', orderCode: 'ORD-A', componentId: 'c2', productName: 'OG', label: '盒子' }
    expect(toggleByKey([c1], c2, componentKey, 'single')).toEqual([c2])
    expect(selectionScopeLabel([a, b], [c1])).toMatch(/已选 2 单.*ORD-A.*已选 1 个配件/)
  })
})
