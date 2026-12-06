'use server'

import type { PackComponent } from '@/lib/pack-calc'
import { extractOrderBoxes, type OrderBox } from '@/lib/pack-calc'
import { query } from '@/lib/db'
import { redactActionError } from '@/lib/server-errors'

import { requireUser } from './auth'

export type PackOrderHit = {
  id: string
  code: string
  title: string
  customerName: string
}

function likePattern(keyword: string) {
  return `%${keyword.replace(/[\\%_]/g, '\\$&')}%`
}

export async function searchPackOrders(
  keyword: string,
): Promise<{ ok: true; orders: PackOrderHit[] } | { ok: false; message: string }> {
  await requireUser()
  const q = keyword.trim()
  try {
    const r = await query<{ id: string; code: string; title: string; customer_name: string }>(
      `SELECT id, code, title, customer_name
       FROM erp.v_order_summary
       WHERE ($1::text = '' OR code ILIKE $2 ESCAPE '\\' OR title ILIKE $2 ESCAPE '\\' OR customer_name ILIKE $2 ESCAPE '\\')
       ORDER BY created_at DESC
       LIMIT 15`,
      [q, q ? likePattern(q) : ''],
    )
    return {
      ok: true,
      orders: r.rows.map((row) => ({
        id: row.id,
        code: row.code,
        title: row.title,
        customerName: row.customer_name,
      })),
    }
  } catch (e) {
    return { ok: false, message: redactActionError('searchPackOrders', e).message }
  }
}

export async function loadPackOrderBoxes(
  orderId: string,
): Promise<{ ok: true; boxes: OrderBox[] } | { ok: false; message: string }> {
  await requireUser()
  const id = orderId.trim()
  if (!id) return { ok: false, message: '请选择订单' }
  try {
    const r = await query<{ components: { items?: PackComponent[] } | null }>(
      `SELECT components FROM erp.orders WHERE id = $1`,
      [id],
    )
    const items = r.rows[0]?.components?.items
    if (!items) return { ok: false, message: '订单不存在' }
    return { ok: true, boxes: extractOrderBoxes(items) }
  } catch (e) {
    return { ok: false, message: redactActionError('loadPackOrderBoxes', e).message }
  }
}
