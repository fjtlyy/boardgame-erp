'use server'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { query } from '@/lib/db'
import {
  ORDER_PROGRESS_STAGES, SAMPLE_PROGRESS_STAGES, assessProgress, isUnpaidOrderStatus,
  orderProgressStage, type OrderProgressStage, type ProgressAlert, type ProgressHealth,
} from '@/lib/progress-dashboard'
import { requireUser } from './auth'
import { recordEntityAudit } from './entity-audit'
import { withTransaction } from '@/lib/db'

export type ProgressActionItem = {
  kind: 'order' | 'sample'
  id: string
  href: string
  title: string
  subtitle: string
  stageLabel: string
  stageIndex: number
  stageTotal: number
  health: ProgressHealth
  alerts: ProgressAlert[]
  reason: string
  ownerId: string | null
  ownerName: string | null
  expectedAt: string | null
  blocker: string | null
  daysUntilDue: number | null
  stageDays: number | null
}
export type ProgressDashboard = {
  today: string
  isAdmin: boolean
  migrated: boolean
  alerts: Record<ProgressAlert, number>
  orderStages: Array<{ key: OrderProgressStage; label: string; count: number; href: string }>
  sampleStages: Array<{ key: string; label: string; count: number; href: string }>
  actions: ProgressActionItem[]
  users: Array<{ id: string; username: string }>
}

type OrderRow = {
  id: string; code: string; title: string; customer_name: string; status: string
  expected_ship_date: string | null; sample_status: string | null
  progress_stage_since: string | null; progress_blocker: string | null
  progress_owner_id: string | null; owner_name: string | null; progress_expected_at: string | null
}
type SampleRow = {
  id: string; code: string; customer_name: string; game_name: string; status: string
  due_date: string | null; progress_stage_since: string | null; progress_blocker: string | null
  progress_owner_id: string | null; owner_name: string | null; progress_expected_at: string | null
}

const ORDER_SQL = (migrated: boolean) => `
  SELECT o.id,o.code,o.title,c.name AS customer_name,o.status::text AS status,
    o.expected_ship_date::text AS expected_ship_date,
    (SELECT s.status FROM erp.sample_orders s WHERE s.order_id=o.id AND s.status IN ('pending','sampling','shipped')
     ORDER BY CASE s.status WHEN 'shipped' THEN 0 WHEN 'sampling' THEN 1 ELSE 2 END, s.updated_at DESC LIMIT 1) AS sample_status,
    ${migrated ? 'o.progress_stage_since::text' : 'o.updated_at::text'} AS progress_stage_since,
    ${migrated ? 'o.progress_blocker' : 'NULL::text'} AS progress_blocker,
    ${migrated ? 'o.progress_owner_id' : 'NULL::uuid'} AS progress_owner_id,
    ${migrated ? 'u.username' : 'NULL::text'} AS owner_name,
    ${migrated ? 'o.progress_expected_at::text' : 'NULL::text'} AS progress_expected_at
  FROM erp.orders o JOIN erp.customers c ON c.id=o.customer_id
  ${migrated ? 'LEFT JOIN erp.users u ON u.id=o.progress_owner_id' : ''}
  WHERE o.status::text NOT IN ('closed','cancelled')`
const SAMPLE_SQL = (migrated: boolean) => `
  SELECT s.id,s.code,s.customer_name,s.game_name,s.status,s.due_date::text AS due_date,
    ${migrated ? 's.progress_stage_since::text' : 's.updated_at::text'} AS progress_stage_since,
    ${migrated ? 's.progress_blocker' : 'NULL::text'} AS progress_blocker,
    ${migrated ? 's.progress_owner_id' : 'NULL::uuid'} AS progress_owner_id,
    ${migrated ? 'u.username' : 'NULL::text'} AS owner_name,
    ${migrated ? 's.progress_expected_at::text' : 'NULL::text'} AS progress_expected_at
  FROM erp.sample_orders s
  ${migrated ? 'LEFT JOIN erp.users u ON u.id=s.progress_owner_id' : ''}
  WHERE s.status <> 'void'`

