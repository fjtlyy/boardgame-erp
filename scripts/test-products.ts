/**
 * 商品（Product）层测试：
 *   - createOrder 写入带 productGroup/productName 的 components
 *   - 商品库 erp.products 自动 upsert（首次插入、再次提交时更新 + usage_count++；模板已退役停写）
 *   - bom_total_quantity 按商品组取套数（不再是配件 quantity 之和）
 *   - dictionary 自动收集 product_name
 *   - 整套发货：一个 group 的输入套数应被 fan-out 到该 group 所有 component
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
import { Client } from 'pg'

loadEnv({ path: '.env.local' })
loadEnv()

let pass = 0
let fail = 0
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name}`, detail ?? '') }
}

async function main() {
  const { listCustomers } = await import('../src/server/customers')
  const { advanceOrderStatus, createOrder, getOrder } = await import('../src/server/orders')
  const { createShipment } = await import('../src/server/shipments')
  const { listProductTemplates, getProductTemplate } = await import('../src/server/products')
  const { listDictionary } = await import('../src/server/dictionary')

  const customers = await listCustomers()
  if (customers.length === 0) throw new Error('需要先 seed 客户')
  const cust = customers[0]
  const productName = `测试卡特岛-${Date.now()}`
  const extraDeleteOrderIds: string[] = []

  // ── 1) 第一次建单：1000 套卡特岛（盒+卡） + 散件 200 张卡 ─────────────────
  // 规则：quantity=单套用量，productSets=商品套数，总量=单套用量*套数
  console.log(`\n▶ 第一次建单：1000 套 ${productName}（盒+卡） + 200 张散件卡`)
  const groupA = 'p-A-' + Math.random().toString(36).slice(2, 8)

  const r1 = await createOrder({
    customerId: cust.id,
    title: `Product 测试-${Date.now()}`,
    components: [
      {
        type: 'box',
        alias: '主盒',
        productGroup: groupA,
        productName,
        productSets: 1000,
        values: {
          alias: '主盒',
          quantity: 1,
          boxType: 'tray-lid',
          outerSizeMm: '300x300x80',
          outerPaper: '157g铜版',
          innerCardboard: '1200g灰板',
          finish: '哑膜',
        },
      },
      {
        type: 'card',
        alias: '主牌组',
        productGroup: groupA,
        productName,
        productSets: 1000,
        values: {
          alias: '主牌组',
          quantity: 1,
          shape: 'rect',
          sizeMm: '63x88',
          paperType: '300g白卡',
          colorMode: '4c-4c',
          finish: '光膜',
          roundedCorner: true,
          cornerRadiusMm: 3.5,
          uvSpot: false,
          embossing: false,
        },
      },
      {
        type: 'card',
        alias: '散件附赠卡',
        values: {
          alias: '散件附赠卡',
          quantity: 200,
          shape: 'rect',
          sizeMm: '63x88',
          paperType: '300g白卡',
          colorMode: '4c-0c',
          finish: '哑膜',
          roundedCorner: false,
          uvSpot: false,
          embossing: false,
        },
      },
    ],
  })
  check('第一次订单创建成功', r1.ok === true, r1)
  if (!r1.ok) throw new Error('cannot continue')

  const order1 = await getOrder(r1.orderId)
  if (!order1) throw new Error('failed to read back order')

  // total_quantity 现为“件数总量”：
  //   盒：1 * 1000 = 1000
  //   卡：1 * 1000 = 1000
  //   散件卡：200 * 1 = 200
  //   合计 2200
  check(`订单 total_quantity = 2200（按单套用量×套数）`, order1.totalQuantity === 2200,
    `actual: ${order1.totalQuantity}`)
  check('item_count = 3（3 个配件实例）', order1.itemCount === 3, `actual: ${order1.itemCount}`)
  check('components.items 保留 productGroup', order1.components.items.every((it, idx) =>
    idx === 2 ? !it.productGroup : it.productGroup === groupA))
  check('components.items 保留 productName', order1.components.items.slice(0, 2).every((it) =>
    it.productName === productName))

  // 模板 upsert
  const tpl1 = await getProductTemplate(productName, cust.id)
  check('商品库已写入（模板退役兼容入口）', tpl1 !== null && tpl1.name === productName)
  check('商品库 components.length = 2', tpl1?.components.length === 2)
  check('商品库 usage_count = 1', tpl1?.usageCount === 1)
  check('商品库 box 配件 values 含 outerSizeMm', tpl1?.components.find((c) => c.accessoryCode === 'box')
    ?.values?.outerSizeMm === '300x300x80')

  // dictionary 收集 product_name
  const dictPN = await listDictionary('product_name')
  check('dictionary product_name 含本次商品名', dictPN.some((d) => d.value === productName))

  // ── 2) 第二次建单（同商品名，但盒规格变了，套数变成 500） ──────────────
  console.log('\n▶ 第二次建单：相同商品名，盒规格修改 → 商品库应更新且 usage_count++')
  const groupB = 'p-B-' + Math.random().toString(36).slice(2, 8)
  const r2 = await createOrder({
    customerId: cust.id,
    title: `Product 测试-${Date.now()}-2`,
    components: [
      {
        type: 'box',
        alias: '加厚盒',
        productGroup: groupB,
        productName,
        productSets: 500,
        values: {
          alias: '加厚盒',
          quantity: 1,
          boxType: 'magnetic',
          outerSizeMm: '320x320x90',
          outerPaper: '200g铜版',
          innerCardboard: '1500g灰板',
          finish: '局部UV',
        },
      },
      {
        type: 'card',
        alias: '主牌组',
        productGroup: groupB,
        productName,
        productSets: 500,
        values: {
          alias: '主牌组',
          quantity: 1,
          shape: 'rect',
          sizeMm: '63x88',
          paperType: '300g白卡',
          colorMode: '4c-4c',
          finish: '光膜',
          roundedCorner: true,
          cornerRadiusMm: 3.5,
          uvSpot: false,
          embossing: false,
        },
      },
    ],
  })
  check('第二次订单创建成功', r2.ok === true, r2)
  if (!r2.ok) throw new Error('cannot continue')

  const tpl2 = await getProductTemplate(productName, cust.id)
  check('模板 usage_count 升到 2', tpl2?.usageCount === 2, `actual: ${tpl2?.usageCount}`)
  check('模板 boxType 已被替换为 magnetic',
    tpl2?.components.find((c) => c.accessoryCode === 'box')?.values?.boxType === 'magnetic')

  // listProductTemplates 排序
  const all = await listProductTemplates()
  check('listProductTemplates 含本商品', all.some((t) => t.name === productName))

  // ── 3) 同 group 数量不一致 → BOM 校验失败 ─────────────────────────────
  console.log('\n▶ 同 group 配件数量不一致 → 应被拒绝')
  const groupBad = 'p-bad-' + Math.random().toString(36).slice(2, 8)
  const r3 = await createOrder({
    customerId: cust.id,
    title: `Product 测试-bad-${Date.now()}`,
    components: [
      {
        type: 'box',
        productGroup: groupBad,
        productName: '不一致测试-' + Date.now(),
        productSets: 100,
        values: {
          alias: '盒',
          quantity: 1,
          boxType: 'tuck',
          outerSizeMm: '300x300x80',
          outerPaper: '157g铜版',
          innerCardboard: '1200g灰板',
        },
      },
      {
        type: 'card',
        productGroup: groupBad,
        productName: '不一致测试-' + Date.now(),
        productSets: 100,
        values: {
          alias: '卡',
          quantity: 2,
          shape: 'rect',
          sizeMm: '63x88',
          paperType: '300g白卡',
          colorMode: '4c-0c',
          finish: '光膜',
          roundedCorner: false,
          uvSpot: false,
          embossing: false,
        },
      },
    ],
  })
  check('同 group 配件单套用量不一致允许（同商品下用量本来就可能不同）', r3.ok === true, r3)

  // ── 4) 商品整套发货：发 r2 订单的 300 套 → 同时扣减盒 300 + 卡 300 ────
  console.log('\n▶ 整套发货：商品 300 套 → 盒和卡 shipment_item 各 300')
  const order2 = await getOrder(r2.orderId)
  if (!order2) throw new Error('cannot read order2')

  const prepFlow = [
    'confirmed',
    'in_production',
    'production_complete_awaiting_qc',
    'qc_passed_awaiting_stock_in',
    'stocked_awaiting_shipment',
  ] as const
  for (const s of prepFlow) {
    const ar = await advanceOrderStatus({ orderId: r2.orderId, nextStatus: s })
    check(`订单2 推进 → ${s}`, ar.ok === true, ar)
  }

  // 找到 r2 中卡特岛 group 下两个 component_id
  const groupItems = order2.components.items.filter((it) => it.productGroup === groupB)
  check('group 下应有 2 个 component', groupItems.length === 2)

  const ship = await createShipment({
    orderId: r2.orderId,
    carrier: 'TestCarrier',
    trackingNo: 'TEST-' + Date.now(),
    shipDate: '2026-09-01',
    shipAddress: { recipient: 'Tester', country: 'US', city: 'NYC', line1: 'X St 1' },
    items: groupItems.map((it) => ({ componentId: it.id, quantity: 300, notes: null })),
  })
  check('整套发货成功', ship.ok === true, ship)

  const order2After = await getOrder(r2.orderId)
  if (!order2After) throw new Error('failed reread')
  const allocAfter = order2After.allocations.filter((a) => groupItems.find((it) => it.id === a.componentId))
  check('两个配件均已发 300', allocAfter.every((a) => a.shippedQuantity === 300))
  check('两个配件未发各 200', allocAfter.every((a) => a.unshippedQuantity === 200))

  // 状态推进：partially_shipped
  check('订单状态 partially_shipped', order2After.status === 'partially_shipped')

  // ── 4b) custom + extensions + SKU ───────────────────────────────────────
  console.log('\n▶ custom 配件 + 嵌套 extensions + 服务端 SKU')
  const customKind = `脚本自定义-${Date.now()}`
  const rCustom = await createOrder({
    customerId: cust.id,
    title: `Custom SKU-${Date.now()}`,
    components: [
      {
        type: 'custom',
        values: {
          kindLabel: customKind,
          quantity: 50,
          extensions: [
            {
              id: 'ext-root',
              name: '印刷要求',
              valueType: 'text',
              value: '正反CMYK',
              children: [
                {
                  id: 'ext-sub',
                  name: '专色',
                  valueType: 'text',
                  value: '专金',
                },
              ],
            },
          ],
        },
      },
    ],
  })
  check('custom 订单创建成功', rCustom.ok === true, rCustom)
  if (rCustom.ok) {
    extraDeleteOrderIds.push(rCustom.orderId)
    const ordCustom = await getOrder(rCustom.orderId)
    const it0 = ordCustom?.components.items[0]
    const skuVal = it0?.values?.sku
    check('自定义配件含服务端生成 SKU', typeof skuVal === 'string' && String(skuVal).startsWith('ACC-'), skuVal)
    const ext = it0?.values?.extensions as Array<{ children?: unknown[] }> | undefined
    check(
      'extensions 嵌套保留',
      Array.isArray(ext) &&
        ext.length === 1 &&
        Array.isArray(ext[0]?.children) &&
        ext[0]!.children!.length === 1,
    )
    const dictKind = await listDictionary('accessory.kind_label')
    check('dictionary kind_label 含自定义种类', dictKind.some((d) => d.value === customKind))
  }

  // ── 5) 清理 ──────────────────────────────────────────────────────────
  const pg = new Client({ connectionString: process.env.DATABASE_URL })
  await pg.connect()
  await pg.query('DELETE FROM erp.orders WHERE id = ANY($1::uuid[])', [
    [r1.orderId, r2.orderId, ...extraDeleteOrderIds],
  ])
  await pg.query('DELETE FROM erp.product_templates WHERE name = $1', [productName])
  await pg.query(`DELETE FROM erp.dictionary WHERE group_key = 'product_name' AND value LIKE '测试卡特岛-%' OR value LIKE '不一致测试-%'`)
  await pg.end()

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('❌', e)
  process.exit(1)
})
