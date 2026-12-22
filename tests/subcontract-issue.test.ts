import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { subcontractStatusLabel } from '@/lib/subcontract-status'
import { deriveOrderMetroStations } from '@/lib/order-metro-progress'

describe('拆单确认即已下发（无下发/推进按钮）', () => {
  it('状态徽章中文，存量草稿按已下发显示', () => {
    expect(subcontractStatusLabel('draft')).toBe('已下发供应商')
    expect(subcontractStatusLabel('issued')).toBe('已下发供应商')
    expect(subcontractStatusLabel('cancelled')).toBe('已作废')
  })
  it('子合同区有拆单入口，行操作保留导出+编辑、无推进按钮', () => {
    const page = readFileSync('src/app/(dashboard)/orders/[id]/page.tsx', 'utf8')
    expect(page).toContain('SplitOrderButton')
    expect(page).toContain('prominent')
    const actions = readFileSync('src/app/(dashboard)/orders/[id]/OrderActions.tsx', 'utf8')
    expect(actions).toContain('export function SplitOrderButton')
    expect(actions).toContain('SplitDialog')
    expect(actions).toContain('ORDER_STATUSES_ALLOW_SUBCONTRACT')
    const row = readFileSync('src/app/(dashboard)/orders/[id]/SubContractRowActions.tsx', 'utf8')
    expect(row).not.toContain('advanceSubContractStatus')
    expect(row).not.toContain('下发供应商')
    expect(row).toContain('format=docx')
    expect(row).toContain('format=xlsx')
    expect(row).toContain('打印 / PDF')
    expect(row).toContain("sub.status === 'draft' || sub.status === 'issued'")
  })
  it('新建子订单直接已下发，编辑放行已下发，无推进函数', () => {
    const server = readFileSync('src/server/subcontracts.ts', 'utf8')
    expect(server).toContain("'issued'::erp.subcontract_status")
    expect(server).toContain("['draft', 'issued'].includes(cur.rows[0].status)")
    expect(server).not.toContain('advanceSubContractStatus')
  })
  it('地铁图存量草稿子订单不再提示待下发', () => {
    const stations = deriveOrderMetroStations({
      status: 'confirmed',
      totalAmount: 100,
      subContracts: [{ status: 'draft', amount: null }],
      totalSets: 100,
      shippedSets: 0,
      unallocatedCount: 0,
      paperOrders: [],
      cardComponentCount: 0,
      artwork: { confirmed: 1, draftPending: 0, missingLabels: [] },
      shipments: [],
      expectedShipDate: null,
      today: '2026-12-22',
    })
    const sub = stations.find((s) => s.key === 'subcontract')!
    expect(sub.note).not.toContain('待下发')
    expect(sub.state).toBe('done')
  })
})
