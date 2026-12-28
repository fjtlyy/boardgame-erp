import 'server-only'

import { AsyncLocalStorage } from 'node:async_hooks'

import {
  diffChangedFields,
  type AuditAction,
  type AuditEntityType,
  type AuditSource,
} from '@/lib/entity-audit'
import { query } from '@/lib/db'
import { logger } from '@/lib/logger'
import { sanitizeDbJsonValue, sanitizeDbTextOrNull } from '@/lib/text-sanitize'

import { getAdminUser } from './auth'

/**
 * 通用实体审计服务端层（DB 审计第 3 批，迁移 0049）。
 *
 * 写入纪律：
 * - recordEntityAudit 必须在调用方事务 client 上调用，与业务写同事务；
 *   审计插入失败抛错 → 业务写一并回滚，绝不静默吞（审计不可信不如不写业务）。
 * - 唯一降级：entity_audit 表未迁移（部署窗口先上代码后跑迁移）时跳过并
 *   打 warn 日志。实现上先 to_regclass 预检再插入——事务内直接撞 42P01
 *   会把整个事务打成 aborted 状态，JS 层 catch 后也救不回来；
 *   预检在表缺失时干净跳过，插入仍撞 42P01（预检后表被删的极端竞态）
 *   同样降级跳过并打日志。
 * - 来源区分：默认 manual；AI 确认卡执行段包 withAuditContext({source:'ai'})；
 *   文件导入包 source:'import'；系统自动（如商品库 upsert 内容变化）
 *   调用方显式传 source:'system'。外层上下文的 source 优先于内层，
 *   避免业务函数内层默认 manual 把 AI/import 来源覆盖掉。
 * - actor：调用方显式传 > 上下文 actorId > null。
 * - ai_action_log_id：source='ai' 时按上下文幂等键子查询关联
 *   ai_action_logs（那边记原话/确认卡/回执，这边记实体 diff）。
 *
 * 查询纪律：审计含金额/税号掩码等敏感 diff，仅管理员可查，
 * listEntityAudit / listOrderAuditHistory 服务端强制 getAdminUser 校验，
 * 非 admin 抛 EntityAuditPermissionError（staff 不可见，不返回空冒充无数据）。
 */

export type AuditContext = {
  source: AuditSource
  actorId?: string | null
  aiIdempotencyKey?: string | null
}

const auditContextStorage = new AsyncLocalStorage<AuditContext>()

export function getAuditContext(): AuditContext | null {
  return auditContextStorage.getStore() ?? null
}

/** 包裹一段执行并标注审计来源（AI 执行段 / 文件导入段） */
export function withAuditContext<T>(ctx: AuditContext, fn: () => Promise<T>): Promise<T> {
  const parent = auditContextStorage.getStore()
  const merged: AuditContext = {
    // 外层来源优先：AI/import 包裹内的业务函数即便自带 manual 默认也不覆盖
    source: parent?.source ?? ctx.source,
    actorId: ctx.actorId ?? parent?.actorId ?? null,
    aiIdempotencyKey: ctx.aiIdempotencyKey ?? parent?.aiIdempotencyKey ?? null,
  }
  return auditContextStorage.run(merged, fn)
}

/** 事务 client 的最小接口（pg PoolClient 结构兼容；单测可传 mock） */
export type AuditExecutor = {
  query: (
    sql: string,
    params?: unknown[],
  ) => Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>
}

export type RecordEntityAuditInput = {
  entityType: AuditEntityType
  entityId?: string | null
  entityLabel?: string | null
  action: AuditAction
  actorId?: string | null
  source?: AuditSource
  orderId?: string | null
  customerId?: string | null
  before?: Record<string, unknown> | null
  after?: Record<string, unknown> | null
  aiIdempotencyKey?: string | null
}

function isMissingTableError(e: unknown): boolean {
  return (e as { code?: string })?.code === '42P01'
}

/**
 * 在调用方事务内写一条审计。返回是否真的写入：
 * - update 类且无任何字段变化 → 跳过（不产生噪音行），返回 false；
 * - 表未迁移 → 降级跳过并打日志，返回 false；
 * - 其他错误抛错，由调用方事务回滚业务写。
 */
