import 'server-only'

import { query, withTransaction } from '@/lib/db'
import {
  MAX_DIELINE_PROJECTS,
  validateDielineProject,
  type DielineProject,
  type DielineProjectComponent,
  type DielineProjectOrder,
} from '@/lib/dieline/projects'

import { scopeOptionsFromBom, type BomComponentLike } from '@/lib/order-file-scope'

import { requireUser } from './auth'

type ProjectRow = {
  id: string
  client_id: string
  name: string
  notes: string
  revision: number
  created_at: string
  updated_at: string
  updated_by_name: string | null
  order_id: string | null
  order_code: string | null
  order_title: string | null
  order_status: string | null
  customer_name: string | null
  order_components: { items?: BomComponentLike[] } | null
}

type ComponentRow = {
  project_id: string
  client_id: string
  sort_order: number
  name: string
  game_name: string
  template_id: string
  params: Record<string, unknown>
  material_id: string | null
  quantity: number
  notes: string
  updated_at: string
}

export class DielineProjectConflictError extends Error {
  constructor() {
    super('项目已被其他人更新，请先从数据库刷新后再保存')
    this.name = 'DielineProjectConflictError'
  }
}

function isMissingTable(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    ['42P01', '42703'].includes((error as { code?: string }).code ?? '')
  )
}

function orderFromRow(row: ProjectRow): DielineProjectOrder | undefined {
  if (!row.order_id || !row.order_code) return undefined
  const games = [
    ...new Set(
      (row.order_components?.items ?? [])
        .map((item) => (typeof item.productName === 'string' ? item.productName.trim() : ''))
        .filter(Boolean),
    ),
  ].slice(0, 50)
  return {
    id: row.order_id,
    code: row.order_code,
    title: row.order_title ?? '',
    customerName: row.customer_name ?? '',
    status: row.order_status ?? '',
    games,
    scopes: scopeOptionsFromBom(row.order_components?.items ?? []),
  }
}

function rowToProject(row: ProjectRow, components: ComponentRow[]): DielineProject {
  const projectComponents: DielineProjectComponent[] = components.map((component) => ({
    id: component.client_id,
    name: component.name,
    gameName: component.game_name,
    templateId: component.template_id as DielineProjectComponent['templateId'],
    params: component.params as DielineProjectComponent['params'],
    materialId: component.material_id ?? undefined,
    quantity: component.quantity,
    notes: component.notes,
    updatedAt: component.updated_at,
  }))
  const project = validateDielineProject({
    schemaVersion: 1,
    id: row.client_id,
    name: row.name,
    notes: row.notes,
    components: projectComponents,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    dbRevision: row.revision,
    dbUpdatedAt: row.updated_at,
    updatedByName: row.updated_by_name ?? undefined,
    order: orderFromRow(row),
  })
  if (!project) throw new Error(`数据库项目「${row.name}」数据不符合规范`)
  return project
}

export async function listDielineProjects(): Promise<{
  projects: DielineProject[]
  migrated: boolean
}> {
  await requireUser()
  try {
    const projectsResult = await query<ProjectRow>(
      `SELECT p.id, p.client_id, p.name, p.notes, p.revision,
              p.created_at::text AS created_at,
              p.updated_at::text AS updated_at,
              u.username AS updated_by_name,
              o.id AS order_id, o.code AS order_code, o.title AS order_title,
              o.status::text AS order_status, c.name AS customer_name,
              o.components AS order_components
       FROM erp.dieline_projects p
       LEFT JOIN erp.users u ON u.id = p.updated_by
       LEFT JOIN erp.orders o ON o.id = p.order_id
       LEFT JOIN erp.customers c ON c.id = o.customer_id
       ORDER BY p.updated_at DESC
       LIMIT $1`,
      [MAX_DIELINE_PROJECTS],
    )
    if (!projectsResult.rows.length) return { projects: [], migrated: true }
    const componentsResult = await query<ComponentRow>(
      `SELECT project_id, client_id, sort_order, name, game_name, template_id,
              params, material_id, quantity, notes, updated_at::text AS updated_at
       FROM erp.dieline_project_components
       WHERE project_id = ANY($1::uuid[])
       ORDER BY project_id, sort_order`,
      [projectsResult.rows.map((row) => row.id)],
    )
    const byProject = new Map<string, ComponentRow[]>()
    for (const component of componentsResult.rows) {
      const list = byProject.get(component.project_id) ?? []
      list.push(component)
      byProject.set(component.project_id, list)
    }
    return {
      migrated: true,
      projects: projectsResult.rows.map((row) =>
        rowToProject(row, byProject.get(row.id) ?? []),
      ),
    }
  } catch (error) {
    if (isMissingTable(error)) return { projects: [], migrated: false }
    throw error
  }
}

