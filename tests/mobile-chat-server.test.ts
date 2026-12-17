import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  createOrder: vi.fn(),
  requireUser: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/db', () => ({
  query: mocks.query,
}))
vi.mock('@/server/auth', () => ({
  requireUser: mocks.requireUser,
}))
vi.mock('@/server/orders', () => ({
  createOrder: mocks.createOrder,
}))

import type { SmartParseResult } from '@/lib/smart-order-entry'
import { confirmMobileOrderDraft } from '@/server/mobile-chat'

const KEY = '123e4567-e89b-42d3-a456-426614174099'
const CUSTOMER_ID = '123e4567-e89b-42d3-a456-426614174001'

function sampleDraft(): SmartParseResult {
  const product = {
    name: '并发测试卡牌',
    sets: 500,
    components: [{ type: 'card', alias: '卡牌', values: { sizeMm: '63x88', quantity: 54 } }],
  }
  return {
    engine: 'rule',
    fields: {
      customerId: CUSTOMER_ID,
      customerNameHint: '示例客户',
      title: '并发测试卡牌',
      productName: '并发测试卡牌',
      sets: 500,
      poNumber: null,
      currency: 'USD',
      totalAmount: 1000,
      expectedShipDate: null,
      card: {} as never,
      box: {} as never,
      manual: {} as never,
      products: [],
    },
    product,
    products: [product],
    sources: {},
    warnings: [],
    historyOrderCode: null,
  }
}

beforeEach(() => {
  mocks.query.mockReset()
  mocks.createOrder.mockReset()
  mocks.requireUser.mockReset()
  mocks.requireUser.mockResolvedValue({ id: 'user-1', username: 'alice', role: 'staff' })
})

describe('confirmMobileOrderDraft 并发单飞防重', () => {
  it('同一 idempotencyKey 并发双击只调用一次 createOrder 并返回相同回执', async () => {
    mocks.query.mockResolvedValue({ rows: [] })
    mocks.createOrder.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () => resolve({ ok: true, orderId: 'ord-1', orderCode: 'BG-2026-001' }),
            20,
          ),
        ),
    )

    const [r1, r2] = await Promise.all([
      confirmMobileOrderDraft(sampleDraft(), KEY),
      confirmMobileOrderDraft(sampleDraft(), KEY),
    ])

    expect(mocks.createOrder).toHaveBeenCalledTimes(1)
    expect(r1).toEqual({ ok: true, orderId: 'ord-1', orderCode: 'BG-2026-001', alreadyExisted: false })
    expect(r2).toEqual(r1)
  })
})