export async function recordEntityAudit(
  executor: AuditExecutor,
  input: RecordEntityAuditInput,
): Promise<boolean> {
  const diff = diffChangedFields(input.before ?? null, input.after ?? null)
  if (diff.changedFields.length === 0) return false

  const ctx = getAuditContext()
  const source: AuditSource = input.source ?? ctx?.source ?? 'manual'
  const actorId = input.actorId ?? ctx?.actorId ?? null
  const aiKey = input.aiIdempotencyKey ?? ctx?.aiIdempotencyKey ?? null

  try {
    // 预检表是否存在：事务内撞 42P01 会毒化整个事务，预检可干净降级。
    // mock executor 返回空 rows 时同样视为未迁移跳过（旧单测 mock 不受影响）。
    const reg = await executor.query(
      `SELECT to_regclass('erp.entity_audit') AS regclass`,
    )
    if (!reg.rows[0]?.regclass) {
      logger.warn(
        { entityType: input.entityType, action: input.action },
        'entity_audit 表未迁移（0049），本条审计降级跳过',
      )
      return false
    }

    await executor.query(
      `INSERT INTO erp.entity_audit
         (entity_type, entity_id, entity_label, action, actor_id, source,
          order_id, customer_id, before, after, changed_fields, ai_action_log_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11::text[],
               CASE WHEN $12::uuid IS NULL THEN NULL
                    ELSE (SELECT id FROM erp.ai_action_logs
                          WHERE idempotency_key = $12::uuid) END)`,
      [
        input.entityType,
        input.entityId ?? null,
        sanitizeDbTextOrNull(input.entityLabel),
        input.action,
        actorId,
        source,
        input.orderId ?? null,
        input.customerId ?? null,
        diff.before === null ? null : JSON.stringify(sanitizeDbJsonValue(diff.before)),
        diff.after === null ? null : JSON.stringify(sanitizeDbJsonValue(diff.after)),
        diff.changedFields,
        source === 'ai' ? aiKey : null,
      ],
    )
    return true
  } catch (e) {
    if (isMissingTableError(e)) {
      logger.warn(
        { entityType: input.entityType, action: input.action },
        'entity_audit 表未迁移（0049，42P01），本条审计降级跳过',
      )
      return false
    }
    throw e
  }
}

// ─── 查询（仅管理员） ────────────────────────────────────────────────────────

export class EntityAuditPermissionError extends Error {
  constructor() {
    super('审计记录仅管理员可查')
  }
}

export type EntityAuditRow = {
  id: string
  entityType: AuditEntityType
  entityId: string | null
  entityLabel: string | null
  action: AuditAction
  actorId: string | null
  actorName: string | null
  source: AuditSource
  orderId: string | null
  orderCode: string | null
  customerId: string | null
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  changedFields: string[]
  aiActionLogId: string | null
  createdAt: string
}

export type EntityAuditFilters = {
  entityType?: AuditEntityType | null
  entityId?: string | null
  orderId?: string | null
  customerId?: string | null
  actorId?: string | null
  source?: AuditSource | null
  action?: AuditAction | null
  /** 关键词：实体标签 / 订单号 / 操作人用户名 */
  keyword?: string | null
  from?: string | null
  to?: string | null
  limit?: number
  offset?: number
}

export type EntityAuditListResult = {
  items: EntityAuditRow[]
  total: number
  limit: number
  offset: number
  /** 0049 未迁移时 true，页面提示先跑迁移（不报错、不冒充无数据） */
  migrationMissing: boolean
}

async function requireAuditAdmin(): Promise<void> {
  const admin = await getAdminUser()
  if (!admin) throw new EntityAuditPermissionError()
}

type DbRow = {
  id: string
  entity_type: AuditEntityType
  entity_id: string | null
  entity_label: string | null
  action: AuditAction
  actor_id: string | null
  actor_name: string | null
  source: AuditSource
  order_id: string | null
  order_code: string | null
  customer_id: string | null
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  changed_fields: string[] | null
  ai_action_log_id: string | null
  created_at: string
}

