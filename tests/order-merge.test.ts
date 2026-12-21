import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import {
  pickMergeTarget,
  planOrderMerge,
  type MergeDownstream,
  type MergeItem,
  type MergeOrderSnapshot,
} from '@/lib/order-merge'

const none: MergeDownstream = {
  shipments: 0,
  invoices: 0,
  paymentAllocations: 0,
  subContracts: 0,
  paperOrders: 0,
  files: 0,
}

function item(partial: Partial<MergeItem>): MergeItem {
  return {
    id: 'c1',
    type: 'card',
    values: { quantity: 54, size: '63x88' },
    productGroup: 'g1',
    productName: '示例游戏',
    productSets: 1000,
    ...partial,
  }
}

function order(partial: Partial<MergeOrderSnapshot>): MergeOrderSnapshot {
  return {
    id: 'o1',
    code: 'ORD-2026-0001',
    customerId: 'cust-1',
    status: 'confirmed',
    currency: 'USD',
    totalAmount: 1000,
    expectedShipDate: '2027-02-01',
    createdAt: '2026-12-01T00:00:00Z',
    items: [item({})],
    ...partial,
  }
}

const later = (partial: Partial<MergeOrderSnapshot> = {}) =>
  order({
    id: 'o2',
    code: 'ORD-2026-0002',
    totalAmount: 500,
    expectedShipDate: '2027-01-15',
    createdAt: '2026-12-05T00:00:00Z',
    items: [item({ id: 'c2', productGroup: 'g2', productSets: 500 })],
    ...partial,
  })

describe('订单合并计划', () => {
  it('同客人合并：保留先下单号，金额相加、交期取早', () => {
    const { target, source } = pickMergeTarget(later(), order({}))
    expect(target.code).toBe('ORD-2026-0001')
    const plan = planOrderMerge(target, source, {
      combineSameGame: true,
      downstream: none,
    })
    expect(plan.ok).toBe(true)
    expect(plan.totalAmount).toBe(1500)
    expect(plan.expectedShipDate).toBe('2027-01-15')
    expect(plan.warnings.join()).toContain('交期不同')
    expect(plan.notes).toContain('合并 ORD-2026-0002')
  })

  it('不同客人拒绝', () => {
    const plan = planOrderMerge(order({}), later({ customerId: 'cust-2' }), {
      combineSameGame: true,
      downstream: none,
    })
    expect(plan.ok).toBe(false)
    expect(plan.blockers.join()).toContain('不是同一个客人')
  })

  it('已出货/已开票/已付款核销拒绝', () => {
    for (const d of [
      { ...none, shipments: 1 },
      { ...none, invoices: 1 },
      { ...none, paymentAllocations: 1 },
    ]) {
      const plan = planOrderMerge(order({}), later(), {
        combineSameGame: true,
        downstream: d,
      })
      expect(plan.ok).toBe(false)
    }
    const shipped = planOrderMerge(order({}), later({ status: 'partially_shipped' }), {
      combineSameGame: true,
      downstream: none,
    })
    expect(shipped.ok).toBe(false)
  })

  it('同游戏同规格可选套数相加，卡牌张/套不变，部件映射指向目标', () => {
    const plan = planOrderMerge(order({}), later(), {
      combineSameGame: true,
      downstream: none,
    })
    expect(plan.games[0].mode).toBe('combined')
    expect(plan.mergedItems).toHaveLength(1)
    expect(plan.mergedItems[0].productSets).toBe(1500)
    expect((plan.mergedItems[0].values as { quantity: number }).quantity).toBe(54)
    expect(plan.componentIdMap['c2']).toBe('c1')
  })

  it('同游戏同规格不相加时保留两行并标明来源', () => {
    const plan = planOrderMerge(order({}), later(), {
      combineSameGame: false,
      downstream: none,
    })
    expect(plan.games[0].mode).toBe('separate')
    expect(plan.mergedItems).toHaveLength(2)
    expect(plan.mergedItems[1].mergedFromOrderCode).toBe('ORD-2026-0002')
  })

  it('规格不同强制两行（即使勾选相加）', () => {
    const src = later({
      items: [
        item({
          id: 'c2',
          productGroup: 'g2',
          productSets: 500,
          values: { quantity: 60, size: '63x88' },
        }),
      ],
    })
    const plan = planOrderMerge(order({}), src, {
      combineSameGame: true,
      downstream: none,
    })
    expect(plan.games[0].mode).toBe('separate')
    expect(plan.games[0].note).toContain('规格不同')
    expect(plan.mergedItems).toHaveLength(2)
  })

  it('后单独有游戏并入；部件/组 id 冲突时换新 id 并映射', () => {
    const src = later({
      items: [
        item({ id: 'c1', productGroup: 'g1', productName: '另一游戏', productSets: 300 }),
      ],
    })
    const plan = planOrderMerge(order({}), src, {
      combineSameGame: true,
      downstream: { ...none, subContracts: 1, paperOrders: 1, files: 3 },
    })
    expect(plan.games[0].mode).toBe('added')
    expect(plan.mergedItems[1].id).toBe('c1__ORD-2026-0002')
    expect(plan.componentIdMap['c1']).toBe('c1__ORD-2026-0002')
    expect(plan.warnings.join()).toContain('子订单')
    expect(plan.warnings.join()).toContain('订纸')
    expect(plan.warnings.join()).toContain('文稿')
  })

  it('金额一单为空则留空并警告；币种不同拒绝', () => {
    const plan = planOrderMerge(order({ totalAmount: null }), later(), {
      combineSameGame: true,
      downstream: none,
    })
    expect(plan.totalAmount).toBeNull()
    expect(plan.warnings.join()).toContain('金额为空')
    const fx = planOrderMerge(order({}), later({ currency: 'EUR' }), {
      combineSameGame: true,
      downstream: none,
    })
    expect(fx.ok).toBe(false)
  })
})

