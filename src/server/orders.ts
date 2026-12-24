'use server'

import { z } from 'zod'

import type { ComponentsBom } from '@/config/accessoryConfig'
import { accessoryLastValuesKey } from '@/lib/accessory-last-values-key'
import { optionalDateString } from '@/lib/date-input'
import {
  ORDER_AWAITING_SHIPMENT_STATUSES,
  ORDER_TERMINAL_STATUSES,
  SUBCONTRACT_OPEN_STATUSES,
} from '@/lib/delivery-board'
import { query, withTransaction } from '@/lib/db'
import {
  currencyCodeSchema,
  orderAmountBelowAllocatedError,
} from '@/lib/db-audit-batch1'
import { parseCreatedMonth } from '@/lib/console-charts'
import { normalizePagination, paginationMeta } from '@/lib/pagination'
import type { OrderProgressStage, ProgressAlert } from '@/lib/progress-dashboard'
import { redactActionError } from '@/lib/server-errors'
import { sortBomItemsWithinProducts } from '@/lib/sort-components'

import {
  type OrderStatus,
  canTransitionOrderStatus,
  ORDER_STATUS_LABELS,
} from '@/lib/order-status-workflow'

import { touchProductIdentityInTx } from './products'
import { touchAccessoryLastValuesInTx } from './accessory-last-values'
import { requireUser } from './auth'
import { recordEntityAudit } from './entity-audit'
import { OrderFileError } from './order-files'
import {
  listOrderProductLines,
  syncOrderProjectionInTx,
  type OrderProductLine,
} from './order-projection'
import { getDeliveryReminderSettings } from './dashboard'
import { generatePaperOrdersForOrderInTx } from './paper-order-generation'
import { validateOrderDraftAction } from './order-validation'
import {
  assertPlannedSuppliersExist,
  bomPiecesForComponentItem,
  insertOrderInTx,
  orderAuditFields,
  prepareOrderItemsFromInput,
} from './order-create-core'

export type { OrderStatus } from '@/lib/order-status-workflow'

export type OrderSummary = {
  id: string
  code: string
  title: string
  status: OrderStatus
  customerId: string
  customerCode: string
  customerName: string
  /** BOM 件数合计（单套用量×套数，跨配件累加） */
  totalQuantity: number
  /** 商品套数合计（按商品组聚合，与发货进度同一口径） */
  totalSets: number
  itemCount: number
  currency: string
  totalAmount: number | null
  expectedShipDate: string | null
  subContractCount: number
  subContractsDelivered: number
  shipmentCount: number
  totalShippedQuantity: number
  /** 已发货套数（按商品组取整后聚合） */
  shippedSets: number
  createdAt: string
  updatedAt: string
}

export type OrderDetail = OrderSummary & {
  poNumber: string | null
  /** 已合并订单指向保留单（迁移 0070）；未合并为 null */
  mergedInto: { id: string; code: string } | null
  notes: string | null
  components: ComponentsBom
  /** 订单商品行投影（第 7 批）：product_id 认领、统一套数；投影缺失时 JSON 现算 */
  productLines: OrderProductLine[]
  allocations: ComponentAllocation[]
  subContracts: SubContractRow[]
  shipments: ShipmentRow[]
}

export type ComponentAllocation = {
  componentId: string
  componentType: string
  alias: string | null
  bomQuantity: number
  allocatedQuantity: number
  shippedQuantity: number
  unallocatedQuantity: number
  unshippedQuantity: number
}

export type SubContractRow = {
  id: string
  code: string
  supplierId: string
  supplierName: string
  status: string
  amount: number | null
  currency: string
  expectedDelivery: string | null
  notes: string | null
  items: Array<{
    componentId: string
    allocatedQuantity: number
    unitPriceIncTax: number | null
    notes: string | null
  }>
  createdAt: string
}

export type ShipmentRow = {
  id: string
  code: string
  batchNo: number
  status: string
  carrier: string | null
  trackingNo: string | null
  shipDate: string | null
  shipAddress: Record<string, unknown>
  items: Array<{ componentId: string; quantity: number; notes: string | null }>
  createdAt: string
}

// ─── 输入 schema ──────────────────────────────────────────────────────────────
const NewComponentItemSchema = z.object({
  /** 更新订单 BOM 时传入已有配件 id，便于保留拆单引用 */
  id: z.string().uuid().optional(),
  type: z.string().min(1),
  /** 受控种类码（kind_code）；服务端按清单校验重算，不信任客户端原值 */
  kindCode: z.string().trim().max(32).optional().nullable(),
  alias: z.string().optional().nullable(),
  values: z.record(z.string(), z.unknown()),
  /** 商品 group id：同一商品下多个配件共享 */
  productGroup: z.string().optional().nullable(),
  /** 商品名（datalist 自学习；同 group 内一致）*/
  productName: z.string().trim().max(200).optional().nullable(),
  /** 商品套数（quantity=单套用量；总量=quantity*productSets）*/
  productSets: z.number().int().min(1).optional().nullable(),
  /** 计划分配的供应商 id（拆单前可空；旧 schema 未声明会被 Zod 剥掉）*/
  supplierId: z.string().uuid().optional().nullable(),
})

const NewOrderSchema = z.object({
  customerId: z.string().uuid(),
  title: z.string().trim().min(1).max(200),
  poNumber: z.string().trim().max(64).optional().nullable(),
  currency: currencyCodeSchema.optional(),
  totalAmount: z.number().nonnegative().optional().nullable(),
  expectedShipDate: optionalDateString,
  notes: z.string().trim().max(2000).optional().nullable(),
  components: z.array(NewComponentItemSchema).min(1, '至少添加一个配件'),
  /** 返单带出：来源订单当前版文件以引用行带入（不复制字节） */
  carryFromOrderId: z.string().uuid().optional().nullable(),
  carryFileIds: z.array(z.string().uuid()).max(100).optional(),
  skipAutoCarryArtwork: z.boolean().optional(),
  /** AI 校验已确认的黄级提醒代码（表单路径传入时服务端复检并记审计） */
  validationAck: z.array(z.string().max(64)).max(50).optional(),
})

