import 'server-only'

import type { PoolClient } from 'pg'

import { nextPaperOrderSeq } from '@/lib/db-audit-batch1'
import {
  buildPaperCandidates,
  cardSpecFingerprint,
  cardSpecFromComponent,
  type CardComponentSpec,
  type HistoryPaperOrderLike,
  type PaperCandidate,
  type ProductAliasLike,
} from '@/lib/paper-order-card-link'
import { logServerError } from '@/lib/server-errors'

import { requireUser } from './auth'
import { withTransaction } from '@/lib/db'
import { recordEntityAudit } from './entity-audit'

/**
 * 订单卡牌 → 订纸工单自动生成编排（迁移 0055）。
 * 订单创建/编辑保存同事务调用：每卡牌部件一张草稿，幂等防重；
 * 候选优先级：同一游戏名历史 > 相同尺寸及数量共用历史 > 成本计算
 * 推荐，默认选中最高层级第一条；确认才生效，绝不静默下单。
 * 0055 未迁移时干净跳过，不阻断建单（部署仍应迁移先于代码）。
 */

export type PaperGenerationSummary = {
  created: number
  updated: number
  stale: number
  unchanged: number
  skipped: number
  paperOrderIds: string[]
}

const EMPTY: PaperGenerationSummary = {
  created: 0, updated: 0, stale: 0, unchanged: 0, skipped: 0, paperOrderIds: [],
}

