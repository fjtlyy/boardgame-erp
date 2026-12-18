'use server'

import { z } from 'zod'

import { ORDER_STATUSES_ALLOW_SUBCONTRACT, type OrderStatus } from '@/lib/order-status-workflow'
import { currencyCodeSchema } from '@/lib/db-audit-batch1'
import { optionalDateString } from '@/lib/date-input'
import { withTransaction } from '@/lib/db'
import { redactActionError } from '@/lib/server-errors'
import { requireUser } from './auth'
import { recordEntityAudit } from './entity-audit'

const SubContractItemSchema = z.object({
  componentId: z.string().min(1),
  allocatedQuantity: z.number().int().positive(),
  /** 含税单价（每套）；未填时导出由合同总金额按套数分摊 */
  unitPriceIncTax: z.number().nonnegative().optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
})

const NewSubContractSchema = z.object({
  orderId: z.string().uuid(),
  supplierId: z.string().uuid(),
  amount: z.number().nonnegative().optional().nullable(),
  currency: currencyCodeSchema.optional(),
  expectedDelivery: optionalDateString,
  notes: z.string().trim().max(2000).optional().nullable(),
  items: z.array(SubContractItemSchema).min(1, '至少分配一个配件'),
})

export type NewSubContractInput = z.input<typeof NewSubContractSchema>

const UpdateSubContractSchema = NewSubContractSchema.extend({
  subContractId: z.string().uuid(),
})

export type UpdateSubContractInput = z.input<typeof UpdateSubContractSchema>

export type CreateSubContractResult =
  | { ok: true; subContractId: string; subContractCode: string }
  | { ok: false; errors: Array<{ path: string[]; message: string }> }

export type UpdateSubContractResult =
  | { ok: true }
  | { ok: false; errors: Array<{ path: string[]; message: string }> }