function toRow(r: DbRow): EntityAuditRow {
  return {
    id: r.id,
    entityType: r.entity_type,
    entityId: r.entity_id,
    entityLabel: r.entity_label,
    action: r.action,
    actorId: r.actor_id,
    actorName: r.actor_name,
    source: r.source,
    orderId: r.order_id,
    orderCode: r.order_code,
    customerId: r.customer_id,
    before: r.before,
    after: r.after,
    changedFields: r.changed_fields ?? [],
    aiActionLogId: r.ai_action_log_id,
    createdAt: r.created_at,
  }
}

const AUDIT_SELECT = `
  SELECT a.id, a.entity_type, a.entity_id, a.entity_label, a.action,
         a.actor_id, u.username AS actor_name, a.source,
         a.order_id, o.code AS order_code, a.customer_id,
         a.before, a.after, a.changed_fields, a.ai_action_log_id,
         a.created_at::text AS created_at
  FROM erp.entity_audit a
  LEFT JOIN erp.users u ON u.id = a.actor_id
  LEFT JOIN erp.orders o ON o.id = a.order_id`

/** 审计列表（仅管理员）：按实体/订单/操作人/来源/动作/关键词/时间过滤分页 */
export async function listEntityAudit(
  filters: EntityAuditFilters = {},
): Promise<EntityAuditListResult> {
  await requireAuditAdmin()
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200)
  const offset = Math.max(filters.offset ?? 0, 0)
  const where: string[] = []
  const params: unknown[] = []
  const add = (clause: string, value: unknown) => {
    params.push(value)
    where.push(clause.replace('?', `$${params.length}`))
  }
  if (filters.entityType) add('a.entity_type = ?', filters.entityType)
  if (filters.entityId) add('a.entity_id = ?', filters.entityId)
  if (filters.orderId) add('a.order_id = ?', filters.orderId)
  if (filters.customerId) add('a.customer_id = ?', filters.customerId)
  if (filters.actorId) add('a.actor_id = ?', filters.actorId)
  if (filters.source) add('a.source = ?', filters.source)
  if (filters.action) add('a.action = ?', filters.action)
  if (filters.from) add('a.created_at >= ?::timestamptz', filters.from)
  if (filters.to) add('a.created_at < ?::timestamptz', filters.to)
  if (filters.keyword?.trim()) {
    const kw = `%${filters.keyword.trim().replace(/[%_\\]/g, '\\$&')}%`
    params.push(kw)
    const p = `$${params.length}`
    where.push(
      `(COALESCE(a.entity_label, '') ILIKE ${p} ESCAPE '\\'
        OR COALESCE(o.code, '') ILIKE ${p} ESCAPE '\\'
        OR COALESCE(u.username, '') ILIKE ${p} ESCAPE '\\')`,
    )
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  try {
    const totalRes = await query<{ n: string }>(
      `SELECT COUNT(*)::text AS n
       FROM erp.entity_audit a
       LEFT JOIN erp.users u ON u.id = a.actor_id
       LEFT JOIN erp.orders o ON o.id = a.order_id
       ${whereSql}`,
      params,
    )
    const r = await query<DbRow>(
      `${AUDIT_SELECT} ${whereSql}
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    )
    return {
      items: r.rows.map(toRow),
      total: Number(totalRes.rows[0]?.n ?? 0),
      limit,
      offset,
      migrationMissing: false,
    }
  } catch (e) {
    if (isMissingTableError(e)) {
      return { items: [], total: 0, limit, offset, migrationMissing: true }
    }
    throw e
  }
}

/** 某订单全链变更历史（订单本体 + 子合同/发货/收付款/发票/退税/文件等，靠 order_id 检索键） */
export async function listOrderAuditHistory(
  orderId: string,
  limit = 50,
): Promise<EntityAuditRow[]> {
  const result = await listEntityAudit({ orderId, limit })
  return result.items
}
