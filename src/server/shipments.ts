'use server'

import { z } from 'zod'

import { ORDER_STATUSES_ALLOW_SHIPMENT, type OrderStatus } from '@/lib/order-status-workflow'
import { optionalDateString } from '@/lib/date-input'
import { query, withTransaction } from '@/lib/db'
import { redactActionError } from '@/lib/server-errors'
import { requireUser } from './auth'
import { recordEntityAudit } from './entity-audit'

const ShipmentItemSchema = z.object({
  componentId: z.string().min(1),
  quantity: z.number().int().positive(),
  notes: z.string().trim().max(500).optional().nullable(),
})

const ShipAddressSchema = z.object({
  recipient: z.string().trim().max(200).optional().nullable(),
  phone: z.string().trim().max(50).optional().nullable(),
  country: z.string().trim().max(100).optional().nullable(),
  state: z.string().trim().max(100).optional().nullable(),
  city: z.string().trim().max(100).optional().nullable(),
  line1: z.string().trim().max(300).optional().nullable(),
  line2: z.string().trim().max(300).optional().nullable(),
  zip: z.string().trim().max(50).optional().nullable(),
})

const NewShipmentSchema = z.object({
  orderId: z.string().uuid(),
  carrier: z.string().trim().max(100).optional().nullable(),
  trackingNo: z.string().trim().max(100).optional().nullable(),
  shipDate: optionalDateString,
  estimatedArrival: optionalDateString,
  shipAddress: ShipAddressSchema,
  notes: z.string().trim().max(2000).optional().nullable(),
  items: z.array(ShipmentItemSchema).min(1, '至少装箱一个配件'),
})

export type NewShipmentInput = z.input<typeof NewShipmentSchema>

export type CreateShipmentResult =
  | { ok: true; shipmentId: string; shipmentCode: string; batchNo: number }
  | { ok: false; errors: Array<{ path: string[]; message: string }> }

export async function createShipment(input: NewShipmentInput): Promise<CreateShipmentResult> {
  const user = await requireUser()
  const parsed = NewShipmentSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => ({
        path: i.path.map(String),
        message: i.message,
      })),
    }
  }
  const data = parsed.data

  const seen = new Set<string>()
  for (const it of data.items) {
    if (seen.has(it.componentId)) {
      return {
        ok: false,
        errors: [{ path: ['items'], message: `配件重复装箱: ${it.componentId}` }],
      }
    }
    seen.add(it.componentId)
  }

  try {
    const result = await withTransaction(async (client) => {
      const ord = await client.query<{
        status: string; customer_id: string; code: string; title: string
      }>(
        `SELECT status::text AS status, customer_id, code, title
         FROM erp.orders WHERE id = $1 FOR UPDATE`,
        [data.orderId],
      )
      if (!ord.rows.length) throw new Error('订单不存在')
      const st = ord.rows[0].status as OrderStatus
      if (!ORDER_STATUSES_ALLOW_SHIPMENT.has(st)) {
        throw new Error('当前订单状态不允许发货，请先完成「确认 → 生产 / 质检 / 入库」直至「待发货」')
      }

      const ins = await client.query<{ id: string; code: string; batch_no: number }>(
        `INSERT INTO erp.shipments (order_id, carrier, tracking_no, ship_date, estimated_arrival,
                                    ship_address, notes, created_by)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
         RETURNING id, code, batch_no`,
        [
          data.orderId,
          data.carrier ?? null,
          data.trackingNo ?? null,
          data.shipDate ?? null,
          data.estimatedArrival ?? null,
          JSON.stringify(data.shipAddress ?? {}),
          data.notes ?? null,
          user.id,
        ],
      )
      const ship = ins.rows[0]

      for (const it of data.items) {
        await client.query(
          `INSERT INTO erp.shipment_items
             (shipment_id, order_id, component_id, quantity, notes)
           VALUES ($1, $2, $3, $4, $5)`,
          [ship.id, data.orderId, it.componentId, it.quantity, it.notes ?? null],
        )
      }

      // 推进订单状态：partially_shipped / 全部发货待收款（按已发件数与 BOM 总量）
      await client.query(
        `UPDATE erp.orders SET status = (
           CASE
             WHEN (
               SELECT COALESCE(SUM(si.quantity), 0)
               FROM erp.shipment_items si
               JOIN erp.shipments sh ON sh.id = si.shipment_id
               WHERE si.order_id = $1 AND sh.status <> 'cancelled'
             ) >= total_quantity
               THEN 'fully_shipped_awaiting_payment'::erp.order_status
             ELSE 'partially_shipped'::erp.order_status
           END
         )
         WHERE id = $1
           AND status NOT IN ('closed', 'cancelled', 'order_archived', 'merged')`,
        [data.orderId],
      )

      await recordEntityAudit(client, {
        entityType: 'shipment',
        entityId: ship.id,
        entityLabel: `${ship.code} 第${ship.batch_no}批`,
        action: 'create',
        actorId: user.id,
        orderId: data.orderId,
        customerId: ord.rows[0].customer_id,
        before: null,
        after: {
          code: ship.code,
          batchNo: ship.batch_no,
          carrier: data.carrier ?? null,
          trackingNo: data.trackingNo ?? null,
          shipDate: data.shipDate ?? null,
          estimatedArrival: data.estimatedArrival ?? null,
          shipAddress: data.shipAddress ?? {},
          notes: data.notes ?? null,
          items: data.items.map((it) => ({
            componentId: it.componentId,
            quantity: it.quantity,
            notes: it.notes ?? null,
          })),
        },
      })
      // 发货自动推进订单状态也记一条（与手工推进同口径，可追溯）
      const afterStatus = await client.query<{ status: string }>(
        `SELECT status::text AS status FROM erp.orders WHERE id = $1`,
        [data.orderId],
      )
      if (afterStatus.rows[0] && afterStatus.rows[0].status !== st) {
        await recordEntityAudit(client, {
          entityType: 'order',
          entityId: data.orderId,
          entityLabel: `${ord.rows[0].code} ${ord.rows[0].title}`,
          action: 'status',
          actorId: user.id,
          orderId: data.orderId,
          customerId: ord.rows[0].customer_id,
          before: { status: st, viaShipment: ship.code },
          after: { status: afterStatus.rows[0].status, viaShipment: ship.code },
        })
      }

      return ship
    })
    return {
      ok: true,
      shipmentId: result.id,
      shipmentCode: result.code,
      batchNo: result.batch_no,
    }
  } catch (e) {
    return { ok: false, errors: [redactActionError('createShipment', e)] }
  }
}

