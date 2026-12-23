import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import {
  paperOrderQuantityLabel,
  pickMergeTarget,
  isMergeStalePaperOrder,
  planMergedQuantityRepair,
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
    // 规格不同不直接定案：进问题清单逐字段列差异，用户选完才能确认
    expect(plan.ok).toBe(false)
    expect(plan.games[0].mode).toBe('separate')
    expect(plan.mergedItems).toHaveLength(2)
    const problem = plan.problems.find((p) => p.kind === 'spec')
    expect(problem?.specDiffs?.some((d) => d.field === 'quantity')).toBe(true)
    const chosen = planOrderMerge(order({}), src, {
      combineSameGame: true,
      downstream: none,
      resolutions: { specChoices: { [problem!.gameKey!]: 'separate' } },
    })
    expect(chosen.ok).toBe(true)
    expect(chosen.games[0].mode).toBe('separate')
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

  it('金额一单为空/币种不同不直接关闭合并，而是问题清单交给用户选择', () => {
    const plan = planOrderMerge(order({ totalAmount: null }), later(), {
      combineSameGame: true,
      downstream: none,
    })
    expect(plan.ok).toBe(false)
    expect(plan.totalAmount).toBeNull()
    expect(plan.problems.some((p) => p.kind === 'amount' && p.resolvable && !p.resolved)).toBe(true)
    const filled = planOrderMerge(order({ totalAmount: null }), later(), {
      combineSameGame: true,
      downstream: none,
      resolutions: { targetAmountFill: 0 },
    })
    expect(filled.ok).toBe(true)
    expect(filled.totalAmount).toBe(500)
    const fx = planOrderMerge(order({}), later({ currency: 'EUR' }), {
      combineSameGame: true,
      downstream: none,
    })
    expect(fx.ok).toBe(false)
    expect(fx.problems.some((p) => p.kind === 'currency' && p.resolvable)).toBe(true)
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

describe('合并确认无反应回归（金额空+订纸警告+同部件订纸冲突）', () => {
  it('金额为空进问题清单补填后可执行；订纸警告、同部件订纸冲突只是警告', () => {
    const downstream = {
      ...none,
      paperOrders: 1,
      targetSubContracts: 2,
      targetPaperOrders: 1,
      sourcePaperComponentIds: ['c2'],
      targetPaperComponentIds: ['c1'],
    }
    const unresolved = planOrderMerge(order({ totalAmount: null }), later(), {
      combineSameGame: true,
      downstream,
    })
    expect(unresolved.ok).toBe(false)
    expect(unresolved.problems.some((p) => p.kind === 'amount')).toBe(true)
    const plan = planOrderMerge(order({ totalAmount: null }), later(), {
      combineSameGame: true,
      downstream,
      resolutions: { targetAmountFill: 0 },
    })
    expect(plan.ok).toBe(true)
    expect(plan.blockers).toEqual([])
    expect(plan.totalAmount).toBe(500)
    expect(plan.warnings.join()).toContain('同部件都有订纸工单')
    expect(plan.warnings.join()).toContain('作废留痕')
  })

  it('不相加保留两行时同名游戏订纸不冲突', () => {
    const plan = planOrderMerge(order({}), later(), {
      combineSameGame: false,
      downstream: {
        ...none,
        paperOrders: 1,
        sourcePaperComponentIds: ['c2'],
        targetPaperComponentIds: ['c1'],
      },
    })
    expect(plan.ok).toBe(true)
    expect(plan.warnings.join()).not.toContain('同部件都有订纸工单')
  })

  it('服务端处理订纸唯一索引冲突并把失败原因回给界面；弹窗有 catch 反馈', () => {
    const server = readFileSync('src/server/order-merge.ts', 'utf8')
    expect(server).toContain("status = 'cancelled'")
    expect(server).toContain('uq_paper_orders_order_component_active')
    expect(server).toContain('两单未做任何改动')
    const dialog = readFileSync(
      'src/app/(dashboard)/orders/[id]/MergeOrderDialog.tsx',
      'utf8',
    )
    expect(dialog).toContain('catch (e)')
    expect(dialog).toContain('合并失败，两单未做任何改动')
    expect(dialog).toContain('不阻止合并')
    expect(dialog).toContain('后单子订单')
  })
})

describe('子订单（定制工单）合并计划', () => {
  const sub = (partial: Record<string, unknown> = {}) => ({
    id: 'sub-t',
    code: 'SUB-ORD-2026-0001-01',
    supplierId: 'sup-1',
    supplierName: '示例供应商',
    status: 'issued',
    amount: 20032,
    currency: 'CNY',
    expectedDelivery: '2027-01-20',
    notes: null,
    items: [
      { componentId: 'c1', allocatedQuantity: 20032, unitPriceIncTax: 1, notes: null },
    ],
    ...partial,
  }) as never
  const srcSub = (partial: Record<string, unknown> = {}) =>
    sub({
      id: 'sub-s',
      code: 'SUB-ORD-2026-0002-01',
      amount: 10048,
      expectedDelivery: '2027-01-10',
      items: [
        { componentId: 'c2', allocatedQuantity: 10048, unitPriceIncTax: 1, notes: null },
      ],
      ...partial,
    })

  it('同供应商同游戏已确认子订单合并：套数相加、金额按单价重算、状态保留确认、合同草稿重生成', async () => {
    const { planSubContractMerge } = await import('@/lib/order-merge')
    const plan = planSubContractMerge([sub()], [srcSub()], { c2: 'c1' }, { c1: 'Country' })
    expect(plan.pairs).toHaveLength(1)
    expect(plan.pairs[0].mergedItems[0].allocatedQuantity).toBe(30080)
    expect(plan.pairs[0].amount).toBe(30080)
    expect(plan.pairs[0].status).toBe('issued')
    expect(plan.pairs[0].expectedDelivery).toBe('2027-01-10')
    expect(plan.lines.join()).toContain('合同草稿按合并后数量金额重新生成')
    expect(plan.lines.join()).toContain('不可拆回')
    expect(plan.migratedSourceIds).toEqual([])
  })

  it('草稿并入已确认：状态不回退；单价不全时金额相加', async () => {
    const { planSubContractMerge } = await import('@/lib/order-merge')
    const plan = planSubContractMerge(
      [sub({ items: [{ componentId: 'c1', allocatedQuantity: 100, unitPriceIncTax: null, notes: null }], amount: 500 })],
      [srcSub({ status: 'draft', amount: 250, items: [{ componentId: 'c2', allocatedQuantity: 50, unitPriceIncTax: null, notes: null }] })],
      { c2: 'c1' },
      { c1: 'Country' },
    )
    expect(plan.pairs[0].status).toBe('issued')
    expect(plan.pairs[0].amount).toBe(750)
    expect(plan.lines.join()).toContain('确认记录保留')
  })

  it('同部件单价不同默认不混算：保留两张迁移并警告', async () => {
    const { planSubContractMerge } = await import('@/lib/order-merge')
    const plan = planSubContractMerge(
      [sub()],
      [srcSub({ items: [{ componentId: 'c2', allocatedQuantity: 10048, unitPriceIncTax: 1.2, notes: null }] })],
      { c2: 'c1' },
      { c1: 'Country' },
    )
    expect(plan.pairs).toEqual([])
    expect(plan.migratedSourceIds).toEqual(['sub-s'])
    expect(plan.warnings.join()).toContain('单价不同')
    expect(plan.lines.join()).toContain('不合并，迁移到保留单')
  })

  it('不同供应商不合并只迁移；已交付不合并', async () => {
    const { planSubContractMerge } = await import('@/lib/order-merge')
    const diff = planSubContractMerge(
      [sub()],
      [srcSub({ supplierId: 'sup-2', supplierName: '另一供应商' })],
      { c2: 'c1' },
      { c1: 'Country' },
    )
    expect(diff.pairs).toEqual([])
    expect(diff.migratedSourceIds).toEqual(['sub-s'])
    const delivered = planSubContractMerge(
      [sub({ status: 'delivered' })],
      [srcSub()],
      { c2: 'c1' },
      { c1: 'Country' },
    )
    expect(delivered.pairs).toEqual([])
    expect(delivered.warnings.join()).toContain('已交付')
  })

  it('服务端执行子订单合并：作废留痕、付款/锁定指针迁移、审计；订纸合并为汇总工单', () => {
    const server = readFileSync('src/server/order-merge.ts', 'utf8')
    expect(server).toContain('planSubContractMerge')
    expect(server).toContain('UPDATE erp.payment_allocations SET sub_contract_id')
    expect(server).toContain('subcontract_artwork_locks')
    expect(server).toContain('已合并到子订单')
    expect(server).toContain('订纸合并为保留单汇总工单')
    const dialog = readFileSync(
      'src/app/(dashboard)/orders/[id]/MergeOrderDialog.tsx',
      'utf8',
    )
    expect(dialog).toContain('subContractPlan.lines')
    expect(dialog).toContain('不可拆回')
  })
})

describe('合并后数量刷新与存量补救', () => {
  const comp = [{ componentId: 'card1', productName: 'Country', sets: 30080 }]
  it('存量：子订单分配旧套数修复到合并后30080，订纸已确认过期刷新，作废工单不参与', () => {
    const plan = planMergedQuantityRepair({
      components: comp,
      subAllocations: [{
        itemId: 'i1', subContractId: 's1', subCode: 'SUB-1', status: 'issued',
        componentId: 'card1', allocatedQuantity: 20032, unitPriceIncTax: 1.5,
      }],
      paperOrders: [
        { id: 'p1', code: '20261222-1', status: 'confirmed', componentId: 'card1', orderSets: 20032, isStale: true },
        { id: 'p2', code: '20261222-2', status: 'cancelled', componentId: 'card1', orderSets: 10048, isStale: true },
      ],
    })
    expect(plan.subFixes).toEqual([expect.objectContaining({ from: 20032, to: 30080 })])
    expect(plan.paperRefreshIds).toEqual(['p1'])
    expect(plan.lines.join(' ')).toContain('30080')
  })
  it('已一致不修复；多张分配/已交付/已下单订纸只警告不自动改', () => {
    const ok = planMergedQuantityRepair({
      components: comp,
      subAllocations: [{
        itemId: 'i1', subContractId: 's1', subCode: 'SUB-1', status: 'issued',
        componentId: 'card1', allocatedQuantity: 30080, unitPriceIncTax: null,
      }],
      paperOrders: [{ id: 'p1', code: 'P1', status: 'confirmed', componentId: 'card1', orderSets: 30080, isStale: false }],
    })
    expect(ok.subFixes).toHaveLength(0)
    expect(ok.paperRefreshIds).toHaveLength(0)
    const warn = planMergedQuantityRepair({
      components: comp,
      subAllocations: [
        { itemId: 'i1', subContractId: 's1', subCode: 'SUB-1', status: 'delivered', componentId: 'card1', allocatedQuantity: 10048, unitPriceIncTax: null },
        { itemId: 'i2', subContractId: 's2', subCode: 'SUB-2', status: 'issued', componentId: 'card1', allocatedQuantity: 10048, unitPriceIncTax: null },
      ],
      paperOrders: [{ id: 'p1', code: 'P1', status: 'ordered', componentId: 'card1', orderSets: 20032, isStale: true }],
    })
    expect(warn.subFixes).toHaveLength(0)
    expect(warn.paperRefreshIds).toHaveLength(0)
    expect(warn.warnings.length).toBeGreaterThanOrEqual(2)
  })
  it('作废订纸展示标作废时数量，不误导为合并后数量', () => {
    expect(paperOrderQuantityLabel({ status: 'cancelled', orderSets: 10048, cardsPerSet: 151 }))
      .toContain('作废时数量 10,048 套')
    expect(paperOrderQuantityLabel({ status: 'confirmed', orderSets: 30080, cardsPerSet: 151 }))
      .toBe('30,080 套 × 151 张')
  })
  it('接线：合并执行刷新已确认订纸，存量一键修复入口与作废标注存在', () => {
    const server = readFileSync('src/server/order-merge.ts', 'utf8')
    const gen = readFileSync('src/server/paper-order-generation.ts', 'utf8')
    const panel = readFileSync('src/app/(dashboard)/orders/[id]/OrderPaperOrdersPanel.tsx', 'utf8')
    const paperPanel = readFileSync('src/app/(dashboard)/paper-orders/[id]/PaperOrderActionsPanel.tsx', 'utf8')
    expect(server).toContain('refreshConfirmed: true')
    expect(server).toContain('repairMergedOrderQuantities')
    expect(gen).toContain("input.refreshConfirmed && existing.status === 'confirmed'")
    expect(gen).toContain('已确认/已下单不再标过期提示核对')
    expect(panel).toContain('一键按合并后套数刷新')
    expect(panel).toContain('已作废留痕（数量为作废时快照）')
    expect(paperPanel).toContain('paperOrderQuantityLabel')
  })
})

describe('一键修复 SQL 参数类型与过期口径', () => {
  it('concat_ws 参数显式 cast：variadic any 无法推断 $2 类型是报错根因', () => {
    const server = readFileSync('src/server/order-merge.ts', 'utf8')
    expect(server).toContain('$2::text)')
    expect(server).not.toMatch(/concat_ws\(E'\\n', nullif\(trim\(notes\), ''\),\s*\$2\)/)
    expect(server).toContain('allocated_quantity = $2::integer')
    expect(server).toContain('amount = $2::numeric')
    expect(server).toContain('amount + $2::numeric')
    expect(server).toContain('onlyComponentIds: plan.paperRefreshComponentIds')
    expect(server).toContain('mergedProductNames')
  })
  it('过期口径：只数合并过期，作废与 OG 规格过期不算', () => {
    expect(isMergeStalePaperOrder({ status: 'confirmed', isStale: true, staleReason: '订单 ORD-2026-0010 已合并到 ORD-2026-0005，订纸合并为本汇总工单' })).toBe(true)
    expect(isMergeStalePaperOrder({ status: 'cancelled', isStale: true, staleReason: '订单已合并到 ORD-2026-0005，本工单作废留痕' })).toBe(false)
    expect(isMergeStalePaperOrder({ status: 'confirmed', isStale: true, staleReason: '订单卡牌套数/规格已变化，工单未自动修改' })).toBe(false)
    expect(isMergeStalePaperOrder({ status: 'confirmed', isStale: false, staleReason: null })).toBe(false)
  })
  it('只修复合并游戏 Country，OG 分配与订纸不动', () => {
    const plan = planMergedQuantityRepair({
      mergedProductNames: ['Country'],
      components: [
        { componentId: 'card1', productName: 'Country', sets: 30080 },
        { componentId: 'card2', productName: 'OG', sets: 8964 },
      ],
      subAllocations: [
        { itemId: 'i1', subContractId: 's1', subCode: 'SUB-1', status: 'issued', componentId: 'card1', allocatedQuantity: 20032, unitPriceIncTax: 1.5 },
        { itemId: 'i2', subContractId: 's2', subCode: 'SUB-2', status: 'issued', componentId: 'card2', allocatedQuantity: 8000, unitPriceIncTax: 1.5 },
      ],
      paperOrders: [
        { id: 'p1', code: 'P1', status: 'confirmed', componentId: 'card1', orderSets: 20032, isStale: true },
        { id: 'p2', code: 'P2', status: 'confirmed', componentId: 'card2', orderSets: 8000, isStale: true },
      ],
    })
    expect(plan.subFixes.map((f) => f.itemId)).toEqual(['i1'])
    expect(plan.paperRefreshIds).toEqual(['p1'])
    expect(plan.paperRefreshComponentIds).toEqual(['card1'])
  })
})

describe('合并后未分配补分配到同一工厂', () => {
  const sub = (partial: Record<string, unknown> = {}) => ({
    id: 'sub-t', code: 'SUB-T', supplierId: 'sup-1', supplierName: '工厂甲',
    status: 'issued', amount: 20032, currency: 'CNY', expectedDelivery: null, notes: null,
    items: [{ componentId: 'c1', allocatedQuantity: 20032, unitPriceIncTax: 1, notes: null }],
    ...partial,
  }) as never

  it('后单没拆子订单：新增10048套全部分配到保留单同一工厂，未分配归零金额重算', async () => {
    const { planSubContractMerge } = await import('@/lib/order-merge')
    const plan = planSubContractMerge([sub()], [], { c2: 'c1' }, { c1: 'Country' }, { c1: 30080 })
    expect(plan.pairs).toEqual([])
    expect(plan.allocationTopUps).toEqual([
      expect.objectContaining({ subContractId: 'sub-t', from: 20032, to: 30080, appliedViaPair: false }),
    ])
    expect(plan.lines.join()).toContain('未分配 10048 套全部分配到同一工厂')
    expect(plan.lines.join()).toContain('未分配归零')
  })

  it('后单只分配一部分且同工厂合并：补分配并入合并对数量金额，不重复加量', async () => {
    const { planSubContractMerge } = await import('@/lib/order-merge')
    const src = sub({
      id: 'sub-s', code: 'SUB-S', amount: 5000,
      items: [{ componentId: 'c2', allocatedQuantity: 5000, unitPriceIncTax: 1, notes: null }],
    })
    const plan = planSubContractMerge([sub()], [src], { c2: 'c1' }, { c1: 'Country' }, { c1: 30080 })
    expect(plan.pairs[0].mergedItems[0].allocatedQuantity).toBe(30080)
    expect(plan.pairs[0].amount).toBe(30080)
    expect(plan.allocationTopUps).toEqual([
      expect.objectContaining({ from: 25032, to: 30080, appliedViaPair: true }),
    ])
  })

  it('多工厂按原比例补分配，合计严格等于合并套数；已交付只警告', async () => {
    const { planSubContractMerge, distributeAllocationShortfall } = await import('@/lib/order-merge')
    expect(distributeAllocationShortfall([6000, 4000], 10001)).toEqual([6001, 4000])
    const a = sub({ items: [{ componentId: 'c1', allocatedQuantity: 6000, unitPriceIncTax: 1, notes: null }], amount: 6000 })
    const b = sub({
      id: 'sub-b', code: 'SUB-B', supplierId: 'sup-2', supplierName: '工厂乙', amount: 4000,
      items: [{ componentId: 'c1', allocatedQuantity: 4000, unitPriceIncTax: 1, notes: null }],
    })
    const plan = planSubContractMerge([a, b], [], { c2: 'c1' }, { c1: 'Country' }, { c1: 20001 })
    expect(plan.allocationTopUps.map((t) => t.to)).toEqual([12001, 8000])
    expect(plan.allocationTopUps.reduce((s, t) => s + t.to, 0)).toBe(20001)
    expect(plan.lines.join()).toContain('按原分配比例补分配到多工厂')
    const delivered = planSubContractMerge(
      [sub({ status: 'delivered' })], [], { c2: 'c1' }, { c1: 'Country' }, { c1: 30080 },
    )
    expect(delivered.allocationTopUps).toEqual([])
    expect(delivered.warnings.join()).toContain('已交付')
  })

  it('存量一键修复：多工厂未分配按原比例补，单工厂全补，未分配归零', () => {
    const multi = planMergedQuantityRepair({
      mergedProductNames: ['Country'],
      components: [{ componentId: 'card1', productName: 'Country', sets: 30080 }],
      subAllocations: [
        { itemId: 'i1', subContractId: 's1', subCode: 'SUB-1', status: 'issued', componentId: 'card1', allocatedQuantity: 12000, unitPriceIncTax: 1 },
        { itemId: 'i2', subContractId: 's2', subCode: 'SUB-2', status: 'issued', componentId: 'card1', allocatedQuantity: 8032, unitPriceIncTax: 1 },
      ],
      paperOrders: [],
    })
    expect(multi.subFixes.map((f) => f.to)).toEqual([18019, 12061])
    expect(multi.subFixes.reduce((s, f) => s + f.to, 0)).toBe(30080)
    expect(multi.lines.join()).toContain('未分配归零')
    const single = planMergedQuantityRepair({
      mergedProductNames: ['Country'],
      components: [{ componentId: 'card1', productName: 'Country', sets: 30080 }],
      subAllocations: [
        { itemId: 'i1', subContractId: 's1', subCode: 'SUB-1', status: 'issued', componentId: 'card1', allocatedQuantity: 20032, unitPriceIncTax: 1 },
      ],
      paperOrders: [],
    })
    expect(single.subFixes[0]).toEqual(expect.objectContaining({ from: 20032, to: 30080 }))
    expect(single.lines.join()).toContain('全部分配到同一工厂')
  })

  it('接线：服务端传合并后套数、补分配落库重算金额并审计', () => {
    const server = readFileSync('src/server/order-merge.ts', 'utf8')
    expect(server).toContain('combinedComponentSets(target, plan)')
    expect(server).toContain('allocationTopUps')
    expect(server).toContain('未分配套数全部分配到本子订单（同一工厂）')
    expect(server).toContain('if (topUp.appliedViaPair) continue')
  })
})
