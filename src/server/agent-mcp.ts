import 'server-only'

import { randomUUID } from 'node:crypto'

import {
  agentTokenDenial,
  agentTokenDisplayPrefix,
  agentToolDenial,
  confirmationSummary,
  findAgentTool,
  normalizeAgentScopes,
  type AgentScope,
  type AgentToolDef,
} from '@/lib/agent-mcp'
import { generateAgentToken, hashAgentToken } from '@/lib/agent-token'
import { query, withTransaction } from '@/lib/db'
import { ORDER_STATUS_LABELS, type OrderStatus } from '@/lib/order-status-workflow'

import { getAdminUser, getCurrentUser } from './auth'
import { createCustomer, updateCustomer } from './customers'
import { recordEntityAudit, withAuditContext } from './entity-audit'
import { advanceOrderStatus, updateOrderMeta } from './orders'
import { createSupplier, updateSupplier } from './suppliers'

/**
 * 智能体 MCP 接入服务端层（迁移 0072）。
 *
 * - 令牌：管理员生成/停用/轮换，明文只返回一次，库里只存 SHA-256 哈希；
 *   绑定归属员工，员工停用令牌即失效；可设过期。
 * - 权限三档 read/create/modify 在工具调用入口强制校验；
 *   删除/账号/金额财务动作根本不在工具目录里（见 lib/agent-mcp 过滤）。
 * - 只读工具直接查库返回（不含金额字段）；创建/修改只生成待确认单，
 *   人在 ERP「智能体接入」页点确认后才以确认人身份执行结构化载荷。
 * - 每次调用与令牌管理操作都写 entity_audit（entity=agent_token，source=ai），
 *   操作日志里能看到哪个智能体、替谁、调了什么、结果如何。
 */

export type AgentTokenRow = {
  id: string
  name: string
  ownerUserId: string
  ownerUsername: string
  tokenPrefix: string
  scopes: AgentScope[]
  expiresAt: string | null
  disabledAt: string | null
  lastUsedAt: string | null
  createdAt: string
}

type DbToken = {
  id: string
  name: string
  owner_user_id: string
  owner_username: string
  token_prefix: string
  scopes: string[]
  expires_at: string | null
  disabled_at: string | null
  last_used_at: string | null
  created_at: string
}

const TOKEN_SELECT = `
  SELECT t.id, t.name, t.owner_user_id, u.username AS owner_username,
         t.token_prefix, t.scopes,
         t.expires_at::text AS expires_at,
         t.disabled_at::text AS disabled_at,
         t.last_used_at::text AS last_used_at,
         t.created_at::text AS created_at
  FROM erp.agent_tokens t
  JOIN erp.users u ON u.id = t.owner_user_id`

function toTokenRow(r: DbToken): AgentTokenRow {
  return {
    id: r.id,
    name: r.name,
    ownerUserId: r.owner_user_id,
    ownerUsername: r.owner_username,
    tokenPrefix: r.token_prefix,
    scopes: (r.scopes ?? []).filter((s): s is AgentScope =>
      ['read', 'create', 'modify'].includes(s),
    ),
    expiresAt: r.expires_at,
    disabledAt: r.disabled_at,
    lastUsedAt: r.last_used_at,
    createdAt: r.created_at,
  }
}

export type AgentAdminResult =
  | { ok: true; id?: string; token?: string }
  | { ok: false; error: string }

const NOT_ADMIN: AgentAdminResult = { ok: false, error: '仅管理员可管理智能体接入' }

export async function listAgentTokens(): Promise<AgentTokenRow[] | null> {
  const admin = await getAdminUser()
  if (!admin) return null
  const r = await query<DbToken>(`${TOKEN_SELECT} ORDER BY t.created_at DESC`)
  return r.rows.map(toTokenRow)
}

