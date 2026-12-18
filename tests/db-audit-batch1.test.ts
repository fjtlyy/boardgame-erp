import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  clientQuery: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/db', () => ({
  query: mocks.query,
  withTransaction: async (fn: (client: { query: typeof mocks.clientQuery }) => unknown) =>
    fn({ query: mocks.clientQuery }),
}))
vi.mock('@/server/quote-profit', () => ({
  listExchangeRates: vi.fn(async () => []),
}))

import {
  arApTruncationWarnings,
  isAiLeaseExpired,
  nextPaperOrderSeq,
  normalizeCurrencyCode,
  normalizeTaxRegistrationNo,
  orderAmountBelowAllocatedError,
  validateProductGroupConsistency,
} from '@/lib/db-audit-batch1'
import { aiActionPayloadHash } from '@/server/ai-idempotency'
import { softDeletePayment } from '@/server/ar-ap'
import { softDeleteRebateRecord } from '@/server/tax-rebate'

const migration = readFileSync(
  join(process.cwd(), 'db/migrations/0047_db_audit_batch1.sql'),
  'utf8',
)

describe('订纸编号', () => {
  it('当日已有 1..9 与 10 时下一个是 11（文本排序会误取 9）', () => {
    const codes = Array.from({ length: 10 }, (_, i) => `20261218-${i + 1}`)
    expect(nextPaperOrderSeq(codes, '20261218')).toBe(11)
    expect(nextPaperOrderSeq([], '20261218')).toBe(1)
    expect(nextPaperOrderSeq(['20261217-99', 'x'], '20261218')).toBe(1)
  })
})

describe('AI 幂等租约与载荷绑定', () => {
  it('载荷哈希与键序无关、载荷不同则不同', () => {
    const a = aiActionPayloadHash('create_order', { b: 1, a: [1, 2] })
    const b = aiActionPayloadHash('create_order', { a: [1, 2], b: 1 })
    const c = aiActionPayloadHash('create_order', { a: [1, 2], b: 2 })
    const d = aiActionPayloadHash('record_payment', { a: [1, 2], b: 1 })
    expect(a).toBe(b)
    expect(a).not.toBe(c)
    expect(a).not.toBe(d)
  })
  it('租约过期才可回收；无租约旧 pending 按创建时间超时回收', () => {
    const now = new Date('2026-12-18T12:00:00Z')
    expect(isAiLeaseExpired({ leaseExpiresAt: '2026-12-18T11:59:00Z', createdAt: '2026-12-18T11:00:00Z' }, now)).toBe(true)
    expect(isAiLeaseExpired({ leaseExpiresAt: '2026-12-18T12:05:00Z', createdAt: '2026-12-18T11:00:00Z' }, now)).toBe(false)
    expect(isAiLeaseExpired({ leaseExpiresAt: null, createdAt: '2026-12-18T11:40:00Z' }, now)).toBe(true)
    expect(isAiLeaseExpired({ leaseExpiresAt: null, createdAt: '2026-12-18T11:55:00Z' }, now)).toBe(false)
  })
})

describe('财务一致性纯校验', () => {
  it('订单金额下调低于已核销拒绝，等于/高于通过，清空金额拒绝', () => {
    expect(orderAmountBelowAllocatedError({ newTotalAmount: 90, allocatedCents: 10000, currency: 'USD', newCurrency: 'USD' })).toContain('已核销')
    expect(orderAmountBelowAllocatedError({ newTotalAmount: 100, allocatedCents: 10000, currency: 'USD', newCurrency: 'USD' })).toBeNull()
    expect(orderAmountBelowAllocatedError({ newTotalAmount: null, allocatedCents: 1, currency: 'USD', newCurrency: 'USD' })).toContain('已核销')
    expect(orderAmountBelowAllocatedError({ newTotalAmount: 100, allocatedCents: 0, currency: 'USD', newCurrency: 'EUR' })).toBeNull()
    expect(orderAmountBelowAllocatedError({ newTotalAmount: 100, allocatedCents: 5000, currency: 'USD', newCurrency: 'EUR' })).toContain('币种')
  })
  it('AR/AP 超限产生警告，未超限无警告', () => {
    expect(arApTruncationWarnings({ orders: 1000, subContracts: 3, invoices: 1000, payments: 500 }, 1000, 500)).toEqual([])
    const w = arApTruncationWarnings({ orders: 1001, subContracts: 3, invoices: 1001, payments: 501 }, 1000, 500)
    expect(w).toHaveLength(3)
    expect(w.join('')).toContain('少算')
  })
})

