/**
 * 商品数据质量只读核对（迁移 0046 部署回填后跑）：
 *   pnpm exec tsx scripts/check-product-data-quality.ts
 * 只 SELECT，不写库、不自动合并。统计问题供人工确认：
 *   1. 无 productName 的订单配件（不会建商品身份，需人工补名后重下单/回填）
 *   2. 同名商品跨客户（身份层已隔离，仅提示引用时要带客户）
 *   3. 同客户疑似重复商品名（弱归一相同、精确归一不同，如「80 S」与「80s」）
 *      ——管理员确认后走 renameCustomerProduct / mergeCustomerProducts
 *   4. 未知部件种类（kind_code=custom 的自由文本清单，人工归类后补映射）
 *   5. 模板归档与商品库不一致（0050 后模板应全部 retired，客户模板应已合并）
 *   6. 结构一致性（0051）：冗余 FK 归属不一致、NOT VALID 未验证约束、
 *      核销往来单位不一致、报关附件跨订单、汇率快照缺失
 *   7. 订单行投影对账（0053）：未匹配 product_id 的商品行清单、套数
 *      冲突组、投影与 JSON 部件数差异、重复 component_id
 *   8. 订纸工单关联（0055）：未关联订单/产品的存量清单、过期工单、
 *      订单卡牌缺订纸工单计数
 */
import { config as loadEnv } from 'dotenv'
import { Client } from 'pg'

