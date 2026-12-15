'use server'

import { z } from 'zod'

import { ORDER_STATUSES_ALLOW_SHIPMENT, type OrderStatus } from '@/lib/order-status-workflow'
import { optionalDateString } from '@/lib/date-input'
import { query, withTransaction } from '@/lib/db'
import { redactActionError } from '@/lib/server-errors'
import { requireUser } from './auth'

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
      const ord = await client.query<{ status: string }>(
        `SELECT status::text AS status FROM erp.orders WHERE id = $1 FOR UPDATE`,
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
               FROM erp.shipment_items si WHERE si.order_id = $1
             ) >= total_quantity
               THEN 'fully_shipped_awaiting_payment'::erp.order_status
             ELSE 'partially_shipped'::erp.order_status
           END
         )
         WHERE id = $1
           AND status NOT IN ('closed', 'cancelled', 'order_archived')`,
        [data.orderId],
      )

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