// 取订单层面的"未发货量"，给发货 Dialog 显示上限
export async function getUnshippedAllocations(orderId: string): Promise<
  Array<{ componentId: string; alias: string | null; bomQuantity: number; unshippedQuantity: number }>
> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const r = await query<{
    component_id: string
    alias: string | null
    bom_quantity: number
    unshipped_quantity: number
  }>(
    `SELECT component_id, alias, bom_quantity, unshipped_quantity
     FROM erp.v_component_allocation WHERE order_id = $1 ORDER BY component_id`,
    [orderId],
  )
  return r.rows.map((row) => ({
    componentId: row.component_id,
    alias: row.alias,
    bomQuantity: row.bom_quantity,
    unshippedQuantity: row.unshipped_quantity,
  }))
}

// ─── 发货批次修改 / 删除（AI 全覆盖第二批；页面暂无入口，服务端规则与新建一致） ──

const UpdateShipmentSchema = z.object({
  shipmentId: z.string().uuid(),
  orderId: z.string().uuid(),
  carrier: z.string().trim().max(100).nullable().optional(),
  trackingNo: z.string().trim().max(100).nullable().optional(),
  shipDate: optionalDateString,
  estimatedArrival: optionalDateString,
  notes: z.string().trim().max(2000).nullable().optional(),
  items: z.array(ShipmentItemSchema).min(1).optional(),
})

export type UpdateShipmentInput = z.input<typeof UpdateShipmentSchema>
export type UpdateShipmentResult =
  | { ok: true }
  | { ok: false; errors: Array<{ path: string[]; message: string }> }

type TxClient = {
  query: <T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ) => Promise<{ rows: T[]; rowCount?: number | null }>
}

