'use server'

import { z } from 'zod'

import { optionalDateString } from '@/lib/date-input'
import { nextPaperOrderSeq } from '@/lib/db-audit-batch1'
import { query, withTransaction } from '@/lib/db'
import { containsLikePattern } from '@/lib/like-pattern'
import { logServerError, genericActionError } from '@/lib/server-errors'

import { requireUser } from './auth'
import { touchDictionaryBatch } from './dictionary'

export type PaperType = {
  id: string
  name: string
  weightGsm: number | null
  thicknessMm: number | null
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
}

const LIST_COLS = `
  po.id, po.code, po.plate_name, po.front_plates, po.back_plates, po.paper_name,
  po.paper_weight_gsm, po.sheet_size, po.cut_size, po.imposition, po.print_quantity,
  po.waste_quantity, po.color_count, po.delivery_date::text, po.surface_treatment,
  po.reference_sample, po.order_date::text, po.paper_total, po.thickness_note,
  po.customer_id, c.name AS customer_name, po.customer_match_rule, po.created_at
`

function rowToPaperOrder(row: PaperOrderRow): PaperOrder {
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
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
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

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
  const r = await query<PaperOrderRow>(
    `SELECT ${LIST_COLS}
     FROM erp.paper_orders po
     LEFT JOIN erp.customers c ON c.id = po.customer_id
     ${where}
     ORDER BY po.order_date DESC NULLS LAST, po.created_at DESC
     LIMIT 500`,
    params,
  )
  return r.rows.map(rowToPaperOrder)
}

export async function getPaperOrder(id: string): Promise<PaperOrder | null> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const r = await query<PaperOrderRow>(
    `SELECT ${LIST_COLS}
     FROM erp.paper_orders po
     LEFT JOIN erp.customers c ON c.id = po.customer_id
     WHERE po.id = $1`,
    [id],
  )
  return r.rows.length === 0 ? null : rowToPaperOrder(r.rows[0])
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

export async function createPaperOrder(input: PaperOrderInput): Promise<PaperOrderMutationResult> {
  const user = await requireUser()
  const parsed = PaperOrderInputSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => ({ path: i.path.map(String), message: i.message })),
    }
  }
  const data = parsed.data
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
           thickness_note, customer_id, customer_match_rule, created_by
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::date,$14,$15,$16::date,$17,$18,$19,$20,$21
         )
         RETURNING id, code, plate_name, front_plates, back_plates, paper_name,
           paper_weight_gsm, sheet_size, cut_size, imposition, print_quantity,
           waste_quantity, color_count, delivery_date::text, surface_treatment,
           reference_sample, order_date::text, paper_total, thickness_note,
           customer_id, NULL AS customer_name, customer_match_rule, created_at`,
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
  const data = parsed.data
  const orderDate = data.orderDate?.trim() || null

  try {
    const r = await query<PaperOrderRow>(
      `UPDATE erp.paper_orders SET
         plate_name = $2,
         front_plates = $3,
         back_plates = $4,
         paper_name = $5,
         paper_weight_gsm = $6,
         sheet_size = $7,
         cut_size = $8,
         imposition = $9,
         print_quantity = $10,
         waste_quantity = $11,
         color_count = $12,
         delivery_date = $13::date,
         surface_treatment = $14,
         reference_sample = $15,
         order_date = $16::date,
         paper_total = $17,
         thickness_note = $18,
         customer_id = $19,
         customer_match_rule = 'manual'
       WHERE id = $1
       RETURNING id, code, plate_name, front_plates, back_plates, paper_name,
         paper_weight_gsm, sheet_size, cut_size, imposition, print_quantity,
         waste_quantity, color_count, delivery_date::text, surface_treatment,
         reference_sample, order_date::text, paper_total, thickness_note,
         customer_id, NULL AS customer_name, customer_match_rule, created_at`,
      [
        data.id,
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
      ],
    )
    if (r.rows.length === 0) {
      return { ok: false, errors: [{ path: ['id'], message: '工单不存在' }] }
    }

    await touchDictionaryBatch(
      [
        { groupKey: 'paper_order.paper_name', value: data.paperName },
        ...(data.surfaceTreatment
          ? [{ groupKey: 'paper_order.surface_treatment', value: data.surfaceTreatment }]
          : []),
      ],
      user.id,
    )

    const row = r.rows[0]
    const cust = await query<{ name: string }>('SELECT name::text FROM erp.customers WHERE id = $1', [
      data.customerId,
    ])
    row.customer_name = cust.rows[0]?.name ?? null
    return { ok: true, paperOrder: rowToPaperOrder(row) }
  } catch (e) {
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