export async function createAgentToken(input: {
  name: string
  ownerUserId: string
  scopes: string[]
  expiresAt?: string | null
}): Promise<AgentAdminResult> {
  const admin = await getAdminUser()
  if (!admin) return NOT_ADMIN
  const name = input.name.trim()
  if (!name || name.length > 100) return { ok: false, error: '智能体名称不能为空且不超过 100 字' }
  const scopes = normalizeAgentScopes(input.scopes)
  if (!scopes) return { ok: false, error: '至少勾选一档权限（只读/创建/修改）' }
  const owner = await query<{ id: string; username: string; active: boolean }>(
    'SELECT id, username, active FROM erp.users WHERE id = $1',
    [input.ownerUserId],
  )
  if (!owner.rows.length) return { ok: false, error: '归属账号不存在' }
  if (!owner.rows[0].active) return { ok: false, error: '归属账号已停用，不能给它发令牌' }
  const token = generateAgentToken()
  const id = await withTransaction(async (client) => {
    const ins = await client.query<{ id: string }>(
      `INSERT INTO erp.agent_tokens
         (name, owner_user_id, token_hash, token_prefix, scopes, expires_at, created_by)
       VALUES ($1, $2, $3, $4, $5::text[], $6, $7) RETURNING id`,
      [
        name,
        input.ownerUserId,
        hashAgentToken(token),
        agentTokenDisplayPrefix(token),
        scopes,
        input.expiresAt || null,
        admin.id,
      ],
    )
    const newId = ins.rows[0].id
    await recordEntityAudit(client, {
      entityType: 'agent_token',
      entityId: newId,
      entityLabel: name,
      action: 'create',
      actorId: admin.id,
      source: 'manual',
      before: null,
      after: { name, owner: owner.rows[0].username, scopes, expiresAt: input.expiresAt || null },
    })
    return newId
  })
  return { ok: true, id, token }
}

export async function setAgentTokenDisabled(
  tokenId: string,
  disabled: boolean,
): Promise<AgentAdminResult> {
  const admin = await getAdminUser()
  if (!admin) return NOT_ADMIN
  return withTransaction(async (client) => {
    const cur = await client.query<{ name: string; disabled_at: string | null }>(
      'SELECT name, disabled_at::text AS disabled_at FROM erp.agent_tokens WHERE id = $1 FOR UPDATE',
      [tokenId],
    )
    if (!cur.rows.length) return { ok: false as const, error: '令牌不存在' }
    await client.query(
      'UPDATE erp.agent_tokens SET disabled_at = CASE WHEN $2 THEN now() ELSE NULL END WHERE id = $1',
      [tokenId, disabled],
    )
    await recordEntityAudit(client, {
      entityType: 'agent_token',
      entityId: tokenId,
      entityLabel: cur.rows[0].name,
      action: disabled ? 'archive' : 'restore',
      actorId: admin.id,
      source: 'manual',
      before: { disabledAt: cur.rows[0].disabled_at, callId: randomUUID() },
      after: { disabledAt: disabled ? 'now' : null },
    })
    return { ok: true as const, id: tokenId }
  })
}

/** 轮换：旧令牌立即失效，生成新明文只显示一次 */
export async function rotateAgentToken(tokenId: string): Promise<AgentAdminResult> {
  const admin = await getAdminUser()
  if (!admin) return NOT_ADMIN
  const token = generateAgentToken()
  return withTransaction(async (client) => {
    const cur = await client.query<{ name: string }>(
      'SELECT name FROM erp.agent_tokens WHERE id = $1 FOR UPDATE',
      [tokenId],
    )
    if (!cur.rows.length) return { ok: false as const, error: '令牌不存在' }
    await client.query(
      `UPDATE erp.agent_tokens
       SET token_hash = $2, token_prefix = $3, disabled_at = NULL
       WHERE id = $1`,
      [tokenId, hashAgentToken(token), agentTokenDisplayPrefix(token)],
    )
    await recordEntityAudit(client, {
      entityType: 'agent_token',
      entityId: tokenId,
      entityLabel: cur.rows[0].name,
      action: 'update',
      actorId: admin.id,
      source: 'manual',
      before: { rotated: false, callId: randomUUID() },
      after: { rotated: true },
    })
    return { ok: true as const, id: tokenId, token }
  })
}

// ─── 令牌认证（MCP 入口） ────────────────────────────────────────────────────

export type AgentPrincipal = {
  tokenId: string
  agentName: string
  ownerUserId: string
  ownerUsername: string
  scopes: AgentScope[]
}