function isMissing(e: unknown) {
  const code = (e as { code?: string })?.code
  return code === '42P01' || code === '42703'
}

export async function getProgressDashboard(): Promise<ProgressDashboard> {
  const user = await requireUser()
  const today = (await query<{ today: string }>(`SELECT current_date::text AS today`)).rows[0].today
  let migrated = true
  let orders: OrderRow[] = []
  let samples: SampleRow[] = []
  try {
    orders = (await query<OrderRow>(ORDER_SQL(true))).rows
    samples = (await query<SampleRow>(SAMPLE_SQL(true))).rows
  } catch (e) {
    if (!isMissing(e)) throw e
    migrated = false
    orders = (await query<OrderRow>(ORDER_SQL(false))).rows
    samples = await query<SampleRow>(SAMPLE_SQL(false)).then((r) => r.rows).catch(() => [])
  }
  // 缺印刷稿：已确认到待出货、且无当前已确认印刷稿件（草稿/已出货不算）
  const missingArtwork = new Set<string>()
  try {
    const r = await query<{ id: string }>(`
      SELECT o.id FROM erp.orders o
      WHERE o.status::text IN ('confirmed','in_production','in_rework','production_complete_awaiting_qc',
        'qc_passed_awaiting_stock_in','partially_stocked_awaiting_shipment','stocked_awaiting_shipment')
      AND NOT EXISTS (SELECT 1 FROM erp.order_files f WHERE f.order_id=o.id AND f.category='artwork'
        AND f.is_current AND f.version_status='confirmed' AND f.deleted_at IS NULL)`)
    for (const row of r.rows) missingArtwork.add(row.id)
  } catch (e) { if (!isMissing(e)) throw e }

  const alerts: Record<ProgressAlert, number> = { overdue: 0, due3: 0, stuck7: 0, missing_artwork: 0, unpaid: 0 }
  const stageCounts = new Map<OrderProgressStage, number>()
  const actions: ProgressActionItem[] = []

  for (const o of orders) {
    const stage = orderProgressStage(o.status, o.sample_status)
    if (!stage) continue
    stageCounts.set(stage, (stageCounts.get(stage) ?? 0) + 1)
    const unpaid = isUnpaidOrderStatus(o.status)
    const a = assessProgress({
      today, dueDate: o.progress_expected_at ?? o.expected_ship_date,
      stageSince: o.progress_stage_since, active: stage !== 'paid',
      missingArtwork: missingArtwork.has(o.id), unpaid, blocker: o.progress_blocker,
    })
    for (const k of a.alerts) alerts[k] += 1
    if (a.health !== 'green' || o.progress_blocker) {
      actions.push({
        kind: 'order', id: o.id, href: `/orders/${o.id}`,
        title: `${o.customer_name} · ${o.title}`, subtitle: o.code,
        stageLabel: ORDER_PROGRESS_STAGES.find((s) => s.key === stage)!.label,
        stageIndex: ORDER_PROGRESS_STAGES.findIndex((s) => s.key === stage),
        stageTotal: ORDER_PROGRESS_STAGES.length, health: a.health, alerts: a.alerts,
        reason: a.reason, ownerId: o.progress_owner_id, ownerName: o.owner_name,
        expectedAt: o.progress_expected_at ?? o.expected_ship_date, blocker: o.progress_blocker,
        daysUntilDue: a.daysUntilDue, stageDays: a.stageDays,
      })
    }
  }
  const sampleCounts = new Map<string, number>()
  for (const s of samples) {
    sampleCounts.set(s.status, (sampleCounts.get(s.status) ?? 0) + 1)
    if (s.status === 'confirmed') continue
    const a = assessProgress({
      today, dueDate: s.progress_expected_at ?? s.due_date, stageSince: s.progress_stage_since,
      active: true, blocker: s.progress_blocker,
    })
    for (const k of a.alerts) alerts[k] += 1
    if (a.health !== 'green' || s.progress_blocker) {
      actions.push({
        kind: 'sample', id: s.id, href: '/sample-orders',
        title: `${s.customer_name} · ${s.game_name}`, subtitle: `${s.code} 打样单`,
        stageLabel: SAMPLE_PROGRESS_STAGES.find((x) => x.key === s.status)?.label ?? s.status,
        stageIndex: Math.max(0, SAMPLE_PROGRESS_STAGES.findIndex((x) => x.key === s.status)),
        stageTotal: SAMPLE_PROGRESS_STAGES.length, health: a.health, alerts: a.alerts,
        reason: a.reason, ownerId: s.progress_owner_id, ownerName: s.owner_name,
        expectedAt: s.progress_expected_at ?? s.due_date, blocker: s.progress_blocker,
        daysUntilDue: a.daysUntilDue, stageDays: a.stageDays,
      })
    }
  }
  actions.sort((x, y) =>
    (x.health === 'red' ? 0 : 1) - (y.health === 'red' ? 0 : 1) ||
    (x.daysUntilDue ?? 9999) - (y.daysUntilDue ?? 9999) ||
    (y.stageDays ?? 0) - (x.stageDays ?? 0))

  let users: Array<{ id: string; username: string }> = []
  try {
    users = (await query<{ id: string; username: string }>(
      `SELECT id,username FROM erp.users WHERE active ORDER BY username`)).rows
  } catch { users = [] }

  return {
    today, isAdmin: user.role === 'admin', migrated, alerts,
    orderStages: ORDER_PROGRESS_STAGES.map((s) => ({
      ...s, count: stageCounts.get(s.key) ?? 0, href: `/orders?progressStage=${s.key}`,
    })),
    sampleStages: SAMPLE_PROGRESS_STAGES.map((s) => ({
      ...s, count: sampleCounts.get(s.key) ?? 0, href: `/sample-orders?status=${s.key}`,
    })),
    actions: actions.slice(0, 12), users,
  }
}

