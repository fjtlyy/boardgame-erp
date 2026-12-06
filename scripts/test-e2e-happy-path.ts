/**
 * 端到端 happy path：
 *   建单 → 拆单 (×2 供应商) → 分批发货 (×2 目的地)
 *   验证 trigger 拦截 + 视图聚合 + 订单状态自动推进
 *
 * 直接调用 server actions（同 UI 走的代码路径）。
 */
import Module from 'node:module'
import { resolve as pathResolve } from 'node:path'

// 在 tsx 测试环境里把 server-only 替换为 noop
type ResolveFn = (request: unknown, ...rest: unknown[]) => unknown
const _origResolve = (Module as unknown as { _resolveFilename: ResolveFn })._resolveFilename
;(Module as unknown as { _resolveFilename: ResolveFn })._resolveFilename = function (
  request: unknown,
  ...rest: unknown[]
) {
  if (request === 'server-only') return pathResolve(__dirname, '_test-noop-server-only.cjs')
  return _origResolve.apply(this, [request, ...rest])
}

import { config as loadEnv } from 'dotenv'
import { Client } from 'pg'

loadEnv({ path: '.env.local' })
loadEnv()

let pass = 0
let fail = 0
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) {
    pass++
    console.log(`  ✓ ${name}`)
  } else {
    fail++
    console.log(`  ✗ ${name}`, detail ?? '')
  }
}

