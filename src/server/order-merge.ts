'use server'

import { z } from 'zod'

import { query, withTransaction } from '@/lib/db'
import {
  MERGEABLE_STATUSES,
  pickMergeTarget,
  planOrderMerge,
  type MergeDownstream,
  type MergeItem,
  type MergeOrderSnapshot,
  type OrderMergePlan,
} from '@/lib/order-merge'
import { ORDER_STATUS_LABELS, type OrderStatus } from '@/lib/order-status-workflow'

import { getAdminUser } from './auth'
import { recordEntityAudit } from './entity-audit'
import { syncOrderProjectionInTx } from './order-projection'
import { generatePaperOrdersForOrderInTx } from './paper-order-generation'

/**
 * 订单合并服务端层（迁移 0070：status 'merged' + merged_into 指针）。
 * 同一客人漏下又补下两单 → 保留先下订单号，后单并入并标记已合并（不删）。
 * 金额权限口径：合并涉及金额相加，仅管理员可预览候选与执行。
 * 已出货/已开票/已付款核销阻止；子订单/订纸/文稿确认后迁移指针。
 * 执行整批一个事务、锁行复核计划；重复提交（后单已 merged 到同一目标）
 * 直接返回已合并结果，不重复并入。
 */

type OrderRow = {
  id: string
  code: string
  title: string
  status: string
  customer_id: string
  currency: string
  total_amount: string | number | null
  expected_ship_date: string | Date | null
  po_number: string | null
  notes: string | null
  created_at: string | Date
  components: { items?: MergeItem[] } | null
  merged_into_order_id: string | null
}

const ORDER_COLS = `id, code, title, status::text AS status, customer_id, currency,
  total_amount, expected_ship_date, po_number, notes, created_at, components,
  merged_into_order_id`

function toSnapshot(r: OrderRow): MergeOrderSnapshot {
  return {
    id: r.id,
    code: r.code,
    customerId: r.customer_id,
    status: r.status,
    currency: r.currency,
    totalAmount: r.total_amount == null ? null : Number(r.total_amount),
    expectedShipDate: r.expected_ship_date
      ? new Date(r.expected_ship_date).toISOString().slice(0, 10)
      : null,
    poNumber: r.po_number,
    notes: r.notes,
    createdAt: new Date(r.created_at).toISOString(),
    items: r.components?.items ?? [],
  }
}

type Runner = {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>
}

async function downstreamCounts(
  runner: Runner,
  targetId: string,
  sourceId: string,
): Promise<MergeDownstream> {
  const r = await runner.query(
    `SELECT
       (SELECT count(*) FROM erp.shipments
         WHERE order_id = ANY($1::uuid[]) AND status::text <> 'cancelled') AS shipments,
       (SELECT count(*) FROM erp.invoices i
          JOIN erp.shipments s ON s.id = i.shipment_id
         WHERE s.order_id = ANY($1::uuid[]))
       + (SELECT count(*) FROM erp.customs_declarations
           WHERE order_id = ANY($1::uuid[]) AND status = 'confirmed') AS invoices,
       (SELECT count(*) FROM erp.payment_allocations
         WHERE order_id = ANY($1::uuid[])) AS payment_allocations,
       (SELECT count(*) FROM erp.sub_contracts
         WHERE order_id = $2 AND status::text <> 'cancelled') AS sub_contracts,
       (SELECT count(*) FROM erp.paper_order_card_links
         WHERE order_id = $2) AS paper_orders,
       (SELECT count(*) FROM erp.order_files
         WHERE order_id = $2 AND deleted_at IS NULL) AS files`,
    [[targetId, sourceId], sourceId],
  )
  const row = r.rows[0] as Record<string, string | number>
  return {
    shipments: Number(row.shipments),
    invoices: Number(row.invoices),
    paymentAllocations: Number(row.payment_allocations),
    subContracts: Number(row.sub_contracts),
    paperOrders: Number(row.paper_orders),
    files: Number(row.files),
  }
}

export type MergeCandidate = {
  id: string
  code: string
  title: string
  status: string
  statusLabel: string
  totalAmount: number | null
  currency: string
  expectedShipDate: string | null
  createdAt: string
}

/** 同客人、可合并状态的其他订单（管理员；金额可见口径一致） */
export async function listMergeCandidates(
  orderId: string,
): Promise<{ ok: true; candidates: MergeCandidate[] } | { ok: false; error: string }> {
  const admin = await getAdminUser()
  if (!admin) return { ok: false, error: '订单合并仅管理员可操作' }
  const cur = await query<{ customer_id: string }>(
    'SELECT customer_id FROM erp.orders WHERE id = $1',
    [orderId],
  )
  if (!cur.rows[0]) return { ok: false, error: '订单不存在' }
  const r = await query<OrderRow & { customer_id: string }>(
    `SELECT ${ORDER_COLS} FROM erp.orders
      WHERE customer_id = $1 AND id <> $2 AND status::text = ANY($3::text[])
      ORDER BY created_at ASC`,
    [cur.rows[0].customer_id, orderId, [...MERGEABLE_STATUSES]],
  )
  return {
    ok: true,
    candidates: r.rows.map((row) => {
      const s = toSnapshot(row)
      return {
        id: s.id,
        code: s.code,
        title: row.title,
        status: s.status,
        statusLabel: ORDER_STATUS_LABELS[s.status as OrderStatus] ?? s.status,
        totalAmount: s.totalAmount,
        currency: s.currency,
        expectedShipDate: s.expectedShipDate,
        createdAt: s.createdAt,
      }
    }),
  }
}

