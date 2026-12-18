import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  requireUser: vi.fn(),
  requireAdmin: vi.fn(),
  advanceOrderStatus: vi.fn(),
  createShipment: vi.fn(),
  savePayment: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/db', () => ({
  query: mocks.query,
}))
vi.mock('@/server/auth', () => ({
  requireUser: mocks.requireUser,
  requireAdmin: mocks.requireAdmin,
}))
vi.mock('@/server/orders', () => ({
  advanceOrderStatus: mocks.advanceOrderStatus,
}))
vi.mock('@/server/shipments', () => ({
  createShipment: mocks.createShipment,
}))
vi.mock('@/server/ar-ap', () => ({
  ArApValidationError: class ArApValidationError extends Error {
    errors: string[]
    constructor(errors: string[]) {
      super(errors.join('；'))
      this.errors = errors
    }
  },
  savePayment: mocks.savePayment,
}))

import type { AiActionProposal } from '@/lib/ai-actions'
import { executeMobileAction, listMyAiActionLogs } from '@/server/mobile-actions'

const KEY = '123e4567-e89b-42d3-a456-426614174111'
const ORDER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const CUSTOMER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

const advanceProposal: AiActionProposal = {
  type: 'advance_order_status',
  title: '推进订单状态 · BG-2026-001',
  summary: '推进至生产中',
  diff: [{ label: '订单状态', before: '已确认', after: '生产中' }],
  adminOnly: false,
  missing: [],
  payload: {
    orderId: ORDER_ID,
    orderCode: 'BG-2026-001',
    orderTitle: '星际卡牌',
    fromStatus: 'confirmed',
    nextStatus: 'in_production',
  },
}

const shipmentProposal: AiActionProposal = {
  type: 'create_shipment',
  title: '登记分批发货 · BG-2026-001',
  summary: '发货 500 套',
  diff: [{ label: '已发套数', before: '0 / 1000', after: '500 / 1000' }],
  adminOnly: false,
  missing: [],
  payload: {
    orderId: ORDER_ID,
    orderCode: 'BG-2026-001',
    orderTitle: '星际卡牌',
    sets: 500,
    carrier: '海运',
    trackingNo: null,
    shipDate: '2026-12-17',
    notes: 'test',
    items: [{ componentId: 'c1', alias: '卡牌', quantity: 500 }],
  },
}

const paymentProposal: AiActionProposal = {
  type: 'record_payment',
  title: '登记收款（入账）',
  summary: '收款 ABC USD 5000.00',
  diff: [{ label: '金额', before: null, after: 'USD 5,000.00' }],
  adminOnly: true,
  missing: [],
  payload: {
    direction: 'in',
    customerId: CUSTOMER_ID,
    supplierId: null,
    partyName: 'ABC Games',
    amountCents: 500_000,
    currency: 'USD',
    paidOn: '2026-12-17',
    method: '电汇(T/T)',
    note: 'test',
    allocateOrderId: null,
    allocateOrderCode: null,
  },
}

beforeEach(() => {
  mocks.query.mockReset()
  mocks.requireUser.mockReset()
  mocks.requireAdmin.mockReset()
  mocks.advanceOrderStatus.mockReset()
  mocks.createShipment.mockReset()
  mocks.savePayment.mockReset()

  mocks.requireUser.mockResolvedValue({ id: 'u-staff', username: 'alice', role: 'staff' })
  mocks.requireAdmin.mockResolvedValue({ id: 'u-admin', username: 'fjt', role: 'admin' })
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.includes('INSERT INTO erp.ai_action_logs')) return { rows: [{ id: 'log-1' }] }
    return { rows: [] }
  })
})