async function paperLinkAvailable(client: PoolClient): Promise<boolean> {
  const r = await client.query<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'erp' AND table_name = 'paper_orders'
         AND column_name = 'good_sheets'
     ) AND to_regclass('erp.order_components') IS NOT NULL AS ok`,
  )
  return r.rows[0]?.ok === true
}

type CardRow = {
  order_id: string
  order_code: string
  customer_id: string
  expected_ship_date: string | null
  order_line_id: string
  product_id: string | null
  product_name: string | null
  sets: number
  component_id: string
  alias: string | null
  per_set_quantity: string
  supplier_id: string | null
  values: Record<string, unknown>
}

type ExistingRow = {
  id: string
  code: string
  status: string
  source: string
  spec_fingerprint: string | null
  is_stale: boolean
}

function candidateColumns(c: PaperCandidate | null, spec: CardComponentSpec) {
  return {
    plateName: c?.plateName ?? (spec.productName
      ? `${spec.productName}${spec.alias ? `-${spec.alias}` : ''}`
      : spec.alias),
    frontPlates: c?.frontPlates ?? null,
    backPlates: c?.backPlates ?? null,
    paperName: c?.paperName ?? spec.paperName,
    paperWeightGsm: c?.paperWeightGsm ?? spec.paperWeightGsm,
    sheetSize: c?.sheetSize ?? null,
    cutSize: c?.cutSize ?? spec.sizeMm,
    imposition: c?.imposition ?? null,
    printQuantity: c?.printSheets != null ? String(c.printSheets) : null,
    wasteQuantity: c?.wasteSheets != null ? String(c.wasteSheets) : null,
    colorCount: c?.colorCount ?? null,
    surfaceTreatment: c?.surfaceTreatment ?? spec.finish,
    paperTotal: c?.paperTotal ?? null,
    supplierId: c?.supplierId ?? spec.supplierId,
    printSheets: c?.printSheets ?? null,
    wasteSheets: c?.wasteSheets ?? null,
    goodSheets: c?.goodSheets ?? null,
    productionWasteSheets: c?.productionWasteSheets ?? null,
    debugSheets: c?.debugSheets ?? null,
    totalSheets: c?.totalSheets ?? null,
    paperWeightKg: c?.paperWeightKg ?? null,
    paperReams: c?.paperReams ?? null,
    orderQuantitySheets: c?.orderQuantitySheets ?? null,
    orderReams: c?.orderReams ?? null,
    impositionCols: c?.impositionCols ?? null,
    impositionRows: c?.impositionRows ?? null,
    actualCardsPerImpression: c?.actualCardsPerImpression ?? null,
    blankCardsPerImpression: c?.blankCardsPerImpression ?? null,
    reelWidthMm: c?.reelWidthMm ?? null,
    cutLengthMm: c?.cutLengthMm ?? null,
    grainDirection: c?.grainDirection ?? null,
    rotate90: c?.rotate90 ?? null,
    estimatedCostCents: c?.estimatedCostCents ?? null,
    paperCostCents: c?.paperCostCents ?? null,
  }
}

async function loadHistory(
  client: PoolClient,
  customerId: string,
  excludeOrderId: string,
): Promise<HistoryPaperOrderLike[]> {
  const r = await client.query<Record<string, unknown>>(
    `SELECT po.id, po.code, po.customer_id, po.product_id, po.plate_name,
            po.front_plates, po.back_plates, po.paper_name,
            po.paper_weight_gsm, po.sheet_size, po.cut_size, po.imposition,
            po.print_quantity, po.waste_quantity, po.color_count,
            po.surface_treatment, po.paper_total, po.supplier_id,
            po.card_snapshot, po.candidate_options, po.selected_candidate_id,
            po.generation_basis, po.estimated_cost_cents, po.cards_per_set,
            po.order_date::text AS order_date, po.created_at,
            o.code AS order_code,
            COALESCE(l.product_name, p.name) AS product_name,
            p.merged_into_id AS product_merged_into_id,
            oc.per_set_quantity::text AS comp_per_set_quantity,
            oc.values AS comp_values
     FROM erp.paper_orders po
     LEFT JOIN erp.orders o ON o.id = po.order_id
     LEFT JOIN erp.order_lines l ON l.id = po.order_line_id
     LEFT JOIN erp.products p ON p.id = po.product_id
     LEFT JOIN erp.order_components oc
       ON oc.order_id = po.order_id AND oc.component_id = po.component_id
     WHERE po.status <> 'cancelled'
       AND (po.order_id IS NULL OR po.order_id <> $2)
     ORDER BY (po.customer_id = $1) DESC,
              po.order_date DESC NULLS LAST, po.created_at DESC
     LIMIT 500`,
    [customerId, excludeOrderId],
  )
  return r.rows.map((row) => ({
    id: String(row.id),
    code: String(row.code),
    customerId: (row.customer_id as string) ?? null,
    productId: (row.product_id as string) ?? null,
    plateName: (row.plate_name as string) ?? null,
    frontPlates: (row.front_plates as number) ?? null,
    backPlates: (row.back_plates as number) ?? null,
    paperName: (row.paper_name as string) ?? null,
    paperWeightGsm: (row.paper_weight_gsm as number) ?? null,
    sheetSize: (row.sheet_size as string) ?? null,
    cutSize: (row.cut_size as string) ?? null,
    imposition: (row.imposition as number) ?? null,
    printQuantity: (row.print_quantity as string) ?? null,
    wasteQuantity: (row.waste_quantity as string) ?? null,
    colorCount: (row.color_count as number) ?? null,
    surfaceTreatment: (row.surface_treatment as string) ?? null,
    paperTotal: (row.paper_total as number) ?? null,
    supplierId: (row.supplier_id as string) ?? null,
    cardSnapshot: (row.card_snapshot as Record<string, unknown>) ?? null,
    candidateOptions: (row.candidate_options as PaperCandidate[]) ?? null,
    selectedCandidateId: (row.selected_candidate_id as string) ?? null,
    generationBasis: (row.generation_basis as Record<string, unknown>) ?? null,
    estimatedCostCents:
      row.estimated_cost_cents === null ? null : Number(row.estimated_cost_cents),
    orderDate: (row.order_date as string) ?? null,
    createdAt: String(row.created_at),
    orderCode: (row.order_code as string) ?? null,
    productName: (row.product_name as string) ?? null,
    productMergedIntoId: (row.product_merged_into_id as string) ?? null,
    cardsPerSet:
      (row.cards_per_set as number) ??
      (row.comp_per_set_quantity ? Number(row.comp_per_set_quantity) : null),
    componentValues: (row.comp_values as Record<string, unknown>) ?? null,
  }))
}

/**
 * 商品别名（同一游戏认定用）：只取全局别名与当前客户别名，不借用
 * 其他客户的别名口径。表不可用时降级为空，不阻断建单。
 */
async function loadProductAliases(
  client: PoolClient,
  customerId: string,
): Promise<ProductAliasLike[]> {
  try {
    const r = await client.query<{
      alias: string
      target: string
      customer_id: string | null
    }>(
      `SELECT alias::text AS alias, target, customer_id
       FROM erp.aliases
       WHERE kind = 'product'
         AND (customer_id IS NULL OR customer_id = $1)`,
      [customerId],
    )
    return r.rows.map((row) => ({
      alias: row.alias,
      target: row.target,
      customerId: row.customer_id,
    }))
  } catch (e) {
    logServerError('loadProductAliases（别名不可用，降级游戏名/product_id 匹配）', e)
    return []
  }
}

export async function generatePaperOrdersForOrderInTx(
  client: PoolClient,
  input: { orderId: string; actorId: string; source?: 'manual' | 'ai' | 'system' },
): Promise<PaperGenerationSummary> {
  if (!(await paperLinkAvailable(client))) return { ...EMPTY, skipped: 1 }
  const cards = await client.query<CardRow>(
    `SELECT o.id AS order_id, o.code AS order_code, o.customer_id,
            o.expected_ship_date::text AS expected_ship_date,
            l.id AS order_line_id, l.product_id, l.product_name, l.sets,
            c.component_id, c.alias, c.per_set_quantity::text AS per_set_quantity,
            c.supplier_id, c.values
     FROM erp.orders o
     JOIN erp.order_lines l ON l.order_id = o.id
     JOIN erp.order_components c ON c.order_line_id = l.id
     WHERE o.id = $1 AND c.kind_code = 'card'
     ORDER BY l.sort_order, c.sort_order`,
    [input.orderId],
  )
  if (cards.rows.length === 0) return { ...EMPTY }
  const summary: PaperGenerationSummary = { ...EMPTY, paperOrderIds: [] }
  const history = await loadHistory(
    client,
    cards.rows[0].customer_id,
    input.orderId,
  )
  const aliases = await loadProductAliases(client, cards.rows[0].customer_id)
  const today = new Date().toISOString().slice(0, 10)
  const datePrefix = today.replace(/-/g, '')

  for (const row of cards.rows) {
    const spec = cardSpecFromComponent({
      componentId: row.component_id,
      alias: row.alias,
      productName: row.product_name,
      productId: row.product_id,
      sets: row.sets,
      perSetQuantity: Number(row.per_set_quantity),
      supplierId: row.supplier_id,
      values: row.values ?? {},
    })
    const fingerprint = cardSpecFingerprint(spec)
    // 优先级：①同一游戏名历史 ②相同尺寸及数量共用 ③成本计算推荐；
    // 默认选中最高层级第一条，差异在候选警告中醒目标注不静默。
    const built = buildPaperCandidates(spec, row.customer_id, history, aliases)
    const candidates = built.candidates
    const selected = built.selected
    const cols = candidateColumns(selected, spec)
    const basis = {
      generatedAt: new Date().toISOString(),
      matchPriorityRule: '同一游戏名 > 相同尺寸及数量 > 成本计算推荐',
      sameGameHistoryCount: built.sameGameCount,
      sharedSizeQuantityHistoryCount: built.sharedSizeQuantityCount,
      historyCount: built.sameGameCount + built.sharedSizeQuantityCount,
      costCandidateCount: built.costCandidateCount,
      missing: built.missing,
      selectedPriority: selected?.matchPriority ?? null,
      selectedPriorityLabel: selected?.matchPriorityLabel ?? null,
      selectedDifferences: selected?.matchDifferences ?? [],
      selectedBasis: selected?.basis ?? '无历史且成本计算缺参数，待手工输入',
      warnings: selected?.warnings ?? [],
    }
    const snapshot = {
      componentId: spec.componentId, alias: spec.alias,
      productName: spec.productName, productId: spec.productId,
      sets: spec.sets, cardsPerSet: spec.cardsPerSet,
      cardWidthMm: spec.cardWidthMm, cardHeightMm: spec.cardHeightMm,
      sizeMm: spec.sizeMm, paperName: spec.paperName,
      paperWeightGsm: spec.paperWeightGsm, colorMode: spec.colorMode,
      cardBackMode: spec.cardBackMode,
      spotColorCountFront: spec.spotColors.front,
      spotColorCountBack: spec.spotColors.back,
      finish: spec.finish, shape: spec.shape,
    }

    const existingR = await client.query<ExistingRow>(
      `SELECT id, code, status, source, spec_fingerprint, is_stale
       FROM erp.paper_orders
       WHERE order_id = $1 AND component_id = $2 AND status <> 'cancelled'
       FOR UPDATE`,
      [input.orderId, row.component_id],
    )
    const existing = existingR.rows[0]

    if (!existing) {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `paper_orders:${datePrefix}`,
      ])
      const codes = await client.query<{ code: string }>(
        `SELECT code::text FROM erp.paper_orders WHERE code ~ ('^' || $1 || '-[0-9]+$')`,
        [datePrefix],
      )
      const code = `${datePrefix}-${nextPaperOrderSeq(codes.rows.map((r) => r.code), datePrefix)}`
      const ins = await client.query<{ id: string }>(
        `INSERT INTO erp.paper_orders (
           code, plate_name, front_plates, back_plates, paper_name,
           paper_weight_gsm, sheet_size, cut_size, imposition, print_quantity,
           waste_quantity, color_count, delivery_date, surface_treatment,
           order_date, paper_total, customer_id, customer_match_rule, created_by,
           order_id, order_line_id, product_id, component_id, supplier_id,
           source, status, generation_basis, card_snapshot, candidate_options,
           selected_candidate_id, spec_fingerprint, order_sets, cards_per_set,
           total_cards, print_sheets, waste_sheets, estimated_cost_cents,
           paper_cost_cents, good_sheets, production_waste_sheets, debug_sheets, total_sheets, paper_weight_kg, paper_reams, order_quantity_sheets, order_reams, imposition_cols, imposition_rows, actual_cards_per_impression, blank_cards_per_impression, reel_width_mm, cut_length_mm, grain_direction, rotate90
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::date,$14,$15::date,$16,
           $17,'order_card',$18,$19,$20,$21,$22,$23,$24,'draft',$25::jsonb,
           $26::jsonb,$27::jsonb,$28,$29,$30,$31,$32,$33,$34,$35,$36,
           $37,$38,$39,$40,$41,$42,$43,$44,$45,$46,$47,$48,$49,$50,$51,$52
         ) RETURNING id`,
        [
          code, cols.plateName, cols.frontPlates, cols.backPlates,
          cols.paperName, cols.paperWeightGsm, cols.sheetSize, cols.cutSize,
          cols.imposition, cols.printQuantity, cols.wasteQuantity,
          cols.colorCount, row.expected_ship_date, cols.surfaceTreatment,
          today, cols.paperTotal, row.customer_id, input.actorId,
          input.orderId, row.order_line_id, row.product_id, row.component_id,
          cols.supplierId, selected?.source ?? 'manual',
          JSON.stringify(basis), JSON.stringify(snapshot),
          JSON.stringify(candidates), selected?.id ?? null, fingerprint,
          spec.sets, spec.cardsPerSet, spec.sets * spec.cardsPerSet,
          cols.printSheets, cols.wasteSheets, cols.estimatedCostCents,
          cols.paperCostCents, cols.goodSheets, cols.productionWasteSheets, cols.debugSheets, cols.totalSheets, cols.paperWeightKg, cols.paperReams, cols.orderQuantitySheets, cols.orderReams, cols.impositionCols, cols.impositionRows, cols.actualCardsPerImpression, cols.blankCardsPerImpression, cols.reelWidthMm, cols.cutLengthMm, cols.grainDirection, cols.rotate90,
        ],
      )
      summary.created++
      summary.paperOrderIds.push(ins.rows[0].id)
      await recordEntityAudit(client, {
        entityType: 'paper_order', entityId: ins.rows[0].id,
        entityLabel: `${code} ${cols.plateName ?? ''}`,
        action: 'create', actorId: input.actorId,
        source: input.source ?? 'system',
        orderId: input.orderId, customerId: row.customer_id,
        before: null,
        after: { code, status: 'draft', source: selected?.source ?? 'manual', basis: basis.selectedBasis, paperTotal: cols.paperTotal },
      })
      continue
    }

    summary.paperOrderIds.push(existing.id)
    if (existing.spec_fingerprint === fingerprint && !existing.is_stale) {
      summary.unchanged++
      continue
    }
    if (existing.status === 'draft' && existing.source !== 'manual') {
      await client.query(
        `UPDATE erp.paper_orders SET
           plate_name=$2, front_plates=$3, back_plates=$4, paper_name=$5,
           paper_weight_gsm=$6, sheet_size=$7, cut_size=$8, imposition=$9,
           print_quantity=$10, waste_quantity=$11, color_count=$12,
           surface_treatment=$13, paper_total=$14, order_line_id=$15,
           product_id=$16, supplier_id=$17, source=$18,
           generation_basis=$19::jsonb, card_snapshot=$20::jsonb,
           candidate_options=$21::jsonb, selected_candidate_id=$22,
           spec_fingerprint=$23, is_stale=false, stale_reason=NULL,
           order_sets=$24, cards_per_set=$25, total_cards=$26,
           print_sheets=$27, waste_sheets=$28, estimated_cost_cents=$29,
           paper_cost_cents=$30, good_sheets=$31,
           production_waste_sheets=$32, debug_sheets=$33, total_sheets=$34,
           paper_weight_kg=$35, paper_reams=$36, order_quantity_sheets=$37,
           order_reams=$38, imposition_cols=$39, imposition_rows=$40,
           actual_cards_per_impression=$41, blank_cards_per_impression=$42,
           reel_width_mm=$43, cut_length_mm=$44, grain_direction=$45,
           rotate90=$46
         WHERE id=$1`,
        [
          existing.id, cols.plateName, cols.frontPlates, cols.backPlates,
          cols.paperName, cols.paperWeightGsm, cols.sheetSize, cols.cutSize,
          cols.imposition, cols.printQuantity, cols.wasteQuantity,
          cols.colorCount, cols.surfaceTreatment, cols.paperTotal,
          row.order_line_id, row.product_id, cols.supplierId,
          selected?.source ?? 'manual', JSON.stringify(basis),
          JSON.stringify(snapshot), JSON.stringify(candidates),
          selected?.id ?? null, fingerprint, spec.sets, spec.cardsPerSet,
          spec.sets * spec.cardsPerSet, cols.printSheets, cols.wasteSheets,
          cols.estimatedCostCents, cols.paperCostCents, cols.goodSheets, cols.productionWasteSheets, cols.debugSheets, cols.totalSheets, cols.paperWeightKg, cols.paperReams, cols.orderQuantitySheets, cols.orderReams, cols.impositionCols, cols.impositionRows, cols.actualCardsPerImpression, cols.blankCardsPerImpression, cols.reelWidthMm, cols.cutLengthMm, cols.grainDirection, cols.rotate90,
        ],
      )
      summary.updated++
      await recordEntityAudit(client, {
        entityType: 'paper_order', entityId: existing.id,
        entityLabel: existing.code, action: 'update',
        actorId: input.actorId, source: input.source ?? 'system',
        orderId: input.orderId, customerId: row.customer_id,
        before: { specFingerprint: existing.spec_fingerprint },
        after: { specFingerprint: fingerprint, basis: basis.selectedBasis, paperTotal: cols.paperTotal },
      })
    } else {
      // 手工改过的草稿 / 已确认 / 已下单：不静默覆盖，标过期待人工处理
      await client.query(
        `UPDATE erp.paper_orders
         SET is_stale=true,
             stale_reason='订单卡牌套数/规格已变化，工单未自动修改，请核对后重新生成或手工调整',
             card_snapshot=$2::jsonb, candidate_options=$3::jsonb,
             generation_basis=$4::jsonb
         WHERE id=$1`,
        [existing.id, JSON.stringify(snapshot), JSON.stringify(candidates), JSON.stringify(basis)],
      )
      summary.stale++
      await recordEntityAudit(client, {
        entityType: 'paper_order', entityId: existing.id,
        entityLabel: existing.code, action: 'update',
        actorId: input.actorId, source: input.source ?? 'system',
        orderId: input.orderId, customerId: row.customer_id,
        before: { isStale: existing.is_stale },
        after: { isStale: true, staleReason: '订单卡牌已变化' },
      })
    }
  }
  return summary
}

/** 页面/AI 手工触发单订单生成或补生成（历史订单也走这里，不批量乱生成）。 */
export async function generatePaperOrdersForOrder(orderId: string) {
  const user = await requireUser()
  try {
    const summary = await withTransaction((client) =>
      generatePaperOrdersForOrderInTx(client, {
        orderId, actorId: user.id, source: 'manual',
      }),
    )
    return { ok: true as const, summary }
  } catch (e) {
    logServerError('generatePaperOrdersForOrder', e)
    return { ok: false as const, error: '生成订纸工单失败，请稍后重试' }
  }
}

/** 历史订单批量补生成：只处理未取消/未归档且缺工单的订单，上限 200 单。 */
export async function backfillPaperOrdersForOpenOrders() {
  const user = await requireUser()
  if (user.role !== 'admin') return { ok: false as const, error: '批量补生成仅管理员可执行' }
  try {
    const summary = await withTransaction(async (client) => {
      if (!(await paperLinkAvailable(client))) return { ...EMPTY, skipped: 1 }
      const orders = await client.query<{ id: string }>(
        `SELECT DISTINCT o.id FROM erp.orders o
         JOIN erp.order_components c ON c.order_id = o.id AND c.kind_code = 'card'
         WHERE o.status::text NOT IN ('cancelled', 'archived', 'closed')
           AND NOT EXISTS (
             SELECT 1 FROM erp.paper_orders po
             WHERE po.order_id = o.id AND po.component_id = c.component_id
               AND po.status <> 'cancelled'
           )
         ORDER BY o.created_at DESC LIMIT 200`,
      )
      const total: PaperGenerationSummary = { ...EMPTY, paperOrderIds: [] }
      for (const o of orders.rows) {
        const s = await generatePaperOrdersForOrderInTx(client, {
          orderId: o.id, actorId: user.id, source: 'manual',
        })
        total.created += s.created; total.updated += s.updated
        total.stale += s.stale; total.unchanged += s.unchanged
        total.paperOrderIds.push(...s.paperOrderIds)
      }
      return total
    })
    return { ok: true as const, summary }
  } catch (e) {
    logServerError('backfillPaperOrdersForOpenOrders', e)
    return { ok: false as const, error: '批量补生成失败，请稍后重试' }
  }
}
