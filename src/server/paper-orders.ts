'use server'

import { z } from 'zod'

import { optionalDateString } from '@/lib/date-input'
import { nextPaperOrderSeq } from '@/lib/db-audit-batch1'
import { query, withTransaction } from '@/lib/db'
import { containsLikePattern } from '@/lib/like-pattern'
import { paperOpenCountValue, paperOrderTotalSheets } from '@/lib/paper-open-count'
import { logServerError, genericActionError } from '@/lib/server-errors'

import { canTransitionPaperOrder, type PaperCandidate, type PaperOrderSource, type PaperOrderStatus } from '@/lib/paper-order-card-link'

import { requireUser } from './auth'
import { recordEntityAudit } from './entity-audit'
import { touchDictionaryBatch } from './dictionary'

export type PaperType = {
  id: string
  name: string
  weightGsm: number | null
  thicknessMm: number | null
}

export type PaperCardLinkSummary = {
  orderId: string
  orderCode: string
  productName: string | null
  componentId: string
  isPrimary: boolean
}

export type PaperOrder = {
  id: string
  code: string
  plateName: string | null
  frontPlates: number | null
  backPlates: number | null
  paperName: string | null
  paperWeightGsm: number | null
  sheetSize: string | null
  cutSize: string | null
  imposition: number | null
  printQuantity: string | null
  wasteQuantity: string | null
  colorCount: number | null
  deliveryDate: string | null
  surfaceTreatment: string | null
  referenceSample: string | null
  orderDate: string | null
  paperTotal: number | null
  thicknessNote: string | null
  customerId: string | null
  customerName: string | null
  customerMatchRule: string | null
  createdAt: string
  orderId: string | null
  orderCode: string | null
  orderLineId: string | null
  productId: string | null
  productName: string | null
  componentId: string | null
  supplierId: string | null
  supplierName: string | null
  source: PaperOrderSource
  status: PaperOrderStatus
  generationBasis: Record<string, unknown>
  cardSnapshot: Record<string, unknown>
  candidateOptions: PaperCandidate[]
  selectedCandidateId: string | null
  isStale: boolean
  staleReason: string | null
  orderSets: number | null
  cardsPerSet: number | null
  totalCards: number | null
  printSheets: number | null
  wasteSheets: number | null
  goodSheets: number | null
  productionWasteSheets: number | null
  debugSheets: number | null
  totalSheets: number | null
  paperWeightKg: number | null
  paperReams: number | null
  orderQuantitySheets: number | null
  orderReams: number | null
  impositionCols: number | null
  impositionRows: number | null
  actualCardsPerImpression: number | null
  blankCardsPerImpression: number | null
  reelWidthMm: number | null
  cutLengthMm: number | null
  grainDirection: string | null
  rotate90: boolean | null
  /** 估算成本（分）；非管理员脱敏为 null */
  estimatedCostCents: number | null
  paperCostCents: number | null
  /** 全部关联卡牌（0061 一对多；主关联在第一条） */
  cardLinks: PaperCardLinkSummary[]
}

export type PaperCustomerPrefixRule = {
  id: string
  prefix: string
  customerId: string
  customerName: string
  customerCode: string
  priority: number
  notes: string | null
}

export type PaperOrderListFilter = {
  code?: string
  plateName?: string
  orderDate?: string
  customerId?: string
  q?: string
  field?: 'code' | 'plate_name' | 'order_date'
  orderId?: string
  productId?: string
  status?: string
  source?: string
  /** 只看未关联订单工单 */
  unlinked?: boolean
}

const PaperOrderInputSchema = z.object({
  plateName: z.string().trim().min(1).max(254),
  frontPlates: z.coerce.number().int().nonnegative().optional().nullable(),
  backPlates: z.coerce.number().int().nonnegative().optional().nullable(),
  paperName: z.string().trim().min(1).max(254),
  paperWeightGsm: z.coerce.number().int().positive().optional().nullable(),
  sheetSize: z.string().trim().max(254).optional().nullable(),
  cutSize: z.string().trim().max(254).optional().nullable(),
  imposition: z.coerce.number().int().positive().optional().nullable(),
  printQuantity: z.string().trim().max(254).optional().nullable(),
  wasteQuantity: z.string().trim().max(254).optional().nullable(),
  colorCount: z.coerce.number().int().nonnegative().optional().nullable(),
  deliveryDate: optionalDateString,
  surfaceTreatment: z.string().trim().max(254).optional().nullable(),
  referenceSample: z.string().trim().max(254).optional().nullable(),
  orderDate: optionalDateString,
  paperTotal: z.coerce.number().int().nonnegative().optional().nullable(),
  thicknessNote: z.string().trim().max(254).optional().nullable(),
  goodSheets: z.coerce.number().int().nonnegative().optional().nullable(),
  productionWasteSheets: z.coerce.number().int().nonnegative().optional().nullable(),
  debugSheets: z.coerce.number().int().nonnegative().optional().nullable(),
  totalSheets: z.coerce.number().int().nonnegative().optional().nullable(),
  paperWeightKg: z.coerce.number().nonnegative().optional().nullable(),
  paperReams: z.coerce.number().nonnegative().optional().nullable(),
  orderQuantitySheets: z.coerce.number().int().nonnegative().optional().nullable(),
  orderReams: z.coerce.number().int().nonnegative().optional().nullable(),
  impositionCols: z.coerce.number().int().positive().optional().nullable(),
  impositionRows: z.coerce.number().int().positive().optional().nullable(),
  actualCardsPerImpression: z.coerce.number().int().nonnegative().optional().nullable(),
  blankCardsPerImpression: z.coerce.number().int().nonnegative().optional().nullable(),
  reelWidthMm: z.coerce.number().positive().optional().nullable(),
  cutLengthMm: z.coerce.number().positive().optional().nullable(),
  grainDirection: z.string().trim().max(50).optional().nullable(),
  rotate90: z.boolean().optional().nullable(),
  customerId: z.string().uuid(),
})

