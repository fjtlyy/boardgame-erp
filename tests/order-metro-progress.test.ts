import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { deriveOrderMetroStations, type MetroInput } from '../src/lib/order-metro-progress'

const base: MetroInput = {
  status: 'draft',
  totalAmount: 1000,
  totalSets: 100,
  shippedSets: 0,
  subContracts: [],
  unallocatedCount: 0,
  cardComponentCount: 1,
  paperOrders: [],
  artwork: { confirmed: 0, draftPending: 0, missingLabels: [] },
  shipments: [],
}
const byKey = (input: Partial<MetroInput>) =>
  Object.fromEntries(deriveOrderMetroStations({ ...base, ...input }).map((s) => [s.key, s]))

describe('订单地铁流程图推导', () => {
  it('草稿单：确认站当前，后面全灰，金额为空提示待补', () => {
    const s = byKey({ totalAmount: null })
    expect(s.confirm.state).toBe('current')
    expect(s.confirm.note).toContain('金额待补')
    expect(s.subcontract.state).toBe('todo')
    expect(s.tax.state).toBe('todo')
  })

  it('已确认未拆单：确认亮、子订单/订纸/文稿当前可操作', () => {
    const s = byKey({ status: 'confirmed' })
    expect(s.confirm.state).toBe('done')
    expect(s.subcontract.state).toBe('current')
    expect(s.paper.state).toBe('current')
    expect(s.artwork.state).toBe('current')
    expect(s.shipment.state).toBe('todo')
  })

  it('存量草稿子订单按已下发、订纸过期、文稿待确认分别提示', () => {
    const s = byKey({
      status: 'confirmed',
      subContracts: [{ status: 'draft', amount: null }],
      paperOrders: [{ status: 'draft', isStale: true }],
      artwork: { confirmed: 1, draftPending: 2, missingLabels: [] },
    })
    expect(s.subcontract.note).toContain('已下发')
    expect(s.subcontract.note).not.toContain('待下发')
    expect(s.paper.state).toBe('alert')
    expect(s.paper.note).toContain('刷新')
    expect(s.artwork.note).toContain('待客户确认生产版')
  })

  it('订纸已确认/已下单即使过期也不报警，确认了就 OK', () => {
    for (const status of ['confirmed', 'ordered']) {
      const s = byKey({ status: 'confirmed', paperOrders: [{ status, isStale: true }] })
      expect(s.paper.state).toBe('done')
      expect(s.paper.note).not.toContain('过期')
    }
  })

  it('无卡牌部件订纸站直接完成不挡路', () => {
    const s = byKey({ status: 'confirmed', cardComponentCount: 0 })
    expect(s.paper.state).toBe('done')
    expect(s.paper.note).toContain('无需订纸')
  })

  it('生产中缺已确认稿为红色异常', () => {
    const s = byKey({
      status: 'in_production',
      artwork: { confirmed: 0, draftPending: 0, missingLabels: ['盒子印刷稿'] },
    })
    expect(s.production.state).toBe('current')
    expect(s.artwork.state).toBe('alert')
    expect(s.artwork.note).toContain('盒子印刷稿')
  })

  it('返工、发货异常为红色；部分发货显示套数', () => {
    expect(byKey({ status: 'in_rework' }).production.state).toBe('alert')
    const s = byKey({
      status: 'partially_shipped',
      shippedSets: 40,
      shipments: [{ status: 'exception' }],
    })
    expect(s.shipment.state).toBe('alert')
    const s2 = byKey({ status: 'partially_shipped', shippedSets: 40 })
    expect(s2.shipment.state).toBe('current')
    expect(s2.shipment.note).toContain('40 / 100')
    expect(s2.invoice.state).toBe('current')
  })

  it('已发货待收款、部分收款、待退税、归档逐站推进', () => {
    const s = byKey({ status: 'fully_shipped_awaiting_payment', shippedSets: 100 })
    expect(s.shipment.state).toBe('done')
    expect(s.payment.state).toBe('current')
    expect(byKey({ status: 'partially_paid', shippedSets: 100 }).payment.note).toContain('余款待收')
    expect(byKey({ status: 'paid_awaiting_tax_refund', shippedSets: 100 }).tax.state).toBe('current')
    const done = byKey({
      status: 'order_archived',
      shippedSets: 100,
      subContracts: [{ status: 'delivered', amount: 10 }],
      paperOrders: [{ status: 'ordered', isStale: false }],
      artwork: { confirmed: 3, draftPending: 0, missingLabels: [] },
    })
    expect(Object.values(done).every((x) => x.state === 'done')).toBe(true)
  })

  it('取消/合并单确认站红色说明去向', () => {
    expect(byKey({ status: 'cancelled' }).confirm.note).toContain('已取消')
    expect(byKey({ status: 'merged' }).confirm.note).toContain('合并')
  })

  it('逾期未发货在发货站提示', () => {
    const s = byKey({ status: 'in_production', expectedShipDate: '2026-12-01', today: '2026-12-22' })
    expect(s.shipment.note).toContain('已逾期')
  })

  it('详情页顶部接入地铁图，移动端横向滚动', () => {
    const root = process.cwd()
    const page = readFileSync(path.join(root, 'src/app/(dashboard)/orders/[id]/page.tsx'), 'utf8')
    const comp = readFileSync(
      path.join(root, 'src/app/(dashboard)/orders/[id]/OrderMetroProgress.tsx'),
      'utf8',
    )
    expect(page).toContain('<OrderMetroProgress stations={metroStations} />')
    expect(page.indexOf('OrderMetroProgress stations')).toBeLessThan(page.indexOf('<SummaryCards'))
    expect(comp).toContain('overflow-x-auto')
    expect(comp).toContain('min-w-[900px]')
  })
})