export type NewOrderInput = z.input<typeof NewOrderSchema>

const UpdateOrderSchema = NewOrderSchema.extend({
  orderId: z.string().uuid(),
})

export type UpdateOrderInput = z.input<typeof UpdateOrderSchema>

// ─── Create order（事务，核心在 order-create-core.ts 与报价转单共用）──────
export type CreateOrderResult =
  | { ok: true; orderId: string; orderCode: string }
  | { ok: false; errors: Array<{ path: string[]; message: string }> }


/** 表单路径 AI 校验复检：红级拒绝，黄级须已确认（ack 覆盖），确认代码记审计。 */
async function checkValidationAck(
  data: z.infer<typeof NewOrderSchema>,
  orderId?: string,
): Promise<Array<{ path: string[]; message: string }> | null> {
  if (data.validationAck === undefined) return null
  const v = await validateOrderDraftAction({
    customerId: data.customerId, orderId: orderId ?? null,
    currency: data.currency ?? null, totalAmount: data.totalAmount ?? null,
    expectedShipDate: data.expectedShipDate ?? null,
    components: data.components, useModel: false,
  })
  const ack = new Set(data.validationAck)
  const blocking = v.issues.filter(
    (i) => i.level === 'red' || !ack.has(i.code),
  )
  return blocking.length
    ? blocking.map((i) => ({ path: ['validation'], message: `${i.scope}：${i.message}` }))
    : null
}

export async function createOrder(
  input: NewOrderInput,
  internalOpts?: { allowMissingCardBackMode?: boolean },
): Promise<CreateOrderResult> {
  const user = await requireUser()
  const parsed = NewOrderSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => ({
        path: i.path.map(String),
        message: i.message,
      })),
    }
  }
  const vErr = await checkValidationAck(parsed.data)
  if (vErr) return { ok: false, errors: vErr }
  try {
    return await withTransaction((client) =>
      insertOrderInTx(client, user.id, parsed.data, { ...internalOpts,
        auditExtra: parsed.data.validationAck?.length
          ? { validationAck: parsed.data.validationAck }
          : undefined,
      }),
    )
  } catch (e) {
    if (e instanceof OrderFileError) {
      return { ok: false, errors: [{ path: ['carryFileIds'], message: e.message }] }
    }
    return { ok: false, errors: [redactActionError('createOrder', e)] }
  }
}

export type UpdateOrderResult =
  | { ok: true }
  | { ok: false; errors: Array<{ path: string[]; message: string }> }