export type PaperOrderInput = z.input<typeof PaperOrderInputSchema>

const UpdatePaperOrderSchema = PaperOrderInputSchema.extend({
  id: z.string().uuid(),
})

export type UpdatePaperOrderInput = z.input<typeof UpdatePaperOrderSchema>

const PrefixRuleSchema = z.object({
  prefix: z.string().trim().min(1).max(254),
  customerId: z.string().uuid(),
  priority: z.coerce.number().int().default(0),
  notes: z.string().trim().max(500).optional().nullable(),
})

type PaperOrderRow = {
  id: string
  code: string
  plate_name: string | null
  front_plates: number | null
  back_plates: number | null
  paper_name: string | null
  paper_weight_gsm: number | null
  sheet_size: string | null
  cut_size: string | null
  imposition: number | null
  print_quantity: string | null
  waste_quantity: string | null
  color_count: number | null
  delivery_date: string | null
  surface_treatment: string | null
  reference_sample: string | null
  order_date: string | null
  paper_total: number | null
  thickness_note: string | null
  customer_id: string | null
  customer_name: string | null
  customer_match_rule: string | null
  created_at: string
  order_id: string | null
  order_code: string | null
  order_line_id: string | null
  product_id: string | null
  product_name: string | null
  component_id: string | null
  supplier_id: string | null
  supplier_name: string | null
  source: string | null
  status: string | null
  generation_basis: Record<string, unknown> | null
  card_snapshot: Record<string, unknown> | null
  candidate_options: PaperCandidate[] | null
  selected_candidate_id: string | null
  is_stale: boolean | null
  stale_reason: string | null
  order_sets: number | null
  cards_per_set: number | null
  total_cards: string | null
  print_sheets: number | null
  waste_sheets: number | null
  good_sheets: number | null
  production_waste_sheets: number | null
  debug_sheets: number | null
  total_sheets: number | null
  paper_weight_kg: string | null
  paper_reams: string | null
  order_quantity_sheets: number | null
  order_reams: number | null
  imposition_cols: number | null
  imposition_rows: number | null
  actual_cards_per_impression: number | null
  blank_cards_per_impression: number | null
  reel_width_mm: string | null
  cut_length_mm: string | null
  grain_direction: string | null
  rotate90: boolean | null
  estimated_cost_cents: string | null
  paper_cost_cents: string | null
  card_links?: PaperCardLinkSummary[] | null
}

const LIST_COLS = `
  po.id, po.code, po.plate_name, po.front_plates, po.back_plates, po.paper_name,
  po.paper_weight_gsm, po.sheet_size, po.cut_size, po.imposition, po.print_quantity,
  po.waste_quantity, po.color_count, po.delivery_date::text, po.surface_treatment,
  po.reference_sample, po.order_date::text, po.paper_total, po.thickness_note,
  po.customer_id, c.name AS customer_name, po.customer_match_rule, po.created_at,
  po.order_id, o.code AS order_code, po.order_line_id, po.product_id,
  pr.name AS product_name, po.component_id, po.supplier_id,
  sup.name AS supplier_name, po.source, po.status, po.generation_basis,
  po.card_snapshot, po.candidate_options, po.selected_candidate_id,
  po.is_stale, po.stale_reason, po.order_sets, po.cards_per_set,
  po.total_cards::text AS total_cards, po.print_sheets, po.waste_sheets,
  po.good_sheets, po.production_waste_sheets, po.debug_sheets,
  po.total_sheets, po.paper_weight_kg::text AS paper_weight_kg,
  po.paper_reams::text AS paper_reams, po.order_quantity_sheets,
  po.order_reams, po.imposition_cols, po.imposition_rows,
  po.actual_cards_per_impression, po.blank_cards_per_impression,
  po.reel_width_mm::text AS reel_width_mm,
  po.cut_length_mm::text AS cut_length_mm, po.grain_direction, po.rotate90,
  po.estimated_cost_cents::text AS estimated_cost_cents,
  po.paper_cost_cents::text AS paper_cost_cents,
  (SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'orderId', l.order_id, 'orderCode', lo.code,
      'productName', ll.product_name, 'componentId', l.component_id,
      'isPrimary', l.is_primary
    ) ORDER BY l.is_primary DESC, l.created_at), '[]'::jsonb)
   FROM erp.paper_order_card_links l
   JOIN erp.orders lo ON lo.id = l.order_id
   JOIN erp.order_lines ll ON ll.id = l.order_line_id
   WHERE l.paper_order_id = po.id) AS card_links
`

function stripCandidateCosts(c: PaperCandidate): PaperCandidate {
  const params = { ...(c.params ?? {}) } as Record<string, unknown>
  delete params.costs
  return { ...c, estimatedCostCents: null, paperCostCents: null, params }
}