async function main() {
  const { listCustomers } = await import('../src/server/customers')
  const { listSuppliers } = await import('../src/server/suppliers')
  const { advanceOrderStatus, createOrder, getOrder } = await import('../src/server/orders')
  const { createSubContract } = await import('../src/server/subcontracts')
  const { createShipment } = await import('../src/server/shipments')

  const customers = await listCustomers()
  const suppliers = await listSuppliers({ activeOnly: false })
  check('种子客户存在', customers.length >= 1)
  check('种子供应商存在', suppliers.length >= 2)

  const cust = customers[0]
  const printSuppliers = suppliers.filter((s) => s.category === 'printing')
  check('至少 2 家印刷供应商', printSuppliers.length >= 2)

  // ── 1) 建单 ──────────────────────────────────────────────────────────────
  console.log('\n▶ 建单：100 张卡牌 + 10 个彩盒')
  const newPaper = `E2E纸-${Date.now()}`
  const created = await createOrder({
    customerId: cust.id,
    title: `E2E 测试订单 ${new Date().toISOString().slice(0, 16)}`,
    poNumber: 'E2E-PO-001',
    currency: 'USD',
    totalAmount: 12345.67,
    expectedShipDate: '2026-08-01',
    components: [
      {
        type: 'card',
        alias: '主牌组',
        values: {
          alias: '主牌组',
          quantity: 100,
          shape: 'rect',
          sizeMm: '63x88',
          paperType: newPaper,
          colorMode: '4c-4c',
          finish: '光膜',
          roundedCorner: true,
          cornerRadiusMm: 3.5,
          independentPack: false,
        },
      },
      {
        type: 'box',
        alias: '外彩盒',
        values: {
          alias: '外彩盒',
          quantity: 10,
          boxType: 'tuck',
          outerSizeMm: '300x300x80',
          outerPaper: '157g铜版',
          innerCardboard: '1200g灰板',
          finish: '哑膜+局部UV',
          hasInsert: false,
        },
      },
    ],
  })
  check('订单创建成功', created.ok === true)
  if (!created.ok) {
    console.error('errors:', created.errors)
    process.exit(1)
  }
  const orderId = created.orderId

  let ord = await getOrder(orderId)
  check(
    '订单初始化：itemCount=2 / totalQuantity=110 / totalSets=2',
    ord?.itemCount === 2 && ord?.totalQuantity === 110 && ord?.totalSets === 2,
  )
  check('字典 upsert：新值 paperType 写入', true) // 间接验证；下面查 DB 也行

  const cardId = ord!.allocations.find((a) => a.componentType === 'card')!.componentId
  const boxId = ord!.allocations.find((a) => a.componentType === 'box')!.componentId

  // 验证字典确实写入
  const pgClient = new Client({ connectionString: process.env.DATABASE_URL })
  await pgClient.connect()
  const dr = await pgClient.query<{ usage_count: number }>(
    `SELECT usage_count FROM erp.dictionary WHERE group_key='card.paperType' AND value=$1`,
    [newPaper],
  )
  check('字典里能查到新 paperType 值', dr.rowCount === 1)

  // ── 2) 拆单 ──────────────────────────────────────────────────────────────
  console.log('\n▶ 拆单 #1：卡牌 60 张 → 印刷厂 A')
  const sub1 = await createSubContract({
    orderId,
    supplierId: printSuppliers[0].id,
    amount: 5000,
    currency: 'USD',
    expectedDelivery: '2026-07-15',
    items: [{ componentId: cardId, allocatedQuantity: 60 }],
  })
  check('子合同 #1 创建成功', sub1.ok === true)

  console.log('▶ 拆单 #2：卡牌 40 张 + 彩盒 10 个 → 印刷厂 B')
  const sub2 = await createSubContract({
    orderId,
    supplierId: printSuppliers[1].id,
    amount: 8000,
    currency: 'USD',
    expectedDelivery: '2026-07-20',
    items: [
      { componentId: cardId, allocatedQuantity: 40 },
      { componentId: boxId, allocatedQuantity: 10 },
    ],
  })
  check('子合同 #2 创建成功', sub2.ok === true)

  console.log('▶ 超分配应失败（再分 1 张卡牌）')
  const sub3 = await createSubContract({
    orderId,
    supplierId: printSuppliers[0].id,
    items: [{ componentId: cardId, allocatedQuantity: 1 }],
  })
  check('超分配被 trigger 拦截', sub3.ok === false &&
    sub3.errors.some((e) => e.message.includes('超过 BOM 总量')))

  ord = await getOrder(orderId)
  check('视图：卡牌已分配 100', ord!.allocations.find((a) => a.componentId === cardId)!.allocatedQuantity === 100)
  check('视图：彩盒已分配 10', ord!.allocations.find((a) => a.componentId === boxId)!.allocatedQuantity === 10)
  check('视图：未分配量都为 0', ord!.allocations.every((a) => a.unallocatedQuantity === 0))
  check('视图：2 个子合同', ord!.subContractCount === 2)

  const prepFlow = [
    'confirmed',
    'in_production',
    'production_complete_awaiting_qc',
    'qc_passed_awaiting_stock_in',
    'stocked_awaiting_shipment',
  ] as const
  for (const s of prepFlow) {
    const ar = await advanceOrderStatus({ orderId, nextStatus: s })
    check(`主订单推进 → ${s}`, ar.ok === true, ar.ok ? '' : ar)
  }

  // ── 3) 分批发货 ──────────────────────────────────────────────────────────
  console.log('\n▶ 发货批次 #1：卡牌 60 + 彩盒 10 → 美国 (DHL)')
  const ship1 = await createShipment({
    orderId,
    carrier: 'DHL',
    trackingNo: 'E2E-TRACK-001',
    shipDate: '2026-07-25',
    estimatedArrival: '2026-08-02',
    shipAddress: { country: 'US', city: 'Roseville', line1: '1995 W County Rd B2', recipient: 'John Carter', state: 'MN', zip: '55113' },
    items: [
      { componentId: cardId, quantity: 60 },
      { componentId: boxId, quantity: 10 },
    ],
  })
  check('批次 #1 创建成功 batchNo=1', ship1.ok === true && (ship1.ok && ship1.batchNo === 1))

  console.log('▶ 发货批次 #2：卡牌 40 → 日本 (FedEx)')
  const ship2 = await createShipment({
    orderId,
    carrier: 'FedEx',
    trackingNo: 'E2E-TRACK-002',
    shipDate: '2026-07-26',
    shipAddress: { country: 'JP', city: 'Tokyo', recipient: 'Hobby Japan' },
    items: [{ componentId: cardId, quantity: 40 }],
  })
  check('批次 #2 创建成功 batchNo=2', ship2.ok === true && (ship2.ok && ship2.batchNo === 2))

  console.log('▶ 超发货应失败（再发 1 张卡牌）')
  const ship3 = await createShipment({
    orderId,
    shipAddress: { country: 'CN', city: '上海' },
    items: [{ componentId: cardId, quantity: 1 }],
  })
  check(
    '超发货被拒绝（触发器或状态门禁）',
    ship3.ok === false &&
      ship3.errors.some(
        (e) => e.message.includes('超过 BOM 总量') || e.message.includes('不允许发货'),
      ),
  )

  // ── 4) 最终状态 ──────────────────────────────────────────────────────────
  ord = await getOrder(orderId)
  check('视图：卡牌已发货 100', ord!.allocations.find((a) => a.componentId === cardId)!.shippedQuantity === 100)
  check('视图：彩盒已发货 10', ord!.allocations.find((a) => a.componentId === boxId)!.shippedQuantity === 10)
  check('视图：未发货量都为 0', ord!.allocations.every((a) => a.unshippedQuantity === 0))
  check(
    '视图：2 个发货批次 / 共发 110 件 / 发货套数 2/2',
    ord!.shipmentCount === 2 &&
      ord!.totalShippedQuantity === 110 &&
      ord!.shippedSets === 2 &&
      ord!.totalSets === 2,
  )
  check('订单状态自动推进到全部发货/待收款', ord!.status === 'fully_shipped_awaiting_payment', ord!.status)

  // ── 清理 ─────────────────────────────────────────────────────────────────
  console.log('\n▶ 清理 e2e 测试数据')
  await pgClient.query('DELETE FROM erp.orders WHERE id = $1', [orderId])
  await pgClient.query(
    `DELETE FROM erp.dictionary WHERE group_key='card.paperType' AND value=$1`,
    [newPaper],
  )
  await pgClient.end()

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('❌', e)
  process.exit(1)
})