describe('订单合并服务端/迁移/入口接线', () => {
  const server = readFileSync('src/server/order-merge.ts', 'utf8')
  const migration = readFileSync('db/migrations/0070_order_merge.sql', 'utf8')
  const orders = readFileSync('src/server/orders.ts', 'utf8')
  const page = readFileSync('src/app/(dashboard)/orders/[id]/page.tsx', 'utf8')
  const ai = readFileSync('src/lib/ai-control.ts', 'utf8')

  it('管理员、事务锁行、幂等、审计', () => {
    expect(server).toContain('getAdminUser')
    expect(server).toContain('withTransaction')
    expect(server).toContain('FOR UPDATE')
    expect(server).toContain('alreadyMerged')
    expect(server).toContain('recordEntityAudit')
  })

  it('子订单/订纸/文稿指针迁移，订纸标过期', () => {
    expect(server).toContain('UPDATE erp.sub_contracts SET order_id')
    expect(server).toContain('UPDATE erp.order_files SET order_id')
    expect(server).toContain('paper_order_card_links')
    expect(server).toContain('is_stale = true')
    expect(server).toContain("status = 'merged'")
  })

  it('迁移 0070 幂等：枚举值 + merged_into 指针', () => {
    expect(migration).toContain("ADD VALUE IF NOT EXISTS 'merged'")
    expect(migration).toContain('merged_into_order_id')
    expect(migration).toContain('IF NOT EXISTS')
  })

  it('默认列表隐藏已合并，详情入口明确标注，AI 动作登记确认档', () => {
    expect(orders).toContain("o.status::text <> 'merged'")
    expect(page).toContain('MergeOrderButton')
    const dialog = readFileSync(
      'src/app/(dashboard)/orders/[id]/MergeOrderDialog.tsx',
      'utf8',
    )
    expect(dialog).toContain('合并订单')
    expect(dialog).toContain('合并清单')
    expect(ai).toContain("id: 'order.merge'")
    expect(ai).toContain("confirmTier: 'admin_confirm'")
  })
})