describe('小修纯校验', () => {
  it('币种归一化只接受三位字母', () => {
    expect(normalizeCurrencyCode(' usd ')).toBe('USD')
    expect(normalizeCurrencyCode('123')).toBeNull()
    expect(normalizeCurrencyCode('US')).toBeNull()
    expect(normalizeCurrencyCode('U1D')).toBeNull()
  })
  it('供应商税号归一化去空格连字符并大写', () => {
    expect(normalizeTaxRegistrationNo(' 9131-00 ab ')).toBe('913100AB')
    expect(normalizeTaxRegistrationNo('  ')).toBeNull()
    expect(normalizeTaxRegistrationNo(null)).toBeNull()
  })
  it('同商品组内商品名/套数冲突拒绝，一致或缺省通过', () => {
    expect(validateProductGroupConsistency([
      { productGroup: 'g1', productName: 'GAME-A', productSets: 100 },
      { productGroup: 'g1', productName: 'GAME-B', productSets: 100 },
    ]).join('')).toContain('商品名不一致')
    expect(validateProductGroupConsistency([
      { productGroup: 'g1', productName: 'GAME-A', productSets: 100 },
      { productGroup: 'g1', productName: 'GAME-A', productSets: 200 },
    ]).join('')).toContain('套数不一致')
    expect(validateProductGroupConsistency([
      { productGroup: 'g1', productName: 'GAME-A', productSets: 100 },
      { productGroup: 'g1', productName: null, productSets: null },
      { productGroup: null, productName: '散件', productSets: 5 },
    ])).toEqual([])
  })
})

describe('迁移 0047', () => {
  it('导入审计 CHECK 含 order_file，AI 租约/哈希列，币种 CHECK，税号唯一，products active，FK 索引', () => {
    expect(migration).toContain("'order_file'")
    expect(migration).toContain('payload_hash')
    expect(migration).toContain('lease_expires_at')
    expect(migration).toContain("currency ~ ''^[A-Z]{3}$''")
    expect(migration).toContain('uq_suppliers_tax_registration_no')
    expect(migration).toContain('ADD COLUMN IF NOT EXISTS active')
    for (const idx of [
      'idx_incoming_invoices_order',
      'idx_incoming_invoices_shipment',
      'idx_quotes_converted_order',
      'idx_order_files_source_order',
      'idx_tax_rebate_records_shipment',
      'idx_tax_rebate_records_payment',
      'idx_customs_attachments_order_file',
      'idx_dieline_project_audit_project',
      'idx_products_source_order',
      'idx_product_templates_source_order',
    ]) expect(migration).toContain(idx)
  })
})

describe('付款恢复复核核销上限（mock DB）', () => {
  beforeEach(() => {
    mocks.query.mockReset()
    mocks.clientQuery.mockReset()
  })
  it('恢复后将超订单金额时拒绝且不执行恢复 UPDATE', async () => {
    const sqls: string[] = []
    mocks.clientQuery.mockImplementation(async (sql: string) => {
      sqls.push(sql)
      if (sql.includes('FROM erp.payments WHERE id')) {
        return { rows: [{ direction: 'in', currency: 'USD', cents: '60000', deleted_at: '2026-12-01', customer_id: 'c1', supplier_id: null, paid_on: '2026-12-01', method: '电汇', amount_cents: '60000' }] }
      }
      if (sql.includes('SUM(al.amount_cents)')) return { rows: [{ cents: '50000' }] }
      if (sql.includes('FROM erp.payment_allocations')) {
        return { rows: [{ order_id: 'o1', sub_contract_id: null, incoming_invoice_id: null, amount_cents: '60000' }] }
      }
      if (sql.includes('FROM erp.orders o')) {
        return { rows: [{ code: 'ORD-1', customer_id: 'c1', currency: 'USD', amt: '1000.00', status: 'confirmed' }] }
      }
      return { rows: [] }
    })
    await expect(softDeletePayment('p1', 'u1', true)).rejects.toThrow(/超过|上限/)
    expect(sqls.some((s) => s.includes('deleted_at = NULL'))).toBe(false)
  })
})