describe('executeMobileAction 统一行动执行器', () => {
  it('推进订单状态成功并回写 ai_action_logs', async () => {
    mocks.advanceOrderStatus.mockResolvedValue({ ok: true })
    const res = await executeMobileAction(advanceProposal, KEY)
    expect(res).toEqual({
      ok: true,
      alreadyExisted: false,
      receipt: {
        summary: '订单 BG-2026-001 已推进为「生产中 / 备料中」',
        href: `/orders/${ORDER_ID}`,
        code: 'BG-2026-001',
      },
    })
    expect(mocks.advanceOrderStatus).toHaveBeenCalledWith({
      orderId: ORDER_ID,
      nextStatus: 'in_production',
    })
  })

  it('登记分批发货成功', async () => {
    mocks.createShipment.mockResolvedValue({
      ok: true,
      shipmentId: 'ship-1',
      shipmentCode: 'SHP-001',
      batchNo: 1,
    })
    const res = await executeMobileAction(shipmentProposal, KEY)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.receipt.code).toBe('SHP-001')
      expect(res.receipt.summary).toContain('第 1 批发货')
    }
  })

  it('收付款强制要求管理员，非管理员被拒且不写库', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('FORBIDDEN'))
    await expect(executeMobileAction(paymentProposal, KEY)).rejects.toThrow('FORBIDDEN')
    expect(mocks.savePayment).not.toHaveBeenCalled()
  })

  it('管理员登记收付款成功', async () => {
    mocks.savePayment.mockResolvedValue({ id: 'pay-1' })
    const res = await executeMobileAction(paymentProposal, KEY)
    expect(res.ok).toBe(true)
    expect(mocks.savePayment).toHaveBeenCalledTimes(1)
  })

  it('ai_action_logs 幂等冲突且已成功时直接返回缓存回执，不重复执行业务', async () => {
    const cached = { summary: '已缓存回执', href: `/orders/${ORDER_ID}`, code: 'BG-2026-001' }
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('INSERT INTO erp.ai_action_logs')) return { rows: [] }
      if (sql.includes('SELECT status, result')) {
        return {
          rows: [{
            status: 'succeeded',
            result: cached,
            action_type: 'advance_order_status',
            executed_by: 'u-staff',
            payload_hash: null,
            lease_expires_at: null,
            created_at: '2026-12-18T00:00:00Z',
          }],
        }
      }
      return { rows: [] }
    })
    const res = await executeMobileAction(advanceProposal, KEY)
    expect(res).toEqual({ ok: true, receipt: cached, alreadyExisted: true })
    expect(mocks.advanceOrderStatus).not.toHaveBeenCalled()
  })

  it('未执行 0038 迁移（PG 42P01）时优雅降级并正常执行', async () => {
    mocks.query.mockRejectedValue({ code: '42P01' })
    mocks.advanceOrderStatus.mockResolvedValue({ ok: true })
    const res = await executeMobileAction(advanceProposal, KEY)
    expect(res.ok).toBe(true)
    expect(mocks.advanceOrderStatus).toHaveBeenCalledTimes(1)
  })
})

describe('listMyAiActionLogs 审计历史查询', () => {
  it('按当前登录用户过滤并返回审计日志', async () => {
    mocks.query.mockResolvedValue({
      rows: [
        {
          id: 'log-1',
          action_type: 'create_order',
          target_type: 'order',
          target_id: ORDER_ID,
          target_label: '星际卡牌',
          status: 'succeeded',
          result: { summary: '已保存订单 BG-2026-001', href: `/orders/${ORDER_ID}`, code: 'BG-2026-001' },
          error_message: null,
          created_at: '2026-12-17T10:00:00Z',
          completed_at: '2026-12-17T10:00:01Z',
        },
      ],
    })
    const res = await listMyAiActionLogs(20)
    expect(res.migrationMissing).toBe(false)
    expect(res.logs).toHaveLength(1)
    expect(res.logs[0].actionType).toBe('create_order')
    expect(mocks.query.mock.calls[0][1]).toEqual(['u-staff', 20])
  })

  it('0038 表缺失时返回 migrationMissing=true 而不抛错', async () => {
    mocks.query.mockRejectedValue({ code: '42P01' })
    const res = await listMyAiActionLogs(10)
    expect(res).toEqual({ ok: true, logs: [], migrationMissing: true })
  })
})
