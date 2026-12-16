import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  DEFAULT_DELIVERY_REMINDER_SETTINGS,
  daysBetween,
  isOrderDueSoon,
  isOrderMissingShipDate,
  isOrderOverdue,
  isPartialStale,
  isPartiallyShippedUnfinished,
  isSubcontractDueSoon,
  isSubcontractMissingDeliveryDate,
  isSubcontractOverdue,
  normalizeDeliveryReminderSettings,
  parseDateOnly,
  parseDeliveryReminderSettings,
  partialStaleDays,
  type OrderDeliveryInput,
  type PartialShipmentInput,
} from '@/lib/delivery-board'

const TODAY = '2026-12-16'

function order(patch: Partial<OrderDeliveryInput> = {}): OrderDeliveryInput {
  return {
    status: 'in_production',
    expectedShipDate: '2026-12-20',
    totalSets: 1000,
    shippedSets: 0,
    ...patch,
  }
}

describe('delivery-board 日期计算', () => {
  it('同日 0、明日 1、昨日 -1，跨月跨年正确', () => {
    expect(daysBetween(TODAY, TODAY)).toBe(0)
    expect(daysBetween(TODAY, '2026-12-17')).toBe(1)
    expect(daysBetween(TODAY, '2026-12-15')).toBe(-1)
    expect(daysBetween('2026-12-31', '2027-01-01')).toBe(1)
    expect(daysBetween('2028-02-28', '2028-03-01')).toBe(2) // 闰年
  })

  it('拒绝不存在的日期与脏格式', () => {
    expect(parseDateOnly('2026-02-30')).toBeNull()
    expect(parseDateOnly('2026-13-01')).toBeNull()
    expect(parseDateOnly('16/12/2026')).toBeNull()
    expect(parseDateOnly('')).toBeNull()
    expect(parseDateOnly(null)).toBeNull()
    expect(daysBetween(TODAY, null)).toBeNull()
  })
})

describe('delivery-board 订单逾期 / 临近', () => {
  it('预计出货日已过且未发完 = 逾期；当天到期不算逾期算临近', () => {
    expect(isOrderOverdue(order({ expectedShipDate: '2026-12-15' }), TODAY)).toBe(true)
    expect(isOrderOverdue(order({ expectedShipDate: TODAY }), TODAY)).toBe(false)
    expect(isOrderDueSoon(order({ expectedShipDate: TODAY }), TODAY, 7)).toBe(true)
  })

  it('临近窗口含边界：提前 7 天时第 7 天提醒、第 8 天不提醒', () => {
    expect(isOrderDueSoon(order({ expectedShipDate: '2026-12-23' }), TODAY, 7)).toBe(true)
    expect(isOrderDueSoon(order({ expectedShipDate: '2026-12-24' }), TODAY, 7)).toBe(false)
    expect(isOrderDueSoon(order({ expectedShipDate: '2026-12-17' }), TODAY, 0)).toBe(false)
  })

  it('草稿、已全部发货及收款/归档阶段不提醒', () => {
    const past = { expectedShipDate: '2026-12-01' }
    expect(isOrderOverdue(order({ status: 'draft', ...past }), TODAY)).toBe(false)
    expect(isOrderOverdue(order({ status: 'fully_shipped_awaiting_payment', ...past }), TODAY)).toBe(false)
    expect(isOrderOverdue(order({ status: 'partially_paid', ...past }), TODAY)).toBe(false)
    expect(isOrderOverdue(order({ status: 'order_archived', ...past }), TODAY)).toBe(false)
    expect(isOrderOverdue(order({ status: 'cancelled', ...past }), TODAY)).toBe(false)
  })

  it('套数已发完即使状态没推进也不提醒；部分发货仍提醒', () => {
    const past = { expectedShipDate: '2026-12-01' }
    expect(
      isOrderOverdue(order({ status: 'partially_shipped', shippedSets: 1000, ...past }), TODAY),
    ).toBe(false)
    expect(
      isOrderOverdue(order({ status: 'partially_shipped', shippedSets: 400, ...past }), TODAY),
    ).toBe(true)
  })

  it('没填预计出货日的待发货订单单独计数，草稿不算', () => {
    expect(isOrderMissingShipDate(order({ expectedShipDate: null }))).toBe(true)
    expect(isOrderMissingShipDate(order({ status: 'draft', expectedShipDate: null }))).toBe(false)
    expect(isOrderMissingShipDate(order())).toBe(false)
    expect(isOrderOverdue(order({ expectedShipDate: null }), TODAY)).toBe(false)
  })
})

