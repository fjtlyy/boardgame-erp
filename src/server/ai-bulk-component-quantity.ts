import 'server-only'

import {
  BULK_EXCLUDED_STATUSES,
  BULK_KIND_LABELS,
  BULK_KIND_UNITS,
  findBulkQuantityHits,
  quantityDistribution,
  scaleAllocatedPieces,
  type BulkComponentQuantityRequest,
  type BulkOrderInput,
} from '@/lib/ai-bulk-component-quantity'
import type { AiActionProposal } from '@/lib/ai-actions'
import { query, withTransaction } from '@/lib/db'
import { ORDER_STATUS_LABELS, type OrderStatus } from '@/lib/order-status-workflow'

import { recordEntityAudit } from './entity-audit'
import {
  bomPiecesForComponentItem,
  orderAuditFields,
  prepareOrderItemsFromInput,
} from './order-create-core'
import { syncOrderProjectionInTx } from './order-projection'
import { generatePaperOrdersForOrderInTx } from './paper-order-generation'
import { touchProductIdentityInTx } from './products'

/**
 * AI 批量改部件每套数量服务端层。
 * 预览：解析客户 → 查全部未取消未归档订单 → 命中清单生成确认卡（不写库）。
 * 执行：管理员确认后整批一个事务，逐单锁行复核旧值/状态/分配上限，
 * 任一不符整批回滚，绝不改一半。改后同事务同步投影、产品库
 * （人工维护行不覆盖）、订纸草稿（已确认/已下单只标过期），逐单审计。
 */

type OrderRow = {
  id: string
  code: string
  title: string
  status: string
  customer_id: string
  customer_name: string
  total_sets: number
  components: { items?: unknown[] } | null
}

function rowToBulkOrder(row: OrderRow): BulkOrderInput {
  return {
    id: row.id,
    code: row.code,
    title: row.title,
    status: row.status,
    customerId: row.customer_id,
    customerName: row.customer_name,
    totalSets: row.total_sets,
    items: (row.components?.items ?? []) as BulkOrderInput['items'],
  }
}

async function loadCustomerOrders(customerId: string): Promise<BulkOrderInput[]> {
  const r = await query<OrderRow>(
    `SELECT o.id, o.code, o.title, o.status::text AS status, o.customer_id,
            c.name AS customer_name,
            COALESCE((SELECT SUM(l.sets) FROM erp.order_lines l WHERE l.order_id = o.id), 0)::int AS total_sets,
            o.components
     FROM erp.orders o
     JOIN erp.customers c ON c.id = o.customer_id
     WHERE o.customer_id = $1
     ORDER BY o.created_at`,
    [customerId],
  ).catch(async () => {
    // 投影表未迁移时 total_sets 降级 0，setsOf 用 productSets 兜底
    const fallback = await query<OrderRow>(
      `SELECT o.id, o.code, o.title, o.status::text AS status, o.customer_id,
              c.name AS customer_name, 0 AS total_sets, o.components
       FROM erp.orders o JOIN erp.customers c ON c.id = o.customer_id
       WHERE o.customer_id = $1 ORDER BY o.created_at`,
      [customerId],
    )
    return fallback
  })
  return r.rows.map(rowToBulkOrder)
}

export type BulkPreviewResult =
  | { kind: 'proposal'; proposal: AiActionProposal; lines: string[]; message: string }
  | { kind: 'message'; message: string; lines: string[] }

