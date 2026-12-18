'use server'

import type { PoolClient } from 'pg'

import { ACCESSORY_REGISTRY } from '@/config/accessoryConfig'
import { query, withTransaction } from '@/lib/db'
import { recordEntityAudit } from './entity-audit'
import { requireAdmin, requireUser } from './auth'
import {
  componentLabelFromValues,
  sortComponentsByAccessoryOrder,
} from '@/lib/sort-components'

export type ProductTemplateComponent = {
  accessoryCode: string
  alias?: string | null
  values: Record<string, unknown>
}

export type ProductTemplateSummary = {
  id: string
  name: string
  customerId: string | null
  sets: number | null
  componentCount: number
  usageCount: number
  lastUsedAt: string
}

export type ProductTemplate = ProductTemplateSummary & {
  components: ProductTemplateComponent[]
}

type Row = {
  id: string
  name: string
  customer_id: string | null
  sets: number | null
  components: ProductTemplateComponent[]
  usage_count: number
  last_used_at: string
}

const ALL_COLS = 'id, name, customer_id, sets, components, usage_count, last_used_at'

export async function listProductTemplates(): Promise<ProductTemplateSummary[]> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const r = await query<Row>(
    `SELECT ${ALL_COLS} FROM erp.product_templates ORDER BY usage_count DESC, last_used_at DESC`,
  )
  return r.rows.map((row) => ({
    id: row.id,
    name: row.name,
    customerId: row.customer_id,
    sets: row.sets,
    componentCount: Array.isArray(row.components) ? row.components.length : 0,
    usageCount: row.usage_count,
    lastUsedAt: row.last_used_at,
  }))
}

/**
 * 已在业务数据中出现、且带有非空 SKU 的配件 type（标准 + custom）。
 * 来源：商品模板 `product_templates.components` 与历史订单 `orders.components.items`。
 */
export async function listAccessoryCodesWithPersistedSku(): Promise<string[]> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const known = new Set(Object.keys(ACCESSORY_REGISTRY))
  const r = await query<{ code: string }>(
    `
    SELECT DISTINCT lower(btrim(code)) AS code
    FROM (
      SELECT elem ->> 'accessoryCode' AS code
      FROM erp.product_templates t
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(t.components) = 'array' THEN t.components ELSE '[]'::jsonb END
      ) AS elem
      WHERE COALESCE(btrim(elem ->> 'accessoryCode'), '') <> ''
        AND COALESCE(btrim(elem -> 'values' ->> 'sku'), '') <> ''

      UNION

      SELECT item ->> 'type' AS code
      FROM erp.orders o
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(o.components -> 'items', '[]'::jsonb)) AS item
      WHERE COALESCE(btrim(item ->> 'type'), '') <> ''
        AND COALESCE(btrim(item -> 'values' ->> 'sku'), '') <> ''
    ) u
    WHERE lower(btrim(code)) IS NOT NULL AND lower(btrim(code)) <> ''
    `,
  )
  const out = new Set<string>()
  for (const row of r.rows) {
    const c = row.code?.toLowerCase().trim()
    if (c && known.has(c)) out.add(c)
  }
  return Array.from(out).sort()
}

export async function getProductTemplate(
  name: string,
  customerId?: string | null,
): Promise<ProductTemplate | null> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const trimmed = name.trim()
  if (!trimmed) return null
  // 客户专属模板优先，其次通用模板，避免串客户
  const r = await query<Row>(
    `SELECT ${ALL_COLS} FROM erp.product_templates
     WHERE name = $1 AND (customer_id = $2 OR customer_id IS NULL)
     ORDER BY (customer_id IS NOT NULL) DESC, last_used_at DESC
     LIMIT 1`,
    [trimmed, customerId ?? null],
  )
  if (r.rows.length === 0) return null
  const row = r.rows[0]
  const components = Array.isArray(row.components)
    ? sortComponentsByAccessoryOrder(row.components, (c) => ({
        type: c.accessoryCode,
        label: componentLabelFromValues(
          typeof c.values?.alias === 'string' ? c.values.alias : null,
          c.values,
        ),
      }))
    : []
  return {
    id: row.id,
    name: row.name,
    customerId: row.customer_id,
    sets: row.sets,
    components,
    componentCount: components.length,
    usageCount: row.usage_count,
    lastUsedAt: row.last_used_at,
  }
}