export async function authenticateAgentToken(
  rawToken: string | null,
): Promise<{ ok: true; principal: AgentPrincipal } | { ok: false; error: string }> {
  if (!rawToken?.trim()) return { ok: false, error: '缺少令牌（Authorization: Bearer <令牌>）' }
  const r = await query<
    DbToken & { owner_active: boolean }
  >(
    `${TOKEN_SELECT.replace('FROM erp.agent_tokens t', ', u.active AS owner_active FROM erp.agent_tokens t')}
     WHERE t.token_hash = $1 LIMIT 1`,
    [hashAgentToken(rawToken)],
  )
  const row = r.rows[0]
  if (!row) return { ok: false, error: '令牌无效' }
  const denial = agentTokenDenial({
    disabledAt: row.disabled_at,
    expiresAt: row.expires_at,
    ownerActive: row.owner_active,
  })
  if (denial) return { ok: false, error: denial }
  await query('UPDATE erp.agent_tokens SET last_used_at = now() WHERE id = $1', [row.id])
  const t = toTokenRow(row)
  return {
    ok: true,
    principal: {
      tokenId: t.id,
      agentName: t.name,
      ownerUserId: t.ownerUserId,
      ownerUsername: t.ownerUsername,
      scopes: t.scopes,
    },
  }
}

async function logAgentCall(
  principal: AgentPrincipal,
  tool: AgentToolDef,
  outcome: string,
  detail?: Record<string, unknown>,
): Promise<void> {
  try {
    await withTransaction(async (client) => {
      await recordEntityAudit(client, {
        entityType: 'agent_token',
        entityId: principal.tokenId,
        entityLabel: principal.agentName,
        action: tool.scope === 'read' ? 'status' : tool.scope === 'create' ? 'create' : 'update',
        actorId: principal.ownerUserId,
        source: 'ai',
        before: null,
        after: {
          callId: randomUUID(),
          agent: principal.agentName,
          owner: principal.ownerUsername,
          tool: tool.name,
          actionId: tool.actionId,
          scope: tool.scope,
          outcome,
          ...(detail ?? {}),
        },
      })
    })
  } catch {
    // 日志写入失败不阻断只读查询结果返回；写动作的业务审计在执行段另有强校验
  }
}

// ─── 只读工具执行（不返回金额字段） ──────────────────────────────────────────

type ToolArgs = Record<string, unknown>

function strArg(args: ToolArgs, key: string): string {
  const v = args[key]
  return typeof v === 'string' ? v.trim() : ''
}

function limitArg(args: ToolArgs): number {
  const n = Number(args.limit)
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 100) : 20
}