function rowToPaperOrder(row: PaperOrderRow, isAdmin = true): PaperOrder {
  return {
    id: row.id,
    code: row.code,
    plateName: row.plate_name,
    frontPlates: row.front_plates,
    backPlates: row.back_plates,
    paperName: row.paper_name,
    paperWeightGsm: row.paper_weight_gsm,
    sheetSize: row.sheet_size,
    cutSize: row.cut_size,
    imposition: row.imposition,
    printQuantity: row.print_quantity,
    wasteQuantity: row.waste_quantity,
    colorCount: row.color_count,
    deliveryDate: row.delivery_date,
    surfaceTreatment: row.surface_treatment,
    referenceSample: row.reference_sample,
    orderDate: row.order_date,
    paperTotal: row.paper_total,
    thicknessNote: row.thickness_note,
    customerId: row.customer_id,
    customerName: row.customer_name,
    customerMatchRule: row.customer_match_rule,
    createdAt: row.created_at,
    orderId: row.order_id ?? null,
    orderCode: row.order_code ?? null,
    orderLineId: row.order_line_id ?? null,
    productId: row.product_id ?? null,
    productName: row.product_name ?? null,
    componentId: row.component_id ?? null,
    supplierId: row.supplier_id ?? null,
    supplierName: row.supplier_name ?? null,
    source: (row.source as PaperOrderSource) ?? 'legacy',
    status: (row.status as PaperOrderStatus) ?? 'legacy',
    generationBasis: row.generation_basis ?? {},
    cardSnapshot: row.card_snapshot ?? {},
    candidateOptions: (row.candidate_options ?? []).map((c) =>
      isAdmin ? c : stripCandidateCosts(c),
    ),
    selectedCandidateId: row.selected_candidate_id ?? null,
    isStale: row.is_stale ?? false,
    staleReason: row.stale_reason ?? null,
    orderSets: row.order_sets ?? null,
    cardsPerSet: row.cards_per_set ?? null,
    totalCards: row.total_cards === null || row.total_cards === undefined ? null : Number(row.total_cards),
    printSheets: row.print_sheets ?? null,
    wasteSheets: row.waste_sheets ?? null,
    goodSheets: row.good_sheets ?? null,
    productionWasteSheets: row.production_waste_sheets ?? null,
    debugSheets: row.debug_sheets ?? null,
    totalSheets: row.total_sheets ?? null,
    paperWeightKg: row.paper_weight_kg == null ? null : Number(row.paper_weight_kg),
    paperReams: row.paper_reams == null ? null : Number(row.paper_reams),
    orderQuantitySheets: row.order_quantity_sheets ?? null,
    orderReams: row.order_reams ?? null,
    impositionCols: row.imposition_cols ?? null,
    impositionRows: row.imposition_rows ?? null,
    actualCardsPerImpression: row.actual_cards_per_impression ?? null,
    blankCardsPerImpression: row.blank_cards_per_impression ?? null,
    reelWidthMm: row.reel_width_mm == null ? null : Number(row.reel_width_mm),
    cutLengthMm: row.cut_length_mm == null ? null : Number(row.cut_length_mm),
    grainDirection: row.grain_direction ?? null,
    rotate90: row.rotate90 ?? null,
    estimatedCostCents: !isAdmin || row.estimated_cost_cents == null ? null : Number(row.estimated_cost_cents),
    paperCostCents: !isAdmin || row.paper_cost_cents == null ? null : Number(row.paper_cost_cents),
    cardLinks: row.card_links ?? (row.order_id && row.component_id
      ? [{
          orderId: row.order_id,
          orderCode: row.order_code ?? '',
          productName: row.product_name ?? null,
          componentId: row.component_id,
          isPrimary: true,
        }]
      : []),
  }
}

export async function listPaperTypes(): Promise<PaperType[]> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const r = await query<{ id: string; name: string; weight_gsm: string | null; thickness_mm: string | null }>(
    `SELECT id, name, weight_gsm, thickness_mm FROM erp.paper_types ORDER BY name, weight_gsm NULLS LAST`,
  )
  return r.rows.map((row) => ({
    id: row.id,
    name: row.name,
    weightGsm: row.weight_gsm != null ? Number(row.weight_gsm) : null,
    thicknessMm: row.thickness_mm != null ? Number(row.thickness_mm) : null,
  }))
}

export async function listPaperOrders(filter?: PaperOrderListFilter): Promise<PaperOrder[]> {
  const user = await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const conditions: string[] = []
  const params: unknown[] = []
  let n = 1

  if (filter?.customerId) {
    conditions.push(`po.customer_id = $${n++}`)
    params.push(filter.customerId)
  }
  if (filter?.orderDate) {
    conditions.push(`po.order_date = $${n++}::date`)
    params.push(filter.orderDate)
  }
  if (filter?.code?.trim()) {
    conditions.push(`po.code ILIKE $${n++} ESCAPE '\\'`)
    params.push(containsLikePattern(filter.code.trim()))
  }
  if (filter?.plateName?.trim()) {
    conditions.push(`po.plate_name ILIKE $${n++} ESCAPE '\\'`)
    params.push(containsLikePattern(filter.plateName.trim()))
  }
  if (filter?.q?.trim() && filter.field) {
    const q = filter.q.trim()
    if (filter.field === 'code') {
      conditions.push(`po.code ILIKE $${n++} ESCAPE '\\'`)
      params.push(containsLikePattern(q))
    } else if (filter.field === 'plate_name') {
      conditions.push(`po.plate_name ILIKE $${n++} ESCAPE '\\'`)
      params.push(containsLikePattern(q))
    } else if (filter.field === 'order_date') {
      conditions.push(`po.order_date = $${n++}::date`)
      params.push(q)
    }
  }

  if (filter?.orderId) { conditions.push(`po.order_id = $${n++}`); params.push(filter.orderId) }
  if (filter?.productId) { conditions.push(`po.product_id = $${n++}`); params.push(filter.productId) }
  if (filter?.status) { conditions.push(`po.status = $${n++}`); params.push(filter.status) }
  if (filter?.source) { conditions.push(`po.source = $${n++}`); params.push(filter.source) }
  if (filter?.unlinked) conditions.push(`po.order_id IS NULL AND po.status <> 'cancelled'`)
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
  const r = await query<PaperOrderRow>(
    `SELECT ${LIST_COLS}
     FROM erp.paper_orders po
     LEFT JOIN erp.customers c ON c.id = po.customer_id
     LEFT JOIN erp.orders o ON o.id = po.order_id
     LEFT JOIN erp.products pr ON pr.id = po.product_id
     LEFT JOIN erp.suppliers sup ON sup.id = po.supplier_id
     ${where}
     ORDER BY po.order_date DESC NULLS LAST, po.created_at DESC
     LIMIT 500`,
    params,
  )
  return r.rows.map((row) => rowToPaperOrder(row, user.role === 'admin'))
}

