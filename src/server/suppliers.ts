'use server'

import { z } from 'zod'

import { query, withTransaction } from '@/lib/db'
import { recordEntityAudit } from './entity-audit'
import { normalizeTaxRegistrationNo } from '@/lib/db-audit-batch1'
import { logServerError, genericActionError } from '@/lib/server-errors'
import {
  SUPPLIER_CATEGORIES,
  type Supplier,
  type SupplierCategory,
} from '@/server/supplier-meta'

import { getAdminUser, requireUser } from './auth'

const NewSupplierSchema = z.object({
  code: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(200),
  category: z.enum(SUPPLIER_CATEGORIES as [SupplierCategory, ...SupplierCategory[]]),
  taxRegistrationNo: z
    .string()
    .trim()
    .max(100)
    .optional()
    .nullable()
    .transform((v) => normalizeTaxRegistrationNo(v)),
  contactPerson: z.string().trim().max(100).optional().nullable(),
  phone: z.string().trim().max(50).optional().nullable(),
  email: z.string().trim().email().max(200).optional().nullable().or(z.literal('')),
  country: z.string().trim().max(100).optional().nullable(),
  capabilities: z.array(z.string().trim().min(1)).optional().nullable(),
  rating: z.number().int().min(1).max(5).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
})

const UpdateSupplierSchema = NewSupplierSchema.partial().extend({
  id: z.string().uuid(),
})

export type NewSupplierInput = z.input<typeof NewSupplierSchema>
export type UpdateSupplierInput = z.input<typeof UpdateSupplierSchema>

type Row = {
  id: string
  code: string
  name: string
  category: SupplierCategory
  tax_registration_no: string | null
  contact_person: string | null
  phone: string | null
  email: string | null
  country: string | null
  capabilities: string[] | null
  rating: number | null
  active: boolean
  notes: string | null
  created_at: string
}

function rowToSupplier(row: Row): Supplier {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    category: row.category,
    taxRegistrationNo: row.tax_registration_no,
    contactPerson: row.contact_person,
    phone: row.phone,
    email: row.email,
    country: row.country,
    capabilities: row.capabilities ?? [],
    rating: row.rating,
    active: row.active,
    notes: row.notes,
    createdAt: row.created_at,
  }
}

const ALL_COLS = `id, code, name, category::text, tax_registration_no, contact_person, phone, email, country,
                  capabilities, rating, active, notes, created_at`

export async function listSuppliers(opts?: {
  category?: SupplierCategory
  activeOnly?: boolean
}): Promise<Supplier[]> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const where: string[] = []
  const params: unknown[] = []
  if (opts?.activeOnly !== false) where.push('active = true')
  if (opts?.category) {
    params.push(opts.category)
    where.push(`category = $${params.length}::erp.supplier_category`)
  }
  const sql = `
    SELECT ${ALL_COLS}
    FROM erp.suppliers
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY active DESC, rating DESC NULLS LAST, name ASC
  `
  const r = await query<Row>(sql, params)
  return r.rows.map(rowToSupplier)
}

export async function getSupplier(id: string): Promise<Supplier | null> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const r = await query<Row>(`SELECT ${ALL_COLS} FROM erp.suppliers WHERE id = $1`, [id])
  return r.rows.length === 0 ? null : rowToSupplier(r.rows[0])
}

export type SupplierMutationResult =
  | { ok: true; supplier: Supplier }
  | { ok: false; errors: Array<{ path: string[]; message: string }> }


/** 税号归一化唯一：发票按税号匹配供应商，重复会任意选一家。 */
async function taxNoConflict(
  taxRegistrationNo: string | null,
  excludeId?: string,
): Promise<boolean> {
  if (!taxRegistrationNo) return false
  const r = await query<{ id: string }>(
    `SELECT id FROM erp.suppliers
     WHERE upper(regexp_replace(COALESCE(tax_registration_no, ''), '[\s-]', '', 'g')) = $1
       AND ($2::uuid IS NULL OR id <> $2)
     LIMIT 1`,
    [taxRegistrationNo, excludeId ?? null],
  )
  return r.rows.length > 0
}

export async function createSupplier(input: NewSupplierInput): Promise<SupplierMutationResult> {
  const user = await requireUser()
  const parsed = NewSupplierSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => ({ path: i.path.map(String), message: i.message })),
    }
  }
  const data = parsed.data
  if (await taxNoConflict(data.taxRegistrationNo)) {
    return {
      ok: false,
      errors: [{ path: ['taxRegistrationNo'], message: '该税号已被其他供应商使用，税号须唯一（发票按税号匹配供应商）' }],
    }
  }
  try {
    const supplier = await withTransaction(async (client) => {
      const r = await client.query<Row>(
        `INSERT INTO erp.suppliers
           (code, name, category, tax_registration_no, contact_person, phone, email, country, capabilities, rating, notes)
         VALUES ($1, $2, $3::erp.supplier_category, $4, $5, $6, NULLIF($7,''), $8,
                 COALESCE($9::text[], ARRAY[]::text[]), $10, $11)
         RETURNING ${ALL_COLS}`,
        [
          data.code,
          data.name,
          data.category,
          data.taxRegistrationNo ?? null,
          data.contactPerson ?? null,
          data.phone ?? null,
          data.email ?? null,
          data.country ?? null,
          data.capabilities ?? null,
          data.rating ?? null,
          data.notes ?? null,
        ],
      )
      const created = rowToSupplier(r.rows[0])
      await recordEntityAudit(client, {
        entityType: 'supplier',
        entityId: created.id,
        entityLabel: `${created.code} ${created.name}`,
        action: 'create',
        actorId: user.id,
        before: null,
        after: { ...created },
      })
      return created
    })
    return { ok: true, supplier }
  } catch (e) {
    return { ok: false, errors: [{ path: [], message: friendly(e) }] }
  }
}