export async function buildBulkQuantityPreview(input: {
  req: BulkComponentQuantityRequest
  text: string
  isAdmin: boolean
  contextOrderId: string | null
  selectedOrderIds?: string[]
  selectedComponentKeys?: string[]
}): Promise<BulkPreviewResult> {
  const { req } = input
  const label = BULK_KIND_LABELS[req.componentKind]
  const unit = BULK_KIND_UNITS[req.componentKind]
  if (!input.isAdmin) {
    return {
      kind: 'message',
      message: `批量修改${label}每套数量仅管理员可用，我不能为你操作。可以请管理员说「示例客户所有订单旗下，${label} ${req.oldQuantity} ${unit}的全部改成 ${req.newQuantity} ${unit}」。`,
      lines: [],
    }
  }

  // 定位范围：订单号 > 客户名 > 页面上下文单订单
  let customerId: string | null = null
  let customerName: string | null = null
  let orders: BulkOrderInput[] = []
  let scopeLabel = ''

  if (req.orderCodeHint) {
    const r = await query<OrderRow>(
      `SELECT o.id, o.code, o.title, o.status::text AS status, o.customer_id,
              c.name AS customer_name, 0 AS total_sets, o.components
       FROM erp.orders o JOIN erp.customers c ON c.id = o.customer_id
       WHERE upper(o.code) = $1`,
      [req.orderCodeHint],
    )
    if (!r.rows.length) {
      return { kind: 'message', message: `未找到订单 ${req.orderCodeHint}，请核对订单号。`, lines: [] }
    }
    orders = r.rows.map(rowToBulkOrder)
    customerId = orders[0].customerId
    customerName = orders[0].customerName
    scopeLabel = `订单 ${orders[0].code}`
  } else if (req.customerHint) {
    const customers = (
      await query<{ id: string; code: string; name: string }>(
        `SELECT id, code, name FROM erp.customers WHERE active = true`,
      )
    ).rows
    const hint = req.customerHint.toLowerCase()
    const exact = customers.filter(
      (c) => c.name.toLowerCase() === hint || c.code.toLowerCase() === hint,
    )
    const fuzzy =
      exact.length > 0
        ? exact
        : customers.filter(
            (c) =>
              c.name.toLowerCase().includes(hint) || hint.includes(c.name.toLowerCase()),
          )
    if (fuzzy.length === 0) {
      return {
        kind: 'message',
        message: `未找到客户「${req.customerHint}」，请核对客户名再说一次，例如「示例客户所有订单旗下，${label} ${req.oldQuantity} ${unit}的全部改成 ${req.newQuantity} ${unit}」。`,
        lines: [],
      }
    }
    if (fuzzy.length > 1) {
      return {
        kind: 'message',
        message: `「${req.customerHint}」对应多个客户，请指明是哪一个：${fuzzy.map((c) => `${c.name}（${c.code}）`).join('、')}。`,
        lines: [],
      }
    }
    customerId = fuzzy[0].id
    customerName = fuzzy[0].name
    orders = await loadCustomerOrders(customerId)
    scopeLabel = `${customerName} 全部订单`
  } else if (input.contextOrderId) {
    const r = await query<OrderRow>(
      `SELECT o.id, o.code, o.title, o.status::text AS status, o.customer_id,
              c.name AS customer_name, 0 AS total_sets, o.components
       FROM erp.orders o JOIN erp.customers c ON c.id = o.customer_id
       WHERE o.id = $1`,
      [input.contextOrderId],
    )
    if (!r.rows.length) {
      return { kind: 'message', message: '当前订单未找到，请刷新页面后重试。', lines: [] }
    }
    orders = r.rows.map(rowToBulkOrder)
    customerId = orders[0].customerId
    customerName = orders[0].customerName
    scopeLabel = `当前订单 ${orders[0].code}`
  } else {
    return {
      kind: 'message',
      message: `请指明范围：带上客户名说「示例客户所有订单旗下，${label} ${req.oldQuantity} ${unit}的全部改成 ${req.newQuantity} ${unit}」，或在订单详情页打开 AI 后再说。`,
      lines: [],
    }
  }

  if (input.selectedOrderIds?.length) {
    const allow = new Set(input.selectedOrderIds)
    orders = orders.filter((o) => allow.has(o.id))
    scopeLabel = `已选订单（${orders.map((o) => o.code).join('、') || '无'}）`
    if (!orders.length) return { kind: 'message', message: '已选订单不在本次范围内，没有做任何修改。请重新点选订单后再说。', lines: [] }
  }
  const found = findBulkQuantityHits(orders, req)
  const hits = input.selectedComponentKeys?.length
    ? found.hits.filter((h) => input.selectedComponentKeys!.includes(`${h.orderId}:${h.componentId}`))
    : found.hits
  const excludedTerminal = found.excludedTerminal
  if (input.selectedComponentKeys?.length) scopeLabel += ` · 已选配件 ${input.selectedComponentKeys.length} 个`
  if (hits.length === 0) {
    const dist = quantityDistribution(orders, req.componentKind)
    const distText = dist.length
      ? dist
          .map((d) => `${d.quantity} ${unit}/套（${d.orderCount} 单 ${d.componentCount} 个部件）`)
          .join('、')
      : `该范围没有${label}部件`
    return {
      kind: 'message',
      message: `${scopeLabel}里没找到每套 ${req.oldQuantity} ${unit}的${label}，没有做任何修改。现有${label}每套数量分布：${distText}。请核对旧值后再说一次。`,
      lines: excludedTerminal
        ? [`另有 ${excludedTerminal} 个命中在已取消/归档/关闭订单中，历史记录不修改。`]
        : [],
    }
  }
  if (hits.length > 200) {
    return {
      kind: 'message',
      message: `命中 ${hits.length} 个部件，超过单批上限 200，请缩小范围后分批处理。`,
      lines: [],
    }
  }

  const orderCount = new Set(hits.map((h) => h.orderId)).size
  const lines = hits.map(
    (h) =>
      `${h.orderCode} · ${h.productName ?? h.alias ?? label}（${ORDER_STATUS_LABELS[h.status as OrderStatus] ?? h.status}）：${h.oldQuantity} → ${h.newQuantity} ${unit}/套 × ${h.sets.toLocaleString()} 套，总${label} ${h.oldTotal.toLocaleString()} → ${h.newTotal.toLocaleString()} ${unit}`,
  )
  if (excludedTerminal > 0) {
    lines.push(`另有 ${excludedTerminal} 个命中在已取消/归档/关闭订单中，不修改。`)
  }
  lines.push('连带：投影与产品库同步（人工维护的产品规格不覆盖）；订纸草稿自动同步，已确认/已下单订纸只标过期；套数与订单金额不变。')

  const diff = [
    {
      label: '范围',
      before: null,
      after: `${scopeLabel}，命中 ${orderCount} 单 ${hits.length} 个${label}部件`,
    },
    ...hits.slice(0, 9).map((h) => ({
      label: `${h.orderCode} ${h.productName ?? label}`.slice(0, 80),
      before: `${h.oldQuantity} ${unit}/套`.slice(0, 200),
      after: `${h.newQuantity} ${unit}/套 × ${h.sets} 套`.slice(0, 200),
    })),
    ...(hits.length > 9
      ? [{ label: '其余命中', before: null, after: `还有 ${hits.length - 9} 个，见上方清单` }]
      : []),
  ]

  return {
    kind: 'proposal',
    message: `已查到 ${orderCount} 单共 ${hits.length} 个${label}部件是每套 ${req.oldQuantity} ${unit}，请核对清单，点「允许」才整批改成 ${req.newQuantity} ${unit}。确认前没有修改任何订单。`,
    lines,
    proposal: {
      type: 'bulk_update_component_quantity',
      title: `批量改${label}每套数量 · ${customerName}`,
      summary: `${scopeLabel}：${label} ${req.oldQuantity} → ${req.newQuantity} ${unit}/套（${orderCount} 单 ${hits.length} 个部件）`,
      diff,
      adminOnly: true,
      missing: [],
      payload: {
        customerId: customerId!,
        customerName: customerName!,
        componentKind: req.componentKind,
        oldQuantity: req.oldQuantity,
        newQuantity: req.newQuantity,
        originalText: input.text.slice(0, 2000),
        hits: hits.map((h) => ({
          orderId: h.orderId,
          orderCode: h.orderCode,
          componentId: h.componentId,
          productName: h.productName,
          sets: h.sets,
          status: h.status,
        })),
      },
    },
  }
}