export async function createSubContract(
  input: NewSubContractInput,
): Promise<CreateSubContractResult> {
  const user = await requireUser()
  const parsed = NewSubContractSchema.safeParse(input)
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

  // 客户端层简单去重 component_id
  const seen = new Set<string>()
  for (const it of data.items) {
    if (seen.has(it.componentId)) {
      return {
        ok: false,
        errors: [{ path: ['items'], message: `配件重复分配: ${it.componentId}` }],
      }
    }
    seen.add(it.componentId)
  }

  try {
    const result = await withTransaction(async (client) => {
      const ord = await client.query<{ status: string; customer_id: string; code: string }>(
        `SELECT status::text AS status, customer_id, code FROM erp.orders WHERE id = $1 FOR UPDATE`,
        [data.orderId],
      )
      if (!ord.rows.length) throw new Error('订单不存在')
      const st = ord.rows[0].status as OrderStatus
      if (!ORDER_STATUSES_ALLOW_SUBCONTRACT.has(st)) {
        throw new Error('当前订单状态不允许新建拆单，请在「入库 / 发货」之前完成外协分配')
      }

      const ins = await client.query<{ id: string; code: string }>(
        `INSERT INTO erp.sub_contracts (order_id, supplier_id, amount, currency, expected_delivery, notes, created_by)
         VALUES ($1, $2, $3, COALESCE($4, 'USD'), $5, $6, $7)
         RETURNING id, code`,
        [
          data.orderId,
          data.supplierId,
          data.amount ?? null,
          data.currency ?? null,
          data.expectedDelivery ?? null,
          data.notes ?? null,
          user.id,
        ],
      )
      const sub = ins.rows[0]

      for (const it of data.items) {
        // trigger 会校验"累计分配 ≤ BOM 总量"
        await client.query(
          `INSERT INTO erp.sub_contract_items
             (sub_contract_id, order_id, component_id, allocated_quantity, unit_price_inc_tax, notes)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            sub.id,
            data.orderId,
            it.componentId,
            it.allocatedQuantity,
            it.unitPriceIncTax ?? null,
            it.notes ?? null,
          ],
        )
      }

      await recordEntityAudit(client, {
        entityType: 'sub_contract',
        entityId: sub.id,
        entityLabel: sub.code,
        action: 'create',
        actorId: user.id,
        orderId: data.orderId,
        customerId: ord.rows[0].customer_id,
        before: null,
        after: {
          code: sub.code,
          orderCode: ord.rows[0].code,
          supplierId: data.supplierId,
          amount: data.amount ?? null,
          currency: data.currency ?? 'USD',
          expectedDelivery: data.expectedDelivery ?? null,
          notes: data.notes ?? null,
          status: 'draft',
          items: data.items.map((it) => ({
            componentId: it.componentId,
            allocatedQuantity: it.allocatedQuantity,
            unitPriceIncTax: it.unitPriceIncTax ?? null,
            notes: it.notes ?? null,
          })),
        },
      })

      return sub
    })
    return { ok: true, subContractId: result.id, subContractCode: result.code }
  } catch (e) {
    return { ok: false, errors: [redactActionError('createSubContract', e)] }
  }
}

export async function updateSubContractDraft(input: UpdateSubContractInput): Promise<UpdateSubContractResult> {
  const user = await requireUser()
  const parsed = UpdateSubContractSchema.safeParse(input)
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
        errors: [{ path: ['items'], message: `配件重复分配: ${it.componentId}` }],
      }
    }
    seen.add(it.componentId)
  }

  try {
    await withTransaction(async (client) => {
      // 先无锁读出所属订单，再按与新建拆单一致的顺序加锁（订单行 → 子合同行）：
      // 两个草稿子合同并发修改、或修改与新建并发时，都在订单行上串行化，
      // 触发器的"累计分配 ≤ BOM"检查才能看到对方已提交的数据，不会超分配。
      const peek = await client.query<{ order_id: string }>(
        `SELECT order_id FROM erp.sub_contracts WHERE id = $1`,
        [data.subContractId],
      )
      if (!peek.rows.length) throw new Error('子合同不存在')
      const orderId = peek.rows[0].order_id
      if (orderId !== data.orderId) {
        throw new Error('订单与子合同不匹配')
      }

      const ord = await client.query<{ status: string; customer_id: string }>(
        `SELECT status::text AS status, customer_id FROM erp.orders WHERE id = $1 FOR UPDATE`,
        [orderId],
      )
      if (!ord.rows.length) throw new Error('订单不存在')
      const orderStatus = ord.rows[0].status as OrderStatus
      if (!ORDER_STATUSES_ALLOW_SUBCONTRACT.has(orderStatus)) {
        throw new Error('当前订单状态不允许修改拆单，请在「入库 / 发货」之前完成外协分配')
      }

      const cur = await client.query<{
        order_id: string; status: string; code: string; supplier_id: string
        amount: string | null; currency: string; expected_delivery: string | null
        notes: string | null
      }>(
        `SELECT order_id, status::text AS status, code, supplier_id,
                amount::text AS amount, currency,
                expected_delivery::text AS expected_delivery, notes
         FROM erp.sub_contracts WHERE id = $1 FOR UPDATE`,
        [data.subContractId],
      )
      if (!cur.rows.length) throw new Error('子合同不存在')
      if (cur.rows[0].status !== 'draft') {
        throw new Error('仅草稿状态的子合同允许修改')
      }
      if (cur.rows[0].order_id !== orderId) {
        throw new Error('订单与子合同不匹配')
      }

      // 已有付款核销时：改供应商/币种或金额调到低于已核销会造成超核销（第 5 批）
      const allocPaid = await client.query<{ cents: string }>(
        `SELECT COALESCE(SUM(al.amount_cents), 0)::text AS cents
         FROM erp.payment_allocations al
         JOIN erp.payments p ON p.id = al.payment_id
         WHERE al.sub_contract_id = $1 AND p.deleted_at IS NULL`,
        [data.subContractId],
      )
      const paidCents = Number(allocPaid.rows[0].cents)
      if (paidCents > 0) {
        if (data.supplierId !== cur.rows[0].supplier_id) {
          throw new Error('该子合同已有付款核销，不能更换供应商；请先调整核销')
        }
        if ((data.currency ?? 'USD') !== cur.rows[0].currency) {
          throw new Error('该子合同已有付款核销，不能变更币种；请先调整核销')
        }
        if (data.amount == null || Math.round(data.amount * 100) < paidCents) {
          throw new Error(
            `子合同金额不能低于已核销付款 ${(paidCents / 100).toFixed(2)}，请先调整核销`,
          )
        }
      }

      const beforeItems = await client.query<{
        component_id: string; allocated_quantity: number
        unit_price_inc_tax: string | null; notes: string | null
      }>(
        `SELECT component_id, allocated_quantity,
                unit_price_inc_tax::text AS unit_price_inc_tax, notes
         FROM erp.sub_contract_items WHERE sub_contract_id = $1 ORDER BY component_id`,
        [data.subContractId],
      )

      await client.query(
        `DELETE FROM erp.sub_contract_items WHERE sub_contract_id = $1`,
        [data.subContractId],
      )

      await client.query(
        `UPDATE erp.sub_contracts SET
           supplier_id = $2,
           amount = $3,
           currency = COALESCE($4, 'USD'),
           expected_delivery = $5,
           notes = $6
         WHERE id = $1`,
        [
          data.subContractId,
          data.supplierId,
          data.amount ?? null,
          data.currency ?? null,
          data.expectedDelivery ?? null,
          data.notes ?? null,
        ],
      )

      for (const it of data.items) {
        await client.query(
          `INSERT INTO erp.sub_contract_items
             (sub_contract_id, order_id, component_id, allocated_quantity, unit_price_inc_tax, notes)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            data.subContractId,
            data.orderId,
            it.componentId,
            it.allocatedQuantity,
            it.unitPriceIncTax ?? null,
            it.notes ?? null,
          ],
        )
      }

      const beforeRow = cur.rows[0]
      await recordEntityAudit(client, {
        entityType: 'sub_contract',
        entityId: data.subContractId,
        entityLabel: beforeRow.code,
        action: 'update',
        actorId: user.id,
        orderId: data.orderId,
        customerId: ord.rows[0].customer_id,
        before: {
          supplierId: beforeRow.supplier_id,
          amount: beforeRow.amount === null ? null : Number(beforeRow.amount),
          currency: beforeRow.currency,
          expectedDelivery: beforeRow.expected_delivery,
          notes: beforeRow.notes,
          items: beforeItems.rows.map((r) => ({
            componentId: r.component_id,
            allocatedQuantity: r.allocated_quantity,
            unitPriceIncTax: r.unit_price_inc_tax === null ? null : Number(r.unit_price_inc_tax),
            notes: r.notes,
          })),
        },
        after: {
          supplierId: data.supplierId,
          amount: data.amount ?? null,
          currency: data.currency ?? 'USD',
          expectedDelivery: data.expectedDelivery ?? null,
          notes: data.notes ?? null,
          items: data.items.map((it) => ({
            componentId: it.componentId,
            allocatedQuantity: it.allocatedQuantity,
            unitPriceIncTax: it.unitPriceIncTax ?? null,
            notes: it.notes ?? null,
          })),
        },
      })
    })
    return { ok: true }
  } catch (e) {
    return { ok: false, errors: [redactActionError('updateSubContractDraft', e)] }
  }
}
