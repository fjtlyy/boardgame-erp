import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  buildOrderProjection,
  summarizeOrderLines,
  unifiedProductSets,
} from '@/lib/order-projection'
import { groupAllocationsByProduct } from '@/lib/product-identity'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')
const migration = read('db/migrations/0053_order_line_projection.sql')
const projectionServer = read('src/server/order-projection.ts')
const createCore = read('src/server/order-create-core.ts')
const ordersServer = read('src/server/orders.ts')
const smartServer = read('src/server/smart-order-entry.ts')
const dqScript = read('scripts/check-product-data-quality.ts')

// 合成样本：两游戏多部件 + 一散件，结构等价真实多产品订单
const items = [
  { id: 'a-box', type: 'box', alias: '盒子', values: { quantity: 1 }, quantity: 1, productGroup: 'g1', productName: 'GAME-A', productSets: 9024, supplierId: 'sup-1' },
  { id: 'a-card', type: 'card', alias: '卡牌', values: { quantity: 54 }, quantity: 54, productGroup: 'g1', productName: 'GAME-A', productSets: 9024 },
  { id: 'a-manual', type: 'custom', alias: '规则书', values: { quantity: 1, kindLabel: '规则书' }, productGroup: 'g1', productName: 'GAME-A', productSets: 9024 },
  { id: 'b-box', type: 'box', alias: '盒子', values: { quantity: 1 }, productGroup: 'g2', productName: 'GAME-B', productSets: 8000 },
  { id: 'b-card', type: 'card', alias: '卡牌', values: { quantity: 30 }, productGroup: 'g2', productName: 'GAME-B', productSets: 8000 },
  { id: 'solo-dice', type: 'custom', alias: '骰子', values: { quantity: 200, kindLabel: '骰子' } },
]

describe('订单行投影构建', () => {
  it('按商品组分行、散件自成一行，部件总件数=单套用量×套数', () => {
    const lines = buildOrderProjection(items, { totalAmount: 12345 })
    expect(lines).toHaveLength(3)
    const a = lines[0]
    expect(a.productName).toBe('GAME-A')
    expect(a.sets).toBe(9024)
    expect(a.setsConflict).toBe(false)
    expect(a.components.map((c) => c.componentId)).toEqual(['a-box', 'a-card', 'a-manual'])
    expect(a.components[1].perSetQuantity).toBe(54)
    expect(a.components[1].quantity).toBe(54 * 9024)
    expect(a.components[2].kindCode).toBe('manual')
    expect(a.components[0].supplierId).toBe('sup-1')
    const solo = lines[2]
    expect(solo.productName).toBeNull()
    expect(solo.productId).toBeNull()
    expect(solo.sets).toBe(1)
    expect(solo.components[0].kindCode).toBe('dice')
    expect(solo.components[0].quantity).toBe(200)
  })

  it('多行订单行金额留空不分摊；单行订单等于总金额', () => {
    const multi = buildOrderProjection(items, { totalAmount: 12345 })
    expect(multi.every((l) => l.lineAmount === null)).toBe(true)
    const single = buildOrderProjection(items.slice(0, 3), { totalAmount: 999.5 })
    expect(single).toHaveLength(1)
    expect(single[0].lineAmount).toBe(999.5)
  })

  it('product_id 按归一化名匹配，查不到留空不猜', () => {
    const lines = buildOrderProjection(items, {
      productIdByNormalizedName: new Map([['game-a', 'prod-a']]),
    })
    expect(lines[0].productId).toBe('prod-a')
    expect(lines[1].productId).toBeNull()
  })

  it('套数统一口径：取最大值、不一致标冲突、无值=1', () => {
    expect(unifiedProductSets([8000, 8000])).toEqual({ sets: 8000, conflict: false })
    expect(unifiedProductSets([8000, 9000, null])).toEqual({ sets: 9000, conflict: true })
    expect(unifiedProductSets([null, undefined, 0])).toEqual({ sets: 1, conflict: false })
    const conflict = buildOrderProjection([
      { id: 'x1', type: 'box', values: { quantity: 1 }, productGroup: 'g', productName: 'G', productSets: 100 },
      { id: 'x2', type: 'card', values: { quantity: 10 }, productGroup: 'g', productName: 'G', productSets: 200 },
    ])
    expect(conflict[0].sets).toBe(200)
    expect(conflict[0].setsConflict).toBe(true)
  })

  it('同一商品两组不合并（分组按 productGroup，productId 只作身份）', () => {
    const lines = buildOrderProjection(
      [
        { id: 'p1', type: 'box', values: { quantity: 1 }, productGroup: 'g1', productName: 'GAME-A', productSets: 100 },
        { id: 'p2', type: 'box', values: { quantity: 1 }, productGroup: 'g2', productName: 'GAME-A', productSets: 200 },
      ],
      { productIdByNormalizedName: new Map([['game-a', 'prod-a']]) },
    )
    expect(lines).toHaveLength(2)
    expect(lines.map((l) => l.productId)).toEqual(['prod-a', 'prod-a'])
    expect(lines.map((l) => l.sets)).toEqual([100, 200])
  })
})

