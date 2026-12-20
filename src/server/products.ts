'use server'

import type { PoolClient } from 'pg'

import { ACCESSORY_REGISTRY } from '@/config/accessoryConfig'
import { query, withTransaction } from '@/lib/db'
import { recordEntityAudit } from './entity-audit'
import { requireAdmin, requireUser } from './auth'
import { resolveComponentKind } from '@/lib/component-kind'
import { normalizeProductName } from '@/lib/product-identity'
import {
  componentLabelFromValues,
  sortComponentsByAccessoryOrder,
} from '@/lib/sort-components'

export type ProductTemplateComponent = {
  accessoryCode: string
  /** 受控种类码（kind_code）；旧数据可空，读取时按 kindLabel 映射补齐 */
  kindCode?: string
  alias?: string | null
  values: Record<string, unknown>
}

/** 部件集读取时补齐 kindCode（旧商品库/历史部件无码按 kindLabel 映射，未知 custom） */
function stampProductComponents(
  components: ProductTemplateComponent[],
): ProductTemplateComponent[] {
  return components.map((c) => ({
    ...c,
    kindCode: resolveComponentKind({
      type: c.accessoryCode,
      kindCode: c.kindCode ?? null,
      alias: c.alias ?? null,
      values: c.values ?? {},
    }).kindCode,
  }))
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

/**
 * product_templates 已退役（DB 审计第 4 批，迁移 0050）：
 *  - 订单保存不再写模板（消除 products/templates/最近值三写漂移）；
 *  - 通用模板（customer_id 为空）已归档隔离，任何读取都不再回退通用行，
 *    消除串客户带规格；客户专属模板在迁移时合并进 erp.products（缺失才补）；
 *  - 下列兼容入口改读商品库 erp.products，返回形状不变，旧调用方不回归。
 * 模板表保留只读归档（retired_at 标记），回滚只需恢复旧代码读取，不删数据。
 */
export async function listProductTemplates(): Promise<ProductTemplateSummary[]> {
  const products = await listCustomerProducts({ limit: 500 })
  return products.map((prod) => ({
    id: prod.id,
    name: prod.name,
    customerId: prod.customerId,
    sets: null,
    componentCount: prod.components.length,
    usageCount: prod.usageCount,
    lastUsedAt: prod.lastUsedAt,
  }))
}

/**
 * 已在业务数据中出现、且带有非空 SKU 的配件 type（标准 + custom）。
 * 来源：商品库 `erp.products.components` 与历史订单 `orders.components.items`
 * （模板退役后不再读 product_templates）。
 */
export async function listAccessoryCodesWithPersistedSku(): Promise<string[]> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const known = new Set(Object.keys(ACCESSORY_REGISTRY))
  const r = await query<{ code: string }>(
    `
    SELECT DISTINCT lower(btrim(code)) AS code
    FROM (
      SELECT elem ->> 'accessoryCode' AS code
      FROM erp.products t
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

/**
 * 兼容入口：按客户+商品名读商品库整套部件。
 * 无客户上下文时返回 null——同名可能属于不同客户，绝不回退通用模板猜一家。
 */
export async function getProductTemplate(
  name: string,
  customerId?: string | null,
): Promise<ProductTemplate | null> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const trimmed = name.trim()
  if (!trimmed || !customerId) return null
  const products = await listCustomerProducts({
    customerId,
    normalizedNames: [normalizeProductName(trimmed)],
    limit: 1,
  })
  const prod = products[0]
  if (!prod) return null
  const components = sortComponentsByAccessoryOrder(
    stampProductComponents(prod.components),
    (c) => ({
      type: c.accessoryCode,
      label: componentLabelFromValues(
        typeof c.values?.alias === 'string' ? c.values.alias : null,
        c.values,
      ),
    }),
  )
  return {
    id: prod.id,
    name: prod.name,
    customerId: prod.customerId,
    sets: null,
    components,
    componentCount: components.length,
    usageCount: prod.usageCount,
    lastUsedAt: prod.lastUsedAt,
  }
}

// ─── 商品身份层（erp.products，迁移 0046） ────────────────────────────────────
// (customer_id, normalized_name) 唯一：同名跨客户隔离。订单保存时 upsert
// 最新完整部件集；人工维护（manually_maintained）后订单保存不覆盖部件集。
// product_templates 已退役停写（0050），本表是唯一商品身份与部件集来源。

export type CustomerProduct = {
  id: string
  customerId: string
  customerName: string
  name: string
  normalizedName: string
  components: ProductTemplateComponent[]
  sourceOrderId: string | null
  sourceOrderCode: string | null
  sourceSampleCode?: string | null
  sourceSampleRevision?: number | null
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
  o.code AS source_order_code, p.source_sample_code, p.source_sample_revision, p.usage_count, p.last_used_at, p.manually_maintained, p.active`

function toCustomerProduct(row: ProductRow): CustomerProduct {
  return {
    id: row.id,
    customerId: row.customer_id,
    customerName: row.customer_name,
    name: row.name,
    normalizedName: row.normalized_name,
    components: stampProductComponents(Array.isArray(row.components) ? row.components : []),
    sourceOrderId: row.source_order_id,
    sourceOrderCode: row.source_order_code,
    sourceSampleCode: (row as {source_sample_code?:string|null}).source_sample_code ?? null,
    sourceSampleRevision: (row as {source_sample_revision?:number|null}).source_sample_revision ?? null,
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
    const legacyCols = PRODUCT_COLS.replace(', p.active', '').replace('p.source_sample_code, p.source_sample_revision, ', '')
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

// ─── 命名词典：商品改名 / 合并（DB 审计第 4 批） ─────────────────────────────
// 疑似重复（如「80 S」与「80s」）只由数据质量报告列候选，绝不自动合并；
// 管理员确认后经下列入口改名/合并：同事务写别名（旧名→新名，客户维度）
// 与 entity_audit，历史订单 productName 快照不动，AI 按别名仍能找到。

type ProductAdminRow = {
  id: string
  customer_id: string
  name: string
  normalized_name: string
  components: ProductTemplateComponent[]
  usage_count: number
  active: boolean
}

async function rememberProductNameAliasInTx(
  client: PoolClient,
  customerId: string,
  alias: string,
  target: string,
  actorId: string,
): Promise<void> {
  if (normalizeProductName(alias) === normalizeProductName(target)) return
  await client.query(
    `INSERT INTO erp.aliases (kind, alias, target, customer_id, created_by)
     VALUES ('product', $1, $2, $3, $4)
     ON CONFLICT (customer_id, kind, alias) WHERE customer_id IS NOT NULL
     DO UPDATE SET target = EXCLUDED.target, usage_count = erp.aliases.usage_count + 1`,
    [alias.trim(), target.trim(), customerId, actorId],
  )
}

/** 商品改名（仅管理员）：新名与同客户已有商品冲突时拒绝（请改走合并）。 */
export async function renameCustomerProduct(
  productId: string,
  newName: string,
): Promise<{ ok: true } | { ok: false; errors: string[] }> {
  const admin = await requireAdmin()
  const trimmed = newName.trim()
  if (!trimmed) return { ok: false, errors: ['新商品名不能为空'] }
  return withTransaction(async (client) => {
    const cur = await client.query<ProductAdminRow>(
      `SELECT id, customer_id, name, normalized_name, components, usage_count, active
       FROM erp.products WHERE id = $1 FOR UPDATE`,
      [productId],
    )
    const row = cur.rows[0]
    if (!row) return { ok: false as const, errors: ['商品不存在'] }
    const normalized = normalizeProductName(trimmed)
    if (normalized !== row.normalized_name) {
      const clash = await client.query<{ id: string; name: string }>(
        `SELECT id, name FROM erp.products
         WHERE customer_id = $1 AND normalized_name = $2 AND id <> $3`,
        [row.customer_id, normalized, productId],
      )
      if (clash.rows[0]) {
        return {
          ok: false as const,
          errors: [`同客户已有商品「${clash.rows[0].name}」，改名会撞身份；如是同一商品请用合并`],
        }
      }
    }
    await client.query(
      `UPDATE erp.products
       SET name = $2, normalized_name = $3, manually_maintained = true, updated_at = now()
       WHERE id = $1`,
      [productId, trimmed, normalized],
    )
    await rememberProductNameAliasInTx(client, row.customer_id, row.name, trimmed, admin.id)
    await recordEntityAudit(client, {
      entityType: 'product',
      entityId: productId,
      entityLabel: trimmed,
      action: 'update',
      actorId: admin.id,
      customerId: row.customer_id,
      before: { name: row.name, normalizedName: row.normalized_name },
      after: { name: trimmed, normalizedName: normalized },
    })
    return { ok: true as const }
  })
}

/**
 * 商品合并（仅管理员）：source 并入 target（同客户）。
 * target 保留自身部件集（为空才用 source 的）；usage 累加；
 * source 停用并记 merged_into_id（0050），旧名记别名指向 target；
 * 历史订单快照不动。不可跨客户合并。
 */
export async function mergeCustomerProducts(
  sourceProductId: string,
  targetProductId: string,
): Promise<{ ok: true } | { ok: false; errors: string[] }> {
  const admin = await requireAdmin()
  if (sourceProductId === targetProductId) {
    return { ok: false, errors: ['不能把商品合并到自己'] }
  }
  return withTransaction(async (client) => {
    const rows = await client.query<ProductAdminRow>(
      `SELECT id, customer_id, name, normalized_name, components, usage_count, active
       FROM erp.products WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
      [[sourceProductId, targetProductId]],
    )
    const source = rows.rows.find((r) => r.id === sourceProductId)
    const target = rows.rows.find((r) => r.id === targetProductId)
    if (!source || !target) return { ok: false as const, errors: ['源商品或目标商品不存在'] }
    if (source.customer_id !== target.customer_id) {
      return { ok: false as const, errors: ['不能跨客户合并商品'] }
    }
    const targetComponents =
      Array.isArray(target.components) && target.components.length > 0
        ? target.components
        : source.components
    await client.query(
      `UPDATE erp.products
       SET components = $2::jsonb, usage_count = usage_count + $3,
           manually_maintained = true, active = true, updated_at = now()
       WHERE id = $1`,
      [targetProductId, JSON.stringify(targetComponents ?? []), source.usage_count],
    )
    await client.query(
      `UPDATE erp.products
       SET active = false, merged_into_id = $2, updated_at = now()
       WHERE id = $1`,
      [sourceProductId, targetProductId],
    )
    await rememberProductNameAliasInTx(
      client,
      source.customer_id,
      source.name,
      target.name,
      admin.id,
    )
    await recordEntityAudit(client, {
      entityType: 'product',
      entityId: sourceProductId,
      entityLabel: source.name,
      action: 'archive',
      actorId: admin.id,
      customerId: source.customer_id,
      before: { name: source.name, active: source.active, usageCount: source.usage_count },
      after: { name: source.name, active: false, mergedInto: target.name },
    })
    await recordEntityAudit(client, {
      entityType: 'product',
      entityId: targetProductId,
      entityLabel: target.name,
      action: 'update',
      actorId: admin.id,
      customerId: target.customer_id,
      before: { usageCount: target.usage_count, componentCount: target.components?.length ?? 0 },
      after: {
        usageCount: target.usage_count + source.usage_count,
        componentCount: targetComponents?.length ?? 0,
        mergedFrom: source.name,
      },
    })
    return { ok: true as const }
  })
}
