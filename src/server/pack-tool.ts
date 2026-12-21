'use server'

import type { PackComponent } from '@/lib/pack-calc'
import { extractOrderBoxes, type OrderBox } from '@/lib/pack-calc'
import { query } from '@/lib/db'
import { containsLikePattern } from '@/lib/like-pattern'
import { redactActionError } from '@/lib/server-errors'

import { requireUser } from './auth'

export type PackOrderHit = {
  id: string
  code: string
  title: string
  customerName: string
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
      [q, q ? containsLikePattern(q) : ''],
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
    const r = await query<{
      components: { items?: PackComponent[] } | null
      customer_id: string
    }>(`SELECT components, customer_id FROM erp.orders WHERE id = $1`, [id])
    const row = r.rows[0]
    const items = row?.components?.items
    if (!row || !items) return { ok: false, message: '订单不存在' }
    const boxes = extractOrderBoxes(items)
    // 产品层实称单盒重（0073）：有值时装箱优先于规格估算
    const names = [...new Set(boxes.map((b) => b.productName).filter(Boolean))] as string[]
    if (names.length > 0) {
      const actual = await query<{ normalized_name: string; actual_unit_weight_g: string | null }>(
        `SELECT normalized_name, actual_unit_weight_g::text AS actual_unit_weight_g
         FROM erp.products
         WHERE customer_id = $1
           AND normalized_name IN (SELECT erp.normalize_product_name(n) FROM unnest($2::text[]) AS n)`,
        [row.customer_id, names],
      )
      const normalize = (s: string) =>
        s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
      const byNormalized = new Map(actual.rows.map((p) => [p.normalized_name, p.actual_unit_weight_g]))
      for (const box of boxes) {
        const raw = box.productName ? byNormalized.get(normalize(box.productName)) : null
        const grams = raw ? Number(raw) : null
        box.actualUnitWeightG = grams && grams > 0 ? grams : null
      }
    }
    return { ok: true, boxes }
  } catch (e) {
    return { ok: false, message: redactActionError('loadPackOrderBoxes', e).message }
  }
}

/**
 * 保存产品实称单盒重（克）到产品层，同客户同商品后续订单装箱自动带入并
 * 优先于估算。grams 为 null 时清除实称值，回到估算。
 */
export async function saveActualUnitWeight(input: {
  orderId: string
  productName: string
  grams: number | null
}): Promise<{ ok: true } | { ok: false; message: string }> {
  await requireUser()
  const orderId = input.orderId.trim()
  const productName = input.productName.trim()
  if (!orderId || !productName) return { ok: false, message: '缺少订单或商品名，无法保存实际重量' }
  if (input.grams !== null && !(Number.isFinite(input.grams) && input.grams > 0 && input.grams <= 100000)) {
    return { ok: false, message: '实际重量请填大于 0 的克数，或留空清除' }
  }
  try {
    const order = await query<{ customer_id: string }>(
      `SELECT customer_id FROM erp.orders WHERE id = $1`,
      [orderId],
    )
    const customerId = order.rows[0]?.customer_id
    if (!customerId) return { ok: false, message: '订单不存在' }
    await query(
      `INSERT INTO erp.products (customer_id, name, normalized_name, actual_unit_weight_g, manually_maintained)
       VALUES ($1, $2, erp.normalize_product_name($2), $3, true)
       ON CONFLICT (customer_id, normalized_name)
       DO UPDATE SET actual_unit_weight_g = EXCLUDED.actual_unit_weight_g`,
      [customerId, productName, input.grams],
    )
    return { ok: true }
  } catch (e) {
    return { ok: false, message: redactActionError('saveActualUnitWeight', e).message }
  }
}