export type MergePreview = {
  plan: OrderMergePlan
  targetId: string
  sourceId: string
  currency: string
  targetAmount: number | null
  sourceAmount: number | null
  downstream: MergeDownstream
}

async function loadPair(
  runner: Runner,
  aId: string,
  bId: string,
  lock: boolean,
): Promise<{ target: OrderRow; source: OrderRow } | null> {
  const r = await runner.query(
    `SELECT ${ORDER_COLS} FROM erp.orders WHERE id = ANY($1::uuid[]) ORDER BY id ${lock ? 'FOR UPDATE' : ''}`,
    [[aId, bId]],
  )
  if (r.rows.length !== 2) return null
  const rows = r.rows as unknown as OrderRow[]
  const { target, source } = pickMergeTarget(toSnapshot(rows[0]), toSnapshot(rows[1]))
  return {
    target: rows.find((x) => x.id === target.id)!,
    source: rows.find((x) => x.id === source.id)!,
  }
}

export async function previewOrderMerge(input: {
  orderId: string
  otherOrderId: string
  combineSameGame: boolean
}): Promise<{ ok: true; preview: MergePreview } | { ok: false; error: string }> {
  const admin = await getAdminUser()
  if (!admin) return { ok: false, error: '订单合并仅管理员可操作' }
  const pair = await loadPair({ query }, input.orderId, input.otherOrderId, false)
  if (!pair) return { ok: false, error: '订单不存在或两单相同' }
  const target = toSnapshot(pair.target)
  const source = toSnapshot(pair.source)
  const downstream = await downstreamCounts({ query }, target.id, source.id)
  const plan = planOrderMerge(target, source, {
    combineSameGame: input.combineSameGame,
    downstream,
  })
  return {
    ok: true,
    preview: {
      plan,
      targetId: target.id,
      sourceId: source.id,
      currency: target.currency,
      targetAmount: target.totalAmount,
      sourceAmount: source.totalAmount,
      downstream,
    },
  }
}

const ExecuteSchema = z.object({
  orderId: z.string().uuid(),
  otherOrderId: z.string().uuid(),
  combineSameGame: z.boolean(),
})

export type ExecuteMergeResult =
  | { ok: true; targetId: string; targetCode: string; sourceCode: string; alreadyMerged: boolean }
  | { ok: false; error: string; blockers?: string[] }

