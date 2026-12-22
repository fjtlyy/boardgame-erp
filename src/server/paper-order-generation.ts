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
import {
  PAPER_GENERATION_RULE_VERSION,
  diffPaperDraftSummary,
  paperDraftAnomalyReasons,
  paperRegenerateDecision,
  type PaperDraftSummary,
} from '@/lib/paper-order-regenerate'
import { logServerError } from '@/lib/server-errors'

import { getAdminUser, requireUser } from './auth'
import { withTransaction } from '@/lib/db'
import { recordEntityAudit } from './entity-audit'

/**
 * 订单卡牌 → 订纸工单自动生成编排（迁移 0055）。
 * 订单创建/编辑保存同事务调用：每卡牌部件一张草稿，幂等防重；
 * 候选优先级：同一游戏名历史 > 相同尺寸及数量共用历史 > 成本计算
 * 推荐，默认选中最高层级第一条；确认才生效，绝不静默下单。
 * 0055 未迁移时干净跳过，不阻断建单（部署仍应迁移先于代码）。
 */

export type PaperRegenerateDiff = {
  paperOrderId: string
  code: string
  componentId: string
  productName: string | null
  status: string
  source: string
  manualEdited: boolean
  changed: boolean
  changes: string[]
  anomalyReasons: string[]
  before: PaperDraftSummary
  after: PaperDraftSummary
}

export type PaperGenerationSummary = {
  created: number
  updated: number
  stale: number
  unchanged: number
  skipped: number
  paperOrderIds: string[]
  diffs: PaperRegenerateDiff[]
}