export async function updateOrder(input: UpdateOrderInput): Promise<UpdateOrderResult> {
  const user = await requireUser()
  const parsed = UpdateOrderSchema.safeParse(input)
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

  const prep = prepareOrderItemsFromInput(data.components)
  if (!prep.ok) return { ok: false, errors: prep.errors }
  const vErr = await checkValidationAck(data, data.orderId)
  if (vErr) return { ok: false, errors: vErr }
  const { itemsWithIds, dictEntries, groupBuckets } = prep

  const bomById = new Map(itemsWithIds.map((it) => [it.id, bomPiecesForComponentItem(it)]))

  try {
    await withTransaction(async (client) => {
      const lock = await client.query<{
        id: string; code: string; title: string; customer_id: string
        po_number: string | null; currency: string; total_amount: string | null
        expected_ship_date: string | null; notes: string | null; status: string
        components: unknown
      }>(
        `SELECT id, code, title, customer_id, po_number, currency,
                total_amount::text AS total_amount,
                expected_ship_date::text AS expected_ship_date, notes,
                status::text AS status, components
         FROM erp.orders WHERE id = $1 AND status = 'draft'::erp.order_status FOR UPDATE`,
        [data.orderId],
      )
      if (!lock.rows.length) {
        throw new Error('订单不存在或不是草稿状态，无法保存修改')
      }

      await assertPlannedSuppliersExist(client, itemsWithIds)

      // 金额下调/清空/改币种不得低于已核销，防负应收（锁订单行与核销写入串行）
      const allocated = await client.query<{ cents: string }>(
        `SELECT COALESCE(SUM(al.amount_cents), 0)::text AS cents
         FROM erp.payment_allocations al
         JOIN erp.payments p ON p.id = al.payment_id
         WHERE al.order_id = $1 AND p.deleted_at IS NULL`,
        [data.orderId],
      )
      const amountError = orderAmountBelowAllocatedError({
        newTotalAmount: data.totalAmount ?? null,
        allocatedCents: Number(allocated.rows[0].cents),
        currency: lock.rows[0].currency,
        newCurrency: data.currency ?? lock.rows[0].currency,
      })
      if (amountError) throw new Error(amountError)

      const allocRows = await client.query<{ component_id: string; qty: string }>(
        `SELECT sci.component_id, SUM(sci.allocated_quantity)::text AS qty
         FROM erp.sub_contract_items sci
         JOIN erp.sub_contracts sc ON sc.id = sci.sub_contract_id
         WHERE sci.order_id = $1 AND sc.status <> 'cancelled'
         GROUP BY sci.component_id`,
        [data.orderId],
      )
      for (const row of allocRows.rows) {
        const need = Number(row.qty)
        const cap = bomById.get(row.component_id)
        if (cap === undefined) {
          throw new Error(
            `无法保存：配件 ${row.component_id} 仍被子合同引用，请先从相关草稿子合同中移除分配后再调整 BOM`,
          )
        }
        if (need > cap) {
          throw new Error(
            `无法保存：配件 ${row.component_id} 的拆单分配量 ${need} 超过新 BOM 上限 ${cap}`,
          )
        }
      }

      await client.query(
        `UPDATE erp.orders SET
           customer_id = $2,
           title = $3,
           po_number = $4,
           currency = COALESCE($5, currency),
           total_amount = $6,
           expected_ship_date = $7,
           notes = $8,
           components = $9::jsonb
         WHERE id = $1 AND status = 'draft'::erp.order_status`,
        [
          data.orderId,
          data.customerId,
          data.title,
          data.poNumber ?? null,
          data.currency ?? null,
          data.totalAmount ?? null,
          data.expectedShipDate ?? null,
          data.notes ?? null,
          JSON.stringify({ items: itemsWithIds }),
        ],
      )

      const seen = new Set<string>()
      for (const e of dictEntries) {
        const k = `${e.groupKey}::${e.value.trim()}`
        if (seen.has(k)) continue
        seen.add(k)
        await client.query(`SELECT erp.dictionary_touch($1, $2, NULL)`, [
          e.groupKey,
          e.value.trim(),
        ])
      }

      for (const bucket of groupBuckets.values()) {
        await touchProductIdentityInTx(
          client,
          data.customerId,
          bucket.name,
          bucket.components,
          data.orderId,
          user.id,
        )
      }

      for (const it of itemsWithIds) {
        await touchAccessoryLastValuesInTx(
          client,
          accessoryLastValuesKey(it.type, it.values, it.kindCode),
          it.values,
          data.customerId,
        )
      }

      // 订单行投影同事务同步（第 7 批，学习后匹配 product_id）
      await syncOrderProjectionInTx(client, data.orderId)
      // 卡牌变化同步订纸草稿；已确认/已下单只标过期不静默改
      await generatePaperOrdersForOrderInTx(client, { orderId: data.orderId, actorId: user.id, source: 'system' })

      const beforeRow = lock.rows[0]
      await recordEntityAudit(client, {
        entityType: 'order',
        entityId: data.orderId,
        entityLabel: `${beforeRow.code} ${data.title}`,
        action: 'update',
        actorId: user.id,
        orderId: data.orderId,
        customerId: data.customerId,
        before: orderAuditFields({
          code: beforeRow.code,
          title: beforeRow.title,
          customerId: beforeRow.customer_id,
          poNumber: beforeRow.po_number,
          currency: beforeRow.currency,
          totalAmount: beforeRow.total_amount,
          expectedShipDate: beforeRow.expected_ship_date,
          notes: beforeRow.notes,
          status: beforeRow.status,
          components: beforeRow.components,
        }),
        after: orderAuditFields({
          code: beforeRow.code,
          title: data.title,
          customerId: data.customerId,
          poNumber: data.poNumber ?? null,
          currency: data.currency ?? beforeRow.currency,
          totalAmount: data.totalAmount ?? null,
          expectedShipDate: data.expectedShipDate ?? null,
          notes: data.notes ?? null,
          status: beforeRow.status,
          components: { items: itemsWithIds },
          ...(data.validationAck?.length ? { validationAck: data.validationAck } : {}),
        }),
      })
    })
    return { ok: true }
  } catch (e) {
    return { ok: false, errors: [redactActionError('updateOrder', e)] }
  }
}

export type UpdateOrderMetaResult =
  | { ok: true }
  | { ok: false; errors: Array<{ path: string[]; message: string }> }

/**
 * 非草稿订单的安全字段修改（AI 总控与人工共用）：只允许预计出货/标题/备注/PO，
 * 不触碰 BOM、套数、金额与状态；终态订单拒绝。套数/部件规格仍走草稿全量编辑。
 */
export async function updateOrderMeta(input: {
  orderId: string
  expectedShipDate?: string | null
  title?: string
  notes?: string | null
  poNumber?: string | null
}): Promise<UpdateOrderMetaResult> {
  const user = await requireUser()
  const title = input.title?.trim()
  if (input.title !== undefined && (!title || title.length > 200)) {
    return { ok: false, errors: [{ path: ['title'], message: '标题不能为空且不超过 200 字' }] }
  }
  if (
    input.expectedShipDate !== undefined &&
    input.expectedShipDate !== null &&
    !/^\d{4}-\d{2}-\d{2}$/.test(input.expectedShipDate)
  ) {
    return { ok: false, errors: [{ path: ['expectedShipDate'], message: '预计出货日期格式不合法' }] }
  }
  try {
    await withTransaction(async (client) => {
      const cur = await client.query<{
        code: string; title: string; customer_id: string; status: string
        expected_ship_date: string | null; notes: string | null; po_number: string | null
      }>(
        `SELECT code, title, customer_id, status::text AS status,
                expected_ship_date::text AS expected_ship_date, notes, po_number
         FROM erp.orders WHERE id = $1 FOR UPDATE`,
        [input.orderId],
      )
      if (!cur.rows.length) throw new Error('订单不存在')
      if (ORDER_TERMINAL_STATUSES.includes(cur.rows[0].status as OrderStatus)) {
        throw new Error('订单已处于终态（归档/关闭/取消），不能再修改')
      }
      await client.query(
        `UPDATE erp.orders SET
           expected_ship_date = CASE WHEN $2 THEN $3::date ELSE expected_ship_date END,
           title = COALESCE($4, title),
           notes = CASE WHEN $5 THEN $6 ELSE notes END,
           po_number = CASE WHEN $7 THEN $8 ELSE po_number END,
           updated_at = now()
         WHERE id = $1`,
        [
          input.orderId,
          input.expectedShipDate !== undefined,
          input.expectedShipDate ?? null,
          title ?? null,
          input.notes !== undefined,
          input.notes ?? null,
          input.poNumber !== undefined,
          input.poNumber ?? null,
        ],
      )
      const beforeRow = cur.rows[0]
      await recordEntityAudit(client, {
        entityType: 'order',
        entityId: input.orderId,
        entityLabel: `${beforeRow.code} ${title ?? beforeRow.title}`,
        action: 'update',
        actorId: user.id,
        orderId: input.orderId,
        customerId: beforeRow.customer_id,
        before: {
          title: beforeRow.title,
          expectedShipDate: beforeRow.expected_ship_date,
          notes: beforeRow.notes,
          poNumber: beforeRow.po_number,
        },
        after: {
          title: title ?? beforeRow.title,
          expectedShipDate:
            input.expectedShipDate !== undefined
              ? input.expectedShipDate
              : beforeRow.expected_ship_date,
          notes: input.notes !== undefined ? input.notes : beforeRow.notes,
          poNumber: input.poNumber !== undefined ? input.poNumber : beforeRow.po_number,
        },
      })
    })
    return { ok: true }
  } catch (e) {
    return { ok: false, errors: [redactActionError('updateOrderMeta', e)] }
  }
}

