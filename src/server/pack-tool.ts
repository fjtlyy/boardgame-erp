'use server'

import type { PackComponent } from '@/lib/pack-calc'
import { extractOrderBoxes, type OrderBox } from '@/lib/pack-calc'
import { query } from '@/lib/db'
import { containsLikePattern } from '@/lib/like-pattern'
import {
  isActualWeightStale,
  productSpecFingerprint,
} from '@/lib/product-inspection'
import { redactActionError } from '@/lib/server-errors'
import { productGroupKeyOf } from '@/lib/unit-weight'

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
    // 产品层实测单盒重（0073 + 0077 来源/指纹）：有值时装箱优先于估算，
    // 标来源订单/日期；本订单规格与实测时不同标可能过期（仍带入，请核对）。
    const names = [...new Set(boxes.map((b) => b.productName).filter(Boolean))] as string[]
    if (names.length > 0) {
      type ActualRow = {
        normalized_name: string
        actual_unit_weight_g: string | null
        source_order_code: string | null
        measured_at: string | null
        spec_fingerprint: string | null
      }
      let rows: ActualRow[] = []
      try {
        const actual = await query<ActualRow>(
          `SELECT p.normalized_name,
                  p.actual_unit_weight_g::text AS actual_unit_weight_g,
                  so.code AS source_order_code,
                  p.actual_weight_measured_at::text AS measured_at,
                  p.actual_weight_spec_fingerprint AS spec_fingerprint
           FROM erp.products p
           LEFT JOIN erp.orders so ON so.id = p.actual_weight_source_order_id
           WHERE p.customer_id = $1
             AND p.normalized_name IN (SELECT erp.normalize_product_name(n) FROM unnest($2::text[]) AS n)`,
          [row.customer_id, names],
        )
        rows = actual.rows
      } catch (e) {
        if ((e as { code?: string })?.code !== '42703') throw e
        const actual = await query<ActualRow>(
          `SELECT normalized_name, actual_unit_weight_g::text AS actual_unit_weight_g,
                  NULL AS source_order_code, NULL AS measured_at,
                  NULL AS spec_fingerprint
           FROM erp.products
           WHERE customer_id = $1
             AND normalized_name IN (SELECT erp.normalize_product_name(n) FROM unnest($2::text[]) AS n)`,
          [row.customer_id, names],
        )
        rows = actual.rows
      }
      const normalize = (s: string) =>
        s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
      const byNormalized = new Map(rows.map((p) => [p.normalized_name, p]))
      for (const box of boxes) {
        const hit = box.productName ? byNormalized.get(normalize(box.productName)) : undefined
        const grams = hit?.actual_unit_weight_g ? Number(hit.actual_unit_weight_g) : null
        box.actualUnitWeightG = grams && grams > 0 ? grams : null
        if (box.actualUnitWeightG && hit) {
          box.actualWeightSourceLabel =
            `验货实测${hit.source_order_code ? `，来自订单 ${hit.source_order_code}` : '（商品库实称）'}` +
            `${hit.measured_at ? `，${hit.measured_at.slice(0, 10)}` : ''}`
          const groupKey = box.productGroup
            ? box.productGroup
            : productGroupKeyOf({ id: box.componentId, productGroup: null })
          const groupItems = items.filter(
            (it) =>
              productGroupKeyOf({
                id: it.id,
                productGroup: (it as { productGroup?: string | null }).productGroup ?? null,
              }) === groupKey,
          )
          box.actualWeightStale = isActualWeightStale(
            hit.spec_fingerprint,
            productSpecFingerprint(groupItems),
          )
        } else {
          box.actualWeightSourceLabel = null
          box.actualWeightStale = false
        }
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
  const user = await requireUser()
  const orderId = input.orderId.trim()
  const productName = input.productName.trim()
  if (!orderId || !productName) return { ok: false, message: '缺少订单或商品名，无法保存实际重量' }
  if (input.grams !== null && !(Number.isFinite(input.grams) && input.grams > 0 && input.grams <= 100000)) {
    return { ok: false, message: '实际重量请填大于 0 的克数，或留空清除' }
  }
  try {
    const order = await query<{
      customer_id: string
      status: string
      components: { items?: PackComponent[] } | null
    }>(
      `SELECT customer_id, status::text AS status, components FROM erp.orders WHERE id = $1`,
      [orderId],
    )
    const customerId = order.rows[0]?.customer_id
    if (!customerId) return { ok: false, message: '订单不存在' }
    if (order.rows[0]?.status === 'merged' || order.rows[0]?.status === 'cancelled') {
      return { ok: false, message: '已合并/已取消订单不能保存实际重量，请到保留单/有效订单操作' }
    }
    const groupItems = (order.rows[0]?.components?.items ?? []).filter(
      (it) => it.productName?.trim() === productName,
    )
    const fingerprint =
      input.grams !== null && groupItems.length > 0
        ? productSpecFingerprint(groupItems)
        : null
    try {
      await query(
        `INSERT INTO erp.products
           (customer_id, name, normalized_name, actual_unit_weight_g, manually_maintained,
            actual_weight_source_order_id, actual_weight_measured_at,
            actual_weight_by, actual_weight_spec_fingerprint)
         VALUES ($1, $2, erp.normalize_product_name($2), $3, true,
                 CASE WHEN $3::numeric IS NULL THEN NULL ELSE $4::uuid END,
                 CASE WHEN $3::numeric IS NULL THEN NULL ELSE now() END,
                 CASE WHEN $3::numeric IS NULL THEN NULL ELSE $5::uuid END,
                 $6)
         ON CONFLICT (customer_id, normalized_name)
         DO UPDATE SET
           actual_unit_weight_g = EXCLUDED.actual_unit_weight_g,
           actual_weight_source_order_id = EXCLUDED.actual_weight_source_order_id,
           actual_weight_measured_at = EXCLUDED.actual_weight_measured_at,
           actual_weight_by = EXCLUDED.actual_weight_by,
           actual_weight_spec_fingerprint = EXCLUDED.actual_weight_spec_fingerprint`,
        [customerId, productName, input.grams, orderId, user.id, fingerprint],
      )
    } catch (e) {
      if ((e as { code?: string })?.code !== '42703') throw e
      // 0077 未迁移降级：只写克数（旧行为）
      await query(
        `INSERT INTO erp.products (customer_id, name, normalized_name, actual_unit_weight_g, manually_maintained)
         VALUES ($1, $2, erp.normalize_product_name($2), $3, true)
         ON CONFLICT (customer_id, normalized_name)
         DO UPDATE SET actual_unit_weight_g = EXCLUDED.actual_unit_weight_g`,
        [customerId, productName, input.grams],
      )
    }
    return { ok: true }
  } catch (e) {
    return { ok: false, message: redactActionError('saveActualUnitWeight', e).message }
  }
}
