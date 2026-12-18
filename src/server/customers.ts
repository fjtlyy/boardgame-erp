'use server'

import { z } from 'zod'

import { query, withTransaction } from '@/lib/db'
import { recordEntityAudit } from './entity-audit'
import { logServerError, genericActionError } from '@/lib/server-errors'

import { getAdminUser, requireUser } from './auth'

export type Customer = {
  id: string
  code: string
  name: string
  contactPerson: string | null
  phone: string | null
  email: string | null
  country: string | null
  billingAddress: Record<string, unknown>
  notes: string | null
  active: boolean
  createdAt: string
}

const NewCustomerSchema = z.object({
  code: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(200),
  contactPerson: z.string().trim().max(100).optional().nullable(),
  phone: z.string().trim().max(50).optional().nullable(),
  email: z.string().trim().email().max(200).optional().nullable().or(z.literal('')),
  country: z.string().trim().max(100).optional().nullable(),
  billingAddress: z.record(z.string(), z.unknown()).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
})

const UpdateCustomerSchema = NewCustomerSchema.partial().extend({
  id: z.string().uuid(),
})

export type NewCustomerInput = z.input<typeof NewCustomerSchema>
export type UpdateCustomerInput = z.input<typeof UpdateCustomerSchema>

type Row = {
  id: string
  code: string
  name: string
  contact_person: string | null
  phone: string | null
  email: string | null
  country: string | null
  billing_address: Record<string, unknown>
  notes: string | null
  active: boolean
  created_at: string
}

function rowToCustomer(row: Row): Customer {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    contactPerson: row.contact_person,
    phone: row.phone,
    email: row.email,
    country: row.country,
    billingAddress: row.billing_address ?? {},
    notes: row.notes,
    active: row.active,
    createdAt: row.created_at,
  }
}

const ALL_COLS =
  'id, code, name, contact_person, phone, email, country, billing_address, notes, active, created_at'

export async function listCustomers(opts?: { activeOnly?: boolean }): Promise<Customer[]> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const sql = `
    SELECT ${ALL_COLS}
    FROM erp.customers
    ${opts?.activeOnly === false ? '' : 'WHERE active = true'}
    ORDER BY active DESC, created_at DESC
  `
  const r = await query<Row>(sql)
  return r.rows.map(rowToCustomer)
}

export async function getCustomer(id: string): Promise<Customer | null> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const r = await query<Row>(`SELECT ${ALL_COLS} FROM erp.customers WHERE id = $1`, [id])
  return r.rows.length === 0 ? null : rowToCustomer(r.rows[0])
}

export type CustomerMutationResult =
  | { ok: true; customer: Customer }
  | { ok: false; errors: Array<{ path: string[]; message: string }> }

export async function createCustomer(input: NewCustomerInput): Promise<CustomerMutationResult> {
  const user = await requireUser()
  const parsed = NewCustomerSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => ({ path: i.path.map(String), message: i.message })),
    }
  }
  const data = parsed.data
  try {
    const customer = await withTransaction(async (client) => {
      const r = await client.query<Row>(
        `INSERT INTO erp.customers
           (code, name, contact_person, phone, email, country, billing_address, notes)
         VALUES ($1, $2, $3, $4, NULLIF($5,''), $6, COALESCE($7::jsonb, '{}'::jsonb), $8)
         RETURNING ${ALL_COLS}`,
        [
          data.code,
          data.name,
          data.contactPerson ?? null,
          data.phone ?? null,
          data.email ?? null,
          data.country ?? null,
          data.billingAddress ? JSON.stringify(data.billingAddress) : null,
          data.notes ?? null,
        ],
      )
      const created = rowToCustomer(r.rows[0])
      await recordEntityAudit(client, {
        entityType: 'customer',
        entityId: created.id,
        entityLabel: `${created.code} ${created.name}`,
        action: 'create',
        actorId: user.id,
        customerId: created.id,
        before: null,
        after: { ...created },
      })
      return created
    })
    return { ok: true, customer }
  } catch (e) {
    return { ok: false, errors: [{ path: [], message: friendly(e) }] }
  }
}

