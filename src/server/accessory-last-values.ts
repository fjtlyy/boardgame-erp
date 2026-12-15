'use server'

import type { PoolClient } from 'pg'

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
  // 客户专属最近值优先，其次通用，避免串客户
  const r = await query<Row>(
    `SELECT accessory_code, customer_id, values, usage_count, last_used_at
     FROM erp.accessory_last_values
     WHERE accessory_code = $1 AND (customer_id = $2 OR customer_id IS NULL)
     ORDER BY (customer_id IS NOT NULL) DESC, last_used_at DESC
     LIMIT 1`,
    [code, customerId ?? null],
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

