import { describe, expect, it } from 'vitest'
import { assessProgress, orderProgressStage } from '@/lib/progress-dashboard'
import { mindmapOrderHealth } from '@/lib/order-mindmap'

describe('progress dashboard mapping', () => {
  it('maps order statuses to 8 stages with sample override', () => {
    expect(orderProgressStage('draft')).toBe('confirm')
    expect(orderProgressStage('confirmed', 'sampling')).toBe('sample_pending')
    expect(orderProgressStage('confirmed', 'shipped')).toBe('sample_confirm')
    expect(orderProgressStage('confirmed', 'confirmed')).toBe('production')
    expect(orderProgressStage('production_complete_awaiting_qc')).toBe('qc')
    expect(orderProgressStage('stocked_awaiting_shipment')).toBe('awaiting_ship')
    expect(orderProgressStage('fully_shipped_awaiting_payment')).toBe('shipped')
    expect(orderProgressStage('paid_awaiting_tax_refund')).toBe('paid')
    expect(orderProgressStage('cancelled')).toBeNull()
  })
  it('red overdue, amber due3/stuck/missing/unpaid, green normal', () => {
    const base = { today: '2026-12-20', active: true }
    expect(assessProgress({ ...base, dueDate: '2026-12-18' }).health).toBe('red')
    expect(assessProgress({ ...base, dueDate: '2026-12-22' }).alerts).toContain('due3')
    expect(assessProgress({ ...base, stageSince: '2026-12-10' }).alerts).toContain('stuck7')
    expect(assessProgress({ ...base, missingArtwork: true }).reason).toContain('印刷稿')
    expect(assessProgress({ ...base, unpaid: true }).health).toBe('amber')
    expect(assessProgress({ ...base, dueDate: '2027-01-15', stageSince: '2026-12-19' }).health).toBe('green')
    expect(assessProgress({ ...base, dueDate: '2026-12-01', active: false }).health).toBe('green')
  })
  it('blocker text wins as reason', () => {
    expect(assessProgress({ today: '2026-12-20', active: true, dueDate: '2026-12-19', blocker: '等客户确认条码' }).reason).toBe('等客户确认条码')
  })
  it('mindmap health matches console colors', () => {
    const o = { id: '1', code: 'O1', title: 'G', customerName: 'C', status: 'in_production', statusLabel: '生产中', totalSets: 100, shippedSets: 0, expectedShipDate: '2026-12-22' }
    expect(mindmapOrderHealth(o, '2026-12-20')).toBe('amber')
    expect(mindmapOrderHealth({ ...o, expectedShipDate: '2026-12-19' }, '2026-12-20')).toBe('red')
    expect(mindmapOrderHealth({ ...o, expectedShipDate: '2027-02-01' }, '2026-12-20')).toBe('green')
  })
})
