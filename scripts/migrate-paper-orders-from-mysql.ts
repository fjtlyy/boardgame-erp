/**
 * 从 MySQL GD 导入订纸工单、纸张类型，并生成版号前缀→客户规则。
 *
 *   pnpm db:migrate
 *   MYSQL_GD_URL=mysql://root:123456@127.0.0.1:3306/GD pnpm tsx scripts/migrate-paper-orders-from-mysql.ts
 *   MYSQL_GD_URL=... pnpm tsx scripts/migrate-paper-orders-from-mysql.ts --dry-run
 */
import { createHash } from 'node:crypto'
import { config as loadEnv } from 'dotenv'
import mysql from 'mysql2/promise'
import { Client } from 'pg'

loadEnv({ path: '.env.local' })
loadEnv()

const DRY_RUN = process.argv.includes('--dry-run')

const MYSQL_URL =
  process.env.MYSQL_GD_URL ?? 'mysql://root:123456@127.0.0.1:3306/GD'
const PG_URL = process.env.DATABASE_URL

if (!PG_URL) {
  console.error('DATABASE_URL is required')
  process.exit(1)
}

type MysqlPaperType = {
  paper_type_id: number | null
  paper_type_name: string | null
  paper_weigh: number | null
  paper_thickness: number | null
}

type MysqlPaperOrder = {
  序号: number
  编号: string | null
  版号: string | null
  正面印版数量: number | null
  背面印版数量: number | null
  纸张名称: string | null
  纸张克重: number | null
  备纸尺寸: string | null
  裁切尺寸: string | null
  开数: number | null
  印刷数量: string | null
  损耗: string | null
  色数: number | null
  交货期: Date | string | null
  表面处理: string | null
  参照样: string | null
  制单日期: Date | string | null
  纸张总数: number | null
  厚度: string | null
}

type MysqlOrder = {
  customer_name: string | null
  order_name: string | null
}

function normalizeKey(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\s_\-–—''""]/g, '')
    .replace(/×/g, 'x')
}