export type AdvanceOrderStatusResult =
  | { ok: true }
  | { ok: false; errors: Array<{ path: string[]; message: string }> }

/** 按状态机推进主订单状态（合法边见 @/lib/order-status-workflow） */
export async function advanceOrderStatus(input: {
  orderId: string
  nextStatus: OrderStatus
}): Promise<AdvanceOrderStatusResult> {
  const user = await requireUser()
  try {
    await withTransaction(async (client) => {
      const cur = await client.query<{
        code: string; title: string; customer_id: string; status: string
      }>(
        `SELECT code, title, customer_id, status::text AS status
         FROM erp.orders WHERE id = $1 FOR UPDATE`,
        [input.orderId],
      )
      if (!cur.rows.length) throw new Error('订单不存在')
      const from = cur.rows[0].status as OrderStatus
      if (!canTransitionOrderStatus(from, input.nextStatus)) {
        throw new Error(
          `状态无法从「${ORDER_STATUS_LABELS[from]}」变更为「${ORDER_STATUS_LABELS[input.nextStatus]}」`,
        )
      }

      // 业务规则：订单必须拆单后才能「确认/待排产」
      if (from === 'draft' && input.nextStatus === 'confirmed') {
        const sc = await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM erp.sub_contracts WHERE order_id = $1`,
          [input.orderId],
        )
        if ((sc.rows[0]?.cnt ?? 0) <= 0) {
          throw new Error('订单必须先拆单（至少创建 1 个子合同）后才能确认/待排产')
        }
        const unalloc = await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt
           FROM erp.v_component_allocation
           WHERE order_id = $1 AND unallocated_quantity > 0`,
          [input.orderId],
        )
        if ((unalloc.rows[0]?.cnt ?? 0) > 0) {
          throw new Error('订单存在未分配配件，需先完成拆单分配后才能确认/待排产')
        }
      }

      await client.query(
        `UPDATE erp.orders SET status = $2::erp.order_status, updated_at = now() WHERE id = $1`,
        [input.orderId, input.nextStatus],
      )
      await recordEntityAudit(client, {
        entityType: 'order',
        entityId: input.orderId,
        entityLabel: `${cur.rows[0].code} ${cur.rows[0].title}`,
        action: 'status',
        actorId: user.id,
        orderId: input.orderId,
        customerId: cur.rows[0].customer_id,
        before: { status: from },
        after: { status: input.nextStatus },
      })
    })
    return { ok: true }
  } catch (e) {
    return { ok: false, errors: [redactActionError('advanceOrderStatus', e)] }
  }
}

// ─── Reads ────────────────────────────────────────────────────────────────────
export type OrderListFilter = {
  /** 关键词：订单号/标题/PO/客户/商品名/配件规格，多词 AND */
  keyword?: string
  statuses?: OrderStatus[]
  /** 显示全部（含已取消）；默认 false 时已取消订单不显示，除非状态筛选明确选了已取消 */
  showAll?: boolean
  exceptions?: boolean
  overdue?: boolean
  subcontractDue3?: boolean
  subcontractOverdue?: boolean
  subcontractBehindProgress?: boolean
  shipmentException?: boolean
  shipmentDelayed?: boolean
  partialThenIdle6m?: boolean
  unshipped?: boolean
  /** 生产看板：预计出货日已过且未发完 */
  deliveryOverdue?: boolean
  /** 生产看板：预计出货日在提醒提前天数内且未发完 */
  deliveryDueSoon?: boolean
  /** 生产看板：已有发货批次但未发完 */
  partialUnfinished?: boolean
  /** 生产看板：待发货但未填预计出货日 */
  missingShipDate?: boolean
  /** 生产看板：子合同交付日在提醒提前天数内 */
  subcontractDueSoon?: boolean
  progressStage?: OrderProgressStage
  progressAlert?: ProgressAlert
  minSets?: number
  maxSets?: number
  minCardsPerSet?: number
  maxCardsPerSet?: number
  minAmount?: number
  maxAmount?: number
  /** 按客户精确过滤 */
  customerId?: string
  /** 下单/创建日期区间（含，YYYY-MM-DD，按上海时区） */
  createdFrom?: string
  createdTo?: string
  /**
   * 创建月份（YYYY-MM，按上海时区月界）。
   * 控制台经营图表柱子跳转对账用，与图表聚合共用同一月份谓词；
   * 不合法值在 buildOrderListWhere 内忽略，绝不拼进 SQL。
   */
  createdMonth?: string
}