describe('退税恢复复核抵扣上限（mock DB）', () => {
  beforeEach(() => {
    mocks.query.mockReset()
    mocks.clientQuery.mockReset()
  })
  it('恢复后专票分配将超税额时拒绝且不执行恢复 UPDATE', async () => {
    const sqls: string[] = []
    mocks.clientQuery.mockImplementation(async (sql: string) => {
      sqls.push(sql)
      if (sql.includes('FROM erp.tax_rebate_records WHERE id')) {
        return { rows: [{ customs_declaration_id: 'd1', customs_no: 'C1', deleted_at: '2026-12-01' }] }
      }
      if (sql.includes('FROM erp.incoming_invoices i')) {
        return { rows: [{ id: 'i1', invoice_number: 'INV1', invoice_kind: 'special', status: 'confirmed', deleted_at: null, tax_cents: '100000', others_cents: '50000' }] }
      }
      if (sql.includes('FROM erp.tax_rebate_invoice_links')) {
        return { rows: [{ incoming_invoice_id: 'i1', allocated_tax_cents: '60000' }] }
      }
      return { rows: [] }
    })
    await expect(softDeleteRebateRecord('r1', 'u1', true)).rejects.toThrow(/超过|重复抵扣/)
    expect(sqls.some((s) => s.includes('deleted_at = NULL'))).toBe(false)
  })
})

describe('AI 幂等占坑（mock DB）', () => {
  const base = {
    idempotencyKey: '123e4567-e89b-42d3-a456-426614174111',
    actionType: 'create_order' as const,
    targetType: 'order',
    targetId: null,
    targetLabel: '示例订单',
    payload: { title: '示例订单' },
    userId: 'u1',
  }
  beforeEach(() => {
    mocks.query.mockReset()
  })
  it('同键不同用户/载荷冲突，不复用回执', async () => {
    const { claimAiActionLog } = await import('@/server/mobile-actions')
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('INSERT INTO erp.ai_action_logs')) return { rows: [] }
      if (sql.includes('SELECT status, result')) {
        return { rows: [{ status: 'succeeded', result: { summary: 'x' }, action_type: 'create_order', executed_by: 'u2', payload_hash: 'abc', lease_expires_at: null, created_at: '2026-12-18T00:00:00Z' }] }
      }
      return { rows: [] }
    })
    expect((await claimAiActionLog(base)).state).toBe('conflict')
  })
  it('pending 租约未过期 busy；过期可回收 claimed', async () => {
    const { claimAiActionLog } = await import('@/server/mobile-actions')
    const { aiActionPayloadHash: hash } = await import('@/server/ai-idempotency')
    const future = new Date(Date.now() + 60_000).toISOString()
    const past = new Date(Date.now() - 60_000).toISOString()
    let lease = future
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('INSERT INTO erp.ai_action_logs')) return { rows: [] }
      if (sql.includes('SELECT status, result')) {
        return { rows: [{ status: 'pending', result: null, action_type: 'create_order', executed_by: 'u1', payload_hash: hash('create_order', base.payload), lease_expires_at: lease, created_at: past }] }
      }
      if (sql.includes('UPDATE erp.ai_action_logs')) return { rows: [{ id: 'log-1' }] }
      return { rows: [] }
    })
    expect((await claimAiActionLog(base)).state).toBe('busy')
    lease = past
    expect((await claimAiActionLog(base)).state).toBe('claimed')
  })
})