export type BulkExecutePayload = {
  customerId: string
  customerName: string
  componentKind: 'card' | 'box' | 'manual'
  oldQuantity: number
  newQuantity: number
  originalText: string
  hits: Array<{
    orderId: string
    orderCode: string
    componentId: string
    productName: string | null
    sets: number
    status: string
  }>
}

/**
 * 整批执行：一个事务全成或全回滚。
 * 分配口径：子订单 allocated_quantity / 发货 quantity 是总件数
 * （每套数量 × 套数）；套数不变、每套数量变，总件数上限随之变——
 * 改小后已分配/已发货超过新上限则整批拒绝，先处理拆单/发货再改。
 */
export async function executeBulkQuantityUpdate(input: {
  payload: BulkExecutePayload
  actorId: string
}): Promise<{ orderCount: number; componentCount: number }> {
  const p = input.payload
  const label = BULK_KIND_LABELS[p.componentKind]
  const byOrder = new Map<string, BulkExecutePayload['hits']>()
  for (const h of p.hits) {
    const list = byOrder.get(h.orderId) ?? []
    list.push(h)
    byOrder.set(h.orderId, list)
  }
  const orderIds = [...byOrder.keys()].sort()

  return withTransaction(async (client) => {
    for (const orderId of orderIds) {
      const lock = await client.query<{
        id: string
        code: string
        title: string
        status: string
        customer_id: string
        components: { items?: Array<Record<string, unknown>> } | null
      }>(
        `SELECT id, code, title, status::text AS status, customer_id, components
         FROM erp.orders WHERE id = $1 FOR UPDATE`,
        [orderId],
      )
      const row = lock.rows[0]
      if (!row) throw new Error(`订单 ${byOrder.get(orderId)![0].orderCode} 不存在，整批未修改`)
      if (row.customer_id !== p.customerId) {
        throw new Error(`订单 ${row.code} 客户已变化，整批未修改，请重新下指令`)
      }
      if (BULK_EXCLUDED_STATUSES.has(row.status)) {
        throw new Error(`订单 ${row.code} 已取消/归档/关闭，整批未修改`)
      }
      const items = (row.components?.items ?? []) as Array<Record<string, unknown>>
      const hitIds = new Set(byOrder.get(orderId)!.map((h) => h.componentId))
      let changed = 0
      const nextItems = items.map((it) => {
        if (!hitIds.has(String(it.id))) return it
        const values = (it.values ?? {}) as Record<string, unknown>
        const current =
          typeof values.quantity === 'number'
            ? values.quantity
            : typeof it.quantity === 'number'
              ? it.quantity
              : null
        if (current !== p.oldQuantity) {
          throw new Error(
            `订单 ${row.code} 的${label}每套数量已不是 ${p.oldQuantity}（现 ${current ?? '未填'}），整批未修改，请重新下指令核对`,
          )
        }
        changed += 1
        return { ...it, quantity: p.newQuantity, values: { ...values, quantity: p.newQuantity } }
      })
      if (changed !== hitIds.size) {
        throw new Error(`订单 ${row.code} 命中部件已变化，整批未修改，请重新下指令`)
      }

      const prep = prepareOrderItemsFromInput(
        nextItems as Parameters<typeof prepareOrderItemsFromInput>[0],
        // 批量改张数不因存量卡牌未补选背面模式整批失败；缺失保持待确认
        { allowMissingCardBackMode: true },
      )
      if (!prep.ok) {
        throw new Error(`订单 ${row.code} 修改后校验失败：${prep.errors[0]?.message ?? '未知'}，整批未修改`)
      }
      const bomById = new Map(
        prep.itemsWithIds.map((it) => [it.id, bomPiecesForComponentItem(it)]),
      )
      // 子合同分配存件数（套数×每套量）：命中部件的分配按新每套量缩放，
      // 套数不变；不缩放的话导出套数会被 floor(分配/新量) 算错。
      const allocItems = await client.query<{
        id: string
        component_id: string
        allocated_quantity: number
      }>(
        `SELECT sci.id, sci.component_id, sci.allocated_quantity
         FROM erp.sub_contract_items sci
         JOIN erp.sub_contracts sc ON sc.id = sci.sub_contract_id
         WHERE sci.order_id = $1 AND sc.status <> 'cancelled'`,
        [orderId],
      )
      const allocByComponent = new Map<string, number>()
      for (const a of allocItems.rows) {
        const next = hitIds.has(a.component_id)
          ? scaleAllocatedPieces(a.allocated_quantity, p.oldQuantity, p.newQuantity)
          : a.allocated_quantity
        if (next !== a.allocated_quantity) {
          await client.query(
            `UPDATE erp.sub_contract_items SET allocated_quantity = $2 WHERE id = $1`,
            [a.id, next],
          )
        }
        allocByComponent.set(a.component_id, (allocByComponent.get(a.component_id) ?? 0) + next)
      }
      for (const [componentId, qty] of allocByComponent) {
        const cap = bomById.get(componentId)
        if (cap !== undefined && qty > cap) {
          throw new Error(
            `订单 ${row.code} 拆单已分配 ${qty} 件超过改后上限 ${cap} 件，整批未修改；请先调整拆单再改${label}数量`,
          )
        }
      }
      const shipped = await client.query<{ component_id: string; qty: string }>(
        `SELECT si.component_id, SUM(si.quantity)::text AS qty
         FROM erp.shipment_items si
         JOIN erp.shipments s ON s.id = si.shipment_id
         WHERE si.order_id = $1 AND s.status <> 'cancelled'
         GROUP BY si.component_id`,
        [orderId],
      )
      for (const s of shipped.rows) {
        const cap = bomById.get(s.component_id)
        if (cap !== undefined && Number(s.qty) > cap) {
          throw new Error(
            `订单 ${row.code} 已发货 ${s.qty} 件超过改后上限 ${cap} 件，整批未修改`,
          )
        }
      }

      await client.query(
        `UPDATE erp.orders SET components = $2::jsonb, updated_at = now() WHERE id = $1`,
        [orderId, JSON.stringify({ items: prep.itemsWithIds })],
      )
      for (const bucket of prep.groupBuckets.values()) {
        await touchProductIdentityInTx(
          client,
          p.customerId,
          bucket.name,
          bucket.components,
          orderId,
          input.actorId,
        )
      }
      await syncOrderProjectionInTx(client, orderId)
      await generatePaperOrdersForOrderInTx(client, {
        orderId,
        actorId: input.actorId,
        source: 'ai',
      })
      await recordEntityAudit(client, {
        entityType: 'order',
        entityId: orderId,
        entityLabel: `${row.code} ${row.title}`,
        action: 'update',
        actorId: input.actorId,
        source: 'ai',
        orderId,
        customerId: p.customerId,
        before: orderAuditFields({
          code: row.code,
          title: row.title,
          customerId: row.customer_id,
          poNumber: null,
          currency: null,
          totalAmount: null,
          expectedShipDate: null,
          notes: null,
          status: row.status,
          components: row.components,
        }),
        after: {
          ...orderAuditFields({
            code: row.code,
            title: row.title,
            customerId: row.customer_id,
            poNumber: null,
            currency: null,
            totalAmount: null,
            expectedShipDate: null,
            notes: null,
            status: row.status,
            components: { items: prep.itemsWithIds },
          }),
          bulkComponentQuantity: `${label} ${p.oldQuantity} → ${p.newQuantity}/套（AI 批量，原话：${p.originalText.slice(0, 200)}）`,
        },
      })
    }
    return { orderCount: orderIds.length, componentCount: p.hits.length }
  })
}