export async function upsertDielineProject(
  input: unknown,
  userId: string,
): Promise<DielineProject> {
  const project = validateDielineProject(input)
  if (!project) throw new Error('项目数据不符合规范或包含非法模板/参数')
  try {
    return await withTransaction(async (client) => {
      let linkedOrder: DielineProjectOrder | undefined
      if (project.order) {
        const orderResult = await client.query<{
          id: string
          code: string
          title: string
          status: string
          customer_name: string
          components: { items?: BomComponentLike[] }
        }>(
          `SELECT o.id, o.code, o.title, o.status::text AS status,
                  c.name AS customer_name, o.components
           FROM erp.orders o
           JOIN erp.customers c ON c.id = o.customer_id
           WHERE o.id = $1`,
          [project.order.id],
        )
        const orderRow = orderResult.rows[0]
        if (!orderRow) throw new Error('关联订单不存在或已被删除')
        linkedOrder = {
          id: orderRow.id,
          code: orderRow.code,
          title: orderRow.title,
          customerName: orderRow.customer_name,
          status: orderRow.status,
          games: [
            ...new Set(
              (orderRow.components.items ?? [])
                .map((item) =>
                  typeof item.productName === 'string' ? item.productName.trim() : '',
                )
                .filter(Boolean),
            ),
          ].slice(0, 50),
          scopes: scopeOptionsFromBom(orderRow.components.items ?? []),
        }
      }
      const existing = await client.query<ProjectRow>(
        `SELECT id, client_id, name, notes, revision,
                created_at::text AS created_at,
                updated_at::text AS updated_at,
                NULL::text AS updated_by_name,
                NULL::uuid AS order_id, NULL::text AS order_code,
                NULL::text AS order_title, NULL::text AS order_status,
                NULL::text AS customer_name, NULL::jsonb AS order_components
         FROM erp.dieline_projects
         WHERE client_id = $1
         FOR UPDATE`,
        [project.id],
      )
      let row: ProjectRow
      let action: 'create' | 'update'
      if (existing.rows[0]) {
        if (project.dbRevision !== existing.rows[0].revision) {
          throw new DielineProjectConflictError()
        }
        const updated = await client.query<ProjectRow>(
          `UPDATE erp.dieline_projects
           SET name = $2, notes = $3, order_id = $5, revision = revision + 1, updated_by = $4
           WHERE id = $1
           RETURNING id, client_id, name, notes, revision,
                     created_at::text AS created_at,
                     updated_at::text AS updated_at,
                     NULL::text AS updated_by_name`,
          [existing.rows[0].id, project.name, project.notes, userId, linkedOrder?.id ?? null],
        )
        row = updated.rows[0]
        action = 'update'
      } else {
        const count = await client.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM erp.dieline_projects',
        )
        if (Number(count.rows[0]?.count ?? 0) >= MAX_DIELINE_PROJECTS) {
          throw new Error(`数据库项目已达上限 ${MAX_DIELINE_PROJECTS} 个`)
        }
        const inserted = await client.query<ProjectRow>(
          `INSERT INTO erp.dieline_projects
             (client_id, name, notes, schema_version, revision, created_by, updated_by, order_id)
           VALUES ($1, $2, $3, 1, 1, $4, $4, $5)
           RETURNING id, client_id, name, notes, revision,
                     created_at::text AS created_at,
                     updated_at::text AS updated_at,
                     NULL::text AS updated_by_name`,
          [project.id, project.name, project.notes, userId, linkedOrder?.id ?? null],
        )
        row = inserted.rows[0]
        action = 'create'
      }

      await client.query('DELETE FROM erp.dieline_project_components WHERE project_id = $1', [
        row.id,
      ])
      for (const [index, component] of project.components.entries()) {
        await client.query(
          `INSERT INTO erp.dieline_project_components
             (project_id, client_id, sort_order, name, game_name, template_id,
              params, material_id, quantity, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10)`,
          [
            row.id,
            component.id,
            index,
            component.name,
            component.gameName,
            component.templateId,
            JSON.stringify(component.params),
            component.materialId ?? null,
            component.quantity,
            component.notes,
          ],
        )
      }
      await client.query(
        `INSERT INTO erp.dieline_project_audit
           (project_id, client_id, action, revision, actor_id)
         VALUES ($1,$2,$3,$4,$5)`,
        [row.id, row.client_id, action, row.revision, userId],
      )
      return {
        ...project,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        dbRevision: row.revision,
        dbUpdatedAt: row.updated_at,
        order: linkedOrder,
      }
    })
  } catch (error) {
    if (isMissingTable(error)) {
      throw new Error('刀线项目表还没迁移（0041/0042），请先部署迁移再保存到数据库')
    }
    throw error
  }
}