import { unknownKindLabels } from '../src/lib/component-kind'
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

  // 4. 未知部件种类：订单 + 商品库部件里 kind_code 未命中受控清单的自由文本
  const kindRows = await query<{
    type: string | null
    kind_code: string | null
    kind_label: string | null
    alias: string | null
  }>(
    `SELECT item ->> 'type' AS type, item ->> 'kindCode' AS kind_code,
            item -> 'values' ->> 'kindLabel' AS kind_label, item ->> 'alias' AS alias
     FROM erp.orders o
     CROSS JOIN LATERAL jsonb_array_elements(
       CASE WHEN jsonb_typeof(o.components -> 'items') = 'array'
            THEN o.components -> 'items' ELSE '[]'::jsonb END
     ) AS item
     UNION ALL
     SELECT elem ->> 'accessoryCode', elem ->> 'kindCode',
            elem -> 'values' ->> 'kindLabel', elem ->> 'alias'
     FROM erp.products p
     CROSS JOIN LATERAL jsonb_array_elements(
       CASE WHEN jsonb_typeof(p.components) = 'array' THEN p.components ELSE '[]'::jsonb END
     ) AS elem`,
  )
  const unknown = unknownKindLabels(
    kindRows.rows.map((r) => ({
      type: r.type,
      kindCode: r.kind_code,
      kindLabel: r.kind_label,
      alias: r.alias,
    })),
  )
  console.log(`\n未知部件种类：${unknown.length} 种（保留 custom 不猜，人工归类后补映射）`)
  for (const u of unknown) console.log(`  ${u.label} × ${u.count}`)

  // 5. 模板归档一致性（0050 未部署时表无 retired_at，捕获后提示）
  try {
    const tpl = await query<{ total: string; retired: string; generic: string; unmerged: string }>(
      `SELECT COUNT(*)::text AS total,
              COUNT(retired_at)::text AS retired,
              COUNT(*) FILTER (WHERE customer_id IS NULL)::text AS generic,
              COUNT(*) FILTER (
                WHERE t.customer_id IS NOT NULL AND NOT EXISTS (
                  SELECT 1 FROM erp.products p
                  WHERE p.customer_id = t.customer_id
                    AND p.normalized_name = erp.normalize_product_name(t.name)
                )
              )::text AS unmerged
       FROM erp.product_templates t`,
    )
    const r = tpl.rows[0]
    console.log(
      `\n模板归档：共 ${r.total}，已退役 ${r.retired}，通用模板 ${r.generic}（已隔离不引用），客户模板未合并进商品库 ${r.unmerged}`,
    )
    if (r.retired !== r.total) console.log('  ⚠ 仍有未退役模板：迁移 0050 是否已部署？')
    if (r.unmerged !== '0') console.log('  ⚠ 有客户模板未进商品库：重跑 0050 或人工核对同名冲突')
  } catch {
    console.log('\n模板归档：无法核对（迁移 0050 可能未部署）')
  }
  // 6. 结构一致性（0051）：只报告不自动修，清理后重跑 0051 补验证约束
  const structural: Array<[string, string]> = [
    ['子合同配件归属不一致', `SELECT COUNT(*)::text AS n FROM erp.sub_contract_items sci
       JOIN erp.sub_contracts sc ON sc.id = sci.sub_contract_id
       WHERE sc.order_id <> sci.order_id`],
    ['发货明细归属不一致', `SELECT COUNT(*)::text AS n FROM erp.shipment_items si
       JOIN erp.shipments sh ON sh.id = si.shipment_id
       WHERE sh.order_id <> si.order_id`],
    ['报关单归属不一致', `SELECT COUNT(*)::text AS n FROM erp.customs_declarations d
       JOIN erp.shipments sh ON sh.id = d.shipment_id
       WHERE sh.order_id <> d.order_id`],
    ['进项发票批次归属不一致', `SELECT COUNT(*)::text AS n FROM erp.incoming_invoices i
       JOIN erp.shipments sh ON sh.id = i.shipment_id
       WHERE i.order_id IS NOT NULL AND sh.order_id <> i.order_id`],
    ['退税记录归属不一致', `SELECT COUNT(*)::text AS n FROM erp.tax_rebate_records r
       JOIN erp.customs_declarations d ON d.id = r.customs_declaration_id
       JOIN erp.shipments sh ON sh.id = r.shipment_id
       WHERE d.order_id <> r.order_id OR d.shipment_id <> r.shipment_id
          OR sh.order_id <> r.order_id`],
    ['核销往来单位不一致', `SELECT COUNT(*)::text AS n FROM erp.payment_allocations a
       JOIN erp.payments p ON p.id = a.payment_id
       LEFT JOIN erp.orders o ON o.id = a.order_id
       LEFT JOIN erp.sub_contracts sc ON sc.id = a.sub_contract_id
       LEFT JOIN erp.incoming_invoices i ON i.id = a.incoming_invoice_id
       WHERE (a.order_id IS NOT NULL AND (p.direction <> 'in' OR o.customer_id IS DISTINCT FROM p.customer_id))
          OR (a.sub_contract_id IS NOT NULL AND (p.direction <> 'out' OR sc.supplier_id IS DISTINCT FROM p.supplier_id))
          OR (a.incoming_invoice_id IS NOT NULL AND (p.direction <> 'out'
              OR (i.supplier_id IS NOT NULL AND i.supplier_id IS DISTINCT FROM p.supplier_id)))`],
    ['报关附件跨订单', `SELECT COUNT(*)::text AS n FROM erp.customs_declaration_attachments a
       JOIN erp.customs_declarations d ON d.id = a.declaration_id
       JOIN erp.order_files f ON f.id = a.order_file_id
       WHERE d.order_id <> f.order_id`],
  ]
  console.log('\n结构一致性（0051，均为 0 才算干净）：')
  for (const [label, sql] of structural) {
    try {
      const r = await query<{ n: string }>(sql)
      console.log(`  ${label}：${r.rows[0].n}${r.rows[0].n !== '0' ? ' ⚠ 需人工清理后重跑 0051' : ''}`)
    } catch {
      console.log(`  ${label}：无法核对（表结构可能未部署）`)
    }
  }
  try {
    const nv = await query<{ conname: string; tbl: string }>(
      `SELECT conname, conrelid::regclass::text AS tbl FROM pg_constraint
        WHERE connamespace = 'erp'::regnamespace AND NOT convalidated
        ORDER BY tbl, conname`,
    )
    console.log(`  未验证约束（NOT VALID）：${nv.rows.length} 个`)
    for (const r of nv.rows) console.log(`    ${r.tbl} · ${r.conname}（存量有违规行，清理后重跑对应迁移）`)
    const snap = await query<{ payments: string; rebates: string }>(
      `SELECT
         (SELECT COUNT(*) FROM erp.payments
           WHERE currency <> 'CNY' AND rate_to_cny IS NOT NULL
             AND exchange_rate_source IS NULL)::text AS payments,
         (SELECT COUNT(*) FROM erp.tax_rebate_records
           WHERE currency <> 'CNY' AND rate_to_cny IS NOT NULL
             AND exchange_rate_source IS NULL)::text AS rebates`,
    )
    console.log(
      `  汇率快照来源未知（历史行）：收付款 ${snap.rows[0].payments} 笔，退税 ${snap.rows[0].rebates} 笔（新写入已带日期/来源）`,
    )
  } catch {
    console.log('  未验证约束/汇率快照：无法核对（迁移 0051 可能未部署）')
  }

  // 7. 订单行投影对账（0053）：只报告不自动修；重建走
  //    SELECT erp.rebuild_order_projection(id) FROM erp.orders
  try {
    const proj = await query<{
      lines: string; matched: string; unmatched: string; solo: string
      conflicts: string; components: string
    }>(
      `SELECT COUNT(*)::text AS lines,
              COUNT(product_id)::text AS matched,
              COUNT(*) FILTER (
                WHERE product_id IS NULL AND product_name IS NOT NULL
              )::text AS unmatched,
              COUNT(*) FILTER (WHERE product_name IS NULL)::text AS solo,
              COUNT(*) FILTER (WHERE sets_conflict)::text AS conflicts,
              (SELECT COUNT(*) FROM erp.order_components)::text AS components
       FROM erp.order_lines`,
    )
    const p = proj.rows[0]
    console.log(
      `\n订单行投影（0053）：共 ${p.lines} 行（部件 ${p.components}），` +
        `已匹配 product_id ${p.matched}，有商品名未匹配 ${p.unmatched}，` +
        `散件行 ${p.solo}，套数冲突组 ${p.conflicts}`,
    )
    const unmatched = await query<{ customer_name: string; product_name: string; n: string }>(
      `SELECT c.name AS customer_name, l.product_name, COUNT(*)::text AS n
       FROM erp.order_lines l
       JOIN erp.orders o ON o.id = l.order_id
       JOIN erp.customers c ON c.id = o.customer_id
       WHERE l.product_id IS NULL AND l.product_name IS NOT NULL
       GROUP BY c.name, l.product_name
       ORDER BY n DESC, c.name, l.product_name
       LIMIT 50`,
    )
    for (const r of unmatched.rows) {
      console.log(
        `  未匹配：${r.customer_name} · ${r.product_name} × ${r.n} 行` +
          '（商品库无此名/别名，人工确认后建商品或加别名再重建投影）',
      )
    }
    const drift = await query<{ orders: string }>(
      `SELECT COUNT(*)::text AS orders FROM erp.orders o
       WHERE (SELECT COUNT(*) FROM erp.order_components oc WHERE oc.order_id = o.id)
          <> (SELECT COUNT(*) FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(o.components -> 'items') = 'array'
                     THEN o.components -> 'items' ELSE '[]'::jsonb END))`,
    )
    console.log(
      `  投影与 JSON 部件数不一致的订单：${drift.rows[0].orders}` +
        (drift.rows[0].orders !== '0' ? ' ⚠ 重跑 rebuild_order_projection 对账' : ''),
    )
    const dup = await query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM (
         SELECT order_id, component_id FROM erp.order_components
         GROUP BY order_id, component_id HAVING COUNT(*) > 1
       ) d`,
    )
    console.log(
      `  重复 component_id（同订单）：${dup.rows[0].n} 组` +
        (dup.rows[0].n !== '0' ? ' ⚠ 历史存量，拆单/发货引用可能串行，人工核对' : ''),
    )
  } catch {
    console.log('\n订单行投影：无法核对（迁移 0053 可能未部署）')
  }

  // 8. 订纸工单关联（0055）：只报告，补生成走订单详情/管理员批量入口
  try {
    const po = await query<{
      total: string; linked_order: string; linked_product: string
      legacy: string; stale: string; missing_cards: string
    }>(
      `SELECT COUNT(*)::text AS total,
              COUNT(order_id)::text AS linked_order,
              COUNT(product_id)::text AS linked_product,
              COUNT(*) FILTER (WHERE status = 'legacy')::text AS legacy,
              COUNT(*) FILTER (WHERE is_stale)::text AS stale,
              (SELECT COUNT(*) FROM erp.order_components c
               JOIN erp.orders o ON o.id = c.order_id
               WHERE c.kind_code = 'card'
                 AND o.status::text NOT IN ('cancelled', 'archived', 'closed')
                 AND NOT EXISTS (
                   SELECT 1 FROM erp.paper_orders x
                   WHERE x.order_id = c.order_id
                     AND x.component_id = c.component_id
                     AND x.status <> 'cancelled'
                 ))::text AS missing_cards
       FROM erp.paper_orders`,
    )
    const r = po.rows[0]
    console.log(
      `\n订纸工单关联（0055）：共 ${r.total} 张，已关联订单 ${r.linked_order}，` +
        `已关联产品 ${r.linked_product}，历史存量 ${r.legacy}，已过期 ${r.stale}，` +
        `未取消订单卡牌缺工单 ${r.missing_cards} 个部件`,
    )
    const unlinked = await query<{ code: string; plate_name: string | null; customer_name: string | null }>(
      `SELECT po.code, po.plate_name, c.name AS customer_name
       FROM erp.paper_orders po
       LEFT JOIN erp.customers c ON c.id = po.customer_id
       WHERE po.order_id IS NULL AND po.status = 'legacy'
       ORDER BY po.order_date DESC NULLS LAST, po.created_at DESC
       LIMIT 50`,
    )
    for (const u of unlinked.rows) {
      console.log(
        `  未关联存量：${u.code} · ${u.plate_name ?? '未填版名'} · ${u.customer_name ?? '未关联客户'}` +
          '（订单关联不猜，人工核对后在工单页处理或补生成新工单）',
      )
    }
  } catch {
    console.log('\n订纸工单关联：无法核对（迁移 0055 可能未部署）')
  }

  // 9. 卡牌背面模式（0058/0059）：存量已统一填同一背面，待补选应为 0
  try {
    const r = await query<{ pending: string; same_n: string; different_n: string }>(
      `SELECT
         COUNT(*) FILTER (WHERE COALESCE(it -> 'values' ->> 'cardBackMode', '') NOT IN ('same', 'different')
           AND lower(COALESCE(it -> 'values' ->> 'colorMode', '')) <> '4c-1c')::text AS pending,
         COUNT(*) FILTER (WHERE it -> 'values' ->> 'cardBackMode' = 'same'
           OR lower(COALESCE(it -> 'values' ->> 'colorMode', '')) = '4c-1c')::text AS same_n,
         COUNT(*) FILTER (WHERE it -> 'values' ->> 'cardBackMode' = 'different')::text AS different_n
       FROM erp.orders o,
            jsonb_array_elements(COALESCE(o.components -> 'items', '[]'::jsonb)) AS it
       WHERE it ->> 'type' = 'card'
         AND o.status::text NOT IN ('cancelled', 'archived', 'closed')`,
    )
    const row = r.rows[0]
    console.log(
      `\n卡牌背面模式（0058/0059）：未取消订单卡牌部件 同一背面 ${row.same_n}，` +
        `不同背面 ${row.different_n}，待补选 ${row.pending}（0059 后应为 0，非 0 说明有新数据绕过必选）`,
    )
  } catch {
    console.log('\n卡牌背面模式：无法核对')
  }
}

main()
  .then(async () => { await client.end(); process.exit(0) })
  .catch((e) => {
    console.error('核对失败（商品库迁移 0046/0050 是否已部署？）：', e)
    process.exit(1)
  })
