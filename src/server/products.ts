'use server'

import type { PoolClient } from 'pg'

import { ACCESSORY_REGISTRY } from '@/config/accessoryConfig'
import { query } from '@/lib/db'
import { requireUser } from './auth'
import {
  componentLabelFromValues,
  sortComponentsByAccessoryOrder,
} from '@/lib/sort-components'

export type ProductTemplateComponent = {
  accessoryCode: string
  values: Record<string, unknown>
}

export type ProductTemplateSummary = {
  id: string
  name: string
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
  components: ProductTemplateComponent[]
  usage_count: number
  last_used_at: string
}

const ALL_COLS = 'id, name, components, usage_count, last_used_at'

export async function listProductTemplates(): Promise<ProductTemplateSummary[]> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const r = await query<Row>(
    `SELECT ${ALL_COLS} FROM erp.product_templates ORDER BY usage_count DESC, last_used_at DESC`,
  )
  return r.rows.map((row) => ({
    id: row.id,
    name: row.name,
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

export async function getProductTemplate(name: string): Promise<ProductTemplate | null> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const trimmed = name.trim()
  if (!trimmed) return null
  const r = await query<Row>(`SELECT ${ALL_COLS} FROM erp.product_templates WHERE name = $1`, [
    trimmed,
  ])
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
): Promise<void> {
  const trimmed = name.trim()
  if (!trimmed) return
  await client.query(`SELECT erp.product_template_touch($1, $2::jsonb)`, [
    trimmed,
    JSON.stringify(components),
  ])
}
