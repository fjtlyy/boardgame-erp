'use server'

import type { PoolClient } from 'pg'

import { COMPONENT_KINDS, resolveComponentKind } from '@/lib/component-kind'
import { query } from '@/lib/db'

import { requireUser } from './auth'

export type AccessoryLastValuesRow = {
  accessoryCode: string
  customerId: string | null
  values: Record<string, unknown>
  usageCount: number
  lastUsedAt: string
}

type Row = {
  accessory_code: string
  customer_id: string | null
  values: Record<string, unknown>
  usage_count: number
  last_used_at: string
}

export async function getAccessoryLastValues(
  accessoryCode: string,
  customerId?: string | null,
): Promise<AccessoryLastValuesRow | null> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const code = accessoryCode.trim()
  if (!code) return null
  // kind_code 收口后键为 kind:<code>；旧 UI/旧键 custom:<kindLabel> 归一到新键，
  // 并把旧键列为兜底候选（存量最近值迁移 0050 已改键，这里再兜一层）。
  const keys: string[] = [code]
  if (code.startsWith('custom:')) {
    const label = code.slice('custom:'.length)
    const resolved = resolveComponentKind({ type: 'custom', kindLabel: label })
    if (resolved.known) keys.unshift(`kind:${resolved.kindCode}`)
  } else if (code.startsWith('kind:')) {
    const kind = COMPONENT_KINDS.find((k) => k.code === code.slice('kind:'.length))
    if (kind) {
      for (const alias of kind.aliases) keys.push(`custom:${alias}`)
    }
  }
  const uniqueKeys = [...new Set(keys)]
  // 已选客户：只读该客户最近值，不再回退通用行（通用行可能是别家规格，串客户）；
  // 未选客户：只读通用行。写入侧订单保存始终带客户，不再产生新的通用行。
  const r = await query<Row>(
    `SELECT accessory_code, customer_id, values, usage_count, last_used_at
     FROM erp.accessory_last_values
     WHERE accessory_code = ANY($1::text[])
       AND ($2::uuid IS NULL AND customer_id IS NULL OR customer_id = $2)
     ORDER BY array_position($1::text[], accessory_code), last_used_at DESC
     LIMIT 1`,
    [uniqueKeys, customerId ?? null],
  )
  if (r.rows.length === 0) return null
  const row = r.rows[0]
  return {
    accessoryCode: row.accessory_code,
    customerId: row.customer_id,
    values: row.values ?? {},
    usageCount: row.usage_count,
    lastUsedAt: row.last_used_at,
  }
}

export async function touchAccessoryLastValuesInTx(
  client: PoolClient,
  accessoryCode: string,
  values: Record<string, unknown>,
  customerId?: string | null,
): Promise<void> {
  const code = accessoryCode.trim()
  if (!code) return
  await client.query(`SELECT erp.accessory_last_values_touch($1, $2::jsonb, $3)`, [
    code,
    JSON.stringify(values ?? {}),
    customerId ?? null,
  ])
}