async function buildOrderListWhere(filter?: OrderListFilter): Promise<{ where: string[]; params: unknown[] }> {
  const where: string[] = []
  const params: unknown[] = []
  const P = (v: unknown) => {
    params.push(v)
    return `$${params.length}`
  }

  if (filter?.statuses?.length) {
    where.push(`o.status::text = ANY(${P(filter.statuses)})`)
  }
  // 默认隐藏已取消/已合并：勾选「显示全部」或状态筛选明确选该状态时才显示
  if (!filter?.showAll && !filter?.statuses?.includes('cancelled' as OrderStatus)) {
    where.push(`o.status::text <> 'cancelled'`)
  }
  if (!filter?.showAll && !filter?.statuses?.includes('merged' as OrderStatus)) {
    where.push(`o.status::text <> 'merged'`)
  }
  if (filter?.customerId) {
    where.push(`o.customer_id = ${P(filter.customerId)}`)
  }
  if (filter?.createdFrom) {
    where.push(`(o.created_at AT TIME ZONE 'Asia/Shanghai')::date >= ${P(filter.createdFrom)}::date`)
  }
  if (filter?.createdTo) {
    where.push(`(o.created_at AT TIME ZONE 'Asia/Shanghai')::date <= ${P(filter.createdTo)}::date`)
  }
  const createdMonth = parseCreatedMonth(filter?.createdMonth)
  if (createdMonth) {
    where.push(
      `(o.created_at AT TIME ZONE 'Asia/Shanghai')::date >= ${P(createdMonth.from)}::date`,
      `(o.created_at AT TIME ZONE 'Asia/Shanghai')::date <= ${P(createdMonth.to)}::date`,
    )
  }
  const keywordTokens = (filter?.keyword ?? '').split(/[\s,，、;；]+/).map((t) => t.trim()).filter(Boolean)
  for (const token of keywordTokens) {
    const like = P(`%${token.replace(/[\\%_]/g, '\\$&')}%`)
    where.push(`(
      o.code ILIKE ${like} ESCAPE '\\'
      OR o.title ILIKE ${like} ESCAPE '\\'
      OR o.customer_name ILIKE ${like} ESCAPE '\\'
      OR EXISTS (
        SELECT 1 FROM erp.orders oo
        WHERE oo.id = o.id
          AND (COALESCE(oo.po_number, '') ILIKE ${like} ESCAPE '\\'
               OR oo.components::text ILIKE ${like} ESCAPE '\\')
      )
    )`)
  }
  if (filter?.minSets != null) where.push(`o.total_sets >= ${P(filter.minSets)}`)
  if (filter?.maxSets != null) where.push(`o.total_sets <= ${P(filter.maxSets)}`)
  if (filter?.minAmount != null) where.push(`o.total_amount >= ${P(filter.minAmount)}`)
  if (filter?.maxAmount != null) where.push(`o.total_amount <= ${P(filter.maxAmount)}`)
  if (filter?.minCardsPerSet != null || filter?.maxCardsPerSet != null) {
    const conds: string[] = []
    if (filter.minCardsPerSet != null) conds.push(`(it->'values'->>'quantity')::numeric >= ${P(filter.minCardsPerSet)}`)
    if (filter.maxCardsPerSet != null) conds.push(`(it->'values'->>'quantity')::numeric <= ${P(filter.maxCardsPerSet)}`)
    where.push(`EXISTS (SELECT 1 FROM erp.orders oo, jsonb_array_elements(COALESCE(oo.components->'items','[]'::jsonb)) it WHERE oo.id=o.id AND it->>'type'='card' AND (it->'values'->>'quantity') ~ '^[0-9]+(\.[0-9]+)?$' AND ${conds.join(' AND ')})`)
  }
  if (filter?.progressStage) {
    const sampleExists = (statuses: string[]) =>
      `EXISTS (SELECT 1 FROM erp.sample_orders ps WHERE ps.order_id=o.id AND ps.status = ANY(${P(statuses)}))`
    const stageWhere: Record<OrderProgressStage, () => string> = {
      confirm: () => `o.status::text='draft'`,
      sample_pending: () => `o.status::text='confirmed' AND ${sampleExists(['pending','sampling'])}`,
      sample_confirm: () => `o.status::text='confirmed' AND ${sampleExists(['shipped'])}`,
      production: () => `(o.status::text IN ('in_production','in_rework') OR (o.status::text='confirmed' AND NOT ${sampleExists(['pending','sampling','shipped'])}))`,
      qc: () => `o.status::text='production_complete_awaiting_qc'`,
      awaiting_ship: () => `o.status::text IN ('qc_passed_awaiting_stock_in','partially_stocked_awaiting_shipment','stocked_awaiting_shipment')`,
      shipped: () => `o.status::text IN ('partially_shipped','partially_completed_awaiting_payment','fully_shipped_awaiting_payment','partially_paid','shipped')`,
      paid: () => `o.status::text IN ('paid_awaiting_tax_refund','tax_refund_in_progress','order_archived')`,
    }
    where.push(`(${stageWhere[filter.progressStage]()})`)
  }
  if (filter?.progressAlert) {
    const active = `o.status::text NOT IN ('closed','cancelled','paid_awaiting_tax_refund','tax_refund_in_progress','order_archived')`
    const due = `(SELECT COALESCE(po.progress_expected_at,po.expected_ship_date) FROM erp.orders po WHERE po.id=o.id)`
    const alertWhere: Record<ProgressAlert,string> = {
      overdue: `${active} AND ${due} IS NOT NULL AND ${due} < current_date`,
      due3: `${active} AND ${due} BETWEEN current_date AND current_date + 3`,
      stuck7: `${active} AND EXISTS (SELECT 1 FROM erp.orders po WHERE po.id=o.id AND po.progress_stage_since <= now() - interval '7 days')`,
      missing_artwork: `o.status::text IN ('confirmed','in_production','in_rework','production_complete_awaiting_qc','qc_passed_awaiting_stock_in','partially_stocked_awaiting_shipment','stocked_awaiting_shipment') AND NOT EXISTS (SELECT 1 FROM erp.order_files f WHERE f.order_id=o.id AND f.category='artwork' AND f.is_current AND f.version_status='confirmed' AND f.deleted_at IS NULL)`,
      unpaid: `o.status::text IN ('partially_completed_awaiting_payment','fully_shipped_awaiting_payment','partially_paid')`,
    }
    where.push(`(${alertWhere[filter.progressAlert]})`)
  }
  if (filter?.unshipped) {
    where.push(`o.shipped_sets < o.total_sets`)
  }
  // 生产看板筛选：口径与 lib/delivery-board.ts / server/dashboard.ts 一致
  // 惰性生成：不用看板筛选时不能白占一个参数（pg 会报参数个数不匹配）
  let awaitingWhereCache: string | null = null
  const awaitingWhere = () => {
    awaitingWhereCache ??= `o.status::text = ANY(${P([...ORDER_AWAITING_SHIPMENT_STATUSES])})
      AND NOT (o.total_sets > 0 AND o.shipped_sets >= o.total_sets)`
    return awaitingWhereCache
  }
  if (filter?.deliveryOverdue) {
    where.push(`(${awaitingWhere()}
      AND o.expected_ship_date IS NOT NULL AND o.expected_ship_date < current_date)`)
  }
  if (filter?.missingShipDate) {
    where.push(`(${awaitingWhere()} AND o.expected_ship_date IS NULL)`)
  }
  if (filter?.deliveryDueSoon || filter?.subcontractDueSoon) {
    const { settings } = await getDeliveryReminderSettings()
    if (filter.deliveryDueSoon) {
      where.push(`(${awaitingWhere()}
        AND o.expected_ship_date >= current_date
        AND o.expected_ship_date <= current_date + ${P(settings.orderLeadDays)}::int)`)
    }
    if (filter.subcontractDueSoon) {
      where.push(`EXISTS (SELECT 1 FROM erp.sub_contracts sc
        WHERE sc.order_id = o.id
          AND sc.status::text = ANY(${P([...SUBCONTRACT_OPEN_STATUSES])})
          AND sc.expected_delivery >= current_date
          AND sc.expected_delivery <= current_date + ${P(settings.subcontractLeadDays)}::int)`)
    }
  }
  if (filter?.partialUnfinished) {
    where.push(`(o.status::text <> ALL(${P([...ORDER_TERMINAL_STATUSES])})
      AND o.total_sets > 0 AND o.shipped_sets < o.total_sets
      AND EXISTS (SELECT 1 FROM erp.shipments s
        WHERE s.order_id = o.id AND s.status::text <> 'cancelled'))`)
  }
  if (filter?.shipmentException) {
    where.push(
      `EXISTS (SELECT 1 FROM erp.shipments s WHERE s.order_id = o.id AND s.status::text = 'exception')`,
    )
  }
  if (filter?.shipmentDelayed) {
    where.push(`EXISTS (SELECT 1 FROM erp.shipments s
      WHERE s.order_id = o.id
        AND s.status::text NOT IN ('delivered','cancelled')
        AND s.estimated_arrival IS NOT NULL
        AND s.estimated_arrival < current_date)`)
  }
  if (filter?.subcontractOverdue) {
    where.push(`EXISTS (SELECT 1 FROM erp.sub_contracts sc
      WHERE sc.order_id = o.id
        AND sc.expected_delivery IS NOT NULL
        AND sc.expected_delivery < current_date
        AND sc.status::text NOT IN ('delivered','cancelled'))`)
  }
  if (filter?.subcontractBehindProgress) {
    where.push(`EXISTS (SELECT 1 FROM erp.sub_contracts sc
      WHERE sc.order_id = o.id
        AND sc.expected_delivery IS NOT NULL
        AND (sc.expected_delivery - sc.created_at::date) > 0
        AND sc.status::text NOT IN ('delivered','cancelled')
        AND ((current_date - sc.created_at::date)::numeric
             / NULLIF((sc.expected_delivery - sc.created_at::date)::numeric, 0)) >= 0.7)`)
  }
  if (filter?.subcontractDue3) {
    where.push(`EXISTS (SELECT 1 FROM erp.sub_contracts sc
      WHERE sc.order_id = o.id
        AND sc.expected_delivery IS NOT NULL
        AND sc.expected_delivery >= current_date
        AND sc.expected_delivery <= current_date + 3
        AND sc.status::text NOT IN ('delivered','cancelled'))`)
  }
  if (filter?.partialThenIdle6m) {
    where.push(`o.status::text = 'partially_shipped'
      AND NOT EXISTS (SELECT 1 FROM erp.shipments s
        WHERE s.order_id = o.id AND s.created_at >= now() - interval '6 months')`)
  }
  if (filter?.overdue) {
    where.push(`EXISTS (SELECT 1 FROM erp.sub_contracts sc
      WHERE sc.order_id = o.id
        AND sc.expected_delivery IS NOT NULL
        AND current_date > sc.expected_delivery)`)
  }
  if (filter?.exceptions) {
    where.push(`(
      EXISTS (SELECT 1 FROM erp.sub_contracts sc WHERE sc.order_id = o.id
          AND sc.expected_delivery IS NOT NULL AND sc.expected_delivery < current_date
          AND sc.status::text NOT IN ('delivered','cancelled'))
      OR EXISTS (SELECT 1 FROM erp.sub_contracts sc WHERE sc.order_id = o.id
          AND sc.expected_delivery IS NOT NULL
          AND (sc.expected_delivery - sc.created_at::date) > 0
          AND sc.status::text NOT IN ('delivered','cancelled')
          AND ((current_date - sc.created_at::date)::numeric
               / NULLIF((sc.expected_delivery - sc.created_at::date)::numeric, 0)) >= 0.7)
      OR EXISTS (SELECT 1 FROM erp.shipments sh WHERE sh.order_id = o.id AND sh.status::text = 'exception')
      OR (o.status::text = 'partially_shipped' AND NOT EXISTS (
          SELECT 1 FROM erp.shipments s WHERE s.order_id = o.id
            AND s.created_at >= now() - interval '6 months'))
    )`)
  }

  return { where, params }
}

