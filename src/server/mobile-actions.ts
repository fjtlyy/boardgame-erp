'use server'

import {
  AiActionProposalSchema,
  type AiActionProposal,
  type AiActionReceipt,
} from '@/lib/ai-actions'
import { query } from '@/lib/db'
import { isValidIdempotencyKey } from '@/lib/mobile-chat'
import { ORDER_STATUS_LABELS } from '@/lib/order-status-workflow'
import { logServerError } from '@/lib/server-errors'

import { ArApValidationError, savePayment } from './ar-ap'
import { requireAdmin, requireUser } from './auth'
import { exportDielineProjectPack } from '@/lib/dieline/project-export'
import type { DielineProject } from '@/lib/dieline/projects'

import { uploadOrderFiles } from './order-files'
import { advanceOrderStatus, getOrder, updateOrder, updateOrderMeta } from './orders'
import { createShipment } from './shipments'

export type MobileActionResult =
  | { ok: true; receipt: AiActionReceipt; alreadyExisted: boolean }
  | { ok: false; errors: string[] }

const inFlightActions = new Map<string, Promise<MobileActionResult>>()

function isMissingActionLogsTable(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === '42P01'
  )
}

type ClaimOutcome =
  | { state: 'claimed'; auditTracked: boolean }
  | { state: 'cached'; receipt: AiActionReceipt }
  | { state: 'busy' }

/**
 * 在 erp.ai_action_logs 原子占坑：
 * - 首次执行插入 pending 行；
 * - 已有 succeeded 记录直接返回缓存回执；
 * - 已有 failed 记录原子重置为 pending 后重试；
 * - 未执行 0038 迁移（42P01）时降级为仅进程内单飞防重。
 */
export async function claimAiActionLog(input: {
  idempotencyKey: string
  actionType: 'create_order' | 'advance_order_status' | 'create_shipment' | 'record_payment' | 'update_order' | 'save_dieline_to_order' | 'update_order' | 'save_dieline_to_order'
  targetType: string | null
  targetId: string | null
  targetLabel: string | null
  payload: unknown
  userId: string
  originalText?: string | null
  diff?: unknown
}): Promise<ClaimOutcome> {
  try {
    let ins: { rows: Array<{ id: string }> }
    try {
      ins = await query<{ id: string }>(
        `INSERT INTO erp.ai_action_logs
           (idempotency_key, action_type, target_type, target_id, target_label, payload, status, executed_by, original_text, diff)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'pending', $7, $8, $9::jsonb)
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING id`,
        [
          input.idempotencyKey,
          input.actionType,
          input.targetType,
          input.targetId,
          input.targetLabel,
          JSON.stringify(input.payload ?? {}),
          input.userId,
          input.originalText ?? null,
          input.diff ? JSON.stringify(input.diff) : null,
        ],
      )
    } catch (e) {
      const code = (e as { code?: string })?.code
      if (code === '23514') {
        // 0043 未跑：新动作类型被旧 CHECK 拒绝，降级为进程内防重（部署应先跑迁移）
        return { state: 'claimed', auditTracked: false }
      }
      if (code !== '42703') throw e
      ins = await query<{ id: string }>(
        `INSERT INTO erp.ai_action_logs
           (idempotency_key, action_type, target_type, target_id, target_label, payload, status, executed_by)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'pending', $7)
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING id`,
        [
          input.idempotencyKey,
          input.actionType,
          input.targetType,
          input.targetId,
          input.targetLabel,
          JSON.stringify(input.payload ?? {}),
          input.userId,
        ],
      )
    }
    if (ins.rows[0]) return { state: 'claimed', auditTracked: true }

    const existing = await query<{ status: string; result: AiActionReceipt | null }>(
      `SELECT status, result FROM erp.ai_action_logs WHERE idempotency_key = $1 LIMIT 1`,
      [input.idempotencyKey],
    )
    const row = existing.rows[0]
    if (!row) return { state: 'claimed', auditTracked: false }
    if (row.status === 'succeeded' && row.result) {
      return { state: 'cached', receipt: row.result }
    }
    if (row.status === 'pending') {
      return { state: 'busy' }
    }
    const retry = await query<{ id: string }>(
      `UPDATE erp.ai_action_logs
       SET status = 'pending', error_message = NULL, completed_at = NULL
       WHERE idempotency_key = $1 AND status = 'failed'
       RETURNING id`,
      [input.idempotencyKey],
    )
    return retry.rows[0] ? { state: 'claimed', auditTracked: true } : { state: 'busy' }
  } catch (e) {
    if (isMissingActionLogsTable(e)) {
      return { state: 'claimed', auditTracked: false }
    }
    throw e
  }
}

