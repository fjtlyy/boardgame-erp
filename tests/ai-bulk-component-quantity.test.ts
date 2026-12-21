import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  findBulkQuantityHits,
  parseBulkComponentQuantity,
  quantityDistribution,
  scaleAllocatedPieces,
  type BulkOrderInput,
} from '@/lib/ai-bulk-component-quantity'
import { AiActionProposalSchema } from '@/lib/ai-actions'
import { findAiAction } from '@/lib/ai-control'
import { ASSISTANT_EXAMPLES } from '@/lib/dashboard-assistant'

// 合成客户/订单（结构对齐真实失败句，不含真实数据）
const ORDERS: BulkOrderInput[] = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    code: 'BG-2026-101',
    title: '示例游戏甲',
    status: 'draft',
    customerId: 'cust-a',
    customerName: '示例客户',
    totalSets: 1000,
    items: [
      { id: 'c1', type: 'card', alias: '主牌组', productName: '游戏甲', productGroup: 'g1', productSets: 1000, values: { quantity: 150 } },
      { id: 'b1', type: 'box', alias: '抽屉盒', productName: '游戏甲', productGroup: 'g1', productSets: 1000, values: { quantity: 1 } },
      { id: 'c2', type: 'card', alias: '主牌组', productName: '游戏乙', productGroup: 'g2', productSets: 500, values: { quantity: 54 } },
    ],
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    code: 'BG-2026-102',
    title: '示例游戏丙',
    status: 'confirmed',
    customerId: 'cust-a',
    customerName: '示例客户',
    totalSets: 2000,
    items: [
      { id: 'c3', type: 'card', alias: '主牌组', productName: '游戏丙', productGroup: 'g3', productSets: 2000, values: { quantity: 150 } },
    ],
  },
  {
    id: '33333333-3333-4333-8333-333333333333',
    code: 'BG-2026-103',
    title: '已取消单',
    status: 'cancelled',
    customerId: 'cust-a',
    customerName: '示例客户',
    totalSets: 100,
    items: [
      { id: 'c4', type: 'card', productName: '游戏丁', productGroup: 'g4', productSets: 100, values: { quantity: 150 } },
    ],
  },
  {
    id: '44444444-4444-4444-8444-444444444444',
    code: 'BG-2026-201',
    title: '其他客户单',
    status: 'draft',
    customerId: 'cust-b',
    customerName: '另一客户',
    totalSets: 800,
    items: [
      { id: 'c5', type: 'card', productName: '游戏戊', productGroup: 'g5', productSets: 800, values: { quantity: 150 } },
    ],
  },
]

describe('批量改卡牌张数解析（真实失败句回归）', () => {
  it('原句结构：客户所有订单旗下，卡牌 150 张全部改成 151 张', () => {
    const req = parseBulkComponentQuantity('示例客户 所有订单旗下，卡牌 150 张的全部改成 151 张。')
    expect(req).toEqual({
      customerHint: '示例客户',
      orderCodeHint: null,
      componentKind: 'card',
      oldQuantity: 150,
      newQuantity: 151,
    })
  })

  it('变体：无客户简写 / 把客户订单里 / 统一改为', () => {
    expect(parseBulkComponentQuantity('卡牌150张全部改151')).toMatchObject({
      customerHint: null,
      oldQuantity: 150,
      newQuantity: 151,
    })
    expect(
      parseBulkComponentQuantity('把示例客户订单里150张的卡牌改成151张'),
    ).toMatchObject({ customerHint: '示例客户', oldQuantity: 150, newQuantity: 151 })
    expect(
      parseBulkComponentQuantity('示例客户全部订单中说明书 1 本统一改为 2 本'),
    ).toMatchObject({ componentKind: 'manual', oldQuantity: 1, newQuantity: 2 })
  })

  it('旧值等于新值 / 无改动词不识别（不猜）', () => {
    expect(parseBulkComponentQuantity('卡牌 150 张全部改成 150 张')).toBeNull()
    expect(parseBulkComponentQuantity('查一下卡牌 150 张的订单')).toBeNull()
  })
})