export async function executeOrderMerge(
  input: z.input<typeof ExecuteSchema>,
): Promise<ExecuteMergeResult> {
  const admin = await getAdminUser()
  if (!admin) return { ok: false, error: '订单合并仅管理员可操作' }
  const parsed = ExecuteSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: '参数不正确' }
  const { orderId, otherOrderId, combineSameGame } = parsed.data
  if (orderId === otherOrderId) return { ok: false, error: '不能把订单与它自己合并' }

  return withTransaction(async (client) => {
    const pair = await loadPair(client, orderId, otherOrderId, true)
    if (!pair) return { ok: false, error: '订单不存在' }
    const target = toSnapshot(pair.target)
    const source = toSnapshot(pair.source)

    // 幂等：后单已合并到同一目标（重复点击/重试）直接返回，不重复并入
    if (pair.source.status === 'merged' && pair.source.merged_into_order_id === target.id) {
      return {
        ok: true as const,
        targetId: target.id,
        targetCode: target.code,
        sourceCode: source.code,
        alreadyMerged: true,
      }
    }

    const downstream = await downstreamCounts(client, target.id, source.id)
    const plan = planOrderMerge(target, source, { combineSameGame, downstream })
    if (!plan.ok) {
      return { ok: false as const, error: plan.blockers[0], blockers: plan.blockers }
    }
    const map = plan.componentIdMap

    // 目标单：部件/金额/交期/备注服务端按计划重算写入
    await client.query(
      `UPDATE erp.orders
          SET components = $2::jsonb, total_amount = $3,
              expected_ship_date = $4::date, notes = $5
        WHERE id = $1`,
      [
        target.id,
        JSON.stringify({ items: plan.mergedItems }),
        plan.totalAmount,
        plan.expectedShipDate,
        plan.notes,
      ],
    )

    await syncOrderProjectionInTx(client, target.id)

    // 子订单迁移（含部件指针重映射）
    await client.query('UPDATE erp.sub_contracts SET order_id = $1 WHERE order_id = $2', [
      target.id,
      source.id,
    ])
    const sci = await client.query(
      'SELECT id, component_id FROM erp.sub_contract_items WHERE order_id = $1',
      [source.id],
    )
    for (const row of sci.rows as Array<{ id: string; component_id: string }>) {
      await client.query(
        'UPDATE erp.sub_contract_items SET order_id = $1, component_id = $2 WHERE id = $3',
        [target.id, map[row.component_id] ?? row.component_id, row.id],
      )
    }

    // 文稿迁移（游戏/部件归属不变，部件 id 按映射）
    const files = await client.query(
      'SELECT id, component_id FROM erp.order_files WHERE order_id = $1',
      [source.id],
    )
    for (const row of files.rows as Array<{ id: string; component_id: string | null }>) {
      await client.query(
        'UPDATE erp.order_files SET order_id = $1, component_id = $2 WHERE id = $3',
        [
          target.id,
          row.component_id ? (map[row.component_id] ?? row.component_id) : null,
          row.id,
        ],
      )
    }
    await client.query(
      'UPDATE erp.order_file_annotations SET order_id = $1 WHERE order_id = $2',
      [target.id, source.id],
    )

    // 订纸迁移：主关联 + 关联表；套数已变的标过期待刷新，不静默沿用旧数量
    const papers = await client.query(
      'SELECT id, component_id FROM erp.paper_orders WHERE order_id = $1',
      [source.id],
    )
    for (const row of papers.rows as Array<{ id: string; component_id: string | null }>) {
      await client.query(
        `UPDATE erp.paper_orders
            SET order_id = $1, component_id = $2, order_line_id = NULL,
                is_stale = true, stale_reason = $3
          WHERE id = $4`,
        [
          target.id,
          row.component_id ? (map[row.component_id] ?? row.component_id) : null,
          `订单 ${source.code} 已合并到 ${target.code}，请刷新订纸数量`,
          row.id,
        ],
      )
    }
    const links = await client.query(
      'SELECT id, component_id FROM erp.paper_order_card_links WHERE order_id = $1',
      [source.id],
    )
    for (const row of links.rows as Array<{ id: string; component_id: string }>) {
      await client.query('SAVEPOINT merge_link')
      try {
        await client.query(
          `UPDATE erp.paper_order_card_links
              SET order_id = $1, component_id = $2, order_line_id = (
                SELECT order_line_id FROM erp.order_components
                 WHERE order_id = $1 AND component_id = $2 LIMIT 1)
            WHERE id = $3`,
          [target.id, map[row.component_id] ?? row.component_id, row.id],
        )
        await client.query('RELEASE SAVEPOINT merge_link')
      } catch {
        // 目标部件已有订纸关联（同游戏相加）：后单关联行删除，工单已标过期
        await client.query('ROLLBACK TO SAVEPOINT merge_link')
        await client.query('DELETE FROM erp.paper_order_card_links WHERE id = $1', [row.id])
      }
    }

    // 其他指针：进项发票匹配、刀线项目、打样单关联一并指向保留单
    await client.query('UPDATE erp.incoming_invoices SET order_id = $1 WHERE order_id = $2', [
      target.id,
      source.id,
    ])
    await client.query('UPDATE erp.dieline_projects SET order_id = $1 WHERE order_id = $2', [
      target.id,
      source.id,
    ])
    await client.query('UPDATE erp.sample_orders SET order_id = $1 WHERE order_id = $2', [
      target.id,
      source.id,
    ])

    // 后单标记已合并（不删，默认列表隐藏，详情可追溯）
    await client.query(
      `UPDATE erp.orders
          SET status = 'merged', merged_into_order_id = $2,
              merged_at = now(), merged_by = $3
        WHERE id = $1`,
      [source.id, target.id, admin.id],
    )

    await generatePaperOrdersForOrderInTx(client, {
      orderId: target.id,
      actorId: admin.id,
      source: 'manual',
    })

    await recordEntityAudit(client, {
      entityType: 'order',
      entityId: target.id,
      entityLabel: `${target.code} ${pair.target.title}`,
      action: 'update',
      actorId: admin.id,
      orderId: target.id,
      customerId: target.customerId,
      before: {
        totalAmount: target.totalAmount,
        expectedShipDate: target.expectedShipDate,
        itemCount: target.items.length,
      },
      after: {
        totalAmount: plan.totalAmount,
        expectedShipDate: plan.expectedShipDate,
        itemCount: plan.mergedItems.length,
        mergedFromOrder: source.code,
        combineSameGame,
      },
    })
    await recordEntityAudit(client, {
      entityType: 'order',
      entityId: source.id,
      entityLabel: `${source.code} ${pair.source.title}`,
      action: 'status',
      actorId: admin.id,
      orderId: source.id,
      customerId: source.customerId,
      before: { status: source.status },
      after: { status: 'merged', mergedIntoOrder: target.code },
    })

    return {
      ok: true as const,
      targetId: target.id,
      targetCode: target.code,
      sourceCode: source.code,
      alreadyMerged: false,
    }
  })
}
