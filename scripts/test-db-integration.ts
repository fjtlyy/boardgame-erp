/**
 * DB 集成测试：验证 trigger / generated columns / 视图 / 字典 upsert
 * 所有变更最后回滚，不留痕。
 */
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
  const client = new Client({ connectionString: process.env.DATABASE_URL })
  await client.connect()

  await client.query('BEGIN')
  try {
    // 0) 拿一个客户和两个供应商
    const { rows: cust } = await client.query<{ id: string }>(
      `SELECT id FROM erp.customers WHERE code = 'CUS-001'`,
    )
    const { rows: sup } = await client.query<{ id: string; code: string }>(
      `SELECT id, code FROM erp.suppliers WHERE code IN ('SUP-PRT-01', 'SUP-PRT-02') ORDER BY code`,
    )
    check('找到种子客户 CUS-001', cust.length === 1)
    check('找到 2 家种子供应商', sup.length === 2)

    // 1) 创建一个订单（不传 code，应自动生成）
    const components = {
      items: [
        { id: '11111111-1111-1111-1111-111111111111', type: 'card', alias: '主牌组', quantity: 100,
          values: { alias: '主牌组', quantity: 100, shape: 'rect', sizeMm: '63x88',
                    paperType: '300g黑芯纸', colorMode: '4c-4c', roundedCorner: true, cornerRadiusMm: 3.5,
                    independentPack: false } },
        { id: '22222222-2222-2222-2222-222222222222', type: 'box', alias: '外彩盒', quantity: 10,
          values: { alias: '外彩盒', quantity: 10, boxType: 'tuck',
                    outerSizeMm: '300x300x80', outerPaper: '157g铜版', innerCardboard: '1200g灰板',
                    hasInsert: false } },
      ],
    }
    const ins = await client.query<{ id: string; code: string; total_quantity: number; item_count: number; component_ids: string[] }>(
      `INSERT INTO erp.orders (customer_id, title, components, total_amount)
       VALUES ($1, '小红书项目-2026Q2', $2::jsonb, 12345.67)
       RETURNING id, code, total_quantity, item_count, component_ids`,
      [cust[0].id, JSON.stringify(components)],
    )
    const order = ins.rows[0]
    check('订单 code 自动生成 (ORD-YYYY-####)', /^ORD-\d{4}-\d{4}$/.test(order.code), order.code)
    check('total_quantity = 110 (generated)', order.total_quantity === 110, order.total_quantity)
    check('item_count = 2 (generated)', order.item_count === 2, order.item_count)
    check('component_ids 含两个 id', order.component_ids?.length === 2, order.component_ids)

    // 2) 创建一个子合同 + 分配（卡牌 100 张全给 SUP-PRT-01）
    const sub1 = await client.query<{ id: string; code: string }>(
      `INSERT INTO erp.sub_contracts (order_id, supplier_id) VALUES ($1, $2) RETURNING id, code`,
      [order.id, sup[0].id],
    )
    check('子合同 code 自动生成 (SUB-ORD-...)', /^SUB-ORD-\d{4}-\d{4}-\d{2}$/.test(sub1.rows[0].code), sub1.rows[0].code)

    await client.query(
      `INSERT INTO erp.sub_contract_items (sub_contract_id, order_id, component_id, allocated_quantity)
       VALUES ($1, $2, $3, 100)`,
      [sub1.rows[0].id, order.id, '11111111-1111-1111-1111-111111111111'],
    )
    check('卡牌 100 张分配给 SUP-PRT-01 成功', true)

    // 3) trigger 校验：再分配 1 张应失败（超总量）
    let overAllocFailed = false
    try {
      await client.query('SAVEPOINT s_over_alloc')
      await client.query(
        `INSERT INTO erp.sub_contract_items (sub_contract_id, order_id, component_id, allocated_quantity)
         VALUES ($1, $2, $3, 1)`,
        [sub1.rows[0].id, order.id, '11111111-1111-1111-1111-111111111111'],
      )
      await client.query('RELEASE SAVEPOINT s_over_alloc')
    } catch (e) {
      overAllocFailed = (e as Error).message.includes('超过 BOM 总量')
      await client.query('ROLLBACK TO SAVEPOINT s_over_alloc')
    }
    check('超分配应被 trigger 拦截', overAllocFailed)

    // 4) 第二个子合同：彩盒分给 SUP-PRT-02
    const sub2 = await client.query<{ id: string }>(
      `INSERT INTO erp.sub_contracts (order_id, supplier_id) VALUES ($1, $2) RETURNING id`,
      [order.id, sup[1].id],
    )
    await client.query(
      `INSERT INTO erp.sub_contract_items (sub_contract_id, order_id, component_id, allocated_quantity)
       VALUES ($1, $2, $3, 10)`,
      [sub2.rows[0].id, order.id, '22222222-2222-2222-2222-222222222222'],
    )
    check('彩盒 10 个分配给 SUP-PRT-02 成功', true)

    // 5) 分批发货：批次 1 → 美国地址 → 卡牌 60 + 彩盒 10
    const ship1 = await client.query<{ id: string; code: string; batch_no: number }>(
      `INSERT INTO erp.shipments (order_id, ship_address, carrier, tracking_no)
       VALUES ($1, $2::jsonb, 'DHL', '7777-1234')
       RETURNING id, code, batch_no`,
      [order.id, JSON.stringify({ country: 'US', city: 'Roseville', line1: '1995 W County Rd B2', recipient: 'John Carter' })],
    )
    check('批次 1 batch_no=1 自动生成', ship1.rows[0].batch_no === 1)
    check('批次 1 code 形如 SHIP-ORD-...', /^SHIP-ORD-\d{4}-\d{4}-01$/.test(ship1.rows[0].code), ship1.rows[0].code)

    await client.query(
      `INSERT INTO erp.shipment_items (shipment_id, order_id, component_id, quantity) VALUES
        ($1, $2, $3, 60),
        ($1, $2, $4, 10)`,
      [ship1.rows[0].id, order.id, '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222'],
    )
    check('批次 1 装箱：卡牌 60 + 彩盒 10', true)

    // 6) 批次 2 → 日本地址 → 卡牌 40
    const ship2 = await client.query<{ id: string; batch_no: number }>(
      `INSERT INTO erp.shipments (order_id, ship_address, carrier, tracking_no)
       VALUES ($1, $2::jsonb, 'FedEx', '8888-9999')
       RETURNING id, batch_no`,
      [order.id, JSON.stringify({ country: 'JP', city: 'Tokyo', recipient: 'Hobby Japan' })],
    )
    check('批次 2 batch_no=2 自动递增', ship2.rows[0].batch_no === 2)

    await client.query(
      `INSERT INTO erp.shipment_items (shipment_id, order_id, component_id, quantity) VALUES ($1, $2, $3, 40)`,
      [ship2.rows[0].id, order.id, '11111111-1111-1111-1111-111111111111'],
    )

    // 7) 超发货应失败（卡牌总量 100，已发 100；再发 1 张应被拦）
    let overShipFailed = false
    try {
      await client.query('SAVEPOINT s_over_ship')
      await client.query(
        `INSERT INTO erp.shipment_items (shipment_id, order_id, component_id, quantity) VALUES ($1, $2, $3, 1)`,
        [ship2.rows[0].id, order.id, '11111111-1111-1111-1111-111111111111'],
      )
      await client.query('RELEASE SAVEPOINT s_over_ship')
    } catch (e) {
      overShipFailed = (e as Error).message.includes('超过 BOM 总量')
      await client.query('ROLLBACK TO SAVEPOINT s_over_ship')
    }
    check('超发货应被 trigger 拦截', overShipFailed)

    // 8) 验证视图
    const allocView = await client.query<{
      component_id: string
      bom_quantity: number
      allocated_quantity: number
      shipped_quantity: number
      unallocated_quantity: number
      unshipped_quantity: number
    }>(
      `SELECT component_id, bom_quantity, allocated_quantity, shipped_quantity, unallocated_quantity, unshipped_quantity
       FROM erp.v_component_allocation WHERE order_id = $1 ORDER BY component_id`,
      [order.id],
    )
    check(
      'v_component_allocation 卡牌：100/100/100/0/0',
      allocView.rows[0].bom_quantity === 100 &&
        allocView.rows[0].allocated_quantity === 100 &&
        allocView.rows[0].shipped_quantity === 100 &&
        allocView.rows[0].unallocated_quantity === 0 &&
        allocView.rows[0].unshipped_quantity === 0,
      allocView.rows[0],
    )
    check(
      'v_component_allocation 彩盒：10/10/10/0/0',
      allocView.rows[1].bom_quantity === 10 &&
        allocView.rows[1].allocated_quantity === 10 &&
        allocView.rows[1].shipped_quantity === 10,
      allocView.rows[1],
    )

    const summary = await client.query<{
      sub_contract_count: number
      shipment_count: number
      total_shipped_quantity: number
    }>(
      `SELECT sub_contract_count, shipment_count, total_shipped_quantity
       FROM erp.v_order_summary WHERE id = $1`,
      [order.id],
    )
    check(
      'v_order_summary：2 子合同 / 2 批次 / 110 总发货',
      summary.rows[0].sub_contract_count === 2 &&
        summary.rows[0].shipment_count === 2 &&
        summary.rows[0].total_shipped_quantity === 110,
      summary.rows[0],
    )

    // 9) 字典 upsert
    await client.query(`SELECT erp.dictionary_touch('card.paperType', '350g 哑膜白卡', NULL)`)
    await client.query(`SELECT erp.dictionary_touch('card.paperType', '350g 哑膜白卡', NULL)`)
    const dict = await client.query<{ value: string; usage_count: number }>(
      `SELECT value, usage_count FROM erp.dictionary
       WHERE group_key='card.paperType' AND value='350g 哑膜白卡'`,
    )
    check('dictionary_touch 插入 + 自增 usage_count=2', dict.rows[0]?.usage_count === 2, dict.rows[0])
  } finally {
    await client.query('ROLLBACK')
    await client.end()
  }

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('❌', e.message)
  process.exit(1)
})