describe('命中清单', () => {
  it('逐单逐游戏命中，取消单排除并计数，其他客户不在输入内不误改', () => {
    const req = parseBulkComponentQuantity('示例客户所有订单旗下，卡牌150张全部改151')!
    const mine = ORDERS.filter((o) => o.customerId === 'cust-a')
    const { hits, excludedTerminal } = findBulkQuantityHits(mine, req)
    expect(hits.map((h) => [h.orderCode, h.productName, h.oldTotal, h.newTotal])).toEqual([
      ['BG-2026-101', '游戏甲', 150_000, 151_000],
      ['BG-2026-102', '游戏丙', 300_000, 302_000],
    ])
    expect(excludedTerminal).toBe(1)
  })

  it('无命中时分布供纠正', () => {
    const mine = ORDERS.filter((o) => o.customerId === 'cust-a')
    expect(quantityDistribution(mine, 'card')).toEqual([
      { quantity: 54, componentCount: 1, orderCount: 1 },
      { quantity: 150, componentCount: 2, orderCount: 2 },
    ])
  })
})

describe('确认卡与权限登记', () => {
  it('注册表为管理员确认，staff 被拒', () => {
    const action = findAiAction('order.bulk_update_component_quantity')!
    expect(action.permission).toBe('admin')
    expect(action.confirmTier).toBe('admin_confirm')
    expect(action.connected).toBe(true)
  })

  it('确认卡 schema 接受批量载荷且 adminOnly 固定 true', () => {
    const parsed = AiActionProposalSchema.safeParse({
      type: 'bulk_update_component_quantity',
      title: '批量改卡牌每套数量 · 示例客户',
      summary: '示例客户全部订单：卡牌 150 → 151 张/套',
      diff: [{ label: '范围', before: null, after: '命中 2 单 2 个卡牌部件' }],
      adminOnly: true,
      missing: [],
      payload: {
        customerId: '55555555-5555-4555-8555-555555555555',
        customerName: '示例客户',
        componentKind: 'card',
        oldQuantity: 150,
        newQuantity: 151,
        originalText: '示例客户所有订单旗下，卡牌150张全部改151',
        hits: [
          {
            orderId: ORDERS[0].id,
            orderCode: ORDERS[0].code,
            componentId: 'c1',
            productName: '游戏甲',
            sets: 1000,
            status: 'draft',
          },
        ],
      },
    })
    expect(parsed.success).toBe(true)
  })

  it('帮助示例含批量句式；迁移 0056 登记动作类型', () => {
    expect(ASSISTANT_EXAMPLES.some((e) => e.includes('150 张的全部改成 151 张'))).toBe(true)
    const sql = readFileSync(
      join(process.cwd(), 'db/migrations/0056_ai_bulk_component_quantity.sql'),
      'utf8',
    )
    expect(sql).toContain('bulk_update_component_quantity')
    expect(sql).not.toContain('0034')
  })

  it('服务端执行整批事务且确认前预览不写库（源码护栏）', () => {
    const server = readFileSync(
      join(process.cwd(), 'src/server/ai-bulk-component-quantity.ts'),
      'utf8',
    )
    expect(server).toContain('withTransaction')
    expect(server).toContain('FOR UPDATE')
    expect(server).toContain('整批未修改')
    const preview = server.slice(
      server.indexOf('buildBulkQuantityPreview'),
      server.indexOf('executeBulkQuantityUpdate'),
    )
    expect(preview).not.toContain('UPDATE erp.orders')
    const executor = readFileSync(join(process.cwd(), 'src/server/mobile-actions.ts'), 'utf8')
    expect(executor).toContain("action.type === 'bulk_update_component_quantity'")
    expect(executor).toContain('await requireAdmin()')
  })
})

describe('scaleAllocatedPieces 子合同分配跟随每套量', () => {
  it('151→152 时套数不变', () => {
    expect(scaleAllocatedPieces(9024 * 151, 151, 152)).toBe(9024 * 152)
    expect(scaleAllocatedPieces(9024 * 151, 151, 150)).toBe(9024 * 150)
  })
})