export async function finalizeAiActionLog(
  idempotencyKey: string,
  auditTracked: boolean,
  outcome: { ok: true; receipt: AiActionReceipt; targetId?: string | null } | { ok: false; error: string },
): Promise<void> {
  if (!auditTracked) return
  try {
    if (outcome.ok) {
      await query(
        `UPDATE erp.ai_action_logs
         SET status = 'succeeded',
             result = $2::jsonb,
             target_id = COALESCE($3, target_id),
             completed_at = now()
         WHERE idempotency_key = $1`,
        [idempotencyKey, JSON.stringify(outcome.receipt), outcome.targetId ?? null],
      )
    } else {
      await query(
        `UPDATE erp.ai_action_logs
         SET status = 'failed',
             error_message = $2,
             completed_at = now()
         WHERE idempotency_key = $1`,
        [idempotencyKey, outcome.error.slice(0, 1000)],
      )
    }
  } catch (e) {
    if (!isMissingActionLogsTable(e)) {
      logServerError('finalizeAiActionLog', e)
    }
  }
}

export type AiActionLogRow = {
  id: string
  actionType: 'create_order' | 'advance_order_status' | 'create_shipment' | 'record_payment' | 'update_order' | 'save_dieline_to_order' | 'update_order' | 'save_dieline_to_order'
  targetType: string | null
  targetId: string | null
  targetLabel: string | null
  status: 'pending' | 'succeeded' | 'failed'
  result: AiActionReceipt | null
  errorMessage: string | null
  createdAt: string
  completedAt: string | null
}