/** 已关联出口单证/供应商发票/退税记录的批次：数量与删除被单证口径锁定 */
async function shipmentLinkLocks(
  client: TxClient,
  shipmentId: string,
): Promise<string[]> {
  const locks: string[] = []
  const checks: Array<[string, string]> = [
    ['erp.customs_declarations', '报关/出口单证'],
    ['erp.invoices', '销项发票'],
    ['erp.incoming_invoices', '进项发票'],
    ['erp.tax_rebate_records', '退税记录'],
  ]
  for (const [table, label] of checks) {
    try {
      const r = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM ${table} WHERE shipment_id = $1`,
        [shipmentId],
      )
      if ((r.rows[0]?.cnt ?? 0) > 0) locks.push(label)
    } catch (e) {
      if ((e as { code?: string })?.code !== '42P01') throw e
    }
  }
  return locks
}

async function recalcOrderShipmentStatus(
  client: TxClient,
  orderId: string,
  actorId?: string | null,
): Promise<void> {
  const r = await client.query<{
    status: string; shipped: number; total: number; batches: number
    code: string; title: string; customer_id: string
  }>(
    `SELECT o.code, o.title, o.customer_id, o.status::text AS status,
            COALESCE((SELECT SUM(si.quantity) FROM erp.shipment_items si
                      JOIN erp.shipments sh ON sh.id = si.shipment_id
                      WHERE si.order_id = o.id AND sh.status <> 'cancelled'), 0)::int AS shipped,
            o.total_quantity AS total,
            (SELECT COUNT(*) FROM erp.shipments s WHERE s.order_id = o.id AND s.status <> 'cancelled')::int AS batches
     FROM erp.orders o WHERE o.id = $1`,
    [orderId],
  )
  const row = r.rows[0]
  if (!row) return
  if (!['partially_shipped', 'fully_shipped_awaiting_payment', 'stocked_awaiting_shipment'].includes(row.status)) {
    return
  }
  const next =
    row.batches === 0 || row.shipped === 0
      ? 'stocked_awaiting_shipment'
      : row.shipped >= row.total
        ? 'fully_shipped_awaiting_payment'
        : 'partially_shipped'
  if (next !== row.status) {
    await client.query(`UPDATE erp.orders SET status = $2::erp.order_status WHERE id = $1`, [
      orderId,
      next,
    ])
    await recordEntityAudit(client, {
      entityType: 'order',
      entityId: orderId,
      entityLabel: `${row.code} ${row.title}`,
      action: 'status',
      actorId: actorId ?? null,
      orderId,
      customerId: row.customer_id,
      before: { status: row.status, viaShipmentRecalc: true },
      after: { status: next, viaShipmentRecalc: true },
    })
  }
}

/**
 * 修改发货批次：物流信息（日期/承运/运单/备注）随时可改；
 * 明细数量仅在未关联出口单证/供应商发票/退税记录时可改，
 * 改后触发器复核累计不超 BOM，订单发货状态按总量重算。
 */
export async function updateShipment(input: UpdateShipmentInput): Promise<UpdateShipmentResult> {
  const user = await requireUser()
  const parsed = UpdateShipmentSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => ({ path: i.path.map(String), message: i.message })),
    }
  }
  const data = parsed.data
  if (data.items) {
    const seen = new Set<string>()
    for (const it of data.items) {
      if (seen.has(it.componentId)) {
        return { ok: false, errors: [{ path: ['items'], message: `配件重复装箱: ${it.componentId}` }] }
      }
      seen.add(it.componentId)
    }
  }
  try {
    await withTransaction(async (client) => {
      const peek = await client.query<{
        order_id: string; status: string; code: string; batch_no: number
        carrier: string | null; tracking_no: string | null
        ship_date: string | null; estimated_arrival: string | null; notes: string | null
      }>(
        `SELECT order_id, status::text AS status, code, batch_no, carrier, tracking_no,
                ship_date::text AS ship_date, estimated_arrival::text AS estimated_arrival, notes
         FROM erp.shipments WHERE id = $1`,
        [data.shipmentId],
      )
      if (!peek.rows.length) throw new Error('发货批次不存在')
      if (peek.rows[0].order_id !== data.orderId) throw new Error('订单与发货批次不匹配')
      if (peek.rows[0].status === 'cancelled') throw new Error('已取消的发货批次不能修改')
      const ordLock = await client.query<{ customer_id: string }>(
        `SELECT customer_id FROM erp.orders WHERE id = $1 FOR UPDATE`,
        [data.orderId],
      )
      await client.query(`SELECT id FROM erp.shipments WHERE id = $1 FOR UPDATE`, [data.shipmentId])
      const beforeItems = await client.query<{
        component_id: string; quantity: number; notes: string | null
      }>(
        `SELECT component_id, quantity, notes FROM erp.shipment_items
         WHERE shipment_id = $1 ORDER BY component_id`,
        [data.shipmentId],
      )

      if (data.items) {
        const locks = await shipmentLinkLocks(client as TxClient, data.shipmentId)
        if (locks.length > 0) {
          throw new Error(
            `该批次已关联${locks.join('、')}，数量被单证口径锁定不能改；只能改物流信息，或先处理关联单证`,
          )
        }
        await client.query(`DELETE FROM erp.shipment_items WHERE shipment_id = $1`, [data.shipmentId])
        for (const it of data.items) {
          await client.query(
            `INSERT INTO erp.shipment_items (shipment_id, order_id, component_id, quantity, notes)
             VALUES ($1, $2, $3, $4, $5)`,
            [data.shipmentId, data.orderId, it.componentId, it.quantity, it.notes ?? null],
          )
        }
      }
      await client.query(
        `UPDATE erp.shipments SET
           carrier = COALESCE($2, carrier),
           tracking_no = COALESCE($3, tracking_no),
           ship_date = COALESCE($4, ship_date),
           estimated_arrival = COALESCE($5, estimated_arrival),
           notes = COALESCE($6, notes)
         WHERE id = $1`,
        [
          data.shipmentId,
          data.carrier ?? null,
          data.trackingNo ?? null,
          data.shipDate ?? null,
          data.estimatedArrival ?? null,
          data.notes ?? null,
        ],
      )
      const beforeRow = peek.rows[0]
      await recordEntityAudit(client, {
        entityType: 'shipment',
        entityId: data.shipmentId,
        entityLabel: `${beforeRow.code} 第${beforeRow.batch_no}批`,
        action: 'update',
        actorId: user.id,
        orderId: data.orderId,
        customerId: ordLock.rows[0]?.customer_id ?? null,
        before: {
          carrier: beforeRow.carrier,
          trackingNo: beforeRow.tracking_no,
          shipDate: beforeRow.ship_date,
          estimatedArrival: beforeRow.estimated_arrival,
          notes: beforeRow.notes,
          items: beforeItems.rows.map((r) => ({
            componentId: r.component_id, quantity: r.quantity, notes: r.notes,
          })),
        },
        after: {
          carrier: data.carrier ?? beforeRow.carrier,
          trackingNo: data.trackingNo ?? beforeRow.tracking_no,
          shipDate: data.shipDate ?? beforeRow.ship_date,
          estimatedArrival: data.estimatedArrival ?? beforeRow.estimated_arrival,
          notes: data.notes ?? beforeRow.notes,
          items: data.items
            ? data.items.map((it) => ({
                componentId: it.componentId,
                quantity: it.quantity,
                notes: it.notes ?? null,
              }))
            : beforeItems.rows.map((r) => ({
                componentId: r.component_id, quantity: r.quantity, notes: r.notes,
              })),
        },
      })
      if (data.items) await recalcOrderShipmentStatus(client as TxClient, data.orderId, user.id)
    })
    return { ok: true }
  } catch (e) {
    return { ok: false, errors: [redactActionError('updateShipment', e)] }
  }
}

/**
 * 删除发货批次（管理员）：已关联出口单证/供应商发票/退税记录的拒绝，
 * 避免单证口径悬空；删除后订单发货状态按剩余批次重算。
 */
export async function deleteShipment(input: {
  shipmentId: string
  orderId: string
}): Promise<UpdateShipmentResult> {
  const { requireAdmin } = await import('./auth')
  const admin = await requireAdmin()
  try {
    await withTransaction(async (client) => {
      const peek = await client.query<{
        order_id: string; code: string; batch_no: number; carrier: string | null
        tracking_no: string | null; ship_date: string | null; notes: string | null
      }>(
        `SELECT order_id, code, batch_no, carrier, tracking_no,
                ship_date::text AS ship_date, notes
         FROM erp.shipments WHERE id = $1`,
        [input.shipmentId],
      )
      if (!peek.rows.length) throw new Error('发货批次不存在')
      if (peek.rows[0].order_id !== input.orderId) throw new Error('订单与发货批次不匹配')
      const ordLock = await client.query<{ customer_id: string }>(
        `SELECT customer_id FROM erp.orders WHERE id = $1 FOR UPDATE`,
        [input.orderId],
      )
      await client.query(`SELECT id FROM erp.shipments WHERE id = $1 FOR UPDATE`, [input.shipmentId])
      const beforeItems = await client.query<{
        component_id: string; quantity: number; notes: string | null
      }>(
        `SELECT component_id, quantity, notes FROM erp.shipment_items
         WHERE shipment_id = $1 ORDER BY component_id`,
        [input.shipmentId],
      )
      const locks = await shipmentLinkLocks(client as TxClient, input.shipmentId)
      if (locks.length > 0) {
        throw new Error(`该批次已关联${locks.join('、')}，不能直接删除；请先处理关联单证/发票`)
      }
      await client.query(`DELETE FROM erp.shipment_items WHERE shipment_id = $1`, [input.shipmentId])
      await client.query(`DELETE FROM erp.shipments WHERE id = $1`, [input.shipmentId])
      await recordEntityAudit(client, {
        entityType: 'shipment',
        entityId: input.shipmentId,
        entityLabel: `${peek.rows[0].code} 第${peek.rows[0].batch_no}批`,
        action: 'delete',
        actorId: admin.id,
        orderId: input.orderId,
        customerId: ordLock.rows[0]?.customer_id ?? null,
        before: {
          code: peek.rows[0].code,
          batchNo: peek.rows[0].batch_no,
          carrier: peek.rows[0].carrier,
          trackingNo: peek.rows[0].tracking_no,
          shipDate: peek.rows[0].ship_date,
          notes: peek.rows[0].notes,
          items: beforeItems.rows.map((r) => ({
            componentId: r.component_id, quantity: r.quantity, notes: r.notes,
          })),
        },
        after: null,
      })
      await recalcOrderShipmentStatus(client as TxClient, input.orderId, admin.id)
    })
    return { ok: true }
  } catch (e) {
    return { ok: false, errors: [redactActionError('deleteShipment', e)] }
  }
}
