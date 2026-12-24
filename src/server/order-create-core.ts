import 'server-only'

import { randomUUID } from 'node:crypto'

import {
  collectExtensionDictionaryTouches,
} from '@/config/accessory-extensions-schema'
import {
  getAccessoryDef,
  getAccessorySchema,
  validateBom,
  type ComponentItem,
} from '@/config/accessoryConfig'
import type { DatalistField } from '@/config/accessory-types'
import { generateAccessorySku } from '@/lib/accessory-sku'
import { accessoryLastValuesKey } from '@/lib/accessory-last-values-key'
import { resolveComponentKind } from '@/lib/component-kind'
import type { withTransaction } from '@/lib/db'
import { validateProductGroupConsistency } from '@/lib/db-audit-batch1'
import {
  componentLabelFromValues,
  sortBomItemsWithinProducts,
  sortComponentsByAccessoryOrder,
} from '@/lib/sort-components'

import { touchAccessoryLastValuesInTx } from './accessory-last-values'
import { recordEntityAudit } from './entity-audit'
import { attachCarryReferencesInTx, carryHistoricalArtworkInTx, carryPrintExemptionsInTx } from './order-files'
import { syncOrderProjectionInTx } from './order-projection'
import { generatePaperOrdersForOrderInTx } from './paper-order-generation'
import {
  touchProductIdentityInTx,
  type ProductTemplateComponent,
} from './products'

/**
 * 建单核心（DB 审计第 5 批从 orders.ts 抽出）：正常建单与报价转单共用
 * 同一条校验/写入路径——组件 schema、组内一致性、kindCode 盖章、计划
 * 供应商校验、字典/商品库/最近值学习、审计。orders.ts 是 'use server'
 * 文件，导出函数会变 Server Action，故核心放独立模块供事务内复用。
 */

export type TxClient = Parameters<Parameters<typeof withTransaction>[0]>[0]

export type OrderComponentInput = {
  id?: string
  type: string
  kindCode?: string | null
  alias?: string | null
  values: Record<string, unknown>
  productGroup?: string | null
  productName?: string | null
  productSets?: number | null
  supplierId?: string | null
}

export type CreateOrderCoreInput = {
  customerId: string
  title: string
  poNumber?: string | null
  currency?: string | null
  totalAmount?: number | null
  expectedShipDate?: string | null
  notes?: string | null
  components: OrderComponentInput[]
  carryFromOrderId?: string | null
  carryFileIds?: string[]
  /** 复制订单手动勾选带入时置 true，尊重用户不带的选择；AI/导入/报价转单不传，自动带历史文稿 */
  skipAutoCarryArtwork?: boolean
}

export type PreparedOrderItems =
  | {
      ok: true
      itemsWithIds: ComponentItem[]
      dictEntries: Array<{ groupKey: string; value: string }>
      groupBuckets: Map<string, { name: string; sets: number | null; components: ProductTemplateComponent[] }>
    }
  | { ok: false; errors: Array<{ path: string[]; message: string }> }

export function prepareOrderItemsFromInput(
  components: OrderComponentInput[],
  opts: { allowMissingCardBackMode?: boolean } = {},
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
    // 存量订单卡牌可能未补选「卡牌背面」：表单保存严格必填（编辑时补选），
    // 内部批量改张数等路径 allowMissingCardBackMode 时不因缺该项整批失败，
    // 缺失保持缺失标待确认，绝不替用户猜 same/different。
    const onlyMissingCardBack =
      !r.success &&
      opts.allowMissingCardBackMode &&
      raw.type === 'card' &&
      r.error.issues.every((issue) => issue.path.map(String).join('.') === 'cardBackMode')
    if (!r.success && !onlyMissingCardBack) {
      for (const issue of r.error.issues) {
        errors.push({
          path: ['components', String(i), 'values', ...issue.path.map(String)],
          message: issue.message,
        })
      }
      continue
    }
    let values = r.success
      ? { ...(r.data as Record<string, unknown>) }
      : Object.fromEntries(
          Object.entries(raw.values).filter(([, v]) => v !== undefined && v !== null && v !== ''),
        )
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
    const relevant = opts.allowMissingCardBackMode
      ? bomCheck.errors.filter((e) => e.path.join('.') !== 'cardBackMode')
      : bomCheck.errors
    if (relevant.length > 0) {
      return {
        ok: false,
        errors: relevant.map((e) => ({
          path: ['components', String(e.itemIndex), ...e.path],
          message: e.message,
        })),
      }
    }
  }

  return { ok: true, itemsWithIds: sortedItems, dictEntries, groupBuckets }
}