async function runReadTool(tool: AgentToolDef, args: ToolArgs): Promise<unknown> {
  const keyword = strArg(args, 'keyword') || strArg(args, 'instruction')
  const limit = limitArg(args)
  switch (tool.actionId) {
    case 'order.query':
    case 'delivery.query': {
      const r = await query(
        `SELECT id, code, title, status::text AS status, customer_name,
                total_sets, shipped_sets, expected_ship_date::text AS expected_ship_date,
                created_at::text AS created_at
         FROM erp.v_order_summary
         WHERE ($1 = '' OR code ILIKE '%' || $1 || '%' OR title ILIKE '%' || $1 || '%'
                OR customer_name ILIKE '%' || $1 || '%')
         ORDER BY expected_ship_date NULLS LAST, created_at DESC LIMIT $2`,
        [keyword, limit],
      )
      return {
        orders: r.rows.map((row) => ({
          ...(row as Record<string, unknown>),
          statusLabel:
            ORDER_STATUS_LABELS[(row as { status: OrderStatus }).status] ??
            (row as { status: string }).status,
        })),
      }
    }
    case 'order.detail': {
      const code = strArg(args, 'orderCode') || keyword
      const r = await query(
        `SELECT o.id, o.code, o.title, o.status::text AS status, o.po_number, o.notes,
                o.expected_ship_date::text AS expected_ship_date,
                c.name AS customer_name, o.components
         FROM erp.orders o JOIN erp.customers c ON c.id = o.customer_id
         WHERE o.code = $1 OR o.id::text = $1 LIMIT 1`,
        [code],
      )
      if (!r.rows.length) return { found: false, message: `没找到订单 ${code}` }
      const order = r.rows[0] as Record<string, unknown>
      const [subs, ships] = await Promise.all([
        query(
          `SELECT code, status::text AS status, supplier_id FROM erp.sub_contracts
           WHERE order_id = $1 ORDER BY created_at`,
          [order.id],
        ).catch(() => ({ rows: [] as unknown[] })),
        query(
          `SELECT id, ship_date::text AS ship_date, carrier, tracking_no
           FROM erp.shipments WHERE order_id = $1 ORDER BY created_at DESC LIMIT 20`,
          [order.id],
        ).catch(() => ({ rows: [] as unknown[] })),
      ])
      return { found: true, order, subContracts: subs.rows, shipments: ships.rows }
    }
    case 'customer.query': {
      const r = await query(
        `SELECT id, code, name, contact_person, country, active
         FROM erp.customers
         WHERE ($1 = '' OR name ILIKE '%' || $1 || '%' OR code ILIKE '%' || $1 || '%')
         ORDER BY active DESC, created_at DESC LIMIT $2`,
        [keyword, limit],
      )
      return { customers: r.rows }
    }
    case 'supplier.query': {
      const r = await query(
        `SELECT id, code, name, category::text AS category, country, active
         FROM erp.suppliers
         WHERE ($1 = '' OR name ILIKE '%' || $1 || '%' OR code ILIKE '%' || $1 || '%')
         ORDER BY active DESC, created_at DESC LIMIT $2`,
        [keyword, limit],
      )
      return { suppliers: r.rows }
    }
    case 'paper_order.query': {
      // 默认排除已取消；明确问已取消（关键词/status 参数）才返回已取消
      const wantsCancelled =
        strArg(args, 'status') === 'cancelled' || /已取消|取消的|cancelled/i.test(keyword)
      const r = await query(
        `SELECT id, code, status::text AS status, created_at::text AS created_at
         FROM erp.paper_orders
         WHERE status ${wantsCancelled ? "= 'cancelled'" : "<> 'cancelled'"}
         ORDER BY created_at DESC LIMIT $1`,
        [limit],
      ).catch(() => ({ rows: [] as unknown[] }))
      return { paperOrders: r.rows }
    }
    case 'shipment.query': {
      const r = await query(
        `SELECT s.id, o.code AS order_code, s.ship_date::text AS ship_date,
                s.carrier, s.tracking_no
         FROM erp.shipments s JOIN erp.orders o ON o.id = s.order_id
         WHERE ($1 = '' OR o.code ILIKE '%' || $1 || '%')
         ORDER BY s.created_at DESC LIMIT $2`,
        [keyword, limit],
      ).catch(() => ({ rows: [] as unknown[] }))
      return { shipments: r.rows }
    }
    case 'die.query': {
      const r = await query(
        `SELECT id, code, width_mm, height_mm FROM erp.card_dies
         ORDER BY width_mm, height_mm LIMIT $1`,
        [limit],
      ).catch(() => ({ rows: [] as unknown[] }))
      return { cardDies: r.rows }
    }
    case 'file.query': {
      const code = strArg(args, 'orderCode') || keyword
      const r = await query(
        `SELECT f.id, f.file_name, f.category, f.version, o.code AS order_code
         FROM erp.order_files f JOIN erp.orders o ON o.id = f.order_id
         WHERE ($1 = '' OR o.code = $1)
         ORDER BY f.created_at DESC LIMIT $2`,
        [code, limit],
      ).catch(() => ({ rows: [] as unknown[] }))
      return { files: r.rows }
    }
    default:
      return {
        message: `「${tool.label}」已在工具目录登记，MCP 结构化直查尚未接通；请在 ERP 页面查看，或用已接通的查订单/查客户等工具。`,
        examples: tool.examples,
      }
  }
}

// ─── 待确认单 ────────────────────────────────────────────────────────────────

export type AgentConfirmationRow = {
  id: string
  agentName: string
  ownerUsername: string
  actionId: string
  scope: string
  summary: string
  payload: Record<string, unknown>
  status: string
  result: Record<string, unknown> | null
  createdAt: string
  expiresAt: string
}

export async function listAgentConfirmations(
  status?: string,
): Promise<AgentConfirmationRow[] | null> {
  const admin = await getAdminUser()
  if (!admin) return null
  const r = await query<{
    id: string
    agent_name: string
    owner_username: string
    action_id: string
    scope: string
    summary: string
    payload: Record<string, unknown>
    status: string
    result: Record<string, unknown> | null
    created_at: string
    expires_at: string
  }>(
    `SELECT c.id, t.name AS agent_name, u.username AS owner_username,
            c.action_id, c.scope, c.summary, c.payload, c.status, c.result,
            c.created_at::text AS created_at, c.expires_at::text AS expires_at
     FROM erp.agent_confirmations c
     JOIN erp.agent_tokens t ON t.id = c.token_id
     JOIN erp.users u ON u.id = c.owner_user_id
     WHERE ($1::text IS NULL OR c.status = $1)
     ORDER BY c.created_at DESC LIMIT 100`,
    [status || null],
  )
  return r.rows.map((row) => ({
    id: row.id,
    agentName: row.agent_name,
    ownerUsername: row.owner_username,
    actionId: row.action_id,
    scope: row.scope,
    summary: row.summary,
    payload: row.payload ?? {},
    status: row.status,
    result: row.result,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  }))
}