const ORDER_SUMMARY_COLUMNS = `id, code, title, status::text, customer_id, customer_code, customer_name,
           total_quantity, item_count, currency, total_amount, expected_ship_date,
           sub_contract_count, sub_contracts_delivered,
           shipment_count, total_shipped_quantity, total_sets, shipped_sets,
           created_at, updated_at`

type OrderSummaryRow = {
  id: string; code: string; title: string; status: OrderStatus
  customer_id: string; customer_code: string; customer_name: string
  total_quantity: number; item_count: number; currency: string
  total_amount: string | null; expected_ship_date: string | null
  sub_contract_count: number; sub_contracts_delivered: number
  shipment_count: number; total_shipped_quantity: number
  total_sets: number; shipped_sets: number
  created_at: string; updated_at: string
}

export async function listOrders(filter?: OrderListFilter): Promise<OrderSummary[]> {
  await requireUser()
  const { where, params } = await buildOrderListWhere(filter)
  const r = await query<OrderSummaryRow>(
    `SELECT ${ORDER_SUMMARY_COLUMNS} FROM erp.v_order_summary o
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY created_at DESC, id DESC`,
    params,
  )
  return r.rows.map(rowToSummary)
}

export type OrderListPage = {
  orders: OrderSummary[]
  total: number
  page: number
  pageSize: number
  totalPages: number
}

