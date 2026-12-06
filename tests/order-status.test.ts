import { describe, expect, it } from 'vitest'

import { canTransitionOrderStatus, orderStatusIsEditable } from '@/lib/order-status-workflow'

describe('order-status-workflow', () => {
  it('draft can transition to confirmed or cancelled', () => {
    expect(canTransitionOrderStatus('draft', 'confirmed')).toBe(true)
    expect(canTransitionOrderStatus('draft', 'cancelled')).toBe(true)
    expect(canTransitionOrderStatus('draft', 'closed')).toBe(false)
  })

  it('only draft is editable by BOM rules', () => {
    expect(orderStatusIsEditable('draft')).toBe(true)
    expect(orderStatusIsEditable('confirmed')).toBe(false)
  })
})