export function bomPiecesForComponentItem(it: ComponentItem): number {
  const sets = it.productSets ?? 1
  const per =
    typeof it.quantity === 'number'
      ? it.quantity
      : typeof it.values?.quantity === 'number'
        ? (it.values.quantity as number)
        : 0
  return per * sets
}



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

export function orderAuditFields(row: {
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
export async function assertPlannedSuppliersExist(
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

export type InsertOrderResult =
  | { ok: true; orderId: string; orderCode: string }
  | { ok: false; errors: Array<{ path: string[]; message: string }> }

/**
 * 事务内建单：调用方负责开事务与权限校验。
 * skipLearning：报价转单的占位配件等场景跳过字典/商品库/最近值学习，
 * 避免占位规格污染商品部件集；订单与审计照常写入。
 */
export async function insertOrderInTx(
  client: TxClient,
  actorId: string,
  data: CreateOrderCoreInput,
  opts?: { auditExtra?: Record<string, unknown>; skipLearning?: boolean; allowMissingCardBackMode?: boolean },
): Promise<InsertOrderResult> {
  const prep = prepareOrderItemsFromInput(data.components, {
    allowMissingCardBackMode: opts?.allowMissingCardBackMode,
  })
  if (!prep.ok) return { ok: false, errors: prep.errors }
  const { itemsWithIds, dictEntries, groupBuckets } = prep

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
      actorId,
    ],
  )

  if (!opts?.skipLearning) {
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
        ins.rows[0].id,
        actorId,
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
  }

  // 订单行投影同事务同步（第 7 批）：触发器已在 INSERT 时重建一次，
  // 商品库学习后新商品才有身份，再同步一次才能匹配上 product_id。
  await syncOrderProjectionInTx(client, ins.rows[0].id)
  // 每卡牌部件自动生成一张订纸草稿工单（历史优先/成本候选，确认才生效）
  await generatePaperOrdersForOrderInTx(client, { orderId: ins.rows[0].id, actorId, source: 'system' })

  // 复制订单：「无需印刷稿件」标记随部件映射带入（与是否勾选带文件无关；
  // 已带入印刷稿的部件不带标记，carry 内校验）。历史自动带入走下方历史路径。
  // 注意顺序：先带标记、后带文件——带入印刷稿时会由 attach 自动解除对应标记。
  if (data.carryFromOrderId) {
    await carryPrintExemptionsInTx(client, {
      sourceOrderId: data.carryFromOrderId,
      newOrderId: ins.rows[0].id,
      actorId,
      source: 'copy',
    }).catch(() => 0)
  }
  if (data.carryFileIds && data.carryFileIds.length > 0) {
    await attachCarryReferencesInTx(client, {
      newOrderId: ins.rows[0].id,
      sourceOrderId: data.carryFromOrderId ?? null,
      fileIds: data.carryFileIds,
      actorId,
    })
  } else if (!data.skipAutoCarryArtwork) {
    // AI 起草/一句话/文件导入/报价转单此前只带规格不带文稿，新草稿文稿为空：
    // 同客户同产品历史印刷/打样稿自动以引用带入（确认生产版优先），无历史则跳过。
    await carryHistoricalArtworkInTx(client, {
      orderId: ins.rows[0].id,
      actorId,
      customerId: data.customerId,
      productNames: [
        ...new Set(
          itemsWithIds.map((it) => it.productName?.trim()).filter(Boolean) as string[],
        ),
      ],
    })
  }

  await recordEntityAudit(client, {
    entityType: 'order',
    entityId: ins.rows[0].id,
    entityLabel: `${ins.rows[0].code} ${data.title}`,
    action: 'create',
    actorId,
    orderId: ins.rows[0].id,
    customerId: data.customerId,
    before: null,
    after: {
      ...orderAuditFields({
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
      ...(opts?.auditExtra ?? {}),
    },
  })

  return { ok: true, orderId: ins.rows[0].id, orderCode: ins.rows[0].code }
}