/** 订单列表服务端分页（第 6 批）：总数与本页同筛选口径，稳定排序。 */
export async function listOrdersPage(
  filter: OrderListFilter | undefined,
  pageInput?: number | string | null,
  pageSizeInput?: number | string | null,
): Promise<OrderListPage> {
  await requireUser()
  const { page, pageSize, offset } = normalizePagination(pageInput, pageSizeInput, {
    defaultPageSize: 50,
    maxPageSize: 100,
  })
  const { where, params } = await buildOrderListWhere(filter)
  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : ''
  const [count, rows] = await Promise.all([
    query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM erp.v_order_summary o ${whereSql}`,
      params,
    ),
    query<OrderSummaryRow>(
      `SELECT ${ORDER_SUMMARY_COLUMNS} FROM erp.v_order_summary o ${whereSql}
       ORDER BY created_at DESC, id DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pageSize, offset],
    ),
  ])
  const total = Number(count.rows[0]?.total ?? 0)
  const meta = paginationMeta(total, page, pageSize)
  // 请求页超过末页时回末页重查，避免筛选后落在空页
  if (total > 0 && page > meta.totalPages) {
    return listOrdersPage(filter, meta.totalPages, pageSize)
  }
  return { orders: rows.rows.map(rowToSummary), total, ...meta }
}