const MetaSchema = z.object({
  kind: z.enum(['order', 'sample']), id: z.string().uuid(),
  blocker: z.string().trim().max(500).optional().nullable(),
  ownerId: z.string().uuid().optional().nullable(),
  expectedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
})
export async function updateProgressMeta(formData: FormData) {
  const user = await requireUser()
  const v = MetaSchema.parse({
    kind: formData.get('kind'), id: formData.get('id'),
    blocker: (formData.get('blocker') as string) || null,
    ownerId: (formData.get('ownerId') as string) || null,
    expectedAt: (formData.get('expectedAt') as string) || null,
  })
  const table = v.kind === 'order' ? 'erp.orders' : 'erp.sample_orders'
  await withTransaction(async (client) => {
    const before = await client.query(
      `SELECT code,progress_blocker,progress_owner_id,progress_expected_at FROM ${table} WHERE id=$1 FOR UPDATE`, [v.id])
    if (!before.rows[0]) throw new Error('单据不存在')
    if (v.ownerId) {
      const u = await client.query(`SELECT id FROM erp.users WHERE id=$1 AND active`, [v.ownerId])
      if (!u.rows[0]) throw new Error('负责人不存在或已停用')
    }
    await client.query(
      `UPDATE ${table} SET progress_blocker=$2,progress_owner_id=$3,progress_expected_at=$4 WHERE id=$1`,
      [v.id, v.blocker, v.ownerId, v.expectedAt])
    await recordEntityAudit(client, {
      entityType: v.kind === 'order' ? 'order' : 'sample_order', entityId: v.id,
      entityLabel: before.rows[0].code, action: 'update', actorId: user.id,
      orderId: v.kind === 'order' ? v.id : null,
      before: { blocker: before.rows[0].progress_blocker, ownerId: before.rows[0].progress_owner_id },
      after: { blocker: v.blocker, ownerId: v.ownerId, expectedAt: v.expectedAt },
    })
  })
  revalidatePath('/')
}