describe('delivery-board 批次未发完', () => {
  function partial(patch: Partial<PartialShipmentInput> = {}): PartialShipmentInput {
    return {
      ...order({ status: 'partially_shipped', shippedSets: 400 }),
      activeShipmentCount: 2,
      lastShipmentDate: '2026-12-01',
      ...patch,
    }
  }

  it('有批次、没发完 = 未发完；发完 / 无批次 / 终态不算', () => {
    expect(isPartiallyShippedUnfinished(partial())).toBe(true)
    expect(isPartiallyShippedUnfinished(partial({ shippedSets: 1000 }))).toBe(false)
    expect(isPartiallyShippedUnfinished(partial({ activeShipmentCount: 0 }))).toBe(false)
    expect(isPartiallyShippedUnfinished(partial({ status: 'cancelled' }))).toBe(false)
    expect(isPartiallyShippedUnfinished(partial({ status: 'order_archived' }))).toBe(false)
    expect(isPartiallyShippedUnfinished(partial({ totalSets: 0, shippedSets: 0 }))).toBe(false)
  })

  it('停滞天数按上次发货活动算，达到阈值标红', () => {
    expect(partialStaleDays(partial(), TODAY)).toBe(15)
    expect(isPartialStale(partial(), TODAY, 14)).toBe(true)
    expect(isPartialStale(partial({ lastShipmentDate: '2026-12-02' }), TODAY, 14)).toBe(true)
    expect(isPartialStale(partial({ lastShipmentDate: '2026-12-03' }), TODAY, 14)).toBe(false)
    expect(partialStaleDays(partial({ lastShipmentDate: null }), TODAY)).toBeNull()
  })
})

describe('delivery-board 子合同逾期 / 临近', () => {
  it('未交付且交付日已过 = 逾期；已交付/已取消不提醒', () => {
    expect(isSubcontractOverdue({ status: 'in_production', expectedDelivery: '2026-12-15' }, TODAY)).toBe(true)
    expect(isSubcontractOverdue({ status: 'delivered', expectedDelivery: '2026-12-15' }, TODAY)).toBe(false)
    expect(isSubcontractOverdue({ status: 'cancelled', expectedDelivery: '2026-12-15' }, TODAY)).toBe(false)
    expect(isSubcontractOverdue({ status: 'qc', expectedDelivery: TODAY }, TODAY)).toBe(false)
  })

  it('临近窗口与缺日期', () => {
    expect(isSubcontractDueSoon({ status: 'issued', expectedDelivery: '2026-12-19' }, TODAY, 3)).toBe(true)
    expect(isSubcontractDueSoon({ status: 'issued', expectedDelivery: '2026-12-20' }, TODAY, 3)).toBe(false)
    expect(isSubcontractMissingDeliveryDate({ status: 'draft', expectedDelivery: null })).toBe(true)
    expect(isSubcontractMissingDeliveryDate({ status: 'delivered', expectedDelivery: null })).toBe(false)
  })
})

describe('delivery-board 提醒规则设置', () => {
  it('默认值：订单 7 天、子合同 3 天、停滞 14 天', () => {
    expect(DEFAULT_DELIVERY_REMINDER_SETTINGS).toEqual({
      orderLeadDays: 7,
      subcontractLeadDays: 3,
      partialStaleDays: 14,
    })
    expect(normalizeDeliveryReminderSettings(null)).toEqual(DEFAULT_DELIVERY_REMINDER_SETTINGS)
  })

  it('读路径钳制越界值、脏值回退默认', () => {
    expect(
      normalizeDeliveryReminderSettings({ orderLeadDays: 999, subcontractLeadDays: -5, partialStaleDays: 'x' }),
    ).toEqual({ orderLeadDays: 90, subcontractLeadDays: 0, partialStaleDays: 14 })
  })

  it('写路径严格校验：合法通过，空/小数/越界报错', () => {
    expect(
      parseDeliveryReminderSettings({ orderLeadDays: '10', subcontractLeadDays: '5', partialStaleDays: '21' }),
    ).toEqual({ ok: true, settings: { orderLeadDays: 10, subcontractLeadDays: 5, partialStaleDays: 21 } })
    expect(
      parseDeliveryReminderSettings({ orderLeadDays: '', subcontractLeadDays: '5', partialStaleDays: '21' }).ok,
    ).toBe(false)
    expect(
      parseDeliveryReminderSettings({ orderLeadDays: '1.5', subcontractLeadDays: '5', partialStaleDays: '21' }).ok,
    ).toBe(false)
    expect(
      parseDeliveryReminderSettings({ orderLeadDays: '91', subcontractLeadDays: '5', partialStaleDays: '21' }).ok,
    ).toBe(false)
    expect(
      parseDeliveryReminderSettings({ orderLeadDays: '7', subcontractLeadDays: '3', partialStaleDays: '0' }).ok,
    ).toBe(false)
  })
})

describe('delivery-board 迁移 0029', () => {
  const sql = readFileSync(
    path.join(process.cwd(), 'db/migrations/0029_delivery_reminders.sql'),
    'utf8',
  )

  it('设置表单行 + 范围约束 + 幂等写法', () => {
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS erp.delivery_reminder_settings')
    expect(sql).toContain('CHECK (id = 1)')
    expect(sql).toContain('order_lead_days BETWEEN 0 AND 90')
    expect(sql).toContain('partial_stale_days BETWEEN 1 AND 365')
    expect(sql).toContain('ON CONFLICT (id) DO NOTHING')
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_orders_expected_ship_date')
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_sub_contracts_expected_delivery')
  })
})