/**
 * 在事务里 upsert 商品模板：name 已存在 → 覆盖 components + usage_count++；否则插入。
 * 同事务内调用，避免提交失败时模板被脏写。
 */
export async function touchProductTemplateInTx(
  client: PoolClient,
  name: string,
  components: ProductTemplateComponent[],
  opts?: { customerId?: string | null; sets?: number | null; sourceOrderId?: string | null },
): Promise<void> {
  const trimmed = name.trim()
  if (!trimmed) return
  await client.query(`SELECT erp.product_template_touch($1, $2::jsonb, $3, $4, $5)`, [
    trimmed,
    JSON.stringify(components),
    opts?.customerId ?? null,
    opts?.sets ?? null,
    opts?.sourceOrderId ?? null,
  ])
}

// ─── 商品身份层（erp.products，迁移 0046） ────────────────────────────────────
// (customer_id, normalized_name) 唯一：同名跨客户隔离。订单保存时 upsert
// 最新完整部件集；人工维护（manually_maintained）后订单保存不覆盖部件集。
// product_templates 保留并存（模板/最近值），本表是 AI 建单优先引用的商品库。

export type CustomerProduct = {
  id: string
  customerId: string
  customerName: string
  name: string
  normalizedName: string
  components: ProductTemplateComponent[]
  sourceOrderId: string | null
  sourceOrderCode: string | null
  usageCount: number
  lastUsedAt: string
  manuallyMaintained: boolean
  active: boolean
}

type ProductRow = {
  id: string
  customer_id: string
  customer_name: string
  name: string
  normalized_name: string
  components: CustomerProduct['components']
  source_order_id: string | null
  source_order_code: string | null
  usage_count: number
  last_used_at: string
  manually_maintained: boolean
  active?: boolean
}

const PRODUCT_COLS = `p.id, p.customer_id, c.name AS customer_name, p.name,
  p.normalized_name, p.components, p.source_order_id,
  o.code AS source_order_code, p.usage_count, p.last_used_at, p.manually_maintained, p.active`

function toCustomerProduct(row: ProductRow): CustomerProduct {
  return {
    id: row.id,
    customerId: row.customer_id,
    customerName: row.customer_name,
    name: row.name,
    normalizedName: row.normalized_name,
    components: Array.isArray(row.components) ? row.components : [],
    sourceOrderId: row.source_order_id,
    sourceOrderCode: row.source_order_code,
    usageCount: row.usage_count,
    lastUsedAt: row.last_used_at,
    manuallyMaintained: row.manually_maintained,
    active: row.active ?? true,
  }
}

/** 订单保存同事务 upsert 商品身份；无商品名不建（不猜）。 */
export async function touchProductIdentityInTx(
  client: PoolClient,
  customerId: string,
  name: string,
  components: ProductTemplateComponent[],
  sourceOrderId?: string | null,
  actorId?: string | null,
): Promise<void> {
  const trimmed = name.trim()
  if (!trimmed || !customerId) return
  // 审计取舍：商品库 upsert 是订单保存的系统自动副作用，每次建单都记会刷屏；
  // 只在新建商品、或部件集/名称内容真正变化时记一条 source='system'，
  // usage_count/last_used_at 的例行累计不记。人工维护行部件集不被覆盖，
  // 内容不变自然不记。
  const beforeRes = await client.query<{
    id: string; name: string; components: unknown; manually_maintained: boolean
  }>(
    `SELECT id, name, components, manually_maintained FROM erp.products
     WHERE customer_id = $1 AND normalized_name = erp.normalize_product_name($2)`,
    [customerId, trimmed],
  )
  const before = beforeRes.rows[0] ?? null
  const touched = await client.query<{ id: string | null }>(
    `SELECT erp.product_identity_touch($1, $2, $3::jsonb, $4) AS id`,
    [customerId, trimmed, JSON.stringify(components), sourceOrderId ?? null],
  )
  const productId = touched.rows[0]?.id ?? before?.id ?? null
  if (!productId) return
  if (!before) {
    await recordEntityAudit(client, {
      entityType: 'product',
      entityId: productId,
      entityLabel: trimmed,
      action: 'create',
      actorId: actorId ?? null,
      source: 'system',
      orderId: sourceOrderId ?? null,
      customerId,
      before: null,
      after: { name: trimmed, components, componentCount: components.length },
    })
  } else if (!before.manually_maintained) {
    await recordEntityAudit(client, {
      entityType: 'product',
      entityId: productId,
      entityLabel: trimmed,
      action: 'update',
      actorId: actorId ?? null,
      source: 'system',
      orderId: sourceOrderId ?? null,
      customerId,
      before: {
        name: before.name,
        components: before.components,
        componentCount: Array.isArray(before.components) ? before.components.length : null,
      },
      after: { name: trimmed, components, componentCount: components.length },
    })
  }
}