export async function getPaperOrder(id: string): Promise<PaperOrder | null> {
  const user = await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const r = await query<PaperOrderRow>(
    `SELECT ${LIST_COLS}
     FROM erp.paper_orders po
     LEFT JOIN erp.customers c ON c.id = po.customer_id
     LEFT JOIN erp.orders o ON o.id = po.order_id
     LEFT JOIN erp.products pr ON pr.id = po.product_id
     LEFT JOIN erp.suppliers sup ON sup.id = po.supplier_id
     WHERE po.id = $1`,
    [id],
  )
  return r.rows.length === 0 ? null : rowToPaperOrder(r.rows[0], user.role === 'admin')
}

export async function resolveCustomerByPlateName(
  plateName: string,
): Promise<{ customerId: string | null; customerName: string | null; matchedPrefix: string | null }> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const plate = plateName.trim()
  if (!plate) return { customerId: null, customerName: null, matchedPrefix: null }
  const r = await query<{ customer_id: string; customer_name: string; prefix: string }>(
    `SELECT r.customer_id, c.name::text AS customer_name, r.prefix::text AS prefix
     FROM erp.paper_customer_prefix_rules r
     JOIN erp.customers c ON c.id = r.customer_id
     WHERE $1 ILIKE replace(replace(replace(r.prefix, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%' ESCAPE '\\'
     ORDER BY length(r.prefix) DESC, r.priority DESC
     LIMIT 1`,
    [plate],
  )
  if (r.rows.length === 0) {
    return { customerId: null, customerName: null, matchedPrefix: null }
  }
  const row = r.rows[0]
  return {
    customerId: row.customer_id,
    customerName: row.customer_name,
    matchedPrefix: row.prefix,
  }
}

export type PaperOrderMutationResult =
  | { ok: true; paperOrder: PaperOrder }
  | { ok: false; errors: Array<{ path: string[]; message: string }> }


/**
 * 表单字段口径（2026-12-20）：开数服务端按备纸/裁切尺寸重算；
 * 订纸总数量 = 印刷数量 + 生产放数 + 调机数量，三项齐全时校验对账；
 * 旧「损耗」waste_quantity 仅兼容保留，表单不再展示编辑。
 */
function normalizePaperOrderFields<T extends z.infer<typeof PaperOrderInputSchema>>(data: T): T {
  const total = paperOrderTotalSheets({
    goodSheets: data.goodSheets ?? null,
    productionWasteSheets: data.productionWasteSheets ?? null,
    debugSheets: data.debugSheets ?? null,
  })
  if (total !== null) {
    if (data.totalSheets != null && data.totalSheets !== total) {
      throw new Error(`订纸总数量对账不一致：印刷数量+生产放数+调机数量=${total}，提交总数量=${data.totalSheets}`)
    }
    if (data.paperTotal != null && data.paperTotal !== total) {
      throw new Error(`订纸总数量对账不一致：印刷数量+生产放数+调机数量=${total}，提交纸张总数=${data.paperTotal}`)
    }
  }
  return {
    ...data,
    imposition: paperOpenCountValue(data.sheetSize, data.cutSize),
    totalSheets: total ?? data.totalSheets ?? null,
    paperTotal: total ?? data.paperTotal ?? null,
    printQuantity: data.goodSheets != null ? String(data.goodSheets) : data.printQuantity ?? null,
  }
}

