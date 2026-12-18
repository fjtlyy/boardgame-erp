'use server'

import { randomUUID } from 'node:crypto'
import { z } from 'zod'

import { collectExtensionDictionaryTouches } from '@/config/accessory-extensions-schema'
import {
  getAccessoryDef,
  getAccessorySchema,
  validateBom,
  type ComponentItem,
  type ComponentsBom,
} from '@/config/accessoryConfig'
import type { DatalistField } from '@/config/accessory-types'
import { generateAccessorySku } from '@/lib/accessory-sku'
import { accessoryLastValuesKey } from '@/lib/accessory-last-values-key'
import { resolveComponentKind } from '@/lib/component-kind'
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
  validateProductGroupConsistency,
} from '@/lib/db-audit-batch1'
import { redactActionError } from '@/lib/server-errors'
import {
  componentLabelFromValues,
  sortBomItemsWithinProducts,
  sortComponentsByAccessoryOrder,
} from '@/lib/sort-components'

import {
  type OrderStatus,
  canTransitionOrderStatus,
  ORDER_STATUS_LABELS,
} from '@/lib/order-status-workflow'

import {
  touchProductIdentityInTx,
  type ProductTemplateComponent,
} from './products'
import { touchAccessoryLastValuesInTx } from './accessory-last-values'
import { requireUser } from './auth'
import { recordEntityAudit } from './entity-audit'
import { attachCarryReferencesInTx, OrderFileError } from './order-files'
import { getDeliveryReminderSettings } from './dashboard'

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
  notes: string | null
  components: ComponentsBom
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
})

export type NewOrderInput = z.input<typeof NewOrderSchema>

const UpdateOrderSchema = NewOrderSchema.extend({
  orderId: z.string().uuid(),
})

export type UpdateOrderInput = z.input<typeof UpdateOrderSchema>

type PreparedOrderItems =
  | {
      ok: true
      itemsWithIds: ComponentItem[]
      dictEntries: Array<{ groupKey: string; value: string }>
      groupBuckets: Map<string, { name: string; sets: number | null; components: ProductTemplateComponent[] }>
    }
  | { ok: false; errors: Array<{ path: string[]; message: string }> }