/** 商品库查询：按客户和/或归一化名精确、关键词模糊（AI 产品查询与建单引用共用）。 */
export async function listCustomerProducts(opts?: {
  customerId?: string | null
  normalizedNames?: string[]
  keyword?: string
  limit?: number
  includeInactive?: boolean
}): Promise<CustomerProduct[]> {
  await requireUser()
  const conditions: string[] = opts?.includeInactive ? [] : ['p.active']
  const params: unknown[] = []
  if (opts?.customerId) {
    params.push(opts.customerId)
    conditions.push(`p.customer_id = $${params.length}`)
  }
  if (opts?.normalizedNames && opts.normalizedNames.length > 0) {
    params.push(opts.normalizedNames)
    conditions.push(`p.normalized_name = ANY($${params.length}::text[])`)
  }
  if (opts?.keyword?.trim()) {
    params.push(`%${opts.keyword.trim().replace(/[%_\\]/g, '\\$&')}%`)
    conditions.push(`p.name ILIKE $${params.length}`)
  }
  params.push(Math.min(Math.max(opts?.limit ?? 100, 1), 500))
  const sql = (cols: string, conds: string[]) => `SELECT ${cols}
     FROM erp.products p
     JOIN erp.customers c ON c.id = p.customer_id
     LEFT JOIN erp.orders o ON o.id = p.source_order_id
     ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''}
     ORDER BY p.last_used_at DESC, p.usage_count DESC
     LIMIT $${params.length}`
  try {
    const r = await query<ProductRow>(sql(PRODUCT_COLS, conditions), params)
    return r.rows.map(toCustomerProduct)
  } catch (e) {
    if ((e as { code?: string })?.code !== '42703') throw e
    // 0047 未跑：无 active 列，退回旧列集合（全部视为启用）
    const legacyCols = PRODUCT_COLS.replace(', p.active', '')
    const legacyConds = conditions.filter((c) => c !== 'p.active')
    const r = await query<ProductRow>(sql(legacyCols, legacyConds), params)
    return r.rows.map(toCustomerProduct)
  }
}

/** 停用/恢复商品身份（仅管理员）：停用后 AI 建单与产品查询不再引用，历史订单不受影响。 */
export async function setCustomerProductActive(
  productId: string,
  active: boolean,
): Promise<{ ok: true } | { ok: false; errors: string[] }> {
  const admin = await requireAdmin()
  return withTransaction(async (client) => {
    const cur = await client.query<{
      name: string; customer_id: string; active: boolean
    }>(
      `SELECT name, customer_id, active FROM erp.products WHERE id = $1 FOR UPDATE`,
      [productId],
    )
    if (!cur.rows[0]) return { ok: false as const, errors: ['商品不存在'] }
    await client.query(
      `UPDATE erp.products SET active = $2, updated_at = now() WHERE id = $1`,
      [productId, active],
    )
    await recordEntityAudit(client, {
      entityType: 'product',
      entityId: productId,
      entityLabel: cur.rows[0].name,
      action: active ? 'restore' : 'archive',
      actorId: admin.id,
      customerId: cur.rows[0].customer_id,
      before: { active: cur.rows[0].active },
      after: { active },
    })
    return { ok: true as const }
  })
}