export async function updateSupplier(input: UpdateSupplierInput): Promise<SupplierMutationResult> {
  const user = await requireUser()
  const parsed = UpdateSupplierSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => ({ path: i.path.map(String), message: i.message })),
    }
  }
  const { id, ...d } = parsed.data
  if (d.taxRegistrationNo !== undefined && (await taxNoConflict(d.taxRegistrationNo, id))) {
    return {
      ok: false,
      errors: [{ path: ['taxRegistrationNo'], message: '该税号已被其他供应商使用，税号须唯一（发票按税号匹配供应商）' }],
    }
  }
  try {
    const supplier = await withTransaction(async (client) => {
      const cur = await client.query<Row>(
        `SELECT ${ALL_COLS} FROM erp.suppliers WHERE id = $1 FOR UPDATE`,
        [id],
      )
      if (!cur.rows[0]) return null
      const r = await client.query<Row>(
        `UPDATE erp.suppliers SET
         code           = COALESCE($2, code),
         name           = COALESCE($3, name),
         category       = COALESCE($4::erp.supplier_category, category),
         tax_registration_no = COALESCE($5, tax_registration_no),
         contact_person = COALESCE($6, contact_person),
         phone          = COALESCE($7, phone),
         email          = CASE WHEN $8::text IS NULL THEN email
                               WHEN $8::text = '' THEN NULL
                               ELSE $8::citext END,
         country        = COALESCE($9, country),
         capabilities   = COALESCE($10::text[], capabilities),
         rating         = COALESCE($11, rating),
         notes          = COALESCE($12, notes)
         WHERE id = $1
         RETURNING ${ALL_COLS}`,
        [
          id,
          d.code ?? null,
          d.name ?? null,
          d.category ?? null,
          d.taxRegistrationNo ?? null,
          d.contactPerson ?? null,
          d.phone ?? null,
          d.email ?? null,
          d.country ?? null,
          d.capabilities ?? null,
          d.rating ?? null,
          d.notes ?? null,
        ],
      )
      const updated = rowToSupplier(r.rows[0])
      await recordEntityAudit(client, {
        entityType: 'supplier',
        entityId: id,
        entityLabel: `${updated.code} ${updated.name}`,
        action: 'update',
        actorId: user.id,
        before: { ...rowToSupplier(cur.rows[0]) },
        after: { ...updated },
      })
      return updated
    })
    if (!supplier) {
      return { ok: false, errors: [{ path: ['id'], message: '供应商不存在' }] }
    }
    return { ok: true, supplier }
  } catch (e) {
    return { ok: false, errors: [{ path: [], message: friendly(e) }] }
  }
}

export async function archiveSupplier(id: string): Promise<SupplierMutationResult> {
  return setSupplierActive(id, false)
}

export async function restoreSupplier(id: string): Promise<SupplierMutationResult> {
  return setSupplierActive(id, true)
}

async function setSupplierActive(id: string, active: boolean): Promise<SupplierMutationResult> {
  // 归档/恢复供应商仅管理员（新建/编辑仍为 staff 日常操作）
  const admin = await getAdminUser()
  if (!admin) {
    return { ok: false, errors: [{ path: [], message: '需要管理员权限' }] }
  }
  try {
    const supplier = await withTransaction(async (client) => {
      const cur = await client.query<Row>(
        `SELECT ${ALL_COLS} FROM erp.suppliers WHERE id = $1 FOR UPDATE`,
        [id],
      )
      if (!cur.rows[0]) return null
      const r = await client.query<Row>(
        `UPDATE erp.suppliers SET active = $2 WHERE id = $1 RETURNING ${ALL_COLS}`,
        [id, active],
      )
      const updated = rowToSupplier(r.rows[0])
      await recordEntityAudit(client, {
        entityType: 'supplier',
        entityId: id,
        entityLabel: `${updated.code} ${updated.name}`,
        action: active ? 'restore' : 'archive',
        actorId: admin.id,
        before: { active: cur.rows[0].active },
        after: { active },
      })
      return updated
    })
    if (!supplier) {
      return { ok: false, errors: [{ path: ['id'], message: '供应商不存在' }] }
    }
    return { ok: true, supplier }
  } catch (e) {
    return { ok: false, errors: [{ path: [], message: friendly(e) }] }
  }
}

function friendly(e: unknown): string {
  const msg = (e as { message?: string }).message ?? String(e)
  if (msg.includes('suppliers_code_key')) return '供应商编码已存在'
  if (msg.includes('uq_suppliers_tax_registration_no')) return '该税号已被其他供应商使用，税号须唯一'
  const requestId = logServerError('suppliers', e)
  return genericActionError(requestId)
}