export async function createPaperOrder(input: PaperOrderInput): Promise<PaperOrderMutationResult> {
  const user = await requireUser()
  const parsed = PaperOrderInputSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => ({ path: i.path.map(String), message: i.message })),
    }
  }
  let data: z.infer<typeof PaperOrderInputSchema>
  try { data = normalizePaperOrderFields(parsed.data) } catch (e) { return { ok: false, errors: [{ path: ['totalSheets'], message: (e as Error).message }] } }
  const orderDate = data.orderDate?.trim() || new Date().toISOString().slice(0, 10)

  try {
    const paperOrder = await withTransaction(async (client) => {
      const datePrefix = orderDate.replace(/-/g, '')
      // 同日编号串行化：事务级咨询锁防并发同号；序号按数值取最大
      // （旧文本排序 -9 > -10，当日第 10 张起稳定撞唯一键）
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `paper_orders:${datePrefix}`,
      ])
      const maxR = await client.query<{ code: string }>(
        `SELECT code::text FROM erp.paper_orders
         WHERE code ~ ('^' || $1 || '-[0-9]+$')`,
        [datePrefix],
      )
      const seq = nextPaperOrderSeq(maxR.rows.map((r) => r.code), datePrefix)
      const code = `${datePrefix}-${seq}`

      const ins = await client.query<PaperOrderRow>(
        `INSERT INTO erp.paper_orders (
           code, plate_name, front_plates, back_plates, paper_name, paper_weight_gsm,
           sheet_size, cut_size, imposition, print_quantity, waste_quantity, color_count,
           delivery_date, surface_treatment, reference_sample, order_date, paper_total,
           thickness_note, customer_id, customer_match_rule, created_by, source, status,
           print_sheets, waste_sheets, good_sheets, production_waste_sheets, debug_sheets, total_sheets, paper_weight_kg, paper_reams, order_quantity_sheets, order_reams, imposition_cols, imposition_rows, actual_cards_per_impression, blank_cards_per_impression, reel_width_mm, cut_length_mm, grain_direction, rotate90
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::date,$14,$15,$16::date,$17,$18,$19,$20,$21,'manual','draft',
           $22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39
         )
         RETURNING id, code, plate_name, front_plates, back_plates, paper_name,
           paper_weight_gsm, sheet_size, cut_size, imposition, print_quantity,
           waste_quantity, color_count, delivery_date::text, surface_treatment,
           reference_sample, order_date::text, paper_total, thickness_note,
           customer_id, NULL AS customer_name, customer_match_rule, created_at,
           source, status, is_stale,
           print_sheets, waste_sheets,
           good_sheets, production_waste_sheets, debug_sheets, total_sheets,
           paper_weight_kg::text AS paper_weight_kg,
           paper_reams::text AS paper_reams, order_quantity_sheets,
           order_reams, imposition_cols, imposition_rows,
           actual_cards_per_impression, blank_cards_per_impression,
           reel_width_mm::text AS reel_width_mm,
           cut_length_mm::text AS cut_length_mm, grain_direction, rotate90`,
        [
          code,
          data.plateName,
          data.frontPlates ?? null,
          data.backPlates ?? null,
          data.paperName,
          data.paperWeightGsm ?? null,
          data.sheetSize ?? null,
          data.cutSize ?? null,
          data.imposition ?? null,
          data.printQuantity ?? null,
          data.wasteQuantity ?? null,
          data.colorCount ?? null,
          data.deliveryDate || null,
          data.surfaceTreatment ?? null,
          data.referenceSample ?? null,
          orderDate,
          data.paperTotal ?? null,
          data.thicknessNote ?? null,
          data.customerId,
          'manual',
          user.id,
          data.goodSheets ?? null,
          data.goodSheets == null && data.productionWasteSheets == null && data.debugSheets == null
            ? null
            : (data.productionWasteSheets ?? 0) + (data.debugSheets ?? 0),
          data.goodSheets ?? null, data.productionWasteSheets ?? null, data.debugSheets ?? null, data.totalSheets ?? null, data.paperWeightKg ?? null, data.paperReams ?? null, data.orderQuantitySheets ?? null, data.orderReams ?? null, data.impositionCols ?? null, data.impositionRows ?? null, data.actualCardsPerImpression ?? null, data.blankCardsPerImpression ?? null, data.reelWidthMm ?? null, data.cutLengthMm ?? null, data.grainDirection ?? null, data.rotate90 ?? null,
        ],
      )

      await touchDictionaryBatch(
        [
          { groupKey: 'paper_order.paper_name', value: data.paperName },
          ...(data.surfaceTreatment
            ? [{ groupKey: 'paper_order.surface_treatment', value: data.surfaceTreatment }]
            : []),
        ],
        user.id,
      )

      await recordEntityAudit(client, {
        entityType: 'paper_order', entityId: ins.rows[0].id,
        entityLabel: `${code} ${data.plateName}`, action: 'create',
        actorId: user.id, customerId: data.customerId, before: null,
        after: { code, status: 'draft', source: 'manual', paperName: data.paperName, paperTotal: data.paperTotal ?? null },
      })
      const row = ins.rows[0]
      const cust = await client.query<{ name: string }>(
        'SELECT name::text FROM erp.customers WHERE id = $1',
        [data.customerId],
      )
      row.customer_name = cust.rows[0]?.name ?? null
      return rowToPaperOrder(row)
    })
    return { ok: true, paperOrder }
  } catch (e) {
    return { ok: false, errors: [{ path: [], message: friendly(e) }] }
  }
}