function slugCode(name: string): string {
  const base = name
    .trim()
    .replace(/[^\w\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  const hash = createHash('md5').update(name).digest('hex').slice(0, 6)
  return `PAPER-${base || 'CUS'}-${hash}`.toUpperCase()
}

function toDate(v: Date | string | null): string | null {
  if (v == null) return null
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  const s = String(v).slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null
}

async function main() {
  const mysqlConn = await mysql.createConnection(MYSQL_URL)
  const pg = new Client({ connectionString: PG_URL })
  await pg.connect()

  try {
    const [paperTypesRaw] = await mysqlConn.query(
      'SELECT paper_type_id, paper_type_name, paper_weigh, paper_thickness FROM paper_type',
    )
    const [paperOrdersRaw] = await mysqlConn.query('SELECT * FROM `订纸工单` ORDER BY `序号`')
    const [ordersRaw] = await mysqlConn.query(
      'SELECT customer_name, order_name FROM orders WHERE customer_name IS NOT NULL AND order_name IS NOT NULL',
    )
    const paperTypes = paperTypesRaw as MysqlPaperType[]
    const paperOrders = paperOrdersRaw as MysqlPaperOrder[]
    const orders = ordersRaw as MysqlOrder[]

    console.log(`MySQL: ${paperTypes.length} paper types, ${paperOrders.length} paper orders, ${orders.length} order hints`)

    const distinctPlates = [...new Set(paperOrders.map((r) => (r.版号 ?? '').trim()).filter(Boolean))]
    const candidateRules: Array<{ prefix: string; customerName: string; source: string }> = []

    for (const o of orders) {
      const cn = (o.customer_name ?? '').trim()
      const on = (o.order_name ?? '').trim()
      if (!cn || !on) continue
      candidateRules.push({ prefix: on, customerName: cn, source: 'orders.order_name' })
    }

    for (const plate of distinctPlates) {
      const nk = normalizeKey(plate)
      for (const o of orders) {
        const on = (o.order_name ?? '').trim()
        const cn = (o.customer_name ?? '').trim()
        if (!on || !cn) continue
        const onk = normalizeKey(on)
        if (nk === onk || nk.includes(onk) || onk.includes(nk)) {
          candidateRules.push({ prefix: plate, customerName: cn, source: 'fuzzy_plate' })
        }
      }
    }

    const rulesByPrefix = new Map<string, { customerName: string; source: string }>()
    for (const r of candidateRules) {
      const existing = rulesByPrefix.get(r.prefix)
      if (!existing || r.prefix.length > existing.customerName.length) {
        rulesByPrefix.set(r.prefix, { customerName: r.customerName, source: r.source })
      }
    }

    if (DRY_RUN) {
      console.log('[dry-run] Would import', paperTypes.length, 'paper types,', rulesByPrefix.size, 'prefix rules,', paperOrders.length, 'orders')
      const unmatched = new Set<string>()
      for (const row of paperOrders) {
        const plate = (row.版号 ?? '').trim()
        if (!plate) continue
        let matched = false
        for (const prefix of [...rulesByPrefix.keys()].sort((a, b) => b.length - a.length)) {
          if (plate.toLowerCase().startsWith(prefix.toLowerCase())) {
            matched = true
            break
          }
        }
        if (!matched) unmatched.add(plate)
      }
      console.log('[dry-run] Unmatched plates:', unmatched.size)
      console.log([...unmatched].slice(0, 20).join('\n'))
      return
    }

    await pg.query('BEGIN')

    const customerIdByName = new Map<string, string>()
    const existingCustomers = await pg.query<{ id: string; name: string }>(
      'SELECT id, name::text AS name FROM erp.customers',
    )
    for (const row of existingCustomers.rows) {
      customerIdByName.set(row.name.trim().toLowerCase(), row.id)
    }

    async function ensureCustomer(name: string): Promise<string> {
      const key = name.trim().toLowerCase()
      const found = customerIdByName.get(key)
      if (found) return found
      let code = slugCode(name)
      for (let i = 0; i < 5; i++) {
        try {
          const ins = await pg.query<{ id: string }>(
            `INSERT INTO erp.customers (code, name, notes)
             VALUES ($1, $2, $3)
             RETURNING id`,
            [code, name.trim(), '由订纸工单迁移自动创建'],
          )
          const id = ins.rows[0].id
          customerIdByName.set(key, id)
          return id
        } catch (e: unknown) {
          const msg = (e as { message?: string }).message ?? ''
          if (msg.includes('customers_code_key')) {
            code = slugCode(name + '-' + Math.random().toString(36).slice(2, 6))
            continue
          }
          throw e
        }
      }
      throw new Error(`Failed to create customer: ${name}`)
    }

    let paperTypeCount = 0
    for (const pt of paperTypes) {
      const name = (pt.paper_type_name ?? '').trim()
      if (!name) continue
      await pg.query(
        `INSERT INTO erp.paper_types (name, weight_gsm, thickness_mm, legacy_id)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (legacy_id) DO UPDATE SET
           name = EXCLUDED.name,
           weight_gsm = EXCLUDED.weight_gsm,
           thickness_mm = EXCLUDED.thickness_mm`,
        [name, pt.paper_weigh, pt.paper_thickness, pt.paper_type_id],
      )
      await pg.query(`SELECT erp.dictionary_touch($1, $2, NULL)`, ['paper_order.paper_name', name])
      paperTypeCount++
    }

    const surfaceTreatments = new Set(
      paperOrders.map((r) => (r.表面处理 ?? '').trim()).filter(Boolean),
    )
    for (const st of surfaceTreatments) {
      await pg.query(`SELECT erp.dictionary_touch($1, $2, NULL)`, [
        'paper_order.surface_treatment',
        st,
      ])
    }

    let ruleCount = 0
    for (const [prefix, { customerName, source }] of rulesByPrefix) {
      const customerId = await ensureCustomer(customerName)
      await pg.query(
        `INSERT INTO erp.paper_customer_prefix_rules (prefix, customer_id, priority, notes)
         VALUES ($1, $2, 0, $3)
         ON CONFLICT (prefix) DO UPDATE SET
           customer_id = EXCLUDED.customer_id,
           notes = EXCLUDED.notes`,
        [prefix, customerId, source],
      )
      ruleCount++
    }

    const prefixRules = await pg.query<{ prefix: string; customer_id: string }>(
      'SELECT prefix::text AS prefix, customer_id FROM erp.paper_customer_prefix_rules ORDER BY length(prefix) DESC',
    )

    function resolveCustomer(plate: string): { customerId: string | null; rule: string | null } {
      const p = plate.trim()
      if (!p) return { customerId: null, rule: null }
      for (const r of prefixRules.rows) {
        if (p.toLowerCase().startsWith(r.prefix.toLowerCase())) {
          return { customerId: r.customer_id, rule: r.prefix }
        }
      }
      return { customerId: null, rule: 'unmatched' }
    }

    let inserted = 0
    let skipped = 0
    let matched = 0
    const unmatchedPlates = new Map<string, number>()
    const usedCodes = new Set<string>()

    for (const row of paperOrders) {
      const plate = (row.版号 ?? '').trim()
      const { customerId, rule } = resolveCustomer(plate)
      if (customerId) matched++
      else if (plate) unmatchedPlates.set(plate, (unmatchedPlates.get(plate) ?? 0) + 1)

      let code = (row.编号 ?? '').trim() || `LEGACY-${row.序号}`
      if (usedCodes.has(code)) code = `${code}-${row.序号}`
      usedCodes.add(code)
      const res = await pg.query(
        `INSERT INTO erp.paper_orders (
           code, plate_name, front_plates, back_plates, paper_name, paper_weight_gsm,
           sheet_size, cut_size, imposition, print_quantity, waste_quantity, color_count,
           delivery_date, surface_treatment, reference_sample, order_date, paper_total,
           thickness_note, customer_id, customer_match_rule, legacy_seq
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21
         )
         ON CONFLICT (legacy_seq) DO NOTHING`,
        [
          code,
          row.版号,
          row.正面印版数量,
          row.背面印版数量,
          row.纸张名称,
          row.纸张克重,
          row.备纸尺寸,
          row.裁切尺寸,
          row.开数,
          row.印刷数量,
          row.损耗,
          row.色数,
          toDate(row.交货期),
          row.表面处理,
          row.参照样,
          toDate(row.制单日期),
          row.纸张总数,
          row.厚度,
          customerId,
          rule,
          row.序号,
        ],
      )
      if ((res.rowCount ?? 0) > 0) inserted++
      else skipped++
    }

    await pg.query('COMMIT')

    const matchRate = paperOrders.length
      ? ((matched / paperOrders.length) * 100).toFixed(1)
      : '0'
    console.log('--- Migration complete ---')
    console.log(`Paper types: ${paperTypeCount}`)
    console.log(`Prefix rules: ${ruleCount}`)
    console.log(`Paper orders inserted: ${inserted}, skipped (existing): ${skipped}`)
    console.log(`Customer match rate: ${matched}/${paperOrders.length} (${matchRate}%)`)

    const topUnmatched = [...unmatchedPlates.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20)
    if (topUnmatched.length) {
      console.log('Top unmatched 版号:')
      for (const [plate, cnt] of topUnmatched) {
        console.log(`  ${cnt}x  ${plate}`)
      }
    }
  } catch (e) {
    await pg.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    await mysqlConn.end()
    await pg.end()
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