export async function getOrder(id: string): Promise<OrderDetail | null> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const head = await query<{
    id: string
    code: string
    title: string
    status: OrderStatus
    customer_id: string
    customer_code: string
    customer_name: string
    total_quantity: number
    item_count: number
    currency: string
    total_amount: string | null
    expected_ship_date: string | null
    sub_contract_count: number
    sub_contracts_delivered: number
    shipment_count: number
    total_shipped_quantity: number
    total_sets: number
    shipped_sets: number
    created_at: string
    updated_at: string
  }>(
    `SELECT id, code, title, status::text, customer_id, customer_code, customer_name,
            total_quantity, item_count, currency, total_amount, expected_ship_date,
            sub_contract_count, sub_contracts_delivered,
            shipment_count, total_shipped_quantity, total_sets, shipped_sets,
            created_at, updated_at
     FROM erp.v_order_summary WHERE id = $1`,
    [id],
  )
  if (!head.rows.length) return null

  const extra = await query<{
    po_number: string | null
    notes: string | null
    components: ComponentsBom
    merged_into_id: string | null
    merged_into_code: string | null
  }>(
    `SELECT o.po_number, o.notes, o.components,
            o.merged_into_order_id AS merged_into_id, t.code AS merged_into_code
       FROM erp.orders o
       LEFT JOIN erp.orders t ON t.id = o.merged_into_order_id
      WHERE o.id = $1`,
    [id],
  )

  const allocs = await query<{
    component_id: string
    component_type: string
    alias: string | null
    bom_quantity: number
    allocated_quantity: number
    shipped_quantity: number
    unallocated_quantity: number
    unshipped_quantity: number
  }>(
    `SELECT component_id, component_type, alias, bom_quantity, allocated_quantity,
            shipped_quantity, unallocated_quantity, unshipped_quantity
     FROM erp.v_component_allocation WHERE order_id = $1`,
    [id],
  )

  const subs = await query<{
    id: string
    code: string
    supplier_id: string
    supplier_name: string
    status: string
    amount: string | null
    currency: string
    expected_delivery: string | null
    notes: string | null
    items: Array<{
      componentId: string
      allocatedQuantity: number
      unitPriceIncTax: string | number | null
      notes: string | null
    }>
    created_at: string
  }>(
    `SELECT sc.id, sc.code, sc.supplier_id, sup.name AS supplier_name,
            sc.status::text, sc.amount, sc.currency, sc.expected_delivery, sc.notes,
            COALESCE((
              SELECT json_agg(json_build_object(
                'componentId', sci.component_id,
                'allocatedQuantity', sci.allocated_quantity,
                'unitPriceIncTax', sci.unit_price_inc_tax,
                'notes', sci.notes
              ) ORDER BY sci.created_at)
              FROM erp.sub_contract_items sci WHERE sci.sub_contract_id = sc.id
            ), '[]'::json) AS items,
            sc.created_at
     FROM erp.sub_contracts sc
     JOIN erp.suppliers sup ON sup.id = sc.supplier_id
     WHERE sc.order_id = $1
     ORDER BY sc.created_at`,
    [id],
  )

  const ships = await query<{
    id: string
    code: string
    batch_no: number
    status: string
    carrier: string | null
    tracking_no: string | null
    ship_date: string | null
    ship_address: Record<string, unknown>
    items: Array<{ componentId: string; quantity: number; notes: string | null }>
    created_at: string
  }>(
    `SELECT s.id, s.code, s.batch_no, s.status::text, s.carrier, s.tracking_no,
            s.ship_date, s.ship_address,
            COALESCE((
              SELECT json_agg(json_build_object(
                'componentId', si.component_id,
                'quantity', si.quantity,
                'notes', si.notes
              ) ORDER BY si.created_at)
              FROM erp.shipment_items si WHERE si.shipment_id = s.id
            ), '[]'::json) AS items,
            s.created_at
     FROM erp.shipments s WHERE s.order_id = $1
     ORDER BY s.batch_no`,
    [id],
  )

  const bom = extra.rows[0]?.components ?? { items: [] }
  const sortedItems = sortBomItemsWithinProducts(Array.isArray(bom.items) ? bom.items : [])
  const itemOrder = new Map(sortedItems.map((it, i) => [it.id, i]))

  const allocations = allocs.rows
    .map((row) => ({
      componentId: row.component_id,
      componentType: row.component_type,
      alias: row.alias,
      bomQuantity: row.bom_quantity,
      allocatedQuantity: row.allocated_quantity,
      shippedQuantity: row.shipped_quantity,
      unallocatedQuantity: row.unallocated_quantity,
      unshippedQuantity: row.unshipped_quantity,
    }))
    .sort((a, b) => {
      const ia = itemOrder.get(a.componentId) ?? Number.MAX_SAFE_INTEGER
      const ib = itemOrder.get(b.componentId) ?? Number.MAX_SAFE_INTEGER
      return ia - ib
    })

  const productLines = await listOrderProductLines(id, {
    items: sortedItems,
    totalAmount:
      head.rows[0].total_amount === null ? null : Number(head.rows[0].total_amount),
  })

  return {
    ...rowToSummary(head.rows[0]),
    poNumber: extra.rows[0]?.po_number ?? null,
    mergedInto:
      extra.rows[0]?.merged_into_id && extra.rows[0]?.merged_into_code
        ? { id: extra.rows[0].merged_into_id, code: extra.rows[0].merged_into_code }
        : null,
    notes: extra.rows[0]?.notes ?? null,
    components: { ...bom, items: sortedItems },
    productLines,
    allocations,
    subContracts: subs.rows.map((row) => ({
      id: row.id,
      code: row.code,
      supplierId: row.supplier_id,
      supplierName: row.supplier_name,
      status: row.status,
      amount: row.amount === null ? null : Number(row.amount),
      currency: row.currency,
      expectedDelivery: row.expected_delivery,
      notes: row.notes,
      items: row.items.map((it) => ({
        componentId: it.componentId,
        allocatedQuantity: it.allocatedQuantity,
        unitPriceIncTax:
          it.unitPriceIncTax === null || it.unitPriceIncTax === undefined
            ? null
            : typeof it.unitPriceIncTax === 'number'
              ? it.unitPriceIncTax
              : Number(it.unitPriceIncTax),
        notes: it.notes,
      })),
      createdAt: row.created_at,
    })),
    shipments: ships.rows.map((row) => ({
      id: row.id,
      code: row.code,
      batchNo: row.batch_no,
      status: row.status,
      carrier: row.carrier,
      trackingNo: row.tracking_no,
      shipDate: row.ship_date,
      shipAddress: row.ship_address ?? {},
      items: row.items,
      createdAt: row.created_at,
    })),
  }
}

function rowToSummary(row: {
  id: string
  code: string
  title: string
  status: OrderStatus
  customer_id: string
  customer_code: string
  customer_name: string
  total_quantity: number
  total_sets: number
  item_count: number
  currency: string
  total_amount: string | null
  expected_ship_date: string | null
  sub_contract_count: number
  sub_contracts_delivered: number
  shipment_count: number
  total_shipped_quantity: number
  shipped_sets: number
  created_at: string
  updated_at: string
}): OrderSummary {
  return {
    id: row.id,
    code: row.code,
    title: row.title,
    status: row.status,
    customerId: row.customer_id,
    customerCode: row.customer_code,
    customerName: row.customer_name,
    totalQuantity: row.total_quantity,
    totalSets: row.total_sets,
    itemCount: row.item_count,
    currency: row.currency,
    totalAmount: row.total_amount === null ? null : Number(row.total_amount),
    expectedShipDate: row.expected_ship_date,
    subContractCount: row.sub_contract_count,
    subContractsDelivered: row.sub_contracts_delivered,
    shipmentCount: row.shipment_count,
    totalShippedQuantity: row.total_shipped_quantity,
    shippedSets: row.shipped_sets,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}