const EMPTY: PaperGenerationSummary = {
  created: 0, updated: 0, stale: 0, unchanged: 0, skipped: 0,
  paperOrderIds: [], diffs: [],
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
  front_plates: number | null
  back_plates: number | null
  debug_sheets: number | null
  production_waste_sheets: number | null
  good_sheets: number | null
  total_sheets: number | null
  paper_total: number | null
  estimated_cost_cents: string | number | null
  cards_per_set: number | null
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
    // 旧「损耗」字段仅兼容保留，自动生成不再写入展示
    wasteQuantity: null,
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
  input: {
    orderId: string
    actorId: string
    source?: 'manual' | 'ai' | 'system'
    /** 按新规则强制重算已有草稿，绕过规格指纹未变跳过。 */
    force?: boolean
    /** 只计算差异不写库（重新生成预览）。 */
    dryRun?: boolean
    onlyComponentId?: string
    /** 只刷新这些部件（合并修复只动合并相关游戏，不碰其他游戏订纸） */
    onlyComponentIds?: string[]
    /** 手工改过的草稿确认覆盖后才允许强制重算。 */
    confirmOverwriteManual?: boolean
    /** 多卡关联同规格汇总：按全部关联套数合计重算主关联部件。 */
    aggregateSets?: number
    aggregateLinkSummary?: string
    /** 订单合并/存量修复：已确认（未下单）订纸也按合并后套数刷新数量；
     *  已下单仍不静默改量，只标过期警告。手工工单仍需 confirmOverwriteManual。 */
    refreshConfirmed?: boolean
  },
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
  const summary: PaperGenerationSummary = { ...EMPTY, paperOrderIds: [], diffs: [] }
  const history = await loadHistory(
    client,
    cards.rows[0].customer_id,
    input.orderId,
  )
  const aliases = await loadProductAliases(client, cards.rows[0].customer_id)
  const today = new Date().toISOString().slice(0, 10)
  const datePrefix = today.replace(/-/g, '')

  for (const row of cards.rows) {
    if (input.onlyComponentId && row.component_id !== input.onlyComponentId) continue
    if (
      input.onlyComponentIds &&
      !input.onlyComponentIds.includes(row.component_id)
    )
      continue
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
    if (input.aggregateSets && input.onlyComponentId === row.component_id) {
      spec.sets = input.aggregateSets
    }
    const fingerprint = cardSpecFingerprint(spec)
    // 优先级：①同一游戏名历史 ②相同尺寸及数量共用 ③成本计算推荐；
    // 默认选中最高层级第一条，差异在候选警告中醒目标注不静默。
    const built = buildPaperCandidates(spec, row.customer_id, history, aliases)
    const candidates = built.candidates
    const selected = built.selected
    const cols = candidateColumns(selected, spec)
    const basis = {
      generatedAt: new Date().toISOString(),
      ruleVersion: PAPER_GENERATION_RULE_VERSION,
      ...(input.force ? { regeneratedAt: new Date().toISOString() } : {}),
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
      spoilage: selected?.spoilage ?? null,
      ...(input.aggregateLinkSummary
        ? { aggregateLinkSummary: input.aggregateLinkSummary }
        : {}),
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

    const linksTable = await client.query<{ ok: boolean }>(
      `SELECT to_regclass('erp.paper_order_card_links') IS NOT NULL AS ok`,
    )
    const hasLinks = linksTable.rows[0]?.ok === true
    const existingR = await client.query<ExistingRow & { link_count: string }>(
      `SELECT po.id, po.code, po.status, po.source, po.spec_fingerprint, po.is_stale,
              po.front_plates, po.back_plates, po.debug_sheets, po.production_waste_sheets, po.good_sheets,
              po.total_sheets, po.paper_total, po.estimated_cost_cents, po.cards_per_set,
              ${hasLinks ? `(SELECT count(*)::text FROM erp.paper_order_card_links l WHERE l.paper_order_id = po.id)` : `'0'::text`} AS link_count
       FROM erp.paper_orders po
       WHERE po.status <> 'cancelled' AND (
         (po.order_id = $1 AND po.component_id = $2)
         ${hasLinks ? `OR EXISTS (SELECT 1 FROM erp.paper_order_card_links l
           WHERE l.paper_order_id = po.id AND l.order_id = $1 AND l.component_id = $2)` : ''}
       )
       ORDER BY (po.order_id = $1 AND po.component_id = $2) DESC
       LIMIT 1
       FOR UPDATE OF po`,
      [input.orderId, row.component_id],
    )
    const existing = existingR.rows[0]

    if (existing) {
      const before: PaperDraftSummary = {
        frontPlates: existing.front_plates,
        backPlates: existing.back_plates,
        productionWasteSheets: existing.production_waste_sheets,
        debugSheets: existing.debug_sheets,
        totalSheets: existing.total_sheets ?? existing.paper_total,
        estimatedCostCents:
          existing.estimated_cost_cents === null
            ? null
            : Number(existing.estimated_cost_cents),
        source: existing.source,
      }
      const after: PaperDraftSummary = {
        frontPlates: cols.frontPlates,
        backPlates: cols.backPlates,
        productionWasteSheets: cols.productionWasteSheets,
        debugSheets: cols.debugSheets,
        totalSheets: cols.totalSheets ?? cols.paperTotal,
        estimatedCostCents: cols.estimatedCostCents,
        source: selected?.source ?? 'manual',
      }
      const diff = diffPaperDraftSummary(before, after)
      summary.diffs.push({
        paperOrderId: existing.id,
        code: existing.code,
        componentId: row.component_id,
        productName: row.product_name,
        status: existing.status,
        source: existing.source,
        manualEdited: existing.source === 'manual',
        changed: diff.changed,
        changes: diff.changes,
        anomalyReasons: paperDraftAnomalyReasons({
          frontPlates: before.frontPlates,
          backPlates: before.backPlates,
          debugSheets: before.debugSheets,
          goodSheets: existing.good_sheets,
          totalSheets: before.totalSheets,
          estimatedCostCents: before.estimatedCostCents,
          cardsPerSet: existing.cards_per_set ?? spec.cardsPerSet,
        }),
        before,
        after,
      })
      if (input.dryRun) {
        summary.paperOrderIds.push(existing.id)
        continue
      }
    } else if (input.dryRun) {
      continue
    }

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
      if (hasLinks) {
        await client.query(
          `INSERT INTO erp.paper_order_card_links
             (paper_order_id, order_id, order_line_id, product_id, component_id,
              customer_id, is_primary, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,true,$7)
           ON CONFLICT DO NOTHING`,
          [ins.rows[0].id, input.orderId, row.order_line_id, row.product_id,
           row.component_id, row.customer_id, input.actorId],
        )
      }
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
    if (!input.force && existing.spec_fingerprint === fingerprint && !existing.is_stale) {
      summary.unchanged++
      continue
    }
    const multiLinked = Number(existing.link_count ?? 0) > 1
    if (multiLinked && !input.aggregateSets) {
      // 多卡关联工单不能按单个部件重算缩水；等详情页按全部关联汇总重新生成
      summary.stale++
      continue
    }
    if (
      (existing.status === 'draft' ||
        (input.refreshConfirmed && existing.status === 'confirmed')) &&
      (!multiLinked || input.aggregateSets) &&
      (existing.source !== 'manual' ||
        ((input.force || input.refreshConfirmed) &&
          input.confirmOverwriteManual))
    ) {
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
        before: {
          specFingerprint: existing.spec_fingerprint,
          summary: summary.diffs.find((d) => d.paperOrderId === existing.id)?.before,
        },
        after: {
          specFingerprint: fingerprint,
          basis: basis.selectedBasis,
          paperTotal: cols.paperTotal,
          regenerated: Boolean(input.force),
          ruleVersion: PAPER_GENERATION_RULE_VERSION,
          summary: summary.diffs.find((d) => d.paperOrderId === existing.id)?.after,
          changes: summary.diffs.find((d) => d.paperOrderId === existing.id)?.changes,
        },
      })
    } else {
      // 手工改过的草稿 / 已下单：不静默覆盖，标过期待人工处理
      await client.query(
        `UPDATE erp.paper_orders
         SET is_stale=true,
             stale_reason=$5,
             card_snapshot=$2::jsonb, candidate_options=$3::jsonb,
             generation_basis=$4::jsonb
         WHERE id=$1`,
        [
          existing.id, JSON.stringify(snapshot), JSON.stringify(candidates),
          JSON.stringify(basis),
          existing.status === 'ordered'
            ? '订单套数已变化（合并），本订纸工单已下单未自动改量，请与供应商核对后手工调整或新建工单'
            : '订单卡牌套数/规格已变化，工单未自动修改，请核对后重新生成或手工调整',
        ],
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
      const total: PaperGenerationSummary = { ...EMPTY, paperOrderIds: [], diffs: [] }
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

type PaperLinkInfo = {
  id: string
  code: string
  status: string
  source: string
  order_id: string | null
  component_id: string | null
}

type LinkedCard = {
  orderId: string
  orderCode: string
  productName: string | null
  componentId: string
  sets: number
  cardsPerSet: number
  sizeMm: string | null
  cardBackMode: string | null
  paperWeightGsm: number | null
  isPrimary: boolean
}

async function loadPaperLinkInfo(paperOrderId: string) {
  const { query } = await import('@/lib/db')
  const r = await query<PaperLinkInfo>(
    `SELECT id, code, status, source, order_id, component_id
     FROM erp.paper_orders WHERE id = $1`,
    [paperOrderId],
  )
  return r.rows[0] ?? null
}

/** 全部关联卡牌（0061 关联表；未迁移时退回主关联单条）。 */
export async function loadLinkedCards(paperOrderId: string): Promise<LinkedCard[]> {
  const { query } = await import('@/lib/db')
  const t = await query<{ ok: boolean }>(
    `SELECT to_regclass('erp.paper_order_card_links') IS NOT NULL AS ok`,
  )
  if (t.rows[0]?.ok) {
    const r = await query<Record<string, unknown>>(
      `SELECT l.order_id, o.code AS order_code, ol.product_name, l.component_id,
              l.is_primary, ol.sets, oc.per_set_quantity::text AS per_set_quantity,
              oc.values
       FROM erp.paper_order_card_links l
       JOIN erp.orders o ON o.id = l.order_id
       JOIN erp.order_lines ol ON ol.id = l.order_line_id
       JOIN erp.order_components oc
         ON oc.order_id = l.order_id AND oc.component_id = l.component_id
       WHERE l.paper_order_id = $1
       ORDER BY l.is_primary DESC, l.created_at`,
      [paperOrderId],
    )
    if (r.rows.length > 0) {
      return r.rows.map((row) => {
        const values = (row.values as Record<string, unknown>) ?? {}
        return {
          orderId: String(row.order_id),
          orderCode: String(row.order_code),
          productName: (row.product_name as string) ?? null,
          componentId: String(row.component_id),
          sets: Number(row.sets),
          cardsPerSet: Number(row.per_set_quantity),
          sizeMm: typeof values.sizeMm === 'string' ? values.sizeMm : null,
          cardBackMode:
            typeof values.cardBackMode === 'string' ? values.cardBackMode : null,
          paperWeightGsm:
            typeof values.paperWeightGsm === 'number' ? values.paperWeightGsm : null,
          isPrimary: row.is_primary === true,
        }
      })
    }
  }
  const paper = await loadPaperLinkInfo(paperOrderId)
  if (!paper?.order_id || !paper.component_id) return []
  const r = await query<Record<string, unknown>>(
    `SELECT o.code AS order_code, ol.product_name, ol.sets,
            oc.per_set_quantity::text AS per_set_quantity, oc.values
     FROM erp.orders o
     JOIN erp.order_components oc ON oc.order_id = o.id AND oc.component_id = $2
     JOIN erp.order_lines ol ON ol.id = oc.order_line_id
     WHERE o.id = $1`,
    [paper.order_id, paper.component_id],
  )
  const row = r.rows[0]
  if (!row) return []
  const values = (row.values as Record<string, unknown>) ?? {}
  return [{
    orderId: paper.order_id,
    orderCode: String(row.order_code),
    productName: (row.product_name as string) ?? null,
    componentId: paper.component_id,
    sets: Number(row.sets),
    cardsPerSet: Number(row.per_set_quantity),
    sizeMm: typeof values.sizeMm === 'string' ? values.sizeMm : null,
    cardBackMode: typeof values.cardBackMode === 'string' ? values.cardBackMode : null,
    paperWeightGsm:
      typeof values.paperWeightGsm === 'number' ? values.paperWeightGsm : null,
    isPrimary: true,
  }]
}

function linkedSpecKey(c: LinkedCard): string {
  return [c.cardsPerSet, c.sizeMm ?? '', c.cardBackMode ?? '', c.paperWeightGsm ?? ''].join('|')
}

export type PaperRegeneratePreview = {
  diffs: PaperRegenerateDiff[]
  linkedCards: LinkedCard[]
  warnings: string[]
  manualEdited: boolean
  aggregateSets: number | null
}

/** 重新生成预览：只算差异不写库。多卡同规格按套数汇总，规格不一致分组警告不混算。 */
export async function previewRegeneratePaperOrder(paperOrderId: string) {
  const admin = await getAdminUser()
  if (!admin) return { ok: false as const, error: '按新规则重新生成仅管理员可执行' }
  try {
    const paper = await loadPaperLinkInfo(paperOrderId)
    if (!paper) return { ok: false as const, error: '工单不存在' }
    const decision = paperRegenerateDecision({
      status: paper.status, source: paper.source,
      orderId: paper.order_id, componentId: paper.component_id,
    })
    if (!decision.allowed) return { ok: false as const, error: decision.reason }
    const linkedCards = await loadLinkedCards(paperOrderId)
    if (linkedCards.length === 0) {
      return { ok: false as const, error: '工单尚未关联订单卡牌部件，请先手动关联订单再重新生成' }
    }
    const warnings: string[] = []
    const groups = new Map<string, LinkedCard[]>()
    for (const c of linkedCards) {
      const key = linkedSpecKey(c)
      groups.set(key, [...(groups.get(key) ?? []), c])
    }
    const primary = linkedCards.find((c) => c.isPrimary) ?? linkedCards[0]
    let aggregateSets: number | null = null
    let aggregateLinkSummary: string | undefined
    if (linkedCards.length > 1) {
      if (groups.size === 1) {
        aggregateSets = linkedCards.reduce((sum, c) => sum + c.sets, 0)
        aggregateLinkSummary =
          `多卡关联汇总：${linkedCards.map((c) => `${c.orderCode} ${c.productName ?? ''} ${c.sets}套`).join(' + ')} = ${aggregateSets} 套 × ${primary.cardsPerSet} 张/套同规格合并计算`
        warnings.push(aggregateLinkSummary)
      } else {
        warnings.push(
          `关联的 ${linkedCards.length} 张卡牌规格不一致（分 ${groups.size} 组：${[...groups.values()].map((g) => g.map((c) => `${c.orderCode} ${c.productName ?? ''} ${c.cardsPerSet}张/套 ${c.sizeMm ?? '尺寸未知'}`).join('、')).join('；')}），不混算；请拆分工单或解除不一致关联后再重新生成`,
        )
      }
    }
    const summary = await withTransaction((client) =>
      generatePaperOrdersForOrderInTx(client, {
        orderId: primary.orderId, actorId: admin.id, source: 'manual',
        force: true, dryRun: true, onlyComponentId: primary.componentId,
        aggregateSets: aggregateSets ?? undefined,
        aggregateLinkSummary,
      }),
    )
    const preview: PaperRegeneratePreview = {
      diffs: summary.diffs,
      linkedCards,
      warnings,
      manualEdited: paper.source === 'manual',
      aggregateSets,
    }
    return { ok: true as const, preview }
  } catch (e) {
    logServerError('previewRegeneratePaperOrder', e)
    return { ok: false as const, error: '重新生成预览失败，请稍后重试' }
  }
}

/** 原地重新生成草稿：保留工单号与全部关联，手工草稿确认后才覆盖。 */
export async function regeneratePaperOrder(input: {
  paperOrderId: string
  confirmOverwriteManual?: boolean
}) {
  const admin = await getAdminUser()
  if (!admin) return { ok: false as const, error: '按新规则重新生成仅管理员可执行' }
  try {
    const paper = await loadPaperLinkInfo(input.paperOrderId)
    if (!paper) return { ok: false as const, error: '工单不存在' }
    const decision = paperRegenerateDecision({
      status: paper.status, source: paper.source,
      orderId: paper.order_id, componentId: paper.component_id,
    })
    if (!decision.allowed) {
      // 已确认/已下单标过期提示，不原地改
      if (paper.status === 'confirmed' || paper.status === 'ordered') {
        const { query } = await import('@/lib/db')
        await query(
          `UPDATE erp.paper_orders SET is_stale = true,
             stale_reason = '计算规则已更新，已确认/已下单工单未原地修改，请退回草稿重新生成或新建工单'
           WHERE id = $1`,
          [paper.id],
        )
      }
      return { ok: false as const, error: decision.reason }
    }
    if (decision.needsManualConfirm && !input.confirmOverwriteManual) {
      return {
        ok: false as const,
        error: '这张草稿手工改过，重新生成会覆盖手工内容，请先预览差异并勾选确认覆盖',
        needsManualConfirm: true as const,
      }
    }
    const previewR = await previewRegeneratePaperOrder(input.paperOrderId)
    if (!previewR.ok) return previewR
    const { preview } = previewR
    if (preview.linkedCards.length > 1 && preview.aggregateSets === null) {
      return {
        ok: false as const,
        error: preview.warnings[0] ?? '关联卡牌规格不一致，不能混算重新生成',
      }
    }
    const primary = preview.linkedCards.find((c) => c.isPrimary) ?? preview.linkedCards[0]
    const summary = await withTransaction((client) =>
      generatePaperOrdersForOrderInTx(client, {
        orderId: primary.orderId, actorId: admin.id, source: 'manual',
        force: true, onlyComponentId: primary.componentId,
        confirmOverwriteManual: input.confirmOverwriteManual,
        aggregateSets: preview.aggregateSets ?? undefined,
        aggregateLinkSummary: preview.warnings.find((w) => w.startsWith('多卡关联汇总')),
      }),
    )
    if (summary.updated === 0) {
      return { ok: false as const, error: '重新生成未更新工单，请刷新后重试' }
    }
    return { ok: true as const, summary, diffs: preview.diffs }
  } catch (e) {
    logServerError('regeneratePaperOrder', e)
    return { ok: false as const, error: '重新生成失败，请稍后重试' }
  }
}

/** 订单详情按新规则重新生成该订单全部草稿（手工草稿不覆盖，标过期提示）。 */
export async function regeneratePaperOrdersForOrder(orderId: string) {
  const user = await requireUser()
  try {
    const summary = await withTransaction((client) =>
      generatePaperOrdersForOrderInTx(client, {
        orderId, actorId: user.id, source: 'manual', force: true,
      }),
    )
    return { ok: true as const, summary }
  } catch (e) {
    logServerError('regeneratePaperOrdersForOrder', e)
    return { ok: false as const, error: '重新生成订纸草稿失败，请稍后重试' }
  }
}

/** 批量刷新预览：草稿待确认逐条新旧差异与异常标记，不写库。 */
export async function previewBatchRegeneratePaperDrafts() {
  const admin = await getAdminUser()
  if (!admin) return { ok: false as const, error: '批量刷新草稿仅管理员可执行' }
  try {
    const { query } = await import('@/lib/db')
    const r = await query<{ id: string }>(
      `SELECT id FROM erp.paper_orders
       WHERE status = 'draft' AND order_id IS NOT NULL AND component_id IS NOT NULL
       ORDER BY created_at DESC LIMIT 200`,
    )
    const items: Array<{
      paperOrderId: string
      preview?: PaperRegeneratePreview
      error?: string
    }> = []
    for (const row of r.rows) {
      const p = await previewRegeneratePaperOrder(row.id)
      items.push(
        p.ok
          ? { paperOrderId: row.id, preview: p.preview }
          : { paperOrderId: row.id, error: p.error },
      )
    }
    return { ok: true as const, items }
  } catch (e) {
    logServerError('previewBatchRegeneratePaperDrafts', e)
    return { ok: false as const, error: '批量刷新预览失败，请稍后重试' }
  }
}

/** 批量刷新执行：逐条独立事务，失败逐条报告，不整批回滚。 */
export async function regeneratePaperDraftBatch(input: {
  paperOrderIds: string[]
  confirmManualIds?: string[]
}) {
  const admin = await getAdminUser()
  if (!admin) return { ok: false as const, error: '批量刷新草稿仅管理员可执行' }
  const confirmManual = new Set(input.confirmManualIds ?? [])
  const results: Array<{ paperOrderId: string; ok: boolean; error?: string }> = []
  for (const id of input.paperOrderIds.slice(0, 200)) {
    const r = await regeneratePaperOrder({
      paperOrderId: id,
      confirmOverwriteManual: confirmManual.has(id),
    })
    results.push(
      r.ok
        ? { paperOrderId: id, ok: true }
        : { paperOrderId: id, ok: false, error: r.error },
    )
  }
  return {
    ok: true as const,
    results,
    succeeded: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
  }
}