describe('按游戏统计汇总', () => {
  it('按 product_id 聚合改名不分裂，金额只计有依据行并报覆盖', () => {
    const rows = summarizeOrderLines([
      { productId: 'prod-a', productName: 'GAME-A', customerId: 'c1', orderId: 'o1', sets: 100, lineAmount: 1000 },
      { productId: 'prod-a', productName: 'GAME-A Deluxe', customerId: 'c1', orderId: 'o2', sets: 200, lineAmount: null },
      { productId: null, productName: '未知游戏', customerId: 'c1', orderId: 'o2', sets: 50, lineAmount: null },
    ])
    expect(rows[0].productId).toBe('prod-a')
    expect(rows[0].orderCount).toBe(2)
    expect(rows[0].totalSets).toBe(300)
    expect(rows[0].lineAmountTotal).toBe(1000)
    expect(rows[0].amountLineCount).toBe(1)
    expect(rows[0].lineCount).toBe(2)
    expect(rows[1].productId).toBeNull()
  })
})

describe('整商品外发分组带 productId', () => {
  it('分组保留投影 productId，散件为 null', () => {
    const groups = groupAllocationsByProduct(
      [
        { componentId: 'a-box', componentType: 'box', alias: '盒子', bomQuantity: 100, allocatedQuantity: 0, unallocatedQuantity: 100 },
        { componentId: 'solo', componentType: 'custom', alias: '骰子', bomQuantity: 10, allocatedQuantity: 0, unallocatedQuantity: 10 },
      ],
      {
        'a-box': { alias: '盒子', type: 'box', perSetQty: 1, productGroup: 'g1', productName: 'GAME-A', productId: 'prod-a' },
        solo: { alias: '骰子', type: 'custom', perSetQty: 1 },
      },
    )
    expect(groups[0].productId).toBe('prod-a')
    expect(groups[1].productId).toBeNull()
    expect(groups[1].isSolo).toBe(true)
  })
})

describe('迁移 0053 与接线', () => {
  it('投影表、重建函数、触发器、回填齐全', () => {
    expect(migration).toContain('CREATE TABLE IF NOT EXISTS erp.order_lines')
    expect(migration).toContain('CREATE TABLE IF NOT EXISTS erp.order_components')
    expect(migration).toContain('product_id      uuid REFERENCES erp.products')
    expect(migration).toContain('UNIQUE (order_id, product_group)')
    expect(migration).toContain('CREATE OR REPLACE FUNCTION erp.rebuild_order_projection')
    expect(migration).toContain('erp.normalize_product_name(g.product_name)')
    expect(migration).toContain('erp.aliases')
    expect(migration).toContain('merged_into_id')
    expect(migration).toContain('sets_conflict')
    expect(migration).toContain('COUNT(*) OVER () = 1 THEN v_total_amount')
    expect(migration).toContain('trg_orders_projection_sync')
    expect(migration).toContain('AFTER INSERT OR UPDATE OF components, customer_id, total_amount')
    expect(migration).toContain('trg_products_projection_merge_sync')
    expect(migration).toContain('PERFORM erp.rebuild_order_projection(r.id)')
    expect(migration).not.toContain('0034')
  })

  it('保存同事务同步、详情读投影、AI 历史优先投影、统计函数存在', () => {
    expect(createCore).toContain('syncOrderProjectionInTx(client, ins.rows[0].id)')
    expect(ordersServer).toContain('syncOrderProjectionInTx(client, data.orderId)')
    expect(ordersServer).toContain('productLines')
    expect(ordersServer).toContain('listOrderProductLines')
    expect(smartServer).toContain('findHistoryOrderIdsByProductNames')
    expect(projectionServer).toContain('listOrderLineStats')
    expect(projectionServer).toContain('json-fallback')
    expect(projectionServer).toContain("to_regclass('erp.order_lines')")
  })

  it('数据质量脚本含投影对账清单', () => {
    expect(dqScript).toContain('订单行投影（0053）')
    expect(dqScript).toContain('未匹配')
    expect(dqScript).toContain('投影与 JSON 部件数不一致')
    expect(dqScript).toContain('重复 component_id')
  })
})
