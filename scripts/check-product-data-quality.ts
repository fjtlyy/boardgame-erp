/**
 * 商品数据质量只读核对（迁移 0046 部署回填后跑）：
 *   pnpm exec tsx scripts/check-product-data-quality.ts
 * 只 SELECT，不写库、不自动合并。统计三类问题供人工确认：
 *   1. 无 productName 的订单配件（不会建商品身份，需人工补名后重下单/回填）
 *   2. 同名商品跨客户（身份层已隔离，仅提示引用时要带客户）
 *   3. 同客户疑似重复商品名（弱归一相同、精确归一不同，如「80 S」与「80s」）
 */
import { config as loadEnv } from 'dotenv'
import { Client } from 'pg'

import { findSuspectedDuplicateProducts } from '../src/lib/product-identity'

loadEnv({ path: '.env.local' })
loadEnv()

const client = new Client({ connectionString: process.env.DATABASE_URL })
async function query<T extends Record<string, unknown>>(sql: string) {
  const r = await client.query(sql)
  return { rows: r.rows as T[] }
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is missing in .env.local')
  await client.connect()
  const unnamed = await query<{ orders: string; items: string }>(
    `SELECT COUNT(DISTINCT o.id)::text AS orders, COUNT(*)::text AS items
     FROM erp.orders o
     CROSS JOIN LATERAL jsonb_array_elements(
       CASE WHEN jsonb_typeof(o.components -> 'items') = 'array'
            THEN o.components -> 'items' ELSE '[]'::jsonb END
     ) AS item
     WHERE COALESCE(btrim(item ->> 'productName'), '') = ''`,
  )
  console.log(
    `无 productName 配件：${unnamed.rows[0].items} 个（涉及 ${unnamed.rows[0].orders} 张订单）——不会建商品身份`,
  )

  const crossCustomer = await query<{ normalized_name: string; customers: string; names: string }>(
    `SELECT p.normalized_name,
            COUNT(DISTINCT p.customer_id)::text AS customers,
            string_agg(DISTINCT c.name || ' · ' || p.name, '；') AS names
     FROM erp.products p
     JOIN erp.customers c ON c.id = p.customer_id
     GROUP BY p.normalized_name
     HAVING COUNT(DISTINCT p.customer_id) > 1
     ORDER BY customers DESC, p.normalized_name`,
  )
  console.log(`\n同名跨客户商品：${crossCustomer.rows.length} 组（身份已按客户隔离，AI 引用带客户）`)
  for (const r of crossCustomer.rows) console.log(`  ${r.normalized_name}（${r.customers} 个客户）：${r.names}`)

  const products = await query<{ customer_id: string; customer_name: string; name: string }>(
    `SELECT p.customer_id, c.name AS customer_name, p.name
     FROM erp.products p JOIN erp.customers c ON c.id = p.customer_id`,
  )
  const suspected = findSuspectedDuplicateProducts(
    products.rows.map((r) => ({
      customerId: r.customer_id,
      customerName: r.customer_name,
      name: r.name,
    })),
  )
  console.log(`\n同客户疑似重复商品名：${suspected.length} 组（只报告，不自动合并）`)
  for (const g of suspected) console.log(`  ${g.customerName}：${g.names.join(' / ')}`)

  const total = await query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM erp.products`)
  console.log(`\n商品库总数：${total.rows[0].n}`)
}

main()
  .then(async () => { await client.end(); process.exit(0) })
  .catch((e) => {
    console.error('核对失败（商品库迁移 0046 是否已部署？）：', e)
    process.exit(1)
  })