export async function updateCustomer(input: UpdateCustomerInput): Promise<CustomerMutationResult> {
  const user = await requireUser()
  const parsed = UpdateCustomerSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => ({ path: i.path.map(String), message: i.message })),
    }
  }
  const { id, ...d } = parsed.data
  try {
    const customer = await withTransaction(async (client) => {
      const cur = await client.query<Row>(
        `SELECT ${ALL_COLS} FROM erp.customers WHERE id = $1 FOR UPDATE`,
        [id],
      )
      if (!cur.rows[0]) return null
      const r = await client.query<Row>(
        `UPDATE erp.customers SET
         code            = COALESCE($2, code),
         name            = COALESCE($3, name),
         contact_person  = COALESCE($4, contact_person),
         phone           = COALESCE($5, phone),
         email           = CASE WHEN $6::text IS NULL THEN email
                                WHEN $6::text = '' THEN NULL
                                ELSE $6::citext END,
         country         = COALESCE($7, country),
         billing_address = COALESCE($8::jsonb, billing_address),
         notes           = COALESCE($9, notes)
         WHERE id = $1
         RETURNING ${ALL_COLS}`,
        [
          id,
          d.code ?? null,
          d.name ?? null,
          d.contactPerson ?? null,
          d.phone ?? null,
          d.email ?? null,
          d.country ?? null,
          d.billingAddress ? JSON.stringify(d.billingAddress) : null,
          d.notes ?? null,
        ],
      )
      const updated = rowToCustomer(r.rows[0])
      await recordEntityAudit(client, {
        entityType: 'customer',
        entityId: id,
        entityLabel: `${updated.code} ${updated.name}`,
        action: 'update',
        actorId: user.id,
        customerId: id,
        before: { ...rowToCustomer(cur.rows[0]) },
        after: { ...updated },
      })
      return updated
    })
    if (!customer) {
      return { ok: false, errors: [{ path: ['id'], message: '客户不存在' }] }
    }
    return { ok: true, customer }
  } catch (e) {
    return { ok: false, errors: [{ path: [], message: friendly(e) }] }
  }
}

export async function archiveCustomer(id: string): Promise<CustomerMutationResult> {
  return setCustomerActive(id, false)
}

export async function restoreCustomer(id: string): Promise<CustomerMutationResult> {
  return setCustomerActive(id, true)
}

async function setCustomerActive(id: string, active: boolean): Promise<CustomerMutationResult> {
  // 归档/恢复客户仅管理员（新建/编辑仍为 staff 日常操作）
  const admin = await getAdminUser()
  if (!admin) {
    return { ok: false, errors: [{ path: [], message: '需要管理员权限' }] }
  }
  try {
    const customer = await withTransaction(async (client) => {
      const cur = await client.query<Row>(
        `SELECT ${ALL_COLS} FROM erp.customers WHERE id = $1 FOR UPDATE`,
        [id],
      )
      if (!cur.rows[0]) return null
      const r = await client.query<Row>(
        `UPDATE erp.customers SET active = $2 WHERE id = $1 RETURNING ${ALL_COLS}`,
        [id, active],
      )
      const updated = rowToCustomer(r.rows[0])
      await recordEntityAudit(client, {
        entityType: 'customer',
        entityId: id,
        entityLabel: `${updated.code} ${updated.name}`,
        action: active ? 'restore' : 'archive',
        actorId: admin.id,
        customerId: id,
        before: { active: cur.rows[0].active },
        after: { active },
      })
      return updated
    })
    if (!customer) {
      return { ok: false, errors: [{ path: ['id'], message: '客户不存在' }] }
    }
    return { ok: true, customer }
  } catch (e) {
    return { ok: false, errors: [{ path: [], message: friendly(e) }] }
  }
}

function friendly(e: unknown): string {
  const msg = (e as { message?: string }).message ?? String(e)
  if (msg.includes('customers_code_key')) return '客户编码已存在'
  const requestId = logServerError('customers', e)
  return genericActionError(requestId)
}
