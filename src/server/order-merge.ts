'use server'

import { z } from 'zod'

import { query, withTransaction } from '@/lib/db'
import { dbConstraintMessage } from '@/lib/db-error-messages'
import {
  MERGEABLE_STATUSES,
  pickMergeTarget,
  planOrderMerge,
  planMergedQuantityRepair,
  planSubContractMerge,
  type ExchangeRateInfo,
  type MergeDownstream,
  type MergeFileSnapshot,
  type MergeItem,
  type MergeOrderSnapshot,
  type MergeProblem,
  type MergeResolutions,
  type MergeSubContract,
  type OrderMergePlan,
  type SubContractMergePlan,
} from '@/lib/order-merge'
import { ORDER_STATUS_LABELS, type OrderStatus } from '@/lib/order-status-workflow'
import { planExemptionMerge } from '@/lib/print-exemption'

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
         WHERE order_id = $2 AND deleted_at IS NULL) AS files,
       (SELECT count(*) FROM erp.sub_contracts
         WHERE order_id = $3 AND status::text <> 'cancelled') AS target_sub_contracts,
       (SELECT count(*) FROM erp.paper_orders
         WHERE order_id = $3 AND status <> 'cancelled') AS target_paper_orders,
       (SELECT COALESCE(array_agg(component_id::text), '{}') FROM erp.paper_orders
         WHERE order_id = $2 AND status <> 'cancelled' AND component_id IS NOT NULL)
         AS source_paper_components,
       (SELECT COALESCE(array_agg(component_id::text), '{}') FROM erp.paper_orders
         WHERE order_id = $3 AND status <> 'cancelled' AND component_id IS NOT NULL)
         AS target_paper_components`,
    [[targetId, sourceId], sourceId, targetId],
  )
  const row = r.rows[0] as Record<string, string | number>
  return {
    shipments: Number(row.shipments),
    invoices: Number(row.invoices),
    paymentAllocations: Number(row.payment_allocations),
    subContracts: Number(row.sub_contracts),
    paperOrders: Number(row.paper_orders),
    files: Number(row.files),
    targetSubContracts: Number(row.target_sub_contracts),
    targetPaperOrders: Number(row.target_paper_orders),
    sourcePaperComponentIds: Array.isArray(row.source_paper_components) ? (row.source_paper_components as string[]) : [],
    targetPaperComponentIds: Array.isArray(row.target_paper_components) ? (row.target_paper_components as string[]) : [],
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

async function loadSubContracts(
  runner: Runner,
  orderId: string,
): Promise<MergeSubContract[]> {
  const r = await runner.query(
    `SELECT sc.id, sc.code::text AS code, sc.supplier_id, sup.name AS supplier_name,
            sc.status::text AS status, sc.amount, sc.currency,
            sc.expected_delivery, sc.notes,
            COALESCE(json_agg(json_build_object(
              'componentId', sci.component_id,
              'allocatedQuantity', sci.allocated_quantity,
              'unitPriceIncTax', sci.unit_price_inc_tax,
              'notes', sci.notes) ORDER BY sci.component_id)
              FILTER (WHERE sci.id IS NOT NULL), '[]') AS items
       FROM erp.sub_contracts sc
       JOIN erp.suppliers sup ON sup.id = sc.supplier_id
       LEFT JOIN erp.sub_contract_items sci ON sci.sub_contract_id = sc.id
      WHERE sc.order_id = $1 AND sc.status::text <> 'cancelled'
      GROUP BY sc.id, sup.name ORDER BY sc.created_at`,
    [orderId],
  )
  return (r.rows as Array<Record<string, unknown>>).map((row) => ({
    id: row.id as string,
    code: row.code as string,
    supplierId: row.supplier_id as string,
    supplierName: row.supplier_name as string,
    status: row.status as string,
    amount: row.amount == null ? null : Number(row.amount),
    currency: row.currency as string,
    expectedDelivery: row.expected_delivery
      ? new Date(row.expected_delivery as string).toISOString().slice(0, 10)
      : null,
    notes: row.notes as string | null,
    items: (row.items as Array<Record<string, unknown>>).map((i) => ({
      componentId: i.componentId as string,
      allocatedQuantity: Number(i.allocatedQuantity),
      unitPriceIncTax: i.unitPriceIncTax == null ? null : Number(i.unitPriceIncTax),
      notes: i.notes as string | null,
    })),
  }))
}

/** 套数相加部件的合并后总套数：后单部件映射到保留单既有部件的才算 */
function combinedComponentSets(
  target: MergeOrderSnapshot,
  plan: OrderMergePlan,
): Record<string, number> {
  const targetIds = new Set(target.items.map((i) => i.id))
  const combinedIds = new Set(
    Object.values(plan.componentIdMap).filter((id) => targetIds.has(id)),
  )
  const out: Record<string, number> = {}
  for (const it of plan.mergedItems)
    if (combinedIds.has(it.id) && it.productSets && it.productSets > 0)
      out[it.id] = it.productSets
  return out
}

function componentProductMap(
  target: MergeOrderSnapshot,
  source: MergeOrderSnapshot,
  map: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const it of target.items) if (it.productName) out[it.id] = it.productName
  for (const it of source.items)
    if (it.productName) out[map[it.id] ?? it.id] = it.productName
  return out
}

export type MergePreview = {
  plan: OrderMergePlan
  subContractPlan: SubContractMergePlan
  targetId: string
  sourceId: string
  targetCode: string
  sourceCode: string
  currency: string
  targetCurrency: string
  sourceCurrency: string
  targetAmount: number | null
  sourceAmount: number | null
  downstream: MergeDownstream
  exchangeRates: ExchangeRateInfo[]
}

/** 最新汇率（每币种取最近一条；CNY 恒为 1 不入表） */
async function loadExchangeRates(runner: Runner): Promise<ExchangeRateInfo[]> {
  const r = await runner.query(
    `SELECT DISTINCT ON (currency) currency, rate_to_cny::text AS rate_to_cny,
            rate_date::text AS rate_date, note
       FROM erp.exchange_rates ORDER BY currency, rate_date DESC`,
  )
  return (r.rows as Array<Record<string, unknown>>).map((row) => ({
    currency: row.currency as string,
    rateToCny: Number(row.rate_to_cny),
    rateDate: row.rate_date as string,
    note: (row.note as string | null) ?? null,
  }))
}

/** 当前版文件快照（图稿冲突哈希比对用） */
async function loadCurrentFiles(
  runner: Runner,
  orderId: string,
): Promise<MergeFileSnapshot[]> {
  const r = await runner.query(
    `SELECT id, category, product_name, component_id, component_label,
            component_type, file_name, version, is_current, version_status,
            sha256, size_bytes, created_at, version_group_id
       FROM erp.order_files
      WHERE order_id = $1 AND is_current AND deleted_at IS NULL
        AND category IN ('artwork', 'die', 'sample_photo', 'customer_confirm')`,
    [orderId],
  )
  return (r.rows as Array<Record<string, unknown>>).map((row) => ({
    id: row.id as string,
    category: row.category as string,
    productName: (row.product_name as string | null) ?? null,
    componentId: (row.component_id as string | null) ?? null,
    componentLabel: (row.component_label as string | null) ?? null,
    componentType: (row.component_type as string | null) ?? null,
    fileName: row.file_name as string,
    version: Number(row.version),
    isCurrent: Boolean(row.is_current),
    versionStatus: (row.version_status as string | null) ?? null,
    sha256: row.sha256 as string,
    sizeBytes: Number(row.size_bytes),
    createdAt: new Date(row.created_at as string).toISOString(),
    versionGroupId: row.version_group_id as string,
  }))
}

async function buildMergePlan(
  runner: Runner,
  target: MergeOrderSnapshot,
  source: MergeOrderSnapshot,
  combineSameGame: boolean,
  resolutions?: MergeResolutions,
) {
  const downstream = await downstreamCounts(runner, target.id, source.id)
  const exchangeRates = await loadExchangeRates(runner)
  const plan = planOrderMerge(target, source, {
    combineSameGame,
    downstream,
    resolutions,
    exchangeRates,
    targetFiles: await loadCurrentFiles(runner, target.id),
    sourceFiles: await loadCurrentFiles(runner, source.id),
  })
  const subContractPlan = planSubContractMerge(
    await loadSubContracts(runner, target.id),
    await loadSubContracts(runner, source.id),
    plan.componentIdMap,
    componentProductMap(target, source, plan.componentIdMap),
    combinedComponentSets(target, plan),
  )
  plan.warnings.push(...subContractPlan.warnings)
  for (const w of subContractPlan.warnings)
    plan.problems.push({
      id: `warn:subcontract:${plan.problems.length}`,
      kind: 'warning',
      title: w,
      detail: w,
      suggestion: '不阻止合并；确认合并即按此说明处理（合并或迁移），作废留痕不删除。',
      resolvable: false,
      resolved: true,
    })
  return { plan, subContractPlan, downstream, exchangeRates }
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
  resolutions?: MergeResolutions
}): Promise<{ ok: true; preview: MergePreview } | { ok: false; error: string }> {
  const admin = await getAdminUser()
  if (!admin) return { ok: false, error: '订单合并仅管理员可操作' }
  const pair = await loadPair({ query }, input.orderId, input.otherOrderId, false)
  if (!pair) return { ok: false, error: '订单不存在或两单相同' }
  const target = toSnapshot(pair.target)
  const source = toSnapshot(pair.source)
  const { plan, subContractPlan, downstream, exchangeRates } = await buildMergePlan(
    { query },
    target,
    source,
    input.combineSameGame,
    input.resolutions,
  )
  return {
    ok: true,
    preview: {
      plan,
      subContractPlan,
      targetId: target.id,
      sourceId: source.id,
      targetCode: target.code,
      sourceCode: source.code,
      currency: plan.currency,
      targetCurrency: target.currency,
      sourceCurrency: source.currency,
      targetAmount: target.totalAmount,
      sourceAmount: source.totalAmount,
      downstream,
      exchangeRates,
    },
  }
}

const ResolutionsSchema = z
  .object({
    currencyChoice: z.enum(['target', 'source', 'custom']).optional(),
    customCurrency: z.string().trim().max(3).optional(),
    manualRateToCny: z.number().positive().max(100000).nullable().optional(),
    targetAmountFill: z.number().min(0).max(1e12).nullable().optional(),
    sourceAmountFill: z.number().min(0).max(1e12).nullable().optional(),
    finalAmountOverride: z.number().min(0).max(1e12).nullable().optional(),
    specChoices: z
      .record(z.string().max(200), z.enum(['target', 'source', 'separate']))
      .optional(),
    artworkChoices: z
      .record(z.string().max(500), z.enum(['target', 'source', 'both']))
      .optional(),
    shipDateChoice: z.enum(['target', 'source', 'earlier']).optional(),
    poChoice: z.enum(['target', 'source', 'both']).optional(),
  })
  .optional()

const ExecuteSchema = z.object({
  orderId: z.string().uuid(),
  otherOrderId: z.string().uuid(),
  combineSameGame: z.boolean(),
  resolutions: ResolutionsSchema,
})

export type ExecuteMergeResult =
  | { ok: true; targetId: string; targetCode: string; sourceCode: string; alreadyMerged: boolean }
  | { ok: false; error: string; blockers?: string[]; problems?: MergeProblem[] }

export async function executeOrderMerge(
  input: z.input<typeof ExecuteSchema>,
): Promise<ExecuteMergeResult> {
  const admin = await getAdminUser()
  if (!admin) return { ok: false, error: '订单合并仅管理员可操作' }
  const parsed = ExecuteSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: '参数不正确' }
  const { orderId, otherOrderId, combineSameGame, resolutions } = parsed.data
  if (orderId === otherOrderId) return { ok: false, error: '不能把订单与它自己合并' }

  try {
    return await withTransaction(async (client) => {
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

    // 服务端重新预览校验选择：弹窗打开后数据变化导致选择失效时
    // 报具体原因且两单未改（事务未写任何数据）。
    const { plan, subContractPlan } = await buildMergePlan(
      client,
      target,
      source,
      combineSameGame,
      resolutions,
    )
    if (!plan.ok) {
      return {
        ok: false as const,
        error: `${plan.blockers[0]}（两单未做任何改动）`,
        blockers: plan.blockers,
        problems: plan.problems,
      }
    }
    const map = plan.componentIdMap

    // 目标单：部件/币种/金额/交期/PO/备注服务端按计划重算写入
    // （金额按汇率复算，用户手改的最终金额为确认值，日志标明手改）
    await client.query(
      `UPDATE erp.orders
          SET components = $2::jsonb, total_amount = $3, currency = $4,
              expected_ship_date = $5::date, notes = $6, po_number = $7
        WHERE id = $1`,
      [
        target.id,
        JSON.stringify({ items: plan.mergedItems }),
        plan.totalAmount,
        plan.currency,
        plan.expectedShipDate,
        plan.notes,
        plan.poNumber,
      ],
    )

    await syncOrderProjectionInTx(client, target.id)

    // 子订单迁移（含部件指针重映射）。父子两表 order_id 同事务内一起
    // 换、中间态必然不一致，靠复合 FK 延迟到提交校验最终态（迁移 0074）。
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

    // 子订单合并：同供应商同游戏合并为一张（分配套数相加、金额按单价重算、
    // 状态取更靠后进度保留确认、合同草稿导出时按合并后数据重新生成）；
    // 后单子订单作废留痕不删，付款核销/印刷稿锁定指针改指合并后子订单。
    for (const pair of subContractPlan.pairs) {
      const srcItems = await client.query(
        'SELECT id, component_id FROM erp.sub_contract_items WHERE sub_contract_id = $1',
        [pair.sourceId],
      )
      for (const row of srcItems.rows as Array<{ id: string; component_id: string }>) {
        const merged = pair.mergedItems.find((i) => i.componentId === row.component_id)
        const tgtItem = await client.query(
          'SELECT id FROM erp.sub_contract_items WHERE sub_contract_id = $1 AND component_id = $2',
          [pair.targetId, row.component_id],
        )
        if (tgtItem.rows[0] && merged) {
          // 先删后单分配行再加套数，避免分配上限触发器把两行重复计数
          await client.query('DELETE FROM erp.sub_contract_items WHERE id = $1', [row.id])
          await client.query(
            'UPDATE erp.sub_contract_items SET allocated_quantity = $2, notes = $3 WHERE id = $1',
            [tgtItem.rows[0].id, merged.allocatedQuantity, merged.notes ?? null],
          )
        } else {
          await client.query(
            'UPDATE erp.sub_contract_items SET sub_contract_id = $2 WHERE id = $1',
            [row.id, pair.targetId],
          )
        }
      }
      await client.query(
        'UPDATE erp.payment_allocations SET sub_contract_id = $2 WHERE sub_contract_id = $1',
        [pair.sourceId, pair.targetId],
      )
      await client.query('SAVEPOINT merge_artwork_locks')
      try {
        await client.query(
          `DELETE FROM erp.subcontract_artwork_locks
            WHERE sub_contract_id = $1 AND version_group_id IN (
              SELECT version_group_id FROM erp.subcontract_artwork_locks
               WHERE sub_contract_id = $2)`,
          [pair.sourceId, pair.targetId],
        )
        await client.query(
          'UPDATE erp.subcontract_artwork_locks SET sub_contract_id = $2 WHERE sub_contract_id = $1',
          [pair.sourceId, pair.targetId],
        )
        await client.query('RELEASE SAVEPOINT merge_artwork_locks')
      } catch {
        await client.query('ROLLBACK TO SAVEPOINT merge_artwork_locks')
      }
      const tgtSub = await client.query(
        'SELECT notes FROM erp.sub_contracts WHERE id = $1',
        [pair.targetId],
      )
      await client.query(
        `UPDATE erp.sub_contracts
            SET amount = $2, status = $3::erp.subcontract_status,
                expected_delivery = $4::date, notes = $5
          WHERE id = $1`,
        [
          pair.targetId,
          pair.amount,
          pair.status,
          pair.expectedDelivery,
          [
            (tgtSub.rows[0]?.notes as string | null)?.trim(),
            `【子订单合并 ${pair.sourceCode}】订单 ${source.code} 合并到 ${target.code}，${pair.note}`,
          ]
            .filter(Boolean)
            .join('\n'),
        ],
      )
      const srcSub = await client.query(
        'SELECT notes, amount, status::text AS status FROM erp.sub_contracts WHERE id = $1',
        [pair.sourceId],
      )
      await client.query(
        `UPDATE erp.sub_contracts
            SET status = 'cancelled', notes = $2
          WHERE id = $1`,
        [
          pair.sourceId,
          [
            (srcSub.rows[0]?.notes as string | null)?.trim(),
            `【已合并到子订单 ${pair.targetCode}】订单 ${source.code} 合并到 ${target.code}，分配与金额已并入 ${pair.targetCode}，本单作废留痕不可拆回`,
          ]
            .filter(Boolean)
            .join('\n'),
        ],
      )
      await recordEntityAudit(client, {
        entityType: 'sub_contract',
        entityId: pair.targetId,
        entityLabel: pair.targetCode,
        action: 'update',
        actorId: admin.id,
        orderId: target.id,
        customerId: target.customerId,
        before: { mergedFromSubContract: pair.sourceCode },
        after: {
          amount: pair.amount,
          currency: pair.currency,
          status: pair.status,
          expectedDelivery: pair.expectedDelivery,
          items: pair.mergedItems,
          note: pair.note,
        },
      })
      await recordEntityAudit(client, {
        entityType: 'sub_contract',
        entityId: pair.sourceId,
        entityLabel: pair.sourceCode,
        action: 'status',
        actorId: admin.id,
        orderId: target.id,
        customerId: target.customerId,
        before: {
          status: srcSub.rows[0]?.status,
          amount:
            srcSub.rows[0]?.amount == null ? null : Number(srcSub.rows[0].amount),
        },
        after: { status: 'cancelled', mergedIntoSubContract: pair.targetCode },
      })
    }

    // 未分配补分配（非子订单合并对的部分：保留单原有/迁移过来的子订单）：
    // 合并新增套数全部分配到同一工厂既有子订单，未分配归零，金额按单价重算。
    // 合并对内的补分配已并入 mergedItems/金额随合并对写入，不重复加量。
    for (const topUp of subContractPlan.allocationTopUps) {
      if (topUp.appliedViaPair) continue
      await client.query(
        `UPDATE erp.sub_contract_items SET allocated_quantity = $3::integer
          WHERE sub_contract_id = $1 AND component_id = $2`,
        [topUp.subContractId, topUp.componentId, topUp.to],
      )
      const items = await client.query(
        `SELECT allocated_quantity, unit_price_inc_tax
           FROM erp.sub_contract_items WHERE sub_contract_id = $1`,
        [topUp.subContractId],
      )
      const rows = items.rows as Array<Record<string, unknown>>
      if (rows.every((r) => r.unit_price_inc_tax != null)) {
        const amount =
          Math.round(
            rows.reduce(
              (sum, r) =>
                sum + Number(r.allocated_quantity) * Number(r.unit_price_inc_tax),
              0,
            ) * 100,
          ) / 100
        await client.query('UPDATE erp.sub_contracts SET amount = $2::numeric WHERE id = $1', [
          topUp.subContractId,
          amount,
        ])
      } else if (topUp.unitPriceIncTax != null) {
        await client.query(
          `UPDATE erp.sub_contracts
              SET amount = CASE WHEN amount IS NULL THEN NULL
                   ELSE round((amount + $2::numeric)::numeric, 2) END
            WHERE id = $1`,
          [topUp.subContractId, (topUp.to - topUp.from) * topUp.unitPriceIncTax],
        )
      }
      await client.query(
        `UPDATE erp.sub_contracts
            SET notes = concat_ws(E'\n', nullif(trim(notes), ''), $2::text)
          WHERE id = $1`,
        [
          topUp.subContractId,
          `【订单合并补分配】订单 ${source.code} 合并到 ${target.code}，未分配套数全部分配到本子订单（同一工厂）：分配 ${topUp.from} → ${topUp.to} 套，未分配归零，金额按单价重算`,
        ],
      )
      await recordEntityAudit(client, {
        entityType: 'sub_contract',
        entityId: topUp.subContractId,
        entityLabel: topUp.subCode,
        action: 'update',
        actorId: admin.id,
        orderId: target.id,
        customerId: target.customerId,
        before: { allocatedQuantity: topUp.from, componentId: topUp.componentId },
        after: {
          allocatedQuantity: topUp.to,
          componentId: topUp.componentId,
          mergedFromOrder: source.code,
          note: '合并未分配套数全部分配到同一工厂子订单，未分配归零',
        },
      })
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
    // 引用了已迁移文稿的来源指针跟随文稿新归属（复合 FK
    // fk_of_source_file_order 要求 source_order_id 与来源文稿所在
    // 订单一致；0074 起延迟到提交校验，这里把最终态补齐）。
    await client.query(
      `UPDATE erp.order_files SET source_order_id = $1
        WHERE source_order_id = $2
          AND source_file_id IN (SELECT id FROM erp.order_files WHERE order_id = $1)`,
      [target.id, source.id],
    )

    // 图稿冲突选择：未选中的当前版降为历史版（is_current=false，
    // version_status 不动、不删除）；选后单图稿只设当前版，
    // 不冒充客户确认生产版，未确认的需客户确认后才能锁定。
    for (const action of plan.artworkActions) {
      if (action.choice === 'target') {
        await client.query(
          'UPDATE erp.order_files SET is_current = false WHERE id = ANY($1::uuid[])',
          [action.sourceFileIds],
        )
      } else if (action.choice === 'source') {
        await client.query(
          'UPDATE erp.order_files SET is_current = false WHERE id = ANY($1::uuid[])',
          [action.targetFileIds],
        )
        await client.query(
          'UPDATE erp.order_files SET is_current = true WHERE id = ANY($1::uuid[])',
          [action.sourceFileIds],
        )
      }
      // both：产品已分两行，两版各自保持当前版
      await recordEntityAudit(client, {
        entityType: 'order',
        entityId: target.id,
        entityLabel: `${target.code} ${action.productName}`,
        action: 'update',
        actorId: admin.id,
        orderId: target.id,
        customerId: target.customerId,
        before: {
          artworkConflict: action.conflictId,
          targetFileIds: action.targetFileIds,
          sourceFileIds: action.sourceFileIds,
        },
        after: { artworkChoice: action.choice, note: action.note },
      })
    }

    // 「无需印刷稿件」标记随部件迁移：同部件保留；目标同部件已标记保留目标；
    // 合并后部件已有当前印刷稿的标记丢弃（与上传自动解除同一规则）。
    {
      const reg = await client.query(
        `SELECT to_regclass('erp.order_component_print_exemptions') AS regclass`,
      )
      if ((reg.rows[0] as { regclass: string | null })?.regclass) {
        const [srcEx, tgtEx, artComps] = await Promise.all([
          client.query(
            `SELECT component_id, product_name, component_label, marked_by
             FROM erp.order_component_print_exemptions WHERE order_id = $1`,
            [source.id],
          ),
          client.query(
            `SELECT component_id FROM erp.order_component_print_exemptions WHERE order_id = $1`,
            [target.id],
          ),
          client.query(
            `SELECT DISTINCT component_id FROM erp.order_files
             WHERE order_id = $1 AND category = 'artwork' AND is_current
               AND deleted_at IS NULL AND component_id IS NOT NULL`,
            [target.id],
          ),
        ])
        const srcRows = srcEx.rows as Array<{
          component_id: string; product_name: string | null
          component_label: string | null; marked_by: string | null
        }>
        const planEx = planExemptionMerge({
          sourceExemptComponentIds: srcRows.map((r) => r.component_id),
          componentIdMap: map,
          targetExemptComponentIds: new Set(
            (tgtEx.rows as Array<{ component_id: string }>).map((r) => r.component_id),
          ),
          mergedComponentIdsWithArtwork: new Set(
            (artComps.rows as Array<{ component_id: string }>).map((r) => r.component_id),
          ),
        })
        for (const item of planEx.migrate) {
          const srcRow = srcRows.find((r) => r.component_id === item.sourceComponentId)
          await client.query(
            `INSERT INTO erp.order_component_print_exemptions
               (order_id, component_id, product_name, component_label, marked_by, source, source_order_id)
             VALUES ($1, $2, $3, $4, $5, 'merge', $6)
             ON CONFLICT (order_id, component_id) DO NOTHING`,
            [target.id, item.targetComponentId, srcRow?.product_name ?? null,
             srcRow?.component_label ?? null, srcRow?.marked_by ?? admin.id, source.id],
          )
          await recordEntityAudit(client, {
            entityType: 'order_component',
            entityLabel: `${srcRow?.product_name ?? '未命名游戏'}·${srcRow?.component_label ?? '部件'}`,
            action: 'confirm',
            actorId: admin.id,
            orderId: target.id,
            customerId: target.customerId,
            before: { printExempt: false },
            after: {
              printExempt: true,
              componentId: item.targetComponentId,
              mergedFromOrder: source.code,
              note: '订单合并带入无需印刷稿标记',
            },
          })
        }
        // 来源标记随源单终结一并清掉（源单已 merged，不再出现在任何提醒）
        await client.query(
          `DELETE FROM erp.order_component_print_exemptions WHERE order_id = $1`,
          [source.id],
        )
        if (planEx.dropped.length > 0) {
          await recordEntityAudit(client, {
            entityType: 'order',
            entityId: target.id,
            entityLabel: target.code,
            action: 'update',
            actorId: admin.id,
            orderId: target.id,
            customerId: target.customerId,
            before: { printExemptionsFromMerged: srcRows.map((r) => r.component_id) },
            after: {
              droppedPrintExemptions: planEx.dropped,
              note: '合并时未迁移的无需印刷稿标记及原因',
            },
          })
        }
      }
    }

    // 订纸迁移：主关联 + 关联表；套数已变的标过期待刷新，不静默沿用旧数量
    const papers = await client.query(
      'SELECT id, code, status, component_id FROM erp.paper_orders WHERE order_id = $1',
      [source.id],
    )
    for (const row of papers.rows as Array<{
      id: string
      code: string
      status: string
      component_id: string | null
    }>) {
      const mappedComponent = row.component_id
        ? (map[row.component_id] ?? row.component_id)
        : null
      // 同部件保留单已有未取消订纸工单：唯一索引只允许一张。
      // 保留单工单标过期按合并后套数刷新；后单工单作废留痕（不删），
      // 避免迁移撞 uq_paper_orders_order_component_active 整批回滚。
      let conflict: { id: string; code: string } | null = null
      if (mappedComponent && row.status !== 'cancelled') {
        const existing = await client.query(
          `SELECT id, code::text AS code FROM erp.paper_orders
            WHERE order_id = $1 AND component_id = $2 AND status <> 'cancelled'
              AND id <> $3 LIMIT 1`,
          [target.id, mappedComponent, row.id],
        )
        conflict = (existing.rows[0] as { id: string; code: string }) ?? null
      }
      if (conflict) {
        await client.query(
          `UPDATE erp.paper_orders
              SET is_stale = true, stale_reason = $2
            WHERE id = $1`,
          [
            conflict.id,
            `订单 ${source.code} 已合并到 ${target.code}，订纸合并为本汇总工单，套数已相加，请按合并后总套数刷新订纸数量（后单工单 ${row.code} 已作废留痕）`,
          ],
        )
        await client.query(
          `UPDATE erp.paper_orders
              SET order_id = $1, component_id = $2, order_line_id = NULL,
                  status = 'cancelled', is_stale = true, stale_reason = $3
            WHERE id = $4`,
          [
            target.id,
            mappedComponent,
            `订单 ${source.code} 已合并到 ${target.code}，订纸合并为保留单汇总工单 ${conflict.code} 并按总套数刷新，本工单作废留痕`,
            row.id,
          ],
        )
      } else {
        await client.query(
          `UPDATE erp.paper_orders
              SET order_id = $1, component_id = $2, order_line_id = NULL,
                  is_stale = true, stale_reason = $3
            WHERE id = $4`,
          [
            target.id,
            mappedComponent,
            `订单 ${source.code} 已合并到 ${target.code}，请刷新订纸数量`,
            row.id,
          ],
        )
      }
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

    // 其他指针：进项发票匹配、刀线项目、打样单关联一并指向保留单。
    // 进项发票若挂着后单的发货批次（合并只挡未取消批次，挂已取消批次
    // 的发票仍可能存在）：批次不随合并迁移，发票改指保留单后批次链接
    // 与订单归属不一致（fk_ii_shipment_order），须解除链接并留痕计数。
    const clearedInvoiceLinks = await client.query(
      `SELECT count(*)::int AS n FROM erp.incoming_invoices
        WHERE order_id = $1
          AND shipment_id IN (SELECT id FROM erp.shipments WHERE order_id = $1)`,
      [source.id],
    )
    const incomingInvoiceShipmentLinksCleared = Number(
      (clearedInvoiceLinks.rows[0] as { n: number } | undefined)?.n ?? 0,
    )
    await client.query(
      `UPDATE erp.incoming_invoices
          SET order_id = $1,
              shipment_id = CASE
                WHEN shipment_id IN (SELECT id FROM erp.shipments WHERE order_id = $2)
                THEN NULL ELSE shipment_id END
        WHERE order_id = $2`,
      [target.id, source.id],
    )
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

    // 合并后订纸数量自动按合并总套数刷新：草稿/已确认原地重算，
    // 已下单不静默改量（标过期警告与供应商核对），作废的后单工单不动。
    await generatePaperOrdersForOrderInTx(client, {
      orderId: target.id,
      actorId: admin.id,
      source: 'manual',
      refreshConfirmed: true,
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
        currency: target.currency,
        poNumber: target.poNumber,
        expectedShipDate: target.expectedShipDate,
        itemCount: target.items.length,
      },
      after: {
        totalAmount: plan.totalAmount,
        currency: plan.currency,
        poNumber: plan.poNumber,
        expectedShipDate: plan.expectedShipDate,
        itemCount: plan.mergedItems.length,
        mergedFromOrder: source.code,
        combineSameGame,
        resolutions: resolutions ?? null,
        resolutionSummary: plan.resolutionSummary,
        amountCalc: plan.amountCalc,
        artworkActions: plan.artworkActions,
        subContractMerges: subContractPlan.pairs.map((x) => `${x.sourceCode}→${x.targetCode}`),
        allocationTopUps: subContractPlan.allocationTopUps.map(
          (x) => `${x.subCode} ${x.from}→${x.to}套`,
        ),
        incomingInvoiceShipmentLinksCleared,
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
  } catch (e) {
    // 事务已回滚、两单未动；把原因明确回给界面，不静默吞错
    console.error('executeOrderMerge failed', e)
    const msg = e instanceof Error ? e.message : String(e)
    // 已知结构一致性约束走中文映射，不把英文原文/表名抛给用户
    const constraintMessage = dbConstraintMessage(e)
    const friendly = constraintMessage
      ? `合并失败，两单未做任何改动：${constraintMessage}`
      : msg.includes('uq_paper_orders_order_component_active')
        ? '合并失败：两单同部件都有订纸工单且迁移冲突，两单未做任何改动。请刷新后重试，仍失败请把这条提示发给管理员'
        : `合并失败，两单未做任何改动：${msg}`
    return { ok: false, error: friendly }
  }
}

export type RepairMergedQtyResult =
  | {
      ok: true
      lines: string[]
      warnings: string[]
      subFixed: number
      paperRefreshed: number
    }
  | { ok: false; error: string }

/**
 * 存量补救：已合并订单（合并修复上线前合并的）子订单分配/订纸数量
 * 仍是旧套数时，管理员一键按合并后订单套数刷新。
 * 未分配套数补分配到既有子订单（单张全补、多工厂按原比例）并按单价
 * 重算金额；已交付/已下单订纸只警告不自动改。整批一个事务并写操作日志。
 */
export async function repairMergedOrderQuantities(
  orderId: string,
): Promise<RepairMergedQtyResult> {
  const admin = await getAdminUser()
  if (!admin) return { ok: false, error: '合并数量修复仅管理员可操作' }
  try {
    return await withTransaction(async (client) => {
      const ord = await client.query(
        `SELECT o.id, o.code, o.customer_id,
                (SELECT count(*) FROM erp.orders m
                  WHERE m.merged_into_order_id = o.id) AS merged_sources
           FROM erp.orders o WHERE o.id = $1 FOR UPDATE`,
        [orderId],
      )
      const order = ord.rows[0] as
        | { id: string; code: string; customer_id: string; merged_sources: string }
        | undefined
      if (!order) return { ok: false as const, error: '订单不存在' }
      if (Number(order.merged_sources) === 0)
        return {
          ok: false as const,
          error: '该订单没有合并来源，不做数量修复（如需改分配请在子订单里手工调整）',
        }
      const mergedNames = await client.query(
        `SELECT DISTINCT l.product_name
           FROM erp.orders m
           JOIN erp.order_lines l ON l.order_id = m.id
          WHERE m.merged_into_order_id = $1 AND l.product_name IS NOT NULL`,
        [orderId],
      )
      const comps = await client.query(
        `SELECT c.component_id, l.product_name, l.sets
           FROM erp.order_components c
           JOIN erp.order_lines l ON l.id = c.order_line_id
          WHERE c.order_id = $1`,
        [orderId],
      )
      const allocs = await client.query(
        `SELECT sci.id AS item_id, sci.sub_contract_id, sc.code::text AS sub_code,
                sc.status::text AS status, sci.component_id,
                sci.allocated_quantity, sci.unit_price_inc_tax
           FROM erp.sub_contract_items sci
           JOIN erp.sub_contracts sc ON sc.id = sci.sub_contract_id
          WHERE sci.order_id = $1`,
        [orderId],
      )
      const papers = await client.query(
        `SELECT id, code::text AS code, status, component_id, order_sets, is_stale
           FROM erp.paper_orders WHERE order_id = $1`,
        [orderId],
      )
      const plan = planMergedQuantityRepair({
        mergedProductNames: (mergedNames.rows as Array<Record<string, unknown>>).map(
          (r) => r.product_name as string,
        ),
        components: (comps.rows as Array<Record<string, unknown>>).map((r) => ({
          componentId: r.component_id as string,
          productName: (r.product_name as string) ?? null,
          sets: Number(r.sets),
        })),
        subAllocations: (allocs.rows as Array<Record<string, unknown>>).map((r) => ({
          itemId: r.item_id as string,
          subContractId: r.sub_contract_id as string,
          subCode: r.sub_code as string,
          status: r.status as string,
          componentId: r.component_id as string,
          allocatedQuantity: Number(r.allocated_quantity),
          unitPriceIncTax:
            r.unit_price_inc_tax == null ? null : Number(r.unit_price_inc_tax),
        })),
        paperOrders: (papers.rows as Array<Record<string, unknown>>).map((r) => ({
          id: r.id as string,
          code: r.code as string,
          status: r.status as string,
          componentId: (r.component_id as string) ?? null,
          orderSets: r.order_sets == null ? null : Number(r.order_sets),
          isStale: Boolean(r.is_stale),
        })),
      })
      for (const fix of plan.subFixes) {
        await client.query(
          'UPDATE erp.sub_contract_items SET allocated_quantity = $2::integer WHERE id = $1',
          [fix.itemId, fix.to],
        )
        // 金额按单价重算：全行有单价按行合计，否则按差额×单价调整
        const items = await client.query(
          `SELECT allocated_quantity, unit_price_inc_tax
             FROM erp.sub_contract_items WHERE sub_contract_id = $1`,
          [fix.subContractId],
        )
        const rows = items.rows as Array<Record<string, unknown>>
        if (rows.every((r) => r.unit_price_inc_tax != null)) {
          const amount =
            Math.round(
              rows.reduce(
                (sum, r) =>
                  sum + Number(r.allocated_quantity) * Number(r.unit_price_inc_tax),
                0,
              ) * 100,
            ) / 100
          await client.query('UPDATE erp.sub_contracts SET amount = $2::numeric WHERE id = $1', [
            fix.subContractId,
            amount,
          ])
        } else if (fix.unitPriceIncTax != null) {
          await client.query(
            `UPDATE erp.sub_contracts
                SET amount = CASE WHEN amount IS NULL THEN NULL
                     ELSE round((amount + $2::numeric)::numeric, 2) END
              WHERE id = $1`,
            [fix.subContractId, (fix.to - fix.from) * fix.unitPriceIncTax],
          )
        }
        await client.query(
          `UPDATE erp.sub_contracts
              SET notes = concat_ws(E'\n', nullif(trim(notes), ''),
                $2::text)
            WHERE id = $1`,
          [
            fix.subContractId,
            `【合并数量修复】分配按合并后订单套数 ${fix.from} → ${fix.to} 套，金额按单价重算`,
          ],
        )
      }
      let paperRefreshed = 0
      if (plan.paperRefreshIds.length > 0) {
        const summary = await generatePaperOrdersForOrderInTx(client, {
          orderId,
          actorId: admin.id,
          source: 'manual',
          force: true,
          refreshConfirmed: true,
          // 管理员点一键修复即确认覆盖手工订纸数量口径
          confirmOverwriteManual: true,
          onlyComponentIds: plan.paperRefreshComponentIds,
        })
        paperRefreshed = summary.updated
        if (summary.stale > 0)
          plan.warnings.push(
            `${summary.stale} 张订纸仍未刷新（已下单或多卡关联），请按过期提示人工核对`,
          )
      }
      await recordEntityAudit(client, {
        entityType: 'order',
        entityId: order.id,
        entityLabel: order.code,
        action: 'update',
        actorId: admin.id,
        orderId: order.id,
        customerId: order.customer_id,
        before: { mergedQuantityRepair: 'requested' },
        after: {
          subFixed: plan.subFixes.length,
          paperRefreshed,
          lines: plan.lines,
          warnings: plan.warnings,
        },
      })
      return {
        ok: true as const,
        lines: plan.lines,
        warnings: plan.warnings,
        subFixed: plan.subFixes.length,
        paperRefreshed,
      }
    })
  } catch (e) {
    console.error('repairMergedOrderQuantities failed', e)
    return {
      ok: false,
      error: `数量修复失败，未做任何改动：${e instanceof Error ? e.message : String(e)}`,
    }
  }
}