export async function deleteDielineProject(
  clientId: string,
  userId: string,
): Promise<boolean> {
  try {
    return await withTransaction(async (client) => {
      const existing = await client.query<{ id: string; revision: number }>(
        'SELECT id, revision FROM erp.dieline_projects WHERE client_id = $1 FOR UPDATE',
        [clientId],
      )
      if (!existing.rows[0]) return false
      await client.query(
        `INSERT INTO erp.dieline_project_audit
           (project_id, client_id, action, revision, actor_id)
         VALUES (NULL,$1,'delete',$2,$3)`,
        [clientId, existing.rows[0].revision, userId],
      )
      await client.query('DELETE FROM erp.dieline_projects WHERE id = $1', [
        existing.rows[0].id,
      ])
      return true
    })
  } catch (error) {
    if (isMissingTable(error)) {
      throw new Error('刀线项目表还没迁移（0041），请先部署迁移')
    }
    throw error
  }
}


export async function searchDielineProjectOrders(
  keyword: string,
): Promise<DielineProjectOrder[]> {
  await requireUser()
  const q = keyword.trim().slice(0, 100)
  const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`
  const result = await query<{
    id: string
    code: string
    title: string
    status: string
    customer_name: string
    components: { items?: BomComponentLike[] }
  }>(
    `SELECT o.id, o.code, o.title, o.status::text AS status,
            c.name AS customer_name, o.components
     FROM erp.orders o
     JOIN erp.customers c ON c.id = o.customer_id
     WHERE $1 = ''
        OR o.code ILIKE $2 ESCAPE '\'
        OR o.title ILIKE $2 ESCAPE '\'
        OR c.name ILIKE $2 ESCAPE '\'
        OR COALESCE(o.po_number, '') ILIKE $2 ESCAPE '\'
        OR o.components::text ILIKE $2 ESCAPE '\'
     ORDER BY o.updated_at DESC
     LIMIT 30`,
    [q, like],
  )
  return result.rows.map((row) => ({
    id: row.id,
    code: row.code,
    title: row.title,
    customerName: row.customer_name,
    status: row.status,
    games: [
      ...new Set(
        (row.components.items ?? [])
          .map((item) => (typeof item.productName === 'string' ? item.productName.trim() : ''))
          .filter(Boolean),
      ),
    ].slice(0, 50),
    scopes: scopeOptionsFromBom(row.components.items ?? []),
  }))
}