export async function updatePaperOrder(input: UpdatePaperOrderInput): Promise<PaperOrderMutationResult> {
  const user = await requireUser()
  const parsed = UpdatePaperOrderSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => ({ path: i.path.map(String), message: i.message })),
    }
  }
  let data: z.infer<typeof UpdatePaperOrderSchema>
  try { data = normalizePaperOrderFields(parsed.data) } catch (e) { return { ok: false, errors: [{ path: ['totalSheets'], message: (e as Error).message }] } }
  const orderDate = data.orderDate?.trim() || null
  try {
    const paperOrder = await withTransaction(async (client) => {
      const cur = await client.query<{ code: string; status: string; source: string; order_id: string | null; paper_name: string | null; paper_total: number | null; waste_quantity: string | null }>(
        `SELECT code, status, source, order_id, paper_name, paper_total, waste_quantity
         FROM erp.paper_orders WHERE id = $1 FOR UPDATE`,
        [data.id],
      )
      if (!cur.rows.length) throw new Error('工单不存在')
      const before = cur.rows[0]
      if (before.status === 'ordered') throw new Error('订纸工单已下单，不能再修改；如需调整请取消后重建或联系管理员核对')
      if (before.status === 'cancelled') throw new Error('订纸工单已取消，不能修改')
      if (before.status === 'confirmed' && user.role !== 'admin') {
        throw new Error('已确认订纸工单仅管理员可修改')
      }
      const r = await client.query<PaperOrderRow>(
        `UPDATE erp.paper_orders SET
           plate_name = $2, front_plates = $3, back_plates = $4,
           paper_name = $5, paper_weight_gsm = $6, sheet_size = $7,
           cut_size = $8, imposition = $9, print_quantity = $10,
           waste_quantity = $11, color_count = $12, delivery_date = $13::date,
           surface_treatment = $14, reference_sample = $15,
           order_date = $16::date, paper_total = $17, thickness_note = $18,
           customer_id = $19, customer_match_rule = 'manual',
           source = CASE WHEN status = 'draft' AND source <> 'manual_link' THEN 'manual' ELSE source END,
           is_stale = false, stale_reason = NULL,
           print_sheets = $20, waste_sheets = $21,
           good_sheets = $22, production_waste_sheets = $23,
           debug_sheets = $24, total_sheets = $25, paper_weight_kg = $26,
           paper_reams = $27, order_quantity_sheets = $28, order_reams = $29,
           imposition_cols = $30, imposition_rows = $31,
           actual_cards_per_impression = $32,
           blank_cards_per_impression = $33, reel_width_mm = $34,
           cut_length_mm = $35, grain_direction = $36, rotate90 = $37
         WHERE id = $1
         RETURNING id, code, plate_name, front_plates, back_plates, paper_name,
           paper_weight_gsm, sheet_size, cut_size, imposition, print_quantity,
           waste_quantity, color_count, delivery_date::text, surface_treatment,
           reference_sample, order_date::text, paper_total, thickness_note,
           customer_id, NULL AS customer_name, customer_match_rule, created_at,
           order_id, NULL AS order_code, order_line_id, product_id,
           NULL AS product_name, component_id, supplier_id,
           NULL AS supplier_name, source, status, generation_basis,
           card_snapshot, candidate_options, selected_candidate_id, is_stale,
           stale_reason, order_sets, cards_per_set, total_cards::text AS total_cards,
           print_sheets, waste_sheets,
           good_sheets, production_waste_sheets, debug_sheets, total_sheets,
           paper_weight_kg::text AS paper_weight_kg,
           paper_reams::text AS paper_reams, order_quantity_sheets,
           order_reams, imposition_cols, imposition_rows,
           actual_cards_per_impression, blank_cards_per_impression,
           reel_width_mm::text AS reel_width_mm,
           cut_length_mm::text AS cut_length_mm, grain_direction, rotate90,
           estimated_cost_cents::text AS estimated_cost_cents,
           paper_cost_cents::text AS paper_cost_cents`,
        [
          data.id, data.plateName, data.frontPlates ?? null,
          data.backPlates ?? null, data.paperName, data.paperWeightGsm ?? null,
          data.sheetSize ?? null, data.cutSize ?? null, data.imposition ?? null,
          data.printQuantity ?? null, before.waste_quantity ?? data.wasteQuantity ?? null,
          data.colorCount ?? null, data.deliveryDate || null,
          data.surfaceTreatment ?? null, data.referenceSample ?? null,
          orderDate, data.paperTotal ?? null, data.thicknessNote ?? null,
          data.customerId,
          data.goodSheets ?? null,
          data.goodSheets == null && data.productionWasteSheets == null && data.debugSheets == null
            ? null
            : (data.productionWasteSheets ?? 0) + (data.debugSheets ?? 0),
          data.goodSheets ?? null, data.productionWasteSheets ?? null, data.debugSheets ?? null, data.totalSheets ?? null, data.paperWeightKg ?? null, data.paperReams ?? null, data.orderQuantitySheets ?? null, data.orderReams ?? null, data.impositionCols ?? null, data.impositionRows ?? null, data.actualCardsPerImpression ?? null, data.blankCardsPerImpression ?? null, data.reelWidthMm ?? null, data.cutLengthMm ?? null, data.grainDirection ?? null, data.rotate90 ?? null,
        ],
      )
      await recordEntityAudit(client, {
        entityType: 'paper_order', entityId: data.id,
        entityLabel: `${before.code} ${data.plateName}`, action: 'update',
        actorId: user.id, orderId: before.order_id, customerId: data.customerId,
        before: { paperName: before.paper_name, paperTotal: before.paper_total, source: before.source },
        after: { paperName: data.paperName, paperTotal: data.paperTotal ?? null, source: before.status === 'draft' && before.source !== 'manual_link' ? 'manual' : before.source },
      })
      const row = r.rows[0]
      const cust = await client.query<{ name: string }>(
        'SELECT name::text FROM erp.customers WHERE id = $1', [data.customerId],
      )
      row.customer_name = cust.rows[0]?.name ?? null
      return rowToPaperOrder(row, user.role === 'admin')
    })
    await touchDictionaryBatch(
      [
        { groupKey: 'paper_order.paper_name', value: data.paperName },
        ...(data.surfaceTreatment
          ? [{ groupKey: 'paper_order.surface_treatment', value: data.surfaceTreatment }]
          : []),
      ],
      user.id,
    )
    return { ok: true, paperOrder }
  } catch (e) {
    const msg = (e as Error).message ?? ''
    if (/已下单|已取消|仅管理员|工单不存在/.test(msg)) {
      return { ok: false, errors: [{ path: [], message: msg }] }
    }
    return { ok: false, errors: [{ path: [], message: friendly(e) }] }
  }
}

