/**
 * 创建一份"已部分发货"的演示订单，便于打开 UI 看效果。
 *   - 100 张卡牌 + 10 个彩盒
 *   - 拆给两家印刷厂
 *   - 第 1 批：60 卡 + 10 盒 → 美国
 *   - 不再发货 → 状态停在 partially_shipped
 *
 *   pnpm tsx scripts/seed-demo-order.ts
 */
import Module from 'node:module'
import { resolve as pathResolve } from 'node:path'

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
loadEnv({ path: '.env.local' })
loadEnv()

async function main() {
  const { listCustomers } = await import('../src/server/customers')
  const { listSuppliers } = await import('../src/server/suppliers')
  const { advanceOrderStatus, createOrder } = await import('../src/server/orders')
  const { createSubContract } = await import('../src/server/subcontracts')
  const { createShipment } = await import('../src/server/shipments')

  const customers = await listCustomers()
  const suppliers = await listSuppliers({ activeOnly: false })
  const cust = customers[0]
  const printers = suppliers.filter((s) => s.category === 'printing')

  const created = await createOrder({
    customerId: cust.id,
    title: 'DEMO · 桌游量产 - 限定版',
    poNumber: 'DEMO-PO-001',
    currency: 'USD',
    totalAmount: 18800,
    expectedShipDate: '2026-09-01',
    components: [
      {
        type: 'card',
        alias: '主牌组',
        values: {
          alias: '主牌组',
          quantity: 100,
          shape: 'rect',
          sizeMm: '63x88',
          paperType: '300g黑芯纸',
          colorMode: '4c-4c',
          finish: '哑膜+局部UV',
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
          boxType: 'magnetic',
          outerSizeMm: '320x320x60',
          innerSizeMm: '316x316x56',
          outerPaper: '157g铜版',
          innerCardboard: '1500g灰板',
          finish: '哑膜+局部UV',
          hasInsert: true,
          insertType: 'eva',
          insertNote: '中央放主牌组，左侧放说明书',
        },
      },
    ],
  })
  if (!created.ok) {
    console.error('createOrder 失败：', created.errors)
    process.exit(1)
  }
  console.log(`✓ 建单：${created.orderCode}  (id=${created.orderId})`)

  const cardId = (await (await import('../src/server/orders')).getOrder(created.orderId))!.allocations
    .find((a) => a.componentType === 'card')!.componentId
  const boxId = (await (await import('../src/server/orders')).getOrder(created.orderId))!.allocations
    .find((a) => a.componentType === 'box')!.componentId

  const sub1 = await createSubContract({
    orderId: created.orderId,
    supplierId: printers[0].id,
    amount: 6500,
    expectedDelivery: '2026-08-15',
    items: [{ componentId: cardId, allocatedQuantity: 60 }],
  })
  if (!sub1.ok) throw new Error(JSON.stringify(sub1.errors))
  console.log(`✓ 拆单 #1：${sub1.subContractCode}`)

  const sub2 = await createSubContract({
    orderId: created.orderId,
    supplierId: printers[1].id,
    amount: 11200,
    expectedDelivery: '2026-08-20',
    items: [
      { componentId: cardId, allocatedQuantity: 40 },
      { componentId: boxId, allocatedQuantity: 10 },
    ],
  })
  if (!sub2.ok) throw new Error(JSON.stringify(sub2.errors))
  console.log(`✓ 拆单 #2：${sub2.subContractCode}`)

  const prepFlow = [
    'confirmed',
    'in_production',
    'production_complete_awaiting_qc',
    'qc_passed_awaiting_stock_in',
    'stocked_awaiting_shipment',
  ] as const
  for (const s of prepFlow) {
    const ar = await advanceOrderStatus({ orderId: created.orderId, nextStatus: s })
    if (!ar.ok) throw new Error(JSON.stringify(ar.errors))
    console.log(`✓ 状态 → ${s}`)
  }

  const ship = await createShipment({
    orderId: created.orderId,
    carrier: 'DHL',
    trackingNo: 'DEMO-DHL-77777',
    shipDate: '2026-08-25',
    estimatedArrival: '2026-09-01',
    shipAddress: {
      country: 'US',
      state: 'MN',
      city: 'Roseville',
      line1: '1995 W County Rd B2',
      zip: '55113',
      recipient: 'John Carter',
      phone: '+1-651-555-0188',
    },
    items: [
      { componentId: cardId, quantity: 60 },
      { componentId: boxId, quantity: 10 },
    ],
  })
  if (!ship.ok) throw new Error(JSON.stringify(ship.errors))
  console.log(`✓ 发货 #${ship.batchNo}：${ship.shipmentCode}`)

  console.log(`\n→ 打开 http://localhost:3000/orders/${created.orderId} 查看`)
}

main().catch((e) => {
  console.error('❌', e)
  process.exit(1)
})