async function createConfirmation(
  principal: AgentPrincipal,
  tool: AgentToolDef,
  args: ToolArgs,
): Promise<{ confirmationId: string; status: string }> {
  const instruction = strArg(args, 'instruction') || null
  const summary = confirmationSummary({ agentName: principal.agentName, tool, instruction })
  const idem = strArg(args, 'idempotencyKey') || null
  const r = await query<{ id: string; status: string }>(
    `INSERT INTO erp.agent_confirmations
       (token_id, owner_user_id, action_id, scope, summary, payload, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
     ON CONFLICT (token_id, idempotency_key) WHERE idempotency_key IS NOT NULL
     DO UPDATE SET summary = EXCLUDED.summary
     RETURNING id, status`,
    [
      principal.tokenId,
      principal.ownerUserId,
      tool.actionId,
      tool.scope,
      summary,
      JSON.stringify(args),
      idem,
    ],
  )
  return { confirmationId: r.rows[0].id, status: r.rows[0].status }
}

/** 人确认后执行结构化载荷；未接通的动作明确失败，不假装成功 */
async function executeConfirmationPayload(
  actionId: string,
  payload: ToolArgs,
): Promise<{ ok: boolean; message: string; data?: unknown }> {
  const params = (payload.params ?? payload) as ToolArgs
  switch (actionId) {
    case 'customer.create': {
      const res = await createCustomer(params as never)
      return res.ok
        ? { ok: true, message: `客户已创建：${res.customer.code} ${res.customer.name}`, data: res.customer }
        : { ok: false, message: res.errors.map((e) => e.message).join('；') }
    }
    case 'customer.update': {
      const res = await updateCustomer(params as never)
      return res.ok
        ? { ok: true, message: `客户已修改：${res.customer.code} ${res.customer.name}`, data: res.customer }
        : { ok: false, message: res.errors.map((e) => e.message).join('；') }
    }
    case 'supplier.create': {
      const res = await createSupplier(params as never)
      return res.ok
        ? { ok: true, message: '供应商已创建', data: res.supplier }
        : { ok: false, message: res.errors.map((e) => e.message).join('；') }
    }
    case 'supplier.update': {
      const res = await updateSupplier(params as never)
      return res.ok
        ? { ok: true, message: '供应商已修改', data: res.supplier }
        : { ok: false, message: res.errors.map((e) => e.message).join('；') }
    }
    case 'order.update': {
      const res = await updateOrderMeta({
        orderId: String(params.orderId ?? ''),
        expectedShipDate: params.expectedShipDate as string | null | undefined,
        title: params.title as string | undefined,
        notes: params.notes as string | null | undefined,
        poNumber: params.poNumber as string | null | undefined,
      })
      return res.ok
        ? { ok: true, message: '订单已修改' }
        : { ok: false, message: res.errors.map((e) => e.message).join('；') }
    }
    case 'order.advance_status': {
      const res = await advanceOrderStatus({
        orderId: String(params.orderId ?? ''),
        nextStatus: params.nextStatus as OrderStatus,
      })
      return res.ok
        ? { ok: true, message: '订单状态已推进' }
        : { ok: false, message: res.errors.map((e) => e.message).join('；') }
    }
    default:
      return {
        ok: false,
        message: `动作 ${actionId} 的 MCP 结构化执行尚未接通，请在 ERP 页面完成；本次确认单未产生数据变更。`,
      }
  }
}