/** 状态流转：确认/下单仅管理员（涉及成本）；取消草稿 staff 可、已确认仅管理员。 */
export async function transitionPaperOrder(input: {
  id: string
  to: PaperOrderStatus
}): Promise<PaperOrderMutationResult> {
  const user = await requireUser()
  try {
    const paperOrder = await withTransaction(async (client) => {
      const cur = await client.query<{ code: string; status: PaperOrderStatus; order_id: string | null; customer_id: string | null; is_stale: boolean }>(
        `SELECT code, status, order_id, customer_id, is_stale
         FROM erp.paper_orders WHERE id = $1 FOR UPDATE`,
        [input.id],
      )
      if (!cur.rows.length) throw new Error('工单不存在')
      const before = cur.rows[0]
      if (!canTransitionPaperOrder(before.status, input.to)) {
        throw new Error(`订纸工单当前状态不允许变更为目标状态`)
      }
      if ((input.to === 'confirmed' || input.to === 'ordered') && user.role !== 'admin') {
        throw new Error('确认/下单订纸工单仅管理员可执行')
      }
      if (input.to === 'cancelled' && before.status !== 'draft' && user.role !== 'admin') {
        throw new Error('取消已确认订纸工单仅管理员可执行')
      }
      if (input.to === 'confirmed' && before.is_stale) {
        throw new Error('工单已过期（订单卡牌已变化），请先重新生成或手工核对后再确认')
      }
      const r = await client.query<PaperOrderRow>(
        `UPDATE erp.paper_orders SET
           status = $2,
           confirmed_at = CASE WHEN $2 = 'confirmed' THEN now() ELSE confirmed_at END,
           confirmed_by = CASE WHEN $2 = 'confirmed' THEN $3::uuid ELSE confirmed_by END,
           ordered_at = CASE WHEN $2 = 'ordered' THEN now() ELSE ordered_at END,
           ordered_by = CASE WHEN $2 = 'ordered' THEN $3::uuid ELSE ordered_by END
         WHERE id = $1
         RETURNING id, code, plate_name, front_plates, back_plates, paper_name,
           paper_weight_gsm, sheet_size, cut_size, imposition, print_quantity,
           waste_quantity, color_count, delivery_date::text, surface_treatment,
           reference_sample, order_date::text, paper_total, thickness_note,
           customer_id, NULL AS customer_name, customer_match_rule, created_at,
           order_id, NULL AS order_code, order_line_id, product_id,
           NULL AS product_name, component_id, supplier_id,
           NULL AS supplier_name, source, status, generation_basis,
           card_snapshot, candidate_options, selected_candidate_id, is_stale,
           stale_reason, order_sets, cards_per_set, total_cards::text AS total_cards,
           print_sheets, waste_sheets,
           good_sheets, production_waste_sheets, debug_sheets, total_sheets,
           paper_weight_kg::text AS paper_weight_kg,
           paper_reams::text AS paper_reams, order_quantity_sheets,
           order_reams, imposition_cols, imposition_rows,
           actual_cards_per_impression, blank_cards_per_impression,
           reel_width_mm::text AS reel_width_mm,
           cut_length_mm::text AS cut_length_mm, grain_direction, rotate90,
           estimated_cost_cents::text AS estimated_cost_cents,
           paper_cost_cents::text AS paper_cost_cents`,
        [input.id, input.to, user.id],
      )
      if (input.to === 'cancelled') {
        await client.query(
          `DELETE FROM erp.paper_order_card_links WHERE paper_order_id = $1`,
          [input.id],
        )
      }
      await recordEntityAudit(client, {
        entityType: 'paper_order', entityId: input.id,
        entityLabel: before.code,
        action: input.to === 'confirmed' ? 'confirm' : 'status',
        actorId: user.id, orderId: before.order_id,
        customerId: before.customer_id,
        before: { status: before.status }, after: { status: input.to },
      })
      return rowToPaperOrder(r.rows[0], user.role === 'admin')
    })
    return { ok: true, paperOrder }
  } catch (e) {
    const msg = (e as Error).message ?? ''
    if (/不允许|仅管理员|已过期|工单不存在/.test(msg)) {
      return { ok: false, errors: [{ path: [], message: msg }] }
    }
    return { ok: false, errors: [{ path: [], message: friendly(e) }] }
  }
}

/** 草稿工单切换候选方案（历史/成本计算）；服务端按快照候选重算字段。 */
export async function selectPaperOrderCandidate(input: {
  id: string
  candidateId: string
}): Promise<PaperOrderMutationResult> {
  const user = await requireUser()
  try {
    const paperOrder = await withTransaction(async (client) => {
      const cur = await client.query<{
        code: string; status: string; order_id: string | null
        customer_id: string | null; waste_quantity: string | null; candidate_options: PaperCandidate[]
        selected_candidate_id: string | null
      }>(
        `SELECT code, status, order_id, customer_id, waste_quantity, candidate_options,
                selected_candidate_id
         FROM erp.paper_orders WHERE id = $1 FOR UPDATE`,
        [input.id],
      )
      if (!cur.rows.length) throw new Error('工单不存在')
      const before = cur.rows[0]
      if (before.status !== 'draft') throw new Error('只有草稿订纸工单可以切换候选方案')
      const cand = (before.candidate_options ?? []).find((c) => c.id === input.candidateId)
      if (!cand) throw new Error('候选方案不存在，请重新生成工单')
      const r = await client.query<PaperOrderRow>(
        `UPDATE erp.paper_orders SET
           plate_name = COALESCE($2, plate_name), front_plates = $3,
           back_plates = $4, paper_name = COALESCE($5, paper_name),
           paper_weight_gsm = $6, sheet_size = $7, cut_size = $8,
           imposition = $9, print_quantity = $10, waste_quantity = $11,
           color_count = $12, surface_treatment = $13, paper_total = $14,
           supplier_id = $15, source = $16, selected_candidate_id = $17,
           print_sheets = $18, waste_sheets = $19,
           estimated_cost_cents = $20, paper_cost_cents = $21,
           good_sheets = $22, production_waste_sheets = $23,
           debug_sheets = $24, total_sheets = $25, paper_weight_kg = $26,
           paper_reams = $27, order_quantity_sheets = $28, order_reams = $29,
           imposition_cols = $30, imposition_rows = $31,
           actual_cards_per_impression = $32,
           blank_cards_per_impression = $33, reel_width_mm = $34,
           cut_length_mm = $35, grain_direction = $36, rotate90 = $37,
           is_stale = false, stale_reason = NULL
         WHERE id = $1
         RETURNING id, code, plate_name, front_plates, back_plates, paper_name,
           paper_weight_gsm, sheet_size, cut_size, imposition, print_quantity,
           waste_quantity, color_count, delivery_date::text, surface_treatment,
           reference_sample, order_date::text, paper_total, thickness_note,
           customer_id, NULL AS customer_name, customer_match_rule, created_at,
           order_id, NULL AS order_code, order_line_id, product_id,
           NULL AS product_name, component_id, supplier_id,
           NULL AS supplier_name, source, status, generation_basis,
           card_snapshot, candidate_options, selected_candidate_id, is_stale,
           stale_reason, order_sets, cards_per_set, total_cards::text AS total_cards,
           print_sheets, waste_sheets,
           good_sheets, production_waste_sheets, debug_sheets, total_sheets,
           paper_weight_kg::text AS paper_weight_kg,
           paper_reams::text AS paper_reams, order_quantity_sheets,
           order_reams, imposition_cols, imposition_rows,
           actual_cards_per_impression, blank_cards_per_impression,
           reel_width_mm::text AS reel_width_mm,
           cut_length_mm::text AS cut_length_mm, grain_direction, rotate90,
           estimated_cost_cents::text AS estimated_cost_cents,
           paper_cost_cents::text AS paper_cost_cents`,
        [
          input.id, cand.plateName, cand.frontPlates, cand.backPlates,
          cand.paperName, cand.paperWeightGsm, cand.sheetSize, cand.cutSize,
          cand.imposition,
          cand.printSheets != null ? String(cand.printSheets) : null,
          before.waste_quantity ?? null,
          cand.colorCount, cand.surfaceTreatment, cand.paperTotal,
          cand.supplierId, cand.source, cand.id, cand.printSheets,
          cand.wasteSheets, cand.estimatedCostCents, cand.paperCostCents,
          cand.goodSheets ?? null, cand.productionWasteSheets ?? null, cand.debugSheets ?? null, cand.totalSheets ?? null, cand.paperWeightKg ?? null, cand.paperReams ?? null, cand.orderQuantitySheets ?? null, cand.orderReams ?? null, cand.impositionCols ?? null, cand.impositionRows ?? null, cand.actualCardsPerImpression ?? null, cand.blankCardsPerImpression ?? null, cand.reelWidthMm ?? null, cand.cutLengthMm ?? null, cand.grainDirection ?? null, cand.rotate90 ?? null,
        ],
      )
      await recordEntityAudit(client, {
        entityType: 'paper_order', entityId: input.id,
        entityLabel: before.code, action: 'update', actorId: user.id,
        orderId: before.order_id, customerId: before.customer_id,
        before: { selectedCandidateId: before.selected_candidate_id },
        after: { selectedCandidateId: cand.id, basis: cand.basis },
      })
      return rowToPaperOrder(r.rows[0], user.role === 'admin')
    })
    return { ok: true, paperOrder }
  } catch (e) {
    const msg = (e as Error).message ?? ''
    if (/只有草稿|候选方案不存在|工单不存在/.test(msg)) {
      return { ok: false, errors: [{ path: [], message: msg }] }
    }
    return { ok: false, errors: [{ path: [], message: friendly(e) }] }
  }
}