/** 读取当前用户最近的 AI 授权执行审计记录（未跑 0038 迁移时降级提示） */
export async function listMyAiActionLogs(limit = 20): Promise<{
  ok: true
  logs: AiActionLogRow[]
  migrationMissing: boolean
}> {
  const user = await requireUser()
  const safeLimit = Math.min(50, Math.max(1, Math.floor(limit)))
  try {
    const r = await query<{
      id: string
      action_type: AiActionLogRow['actionType']
      target_type: string | null
      target_id: string | null
      target_label: string | null
      status: AiActionLogRow['status']
      result: AiActionReceipt | null
      error_message: string | null
      created_at: string
      completed_at: string | null
    }>(
      `SELECT id, action_type, target_type, target_id, target_label, status, result,
              error_message, created_at, completed_at
       FROM erp.ai_action_logs
       WHERE executed_by = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [user.id, safeLimit],
    )
    return {
      ok: true,
      migrationMissing: false,
      logs: r.rows.map((row) => ({
        id: row.id,
        actionType: row.action_type,
        targetType: row.target_type,
        targetId: row.target_id,
        targetLabel: row.target_label,
        status: row.status,
        result: row.result,
        errorMessage: row.error_message,
        createdAt: row.created_at,
        completedAt: row.completed_at,
      })),
    }
  } catch (e) {
    if (isMissingActionLogsTable(e)) {
      return { ok: true, logs: [], migrationMissing: true }
    }
    throw e
  }
}

/**
 * 统一行动执行器：用户在手机端/助手确认卡点击「允许」后执行。
 * 严格重新校验用户、管理员权限、schema 与业务状态机，并带原子幂等与单飞锁。
 */
export async function executeMobileAction(
  proposal: AiActionProposal,
  idempotencyKey: string,
): Promise<MobileActionResult> {
  const user = await requireUser()
  if (!isValidIdempotencyKey(idempotencyKey)) {
    return { ok: false, errors: ['确认标识不合法，请重新生成确认卡'] }
  }

  const parsed = AiActionProposalSchema.safeParse(proposal)
  if (!parsed.success) {
    return { ok: false, errors: ['行动参数格式不合法'] }
  }
  const action = parsed.data
  if (action.missing.length > 0 || !action.payload) {
    return { ok: false, errors: action.missing.length > 0 ? action.missing : ['缺少执行要素'] }
  }

  // 管理员写操作服务端二次强校验（绝不信任客户端）
  if (action.type === 'record_payment') {
    await requireAdmin()
  }

  const flightKey = `${user.id}:${action.type}:${idempotencyKey}`
  const inflight = inFlightActions.get(flightKey)
  if (inflight) return inflight

  const run = (async (): Promise<MobileActionResult> => {
    if (!action.payload) {
      return { ok: false, errors: ['缺少执行要素'] }
    }
    const targetInfo =
      action.type === 'record_payment'
        ? {
            type: action.payload.direction === 'in' ? 'customer' : 'supplier',
            id: action.payload.customerId ?? action.payload.supplierId,
            label: action.payload.partyName,
          }
        : { type: 'order', id: action.payload.orderId, label: action.payload.orderCode }

    const claim = await claimAiActionLog({
      idempotencyKey,
      actionType: action.type,
      targetType: targetInfo.type,
      targetId: targetInfo.id,
      targetLabel: targetInfo.label,
      payload: action.payload,
      userId: user.id,
      originalText:
        action.type === 'update_order' || action.type === 'save_dieline_to_order'
          ? action.payload.originalText
          : null,
      diff: action.diff,
    })

    if (claim.state === 'cached') {
      return { ok: true, receipt: claim.receipt, alreadyExisted: true }
    }
    if (claim.state === 'busy') {
      return { ok: false, errors: ['该操作正在执行中，请勿重复提交'] }
    }

    try {
      if (action.type === 'advance_order_status') {
        const p = action.payload
        if (!p) return { ok: false, errors: ['缺少执行要素'] }
        const res = await advanceOrderStatus({
          orderId: p.orderId,
          nextStatus: p.nextStatus,
        })
        if (!res.ok) {
          const msgs = res.errors.map((e) => e.message)
          await finalizeAiActionLog(idempotencyKey, claim.auditTracked, {
            ok: false,
            error: msgs.join('；'),
          })
          return { ok: false, errors: msgs }
        }
        const label = ORDER_STATUS_LABELS[p.nextStatus] ?? p.nextStatus
        const receipt: AiActionReceipt = {
          summary: `订单 ${p.orderCode} 已推进为「${label}」`,
          href: `/orders/${p.orderId}`,
          code: p.orderCode,
        }
        await finalizeAiActionLog(idempotencyKey, claim.auditTracked, {
          ok: true,
          receipt,
          targetId: p.orderId,
        })
        return { ok: true, receipt, alreadyExisted: false }
      }

      if (action.type === 'create_shipment') {
        const p = action.payload
        if (!p) return { ok: false, errors: ['缺少执行要素'] }
        const res = await createShipment({
          orderId: p.orderId,
          carrier: p.carrier,
          trackingNo: p.trackingNo,
          shipDate: p.shipDate,
          shipAddress: {},
          notes: p.notes ?? '手机/AI助手授权登记发货',
          items: p.items.map((it) => ({
            componentId: it.componentId,
            quantity: it.quantity,
          })),
        })
        if (!res.ok) {
          const msgs = res.errors.map((e) => e.message)
          await finalizeAiActionLog(idempotencyKey, claim.auditTracked, {
            ok: false,
            error: msgs.join('；'),
          })
          return { ok: false, errors: msgs }
        }
        const receipt: AiActionReceipt = {
          summary: `已登记第 ${res.batchNo} 批发货 ${res.shipmentCode}（${p.sets.toLocaleString()} 套）`,
          href: `/orders/${p.orderId}`,
          code: res.shipmentCode,
        }
        await finalizeAiActionLog(idempotencyKey, claim.auditTracked, {
          ok: true,
          receipt,
          targetId: res.shipmentId,
        })
        return { ok: true, receipt, alreadyExisted: false }
      }


      if (action.type === 'update_order') {
        const p = action.payload
        const order = await getOrder(p.orderId)
        if (!order) return { ok: false, errors: ['订单不存在或已被删除'] }
        // 旧值复核：确认卡生成后订单被他人改动则拒绝，防覆盖
        const before = p.expectedBefore
        if (
          order.expectedShipDate !== before.expectedShipDate ||
          order.totalSets !== before.totalSets ||
          order.title !== before.title ||
          order.notes !== before.notes ||
          order.poNumber !== before.poNumber ||
          order.status !== before.status
        ) {
          const msg = '订单在确认卡生成后已被修改，请重新下指令核对最新值'
          await finalizeAiActionLog(idempotencyKey, claim.auditTracked, { ok: false, error: msg })
          return { ok: false, errors: [msg] }
        }
        const ch = p.changes
        let res: { ok: boolean; errors?: Array<{ message: string }> }
        if (order.status === 'draft') {
          const items = order.components.items.map((it) => {
            const next = { ...it, values: { ...it.values } }
            if (ch.totalSets !== undefined) next.productSets = ch.totalSets
            if (ch.componentSpec && it.type === ch.componentSpec.componentType) {
              if (ch.componentSpec.componentType === 'card') next.values.sizeMm = ch.componentSpec.sizeMm
              else next.values.outerSizeMm = ch.componentSpec.sizeMm
            }
            return {
              id: next.id,
              type: next.type,
              alias: next.alias ?? null,
              values: next.values,
              productGroup: next.productGroup ?? null,
              productName: next.productName ?? null,
              productSets: next.productSets ?? null,
            }
          })
          res = await updateOrder({
            orderId: order.id,
            customerId: order.customerId,
            title: ch.title ?? order.title,
            poNumber: ch.poNumber ?? order.poNumber,
            currency: order.currency,
            totalAmount: order.totalAmount,
            expectedShipDate:
              ch.expectedShipDate !== undefined ? ch.expectedShipDate : order.expectedShipDate,
            notes: ch.notes !== undefined ? ch.notes : order.notes,
            components: items,
          })
        } else {
          if (ch.totalSets !== undefined || ch.componentSpec) {
            const msg = '非草稿订单不能直接改套数/部件规格，请走订单变更流程'
            await finalizeAiActionLog(idempotencyKey, claim.auditTracked, { ok: false, error: msg })
            return { ok: false, errors: [msg] }
          }
          res = await updateOrderMeta({
            orderId: order.id,
            expectedShipDate: ch.expectedShipDate,
            title: ch.title,
            notes: ch.notes,
            poNumber: ch.poNumber,
          })
        }
        if (!res.ok) {
          const msgs = (res.errors ?? []).map((e) => e.message)
          await finalizeAiActionLog(idempotencyKey, claim.auditTracked, {
            ok: false,
            error: msgs.join('；'),
          })
          return { ok: false, errors: msgs }
        }
        const receipt: AiActionReceipt = {
          summary: `订单 ${p.orderCode} 已按确认卡修改`,
          href: `/orders/${p.orderId}`,
          code: p.orderCode,
        }
        await finalizeAiActionLog(idempotencyKey, claim.auditTracked, {
          ok: true,
          receipt,
          targetId: p.orderId,
        })
        return { ok: true, receipt, alreadyExisted: false }
      }

      if (action.type === 'save_dieline_to_order') {
        const p = action.payload
        const order = await getOrder(p.orderId)
        if (!order) return { ok: false, errors: ['订单不存在或已被删除'] }
        if (!order.components.items.some((it) => it.id === p.componentId)) {
          const msg = '所选部件已不在该订单 BOM 中，请重新生成确认卡'
          await finalizeAiActionLog(idempotencyKey, claim.auditTracked, { ok: false, error: msg })
          return { ok: false, errors: [msg] }
        }
        const now = new Date().toISOString()
        const project: DielineProject = {
          schemaVersion: 1,
          id: `ai-${idempotencyKey}`,
          name: `${p.orderCode} ${p.componentLabel}`,
          notes: 'AI 自然语言生成',
          components: [
            {
              id: 'ai-component',
              name: p.componentLabel,
              gameName: p.productName ?? '',
              templateId: p.templateId,
              params: p.params,
              quantity: 1,
              notes: '',
              updatedAt: now,
              orderComponentId: p.componentId,
            },
          ],
          createdAt: now,
          updatedAt: now,
        }
        const pack = await exportDielineProjectPack(project)
        const files = pack.componentFiles.map((f) => ({
          fileName: `${p.componentLabel}-${f.fileName}`.replace(/[\\/:*?"<>|]/g, '-'),
          mimeType: f.fileName.endsWith('.pdf')
            ? 'application/pdf'
            : f.fileName.endsWith('.svg')
              ? 'image/svg+xml'
              : f.fileName.endsWith('.dxf')
                ? 'application/dxf'
                : 'application/json',
          buffer:
            typeof f.content === 'string'
              ? new TextEncoder().encode(f.content)
              : f.content,
        }))
        const results = await uploadOrderFiles({
          orderId: p.orderId,
          category: 'die',
          componentId: p.componentId,
          note: 'AI 自然语言生成刀线',
          files,
          actorId: user.id,
        })
        const dup = results.filter((r) => r.duplicate).length
        const receipt: AiActionReceipt = {
          summary: `刀线已存入 ${p.orderCode}「${p.componentLabel}」刀模类别（${results.length} 个文件${dup ? `，${dup} 个与当前版相同` : ''}）`,
          href: `/orders/${p.orderId}`,
          code: p.orderCode,
        }
        await finalizeAiActionLog(idempotencyKey, claim.auditTracked, {
          ok: true,
          receipt,
          targetId: p.orderId,
        })
        return { ok: true, receipt, alreadyExisted: false }
      }

      // record_payment（已在上方 requireAdmin）
      const p = action.payload
      if (!p) return { ok: false, errors: ['缺少执行要素'] }
      const allocations =
        p.direction === 'in' && p.allocateOrderId
          ? [
              {
                targetKind: 'order' as const,
                targetId: p.allocateOrderId,
                amountCents: p.amountCents,
              },
            ]
          : []
      const res = await savePayment(
        {
          direction: p.direction,
          customerId: p.customerId,
          supplierId: p.supplierId,
          amountCents: p.amountCents,
          currency: p.currency,
          paidOn: p.paidOn,
          method: p.method,
          note: p.note,
          allocations,
        },
        user.id,
      )
      const receipt: AiActionReceipt = {
        summary: `已入账${p.direction === 'in' ? '收款' : '付款'} ${p.currency} ${(p.amountCents / 100).toFixed(2)}（${p.partyName}）`,
        href: '/finance',
        code: p.allocateOrderCode,
      }
      await finalizeAiActionLog(idempotencyKey, claim.auditTracked, {
        ok: true,
        receipt,
        targetId: res.id,
      })
      return { ok: true, receipt, alreadyExisted: false }
    } catch (e) {
      const msg =
        e instanceof ArApValidationError
          ? e.errors.join('；')
          : e instanceof Error
            ? e.message
            : '执行失败，请重试'
      if (!(e instanceof ArApValidationError)) {
        logServerError(`executeMobileAction:${action.type}`, e)
      }
      await finalizeAiActionLog(idempotencyKey, claim.auditTracked, { ok: false, error: msg })
      return { ok: false, errors: e instanceof ArApValidationError ? e.errors : [msg] }
    }
  })()

  inFlightActions.set(flightKey, run)
  try {
    return await run
  } finally {
    inFlightActions.delete(flightKey)
  }
}