function prepareOrderItemsFromInput(
  components: z.infer<typeof NewOrderSchema>['components'],
): PreparedOrderItems {
  const itemsWithIds: ComponentItem[] = []
  const errors: Array<{ path: string[]; message: string }> = []
  const dictEntries: Array<{ groupKey: string; value: string }> = []
  const groupBuckets = new Map<
    string,
    { name: string; sets: number | null; components: ProductTemplateComponent[] }
  >()

  // 配件 id 重复会让发货/分配触发器与分配视图匹配到任意一行、数量口径错乱，
  // 与拆单/发货入口一致：直接拒绝（不静默去重，避免掩盖客户端数据错误）。
  const groupErrors = validateProductGroupConsistency(components)
  if (groupErrors.length > 0) {
    return {
      ok: false,
      errors: groupErrors.map((message) => ({ path: ['components'], message })),
    }
  }

  const seenComponentIds = new Set<string>()
  for (let i = 0; i < components.length; i++) {
    const cid = components[i].id
    if (!cid) continue
    if (seenComponentIds.has(cid)) {
      errors.push({
        path: ['components', String(i), 'id'],
        message: `配件 id 重复: ${cid}`,
      })
    }
    seenComponentIds.add(cid)
  }
  if (errors.length > 0) return { ok: false, errors }

  for (let i = 0; i < components.length; i++) {
    const raw = components[i]
    const def = getAccessoryDef(raw.type)
    if (!def) {
      errors.push({ path: ['components', String(i), 'type'], message: `未知配件: ${raw.type}` })
      continue
    }
    const schema = getAccessorySchema(raw.type)
    const r = schema.safeParse(raw.values)
    if (!r.success) {
      for (const issue of r.error.issues) {
        errors.push({
          path: ['components', String(i), 'values', ...issue.path.map(String)],
          message: issue.message,
        })
      }
      continue
    }
    let values = { ...(r.data as Record<string, unknown>) }
    const skuMissing =
      values.sku === undefined ||
      values.sku === null ||
      (typeof values.sku === 'string' && values.sku.trim() === '')
    if (skuMissing) {
      values = { ...values, sku: generateAccessorySku() }
    }
    const quantity = typeof values.quantity === 'number' ? values.quantity : undefined
    const alias = (raw.alias?.trim() || (values.alias as string | undefined)) ?? null
    const productGroup = raw.productGroup?.trim() || undefined
    const productName = raw.productName?.trim() || null
    const productSets = typeof raw.productSets === 'number' ? raw.productSets : undefined
    const id = raw.id ?? randomUUID()

    // kind_code 服务端重算盖章：客户端传的码只作参考，受控清单外按 kindLabel 映射，
    // 未知保留 custom（不猜），kindLabel 原写法保留作显示名。
    const kindCode = resolveComponentKind({
      type: raw.type,
      kindCode: raw.kindCode ?? null,
      alias,
      values,
    }).kindCode
    itemsWithIds.push({
      id,
      type: raw.type,
      kindCode,
      alias: alias ?? undefined,
      values,
      quantity,
      productGroup,
      productName,
      productSets,
      supplierId: raw.supplierId ?? null,
    })

    for (const section of def.sections) {
      for (const f of section.fields) {
        if (f.kind === 'datalist') {
          const dl = f as DatalistField
          const v = values[dl.id]
          if (typeof v === 'string' && v.trim()) {
            dictEntries.push({ groupKey: dl.dictKey, value: v })
          }
        }
      }
    }

    for (const e of collectExtensionDictionaryTouches(values.extensions)) {
      dictEntries.push(e)
    }

    if (productName) {
      dictEntries.push({ groupKey: 'product_name', value: productName })
      if (productGroup) {
        const bucket = groupBuckets.get(productGroup) ?? {
          name: productName,
          sets: productSets ?? null,
          components: [],
        }
        bucket.components.push({ accessoryCode: raw.type, kindCode, alias, values })
        groupBuckets.set(productGroup, bucket)
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors }

  const sortedItems = sortBomItemsWithinProducts(itemsWithIds)
  for (const bucket of groupBuckets.values()) {
    bucket.components = sortComponentsByAccessoryOrder(bucket.components, (c) => ({
      type: c.accessoryCode,
      label: componentLabelFromValues(
        typeof c.values?.alias === 'string' ? c.values.alias : null,
        c.values,
      ),
    }))
  }

  const bomCheck = validateBom({ items: sortedItems })
  if (!bomCheck.ok) {
    return {
      ok: false,
      errors: bomCheck.errors.map((e) => ({
        path: ['components', String(e.itemIndex), ...e.path],
        message: e.message,
      })),
    }
  }

  return { ok: true, itemsWithIds: sortedItems, dictEntries, groupBuckets }
}

function bomPiecesForComponentItem(it: ComponentItem): number {
  const sets = it.productSets ?? 1
  const per =
    typeof it.quantity === 'number'
      ? it.quantity
      : typeof it.values?.quantity === 'number'
        ? (it.values.quantity as number)
        : 0
  return per * sets
}


type TxClient = Parameters<Parameters<typeof withTransaction>[0]>[0]

/** BOM 摘要：components 大 JSON 入审计会被截断，套数/商品名靠此摘要保证可见 */
function componentsSummary(items: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const byProduct = new Map<string, { productName: string | null; productSets: number | null; componentCount: number; types: string[] }>()
  for (const it of items) {
    const name = typeof it.productName === 'string' ? it.productName : null
    const key = `${name ?? ''}::${typeof it.productGroup === 'string' ? it.productGroup : ''}`
    const entry = byProduct.get(key) ?? {
      productName: name,
      productSets: typeof it.productSets === 'number' ? it.productSets : null,
      componentCount: 0,
      types: [],
    }
    entry.componentCount += 1
    if (typeof it.type === 'string') entry.types.push(it.type)
    byProduct.set(key, entry)
  }
  return [...byProduct.values()]
}

function orderAuditFields(row: {
  code?: string | null
  title?: string | null
  customerId?: string | null
  poNumber?: string | null
  currency?: string | null
  totalAmount?: number | string | null
  expectedShipDate?: string | null
  notes?: string | null
  status?: string | null
  components?: unknown
}): Record<string, unknown> {
  const items =
    row.components && typeof row.components === 'object' && Array.isArray((row.components as { items?: unknown }).items)
      ? ((row.components as { items: Array<Record<string, unknown>> }).items)
      : []
  return {
    code: row.code ?? null,
    title: row.title ?? null,
    customerId: row.customerId ?? null,
    poNumber: row.poNumber ?? null,
    currency: row.currency ?? null,
    totalAmount: row.totalAmount === null || row.totalAmount === undefined ? null : Number(row.totalAmount),
    expectedShipDate: row.expectedShipDate ?? null,
    notes: row.notes ?? null,
    status: row.status ?? null,
    components: row.components ?? null,
    componentsSummary: componentsSummary(items),
  }
}

/** 计划供应商 supplierId 必须指向真实供应商，防悬空引用静默入库。 */
async function assertPlannedSuppliersExist(
  client: TxClient,
  items: ComponentItem[],
): Promise<void> {
  const ids = [...new Set(items.map((it) => it.supplierId).filter(Boolean))] as string[]
  if (ids.length === 0) return
  const r = await client.query<{ id: string }>(
    `SELECT id FROM erp.suppliers WHERE id = ANY($1::uuid[])`,
    [ids],
  )
  if (r.rows.length !== ids.length) {
    throw new Error('计划供应商不存在，请重新选择供应商后再保存')
  }
}

// ─── Create order（事务） ───────────────────────────────────────────────────
export type CreateOrderResult =
  | { ok: true; orderId: string; orderCode: string }
  | { ok: false; errors: Array<{ path: string[]; message: string }> }

export async function createOrder(input: NewOrderInput): Promise<CreateOrderResult> {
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
  const data = parsed.data

  const prep = prepareOrderItemsFromInput(data.components)
  if (!prep.ok) return { ok: false, errors: prep.errors }
  const { itemsWithIds, dictEntries, groupBuckets } = prep

  // ── 2) 单事务写入 ──
  try {
    const result = await withTransaction(async (client) => {
      await assertPlannedSuppliersExist(client, itemsWithIds)
      const ins = await client.query<{ id: string; code: string }>(
        `INSERT INTO erp.orders (customer_id, title, po_number, currency, total_amount, expected_ship_date, notes, components, created_by)
         VALUES ($1, $2, $3, COALESCE($4, 'USD'), $5, $6, $7, $8::jsonb, $9)
         RETURNING id, code`,
        [
          data.customerId,
          data.title,
          data.poNumber ?? null,
          data.currency ?? null,
          data.totalAmount ?? null,
          data.expectedShipDate ?? null,
          data.notes ?? null,
          JSON.stringify({ items: itemsWithIds }),
          user.id,
        ],
      )

      // 字典 upsert（同事务）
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

      // 商品身份 upsert（同事务，按客户维度存，避免串客户）。
      // DB 审计第 4 批起 product_templates 退役停写：erp.products 是唯一
      // 商品身份与部件集来源，消除三写漂移与通用模板串客户。
      for (const bucket of groupBuckets.values()) {
        await touchProductIdentityInTx(
          client,
          data.customerId,
          bucket.name,
          bucket.components,
          ins.rows[0].id,
          user.id,
        )
      }

      // 记录每个配件的最近一次填写值（用于下次选类型/种类自动带出，按客户维度）
      // 最近值键按 kind_code：card/box 原键，custom 已知种类 kind:<code>，未知 custom:<kindLabel>
      for (const it of itemsWithIds) {
        await touchAccessoryLastValuesInTx(
          client,
          accessoryLastValuesKey(it.type, it.values, it.kindCode),
          it.values,
          data.customerId,
        )
      }

      // 返单文件引用与建单同事务：带入失败整单回滚，不留半成品
      if (data.carryFileIds && data.carryFileIds.length > 0) {
        await attachCarryReferencesInTx(client, {
          newOrderId: ins.rows[0].id,
          sourceOrderId: data.carryFromOrderId ?? null,
          fileIds: data.carryFileIds,
          actorId: user.id,
        })
      }

      await recordEntityAudit(client, {
        entityType: 'order',
        entityId: ins.rows[0].id,
        entityLabel: `${ins.rows[0].code} ${data.title}`,
        action: 'create',
        actorId: user.id,
        orderId: ins.rows[0].id,
        customerId: data.customerId,
        before: null,
        after: orderAuditFields({
          code: ins.rows[0].code,
          title: data.title,
          customerId: data.customerId,
          poNumber: data.poNumber ?? null,
          currency: data.currency ?? 'USD',
          totalAmount: data.totalAmount ?? null,
          expectedShipDate: data.expectedShipDate ?? null,
          notes: data.notes ?? null,
          status: 'draft',
          components: { items: itemsWithIds },
        }),
      })

      return ins.rows[0]
    })
    return { ok: true, orderId: result.id, orderCode: result.code }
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
        `SELECT component_id, SUM(allocated_quantity)::text AS qty
         FROM erp.sub_contract_items WHERE order_id = $1 GROUP BY component_id`,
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
  minSets?: number
  maxSets?: number
  minCardsPerSet?: number
  maxCardsPerSet?: number
  minAmount?: number
  maxAmount?: number
}

export async function listOrders(filter?: OrderListFilter): Promise<OrderSummary[]> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const where: string[] = []
  const params: unknown[] = []
  const P = (v: unknown) => {
    params.push(v)
    return `$${params.length}`
  }

  if (filter?.statuses?.length) {
    where.push(`o.status::text = ANY(${P(filter.statuses)})`)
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

  const sql = `
    SELECT id, code, title, status::text, customer_id, customer_code, customer_name,
           total_quantity, item_count, currency, total_amount, expected_ship_date,
           sub_contract_count, sub_contracts_delivered,
           shipment_count, total_shipped_quantity, total_sets, shipped_sets,
           created_at, updated_at
    FROM erp.v_order_summary o
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY created_at DESC
  `

  const r = await query<{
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
  }>(sql, params)
  return r.rows.map(rowToSummary)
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
  }>(`SELECT po_number, notes, components FROM erp.orders WHERE id = $1`, [id])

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

  return {
    ...rowToSummary(head.rows[0]),
    poNumber: extra.rows[0]?.po_number ?? null,
    notes: extra.rows[0]?.notes ?? null,
    components: { ...bom, items: sortedItems },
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