export async function listPaperCustomerPrefixRules(): Promise<PaperCustomerPrefixRule[]> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const r = await query<{
    id: string
    prefix: string
    customer_id: string
    customer_name: string
    customer_code: string
    priority: number
    notes: string | null
  }>(
    `SELECT r.id, r.prefix::text, r.customer_id, c.name::text AS customer_name,
            c.code::text AS customer_code, r.priority, r.notes
     FROM erp.paper_customer_prefix_rules r
     JOIN erp.customers c ON c.id = r.customer_id
     ORDER BY length(r.prefix) DESC, r.priority DESC, r.prefix`,
  )
  return r.rows.map((row) => ({
    id: row.id,
    prefix: row.prefix,
    customerId: row.customer_id,
    customerName: row.customer_name,
    customerCode: row.customer_code,
    priority: row.priority,
    notes: row.notes,
  }))
}

export type PrefixRuleMutationResult =
  | { ok: true; rule: PaperCustomerPrefixRule }
  | { ok: false; errors: Array<{ path: string[]; message: string }> }

export async function createPaperCustomerPrefixRule(
  input: z.input<typeof PrefixRuleSchema>,
): Promise<PrefixRuleMutationResult> {
  await requireUser()
  const parsed = PrefixRuleSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => ({ path: i.path.map(String), message: i.message })),
    }
  }
  const data = parsed.data
  try {
    const r = await query<{
      id: string
      prefix: string
      customer_id: string
      customer_name: string
      customer_code: string
      priority: number
      notes: string | null
    }>(
      `INSERT INTO erp.paper_customer_prefix_rules (prefix, customer_id, priority, notes)
       VALUES ($1, $2, $3, $4)
       RETURNING id, prefix::text, customer_id,
         (SELECT name::text FROM erp.customers WHERE id = $2) AS customer_name,
         (SELECT code::text FROM erp.customers WHERE id = $2) AS customer_code,
         priority, notes`,
      [data.prefix, data.customerId, data.priority, data.notes ?? null],
    )
    const row = r.rows[0]
    return {
      ok: true,
      rule: {
        id: row.id,
        prefix: row.prefix,
        customerId: row.customer_id,
        customerName: row.customer_name,
        customerCode: row.customer_code,
        priority: row.priority,
        notes: row.notes,
      },
    }
  } catch (e) {
    const msg = (e as { message?: string }).message ?? ''
    if (msg.includes('paper_customer_prefix_rules_prefix_unique')) {
      return { ok: false, errors: [{ path: ['prefix'], message: '该前缀规则已存在' }] }
    }
    return { ok: false, errors: [{ path: [], message: friendly(e) }] }
  }
}

export async function deletePaperCustomerPrefixRule(id: string): Promise<{ ok: boolean; error?: string }> {
  await requireUser()
  try {
    const r = await query('DELETE FROM erp.paper_customer_prefix_rules WHERE id = $1', [id])
    return { ok: (r.rowCount ?? 0) > 0, error: r.rowCount === 0 ? '规则不存在' : undefined }
  } catch (e) {
    return { ok: false, error: friendly(e) }
  }
}

function friendly(e: unknown): string {
  const msg = (e as { message?: string }).message ?? String(e)
  if (msg.includes('paper_orders_code_key')) return '工单编号已存在'
  const requestId = logServerError('paper-orders', e)
  return genericActionError(requestId)
}