export async function decideAgentConfirmation(
  confirmationId: string,
  approve: boolean,
): Promise<AgentAdminResult> {
  const admin = await getAdminUser()
  if (!admin) return NOT_ADMIN
  const cur = await query<{
    id: string
    action_id: string
    payload: ToolArgs
    status: string
    expires_at: string
    summary: string
  }>(
    `SELECT id, action_id, payload, status, expires_at::text AS expires_at, summary
     FROM erp.agent_confirmations WHERE id = $1`,
    [confirmationId],
  )
  const row = cur.rows[0]
  if (!row) return { ok: false, error: '确认单不存在' }
  if (row.status !== 'pending') return { ok: false, error: `确认单状态为 ${row.status}，不能重复处理` }
  if (Date.parse(row.expires_at) <= Date.now()) {
    await query(`UPDATE erp.agent_confirmations SET status = 'expired' WHERE id = $1`, [
      confirmationId,
    ])
    return { ok: false, error: '确认单已过期，请让智能体重新提交' }
  }
  if (!approve) {
    await query(
      `UPDATE erp.agent_confirmations
       SET status = 'rejected', decided_by = $2, decided_at = now() WHERE id = $1`,
      [confirmationId, admin.id],
    )
    return { ok: true, id: confirmationId }
  }
  await query(
    `UPDATE erp.agent_confirmations
     SET status = 'approved', decided_by = $2, decided_at = now()
     WHERE id = $1 AND status = 'pending'`,
    [confirmationId, admin.id],
  )
  const result = await withAuditContext(
    { source: 'ai', actorId: admin.id },
    () => executeConfirmationPayload(row.action_id, row.payload ?? {}),
  )
  await query(
    `UPDATE erp.agent_confirmations
     SET status = $2, result = $3::jsonb, executed_at = now() WHERE id = $1`,
    [
      confirmationId,
      result.ok ? 'executed' : 'failed',
      JSON.stringify({ message: result.message, data: result.data ?? null }),
    ],
  )
  return result.ok
    ? { ok: true, id: confirmationId }
    : { ok: false, error: result.message }
}

// ─── MCP 工具调用入口 ────────────────────────────────────────────────────────

export type AgentToolCallResult =
  | { ok: true; data: unknown }
  | { ok: false; error: string; code: string }

export async function callAgentTool(
  principal: AgentPrincipal,
  toolName: string,
  args: ToolArgs,
): Promise<AgentToolCallResult> {
  const tool = findAgentTool(toolName)
  if (!tool) {
    return { ok: false, error: `未知工具 ${toolName}`, code: 'UNKNOWN_TOOL' }
  }
  const denial = agentToolDenial(tool, principal.scopes)
  if (denial) {
    await logAgentCall(principal, tool, 'denied', { reason: denial })
    return { ok: false, error: denial, code: 'SCOPE_DENIED' }
  }
  try {
    if (tool.actionId === 'agent.confirmation_status') {
      const id = strArg(args, 'confirmationId')
      const r = await query<{ id: string; status: string; summary: string; result: unknown }>(
        `SELECT id, status, summary, result FROM erp.agent_confirmations
         WHERE id = $1 AND token_id = $2`,
        [id, principal.tokenId],
      )
      if (!r.rows.length) return { ok: false, error: '确认单不存在或不属于该令牌', code: 'NOT_FOUND' }
      await logAgentCall(principal, tool, 'ok')
      return { ok: true, data: r.rows[0] }
    }
    if (tool.scope === 'read') {
      const data = await runReadTool(tool, args)
      await logAgentCall(principal, tool, 'ok')
      return { ok: true, data }
    }
    const confirmation = await createConfirmation(principal, tool, args)
    await logAgentCall(principal, tool, 'pending_confirmation', {
      confirmationId: confirmation.confirmationId,
    })
    return {
      ok: true,
      data: {
        confirmationId: confirmation.confirmationId,
        status: confirmation.status,
        message:
          '已生成待确认单，尚未执行。请让人在 ERP「智能体接入」页核对清单并点确认，之后用 erp_confirmation_status 查结果。',
      },
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : '工具执行失败'
    await logAgentCall(principal, tool, 'error', { reason: message.slice(0, 200) })
    return { ok: false, error: message, code: 'EXECUTION_ERROR' }
  }
}

/** 当前登录用户（管理页展示归属候选） */
export async function listAgentOwnerCandidates(): Promise<
  Array<{ id: string; username: string; role: string }> | null
> {
  const admin = await getAdminUser()
  if (!admin) return null
  const r = await query<{ id: string; username: string; role: string }>(
    'SELECT id, username, role FROM erp.users WHERE active ORDER BY username',
  )
  return r.rows
}

export async function currentUserId(): Promise<string | null> {
  return (await getCurrentUser())?.id ?? null
}
