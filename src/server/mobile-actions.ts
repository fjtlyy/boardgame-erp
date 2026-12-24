'use server'

import {
  AiActionProposalSchema,
  type AiActionProposal,
  type AiActionReceipt,
} from '@/lib/ai-actions'
import { query } from '@/lib/db'
import { AI_ACTION_LEASE_MS, isAiLeaseExpired } from '@/lib/db-audit-batch1'
import { aiActionPayloadHash } from './ai-idempotency'
import { isValidIdempotencyKey } from '@/lib/mobile-chat'
import { ORDER_STATUS_LABELS } from '@/lib/order-status-workflow'
import { logServerError } from '@/lib/server-errors'

import { ArApValidationError, savePayment, updatePaymentTerms } from './ar-ap'
import {
  archiveCustomer,
  createCustomer,
  getCustomer,
  restoreCustomer,
  updateCustomer,
} from './customers'
import {
  archiveSupplier,
  createSupplier,
  getSupplier,
  restoreSupplier,
  updateSupplier,
} from './suppliers'
import { mutateDictionary } from './dictionary'
import {
  buildCustomsDraft,
  getCustomsDeclaration,
  saveCustomsDeclaration,
} from './customs-declarations'
import { createPaperOrder, getPaperOrder, transitionPaperOrder, updatePaperOrder } from './paper-orders'
import { generatePaperOrdersForOrder } from './paper-order-actions'
import { requireAdmin, requireUser } from './auth'
import { withAuditContext } from './entity-audit'
import { exportDielineProjectPack } from '@/lib/dieline/project-export'
import type { DielineProject } from '@/lib/dieline/projects'

import {
  assignOrderFiles,
  listCarryCandidates,
  listOrderFiles,
  renameOrRecategorizeOrderFile,
  listPrintExemptions,
  setPrintExemption,
  restoreOrderFile,
  rollbackOrderFile,
  softDeleteOrderFile,
  uploadOrderFiles,
} from './order-files'
import { advanceOrderStatus, createOrder, getOrder, updateOrder, updateOrderMeta } from './orders'
import { executeBulkQuantityUpdate } from './ai-bulk-component-quantity'
import { BULK_KIND_LABELS, BULK_KIND_UNITS } from '@/lib/ai-bulk-component-quantity'
import { createShipment, deleteShipment, updateShipment } from './shipments'
import { createSubContract, updateSubContractDraft } from './subcontracts'
import {
  confirmIncomingInvoice,
  getIncomingInvoiceDetail,
  updateIncomingInvoice,
} from './incoming-invoices'
import { loadTaxRebates, updateRebateRecord } from './tax-rebate'
import { convertQuoteToOrder } from './quote-profit'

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
  | { state: 'conflict' }

/**
 * 在 erp.ai_action_logs 原子占坑（0047 租约 + 载荷绑定）：
 * - 首次执行插入 pending 行，带 payload_hash 与租约到期时间；
 * - 同键但用户/动作/载荷不一致 → conflict，不复用他人回执、不重复执行；
 * - 已有 succeeded 且绑定一致 → 返回缓存回执；
 * - pending 租约未过期 → busy；租约过期（进程崩溃）→ 原子回收重试；
 * - failed → 原子重置为 pending 后重试；
 * - 未执行迁移（42P01/42703/23514）时降级为仅进程内单飞防重。
 */
export async function claimAiActionLog(input: {
  idempotencyKey: string
  actionType: 'create_order' | 'advance_order_status' | 'create_shipment' | 'record_payment' | 'update_order' | 'save_dieline_to_order' | 'create_subcontract' | 'update_subcontract' | 'update_shipment' | 'delete_shipment' | 'confirm_invoice' | 'update_invoice' | 'copy_order' | 'update_tax_rebate' | 'convert_quote' | 'create_party' | 'update_party' | 'archive_party' | 'update_dictionary' | 'update_order_file' | 'delete_order_file' | 'generate_customs' | 'create_paper_order' | 'update_paper_order' | 'generate_paper_orders' | 'confirm_paper_order' | 'bulk_update_component_quantity' | 'set_print_exemption'
  targetType: string | null
  targetId: string | null
  targetLabel: string | null
  payload: unknown
  userId: string
  originalText?: string | null
  diff?: unknown
}): Promise<ClaimOutcome> {
  const payloadHash = aiActionPayloadHash(input.actionType, input.payload)
  const leaseExpiresAt = new Date(Date.now() + AI_ACTION_LEASE_MS)
  try {
    let ins: { rows: Array<{ id: string }> }
    try {
      ins = await query<{ id: string }>(
        `INSERT INTO erp.ai_action_logs
           (idempotency_key, action_type, target_type, target_id, target_label, payload, status, executed_by, original_text, diff, payload_hash, lease_expires_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'pending', $7, $8, $9::jsonb, $10, $11)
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
          payloadHash,
          leaseExpiresAt,
        ],
      )
    } catch (e) {
      const code = (e as { code?: string })?.code
      if (code === '23514') {
        // 0043 未跑：新动作类型被旧 CHECK 拒绝，降级为进程内防重（部署应先跑迁移）
        return { state: 'claimed', auditTracked: false }
      }
      if (code !== '42703') throw e
      // 0043/0047 未跑：退回旧列集合（无 original_text/diff/租约列）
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
      } catch (e2) {
        if ((e2 as { code?: string })?.code !== '42703') throw e2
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
    }
    if (ins.rows[0]) return { state: 'claimed', auditTracked: true }

    const existing = await query<{
      status: string
      result: AiActionReceipt | null
      action_type: string
      executed_by: string
      payload_hash: string | null
      lease_expires_at: string | null
      created_at: string
    }>(
      `SELECT status, result, action_type, executed_by, payload_hash,
              lease_expires_at::text, created_at::text
       FROM erp.ai_action_logs WHERE idempotency_key = $1 LIMIT 1`,
      [input.idempotencyKey],
    ).catch(async (e: unknown) => {
      if ((e as { code?: string })?.code !== '42703') throw e
      // 0047 未跑：无哈希/租约列，按用户+动作绑定、旧 pending 超时回收
      const legacy = await query<{
        status: string
        result: AiActionReceipt | null
        action_type: string
        executed_by: string
        created_at: string
      }>(
        `SELECT status, result, action_type, executed_by, created_at::text
         FROM erp.ai_action_logs WHERE idempotency_key = $1 LIMIT 1`,
        [input.idempotencyKey],
      )
      return {
        rows: legacy.rows.map((r) => ({ ...r, payload_hash: null, lease_expires_at: null })),
      }
    })
    const row = existing.rows[0]
    if (!row) return { state: 'claimed', auditTracked: false }
    // 键绑定：同键必须同用户、同动作、同载荷（旧行无哈希时至少同用户同动作）
    if (
      row.executed_by !== input.userId ||
      row.action_type !== input.actionType ||
      (row.payload_hash !== null && row.payload_hash !== payloadHash)
    ) {
      return { state: 'conflict' }
    }
    if (row.status === 'succeeded' && row.result) {
      return { state: 'cached', receipt: row.result }
    }
    if (
      row.status === 'pending' &&
      !isAiLeaseExpired({ leaseExpiresAt: row.lease_expires_at, createdAt: row.created_at })
    ) {
      return { state: 'busy' }
    }
    // failed 重试或 pending 租约过期回收：原子条件更新，只有一个进程能抢到
    const retry = await query<{ id: string }>(
      `UPDATE erp.ai_action_logs
       SET status = 'pending', error_message = NULL, completed_at = NULL,
           payload_hash = COALESCE(payload_hash, $2),
           lease_expires_at = $3,
           attempt_count = attempt_count + 1
       WHERE idempotency_key = $1
         AND (status = 'failed'
              OR (status = 'pending'
                  AND COALESCE(lease_expires_at, created_at + interval '10 minutes') <= now()))
       RETURNING id`,
      [input.idempotencyKey, payloadHash, leaseExpiresAt],
    ).catch(async (e: unknown) => {
      if ((e as { code?: string })?.code !== '42703') throw e
      return query<{ id: string }>(
        `UPDATE erp.ai_action_logs
         SET status = 'pending', error_message = NULL, completed_at = NULL,
             created_at = now()
         WHERE idempotency_key = $1
           AND (status = 'failed'
                OR (status = 'pending' AND created_at + interval '10 minutes' <= now()))
         RETURNING id`,
        [input.idempotencyKey],
      )
    })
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
             lease_expires_at = NULL,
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
             lease_expires_at = NULL,
             error_message = $2,
             completed_at = now()
         WHERE idempotency_key = $1`,
        [idempotencyKey, outcome.error.slice(0, 1000)],
      )
    }
  } catch (e) {
    if ((e as { code?: string })?.code === '42703') {
      // 0047 未跑：无租约列，退回旧列集合回写状态
      try {
        if (outcome.ok) {
          await query(
            `UPDATE erp.ai_action_logs
             SET status = 'succeeded', result = $2::jsonb,
                 target_id = COALESCE($3, target_id), completed_at = now()
             WHERE idempotency_key = $1`,
            [idempotencyKey, JSON.stringify(outcome.receipt), outcome.targetId ?? null],
          )
        } else {
          await query(
            `UPDATE erp.ai_action_logs
             SET status = 'failed', error_message = $2, completed_at = now()
             WHERE idempotency_key = $1`,
            [idempotencyKey, outcome.error.slice(0, 1000)],
          )
        }
      } catch (e2) {
        if (!isMissingActionLogsTable(e2)) logServerError('finalizeAiActionLog', e2)
      }
    } else if (!isMissingActionLogsTable(e)) {
      logServerError('finalizeAiActionLog', e)
    }
  }
}

export type AiActionLogRow = {
  id: string
  actionType: 'create_order' | 'advance_order_status' | 'create_shipment' | 'record_payment' | 'update_order' | 'save_dieline_to_order' | 'create_subcontract' | 'update_subcontract' | 'update_shipment' | 'delete_shipment' | 'confirm_invoice' | 'update_invoice' | 'copy_order' | 'update_tax_rebate' | 'convert_quote' | 'create_party' | 'update_party' | 'archive_party' | 'update_dictionary' | 'update_order_file' | 'delete_order_file' | 'generate_customs' | 'create_paper_order' | 'update_paper_order' | 'generate_paper_orders' | 'confirm_paper_order' | 'bulk_update_component_quantity' | 'set_print_exemption'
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
  if (
    action.type === 'record_payment' ||
    action.type === 'delete_shipment' ||
    action.type === 'confirm_invoice' ||
    action.type === 'update_invoice' ||
    action.type === 'update_tax_rebate' ||
    action.type === 'convert_quote' ||
    action.type === 'archive_party' ||
    action.type === 'update_dictionary' ||
    action.type === 'delete_order_file' ||
    action.type === 'generate_customs' ||
    action.type === 'confirm_paper_order' ||
    action.type === 'bulk_update_component_quantity' ||
    // 含账期（付款条款）变更的客户/供应商确认卡同样仅管理员
    ((action.type === 'create_party' || action.type === 'update_party') &&
      action.payload?.fields.termsDays !== undefined)
  ) {
    await requireAdmin()
  }

  const flightKey = `${user.id}:${action.type}:${idempotencyKey}`
  const inflight = inFlightActions.get(flightKey)
  if (inflight) return inflight

  // AI 确认卡执行段：实体审计来源标 ai 并关联 ai_action_logs（幂等键）
  const run = withAuditContext(
    { source: 'ai', actorId: user.id, aiIdempotencyKey: idempotencyKey },
    async (): Promise<MobileActionResult> => {
    if (!action.payload) {
      return { ok: false, errors: ['缺少执行要素'] }
    }
    const targetInfo = ((): { type: string; id: string | null; label: string | null } => {
      switch (action.type) {
        // payload 在每个 case 内取，保留 discriminated union 收窄
        case 'record_payment':
          return {
            type: action.payload.direction === 'in' ? 'customer' : 'supplier',
            id: action.payload.customerId ?? action.payload.supplierId,
            label: action.payload.partyName,
          }
        case 'confirm_invoice':
        case 'update_invoice':
          return { type: 'incoming_invoice', id: action.payload.invoiceId, label: action.payload.invoiceNumber }
        case 'copy_order':
          return { type: 'order', id: action.payload.sourceOrderId, label: action.payload.sourceOrderCode }
        case 'update_tax_rebate':
          return { type: 'tax_rebate', id: action.payload.recordId, label: action.payload.orderCode }
        case 'convert_quote':
          return { type: 'quote', id: action.payload.quoteId, label: action.payload.quoteCode }
        case 'create_party':
        case 'update_party':
        case 'archive_party':
          return {
            type: action.payload.partyKind,
            id: action.payload.partyId,
            label: action.payload.partyName,
          }
        case 'update_dictionary':
          return { type: 'dictionary', id: null, label: `${action.payload.groupLabel}·${action.payload.value}` }
        case 'set_print_exemption':
          return { type: 'order', id: action.payload.orderId, label: action.payload.componentLabel }
        case 'update_order_file':
        case 'delete_order_file':
          return { type: 'order_file', id: action.payload.fileId, label: action.payload.fileName }
        case 'generate_customs':
          return { type: 'shipment', id: action.payload.shipmentId, label: action.payload.shipmentCode }
        case 'create_paper_order':
          return { type: 'paper_order', id: null, label: action.payload.plateName }
        case 'update_paper_order':
          return { type: 'paper_order', id: action.payload.paperOrderId, label: action.payload.code }
        case 'generate_paper_orders':
          return { type: 'order', id: action.payload.orderId, label: action.payload.orderCode }
        case 'confirm_paper_order':
          return { type: 'paper_order', id: action.payload.paperOrderId, label: action.payload.code }
        case 'bulk_update_component_quantity':
          return { type: 'customer', id: action.payload.customerId, label: action.payload.customerName }
        case 'create_subcontract':
        case 'update_subcontract':
          return { type: 'sub_contract', id: action.payload.subContractId ?? action.payload.orderId, label: action.payload.subContractCode ?? action.payload.orderCode }
        case 'update_shipment':
        case 'delete_shipment':
          return { type: 'shipment', id: action.payload.shipmentId, label: action.payload.shipmentCode }
        default:
          return { type: 'order', id: action.payload.orderId, label: action.payload.orderCode }
      }
    })()

    const claim = await claimAiActionLog({
      idempotencyKey,
      actionType: action.type,
      targetType: targetInfo.type,
      targetId: targetInfo.id,
      targetLabel: targetInfo.label,
      payload: action.payload,
      userId: user.id,
      originalText:
        'originalText' in action.payload ? action.payload.originalText : null,
      diff: action.diff,
    })

    if (claim.state === 'cached') {
      return { ok: true, receipt: claim.receipt, alreadyExisted: true }
    }
    if (claim.state === 'busy') {
      return { ok: false, errors: ['该操作正在执行中，请勿重复提交'] }
    }
    if (claim.state === 'conflict') {
      return { ok: false, errors: ['确认标识与已提交操作不一致，请重新生成确认卡'] }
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


      if (action.type === 'bulk_update_component_quantity') {
        const p = action.payload
        try {
          const res = await executeBulkQuantityUpdate({ payload: p, actorId: user.id })
          const receipt: AiActionReceipt = {
            summary: `已整批修改 ${p.customerName} ${res.orderCount} 单 ${res.componentCount} 个${BULK_KIND_LABELS[p.componentKind]}部件：${p.oldQuantity} → ${p.newQuantity} ${BULK_KIND_UNITS[p.componentKind]}/套`,
            href: '/orders',
            code: p.customerName,
          }
          await finalizeAiActionLog(idempotencyKey, claim.auditTracked, {
            ok: true,
            receipt,
            targetId: p.customerId,
          })
          return { ok: true, receipt, alreadyExisted: false }
        } catch (e) {
          const msg = e instanceof Error ? e.message : '批量修改失败，整批未修改'
          await finalizeAiActionLog(idempotencyKey, claim.auditTracked, {
            ok: false,
            error: msg,
          })
          return { ok: false, errors: [msg] }
        }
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


      // ─── 第二批：拆单 / 发货批次 / 发票 / 复制订单 / 退税 / 报价 ──────────
      const fail = async (msgs: string[]) => {
        await finalizeAiActionLog(idempotencyKey, claim.auditTracked, {
          ok: false,
          error: msgs.join('；'),
        })
        return { ok: false as const, errors: msgs }
      }
      const succeed = async (receipt: AiActionReceipt, targetId?: string | null) => {
        await finalizeAiActionLog(idempotencyKey, claim.auditTracked, {
          ok: true,
          receipt,
          targetId: targetId ?? null,
        })
        return { ok: true as const, receipt, alreadyExisted: false }
      }

      if (action.type === 'create_subcontract' || action.type === 'update_subcontract') {
        const p = action.payload
        const items = p.items.map((it) => ({
          componentId: it.componentId,
          allocatedQuantity: it.allocatedQuantity,
          unitPriceIncTax: it.unitPriceIncTax,
          notes: it.notes,
        }))
        if (action.type === 'update_subcontract') {
          if (!p.subContractId || !p.expectedBefore) return fail(['缺少拆单标识，请重新生成确认卡'])
          const order = await getOrder(p.orderId)
          const sub = order?.subContracts.find((sc) => sc.id === p.subContractId)
          if (!order || !sub) return fail(['拆单不存在或已被删除'])
          const beforeItems = [...p.expectedBefore.items].sort((a, b) =>
            a.componentId.localeCompare(b.componentId),
          )
          const curItems = sub.items
            .map((it) => ({ componentId: it.componentId, allocatedQuantity: it.allocatedQuantity }))
            .sort((a, b) => a.componentId.localeCompare(b.componentId))
          if (
            sub.supplierId !== p.expectedBefore.supplierId ||
            sub.status !== p.expectedBefore.status ||
            sub.expectedDelivery !== p.expectedBefore.expectedDelivery ||
            JSON.stringify(curItems) !== JSON.stringify(beforeItems)
          ) {
            return fail(['拆单在确认卡生成后已被修改，请重新下指令核对最新值'])
          }
          const res = await updateSubContractDraft({
            subContractId: p.subContractId,
            orderId: p.orderId,
            supplierId: p.supplierId,
            amount: p.amount,
            currency: p.currency,
            expectedDelivery: p.expectedDelivery,
            notes: p.notes,
            items,
          })
          if (!res.ok) return fail(res.errors.map((e) => e.message))
          return succeed(
            {
              summary: `拆单 ${p.subContractCode ?? ''} 已按确认卡调整`,
              href: `/orders/${p.orderId}`,
              code: p.subContractCode,
            },
            p.subContractId,
          )
        }
        const res = await createSubContract({
          orderId: p.orderId,
          supplierId: p.supplierId,
          amount: p.amount,
          currency: p.currency,
          expectedDelivery: p.expectedDelivery,
          notes: p.notes,
          items,
        })
        if (!res.ok) return fail(res.errors.map((e) => e.message))
        return succeed(
          {
            summary: `已新建拆单草稿 ${res.subContractCode}（${p.supplierName}）`,
            href: `/orders/${p.orderId}`,
            code: res.subContractCode,
          },
          res.subContractId,
        )
      }

      if (action.type === 'update_shipment' || action.type === 'delete_shipment') {
        if (!action.payload) return fail(['缺少执行要素'])
        const order = await getOrder(action.payload.orderId)
        const ship = order?.shipments.find((sh) => sh.id === action.payload!.shipmentId)
        if (!order || !ship) return fail(['发货批次不存在或已被删除'])
        if (action.type === 'delete_shipment') {
          const p = action.payload
          const totalQty = ship.items.reduce((sum, it) => sum + it.quantity, 0)
          if (
            ship.status !== p.expectedBefore.status ||
            ship.items.length !== p.expectedBefore.itemCount ||
            totalQty !== p.expectedBefore.totalQuantity
          ) {
            return fail(['发货批次在确认卡生成后已被修改，请重新下指令核对最新值'])
          }
          const res = await deleteShipment({ shipmentId: p.shipmentId, orderId: p.orderId })
          if (!res.ok) return fail(res.errors.map((e) => e.message))
          return succeed(
            {
              summary: `已删除第 ${p.batchNo} 批发货 ${p.shipmentCode}，订单发货状态已重算`,
              href: `/orders/${p.orderId}`,
              code: p.shipmentCode,
            },
            p.orderId,
          )
        }
        const p = action.payload
        const curItems = ship.items
          .map((it) => ({ componentId: it.componentId, quantity: it.quantity }))
          .sort((a, b) => a.componentId.localeCompare(b.componentId))
        const beforeItems = [...p.expectedBefore.items].sort((a, b) =>
          a.componentId.localeCompare(b.componentId),
        )
        if (
          ship.shipDate !== p.expectedBefore.shipDate ||
          ship.carrier !== p.expectedBefore.carrier ||
          ship.trackingNo !== p.expectedBefore.trackingNo ||
          ship.status !== p.expectedBefore.status ||
          JSON.stringify(curItems) !== JSON.stringify(beforeItems)
        ) {
          return fail(['发货批次在确认卡生成后已被修改，请重新下指令核对最新值'])
        }
        const res = await updateShipment({
          shipmentId: p.shipmentId,
          orderId: p.orderId,
          shipDate: p.changes.shipDate,
          carrier: p.changes.carrier,
          trackingNo: p.changes.trackingNo,
          notes: p.changes.notes,
          items: p.changes.items?.map((it) => ({
            componentId: it.componentId,
            quantity: it.quantity,
          })),
        })
        if (!res.ok) return fail(res.errors.map((e) => e.message))
        return succeed(
          {
            summary: `第 ${p.batchNo} 批发货 ${p.shipmentCode} 已按确认卡修改`,
            href: `/orders/${p.orderId}`,
            code: p.shipmentCode,
          },
          p.shipmentId,
        )
      }

      if (action.type === 'confirm_invoice' || action.type === 'update_invoice') {
        const p = action.payload
        const detail = await getIncomingInvoiceDetail(p.invoiceId)
        if (!detail || detail.deleted) return fail(['发票不存在或已被删除'])
        if (
          detail.status !== p.expectedBefore.status ||
          (detail.supplierId ?? null) !== p.expectedBefore.supplierId ||
          (detail.orderId ?? null) !== p.expectedBefore.orderId ||
          (detail.expenseCategory ?? null) !== p.expectedBefore.expenseCategory ||
          detail.totalCents !== p.expectedBefore.totalCents
        ) {
          return fail(['发票在确认卡生成后已被修改，请重新下指令核对最新值'])
        }
        if (action.type === 'confirm_invoice') {
          const ok = await confirmIncomingInvoice(p.invoiceId, user.id)
          if (!ok) return fail(['发票状态已变化或供应商未匹配，不能确认'])
          return succeed(
            {
              summary: `发票 ${p.invoiceNumber}（${p.sellerName}）已确认入账`,
              href: '/incoming-invoices',
              code: p.invoiceNumber,
            },
            p.invoiceId,
          )
        }
        const ch = p.changes ?? {}
        const nextType =
          ch.expenseCategory !== undefined && detail.invoiceType === 'expense'
            ? 'expense'
            : detail.invoiceType
        const res = await updateIncomingInvoice(
          p.invoiceId,
          {
            ...detail,
            invoiceType: nextType,
            expenseCategory:
              ch.expenseCategory !== undefined ? ch.expenseCategory : detail.expenseCategory,
            supplierId: ch.supplierId !== undefined ? ch.supplierId : detail.supplierId,
            orderId: ch.orderId !== undefined ? ch.orderId : detail.orderId,
          },
          user.id,
        )
        if (!res) return fail(['发票不存在或已被删除'])
        return succeed(
          {
            summary: `发票 ${p.invoiceNumber} 匹配已更新（状态 ${res.status}）`,
            href: '/incoming-invoices',
            code: p.invoiceNumber,
          },
          p.invoiceId,
        )
      }

      if (action.type === 'copy_order') {
        const p = action.payload
        const source = await getOrder(p.sourceOrderId)
        if (!source) return fail(['来源订单不存在或已被删除'])
        const groupMap = new Map<string, string>()
        const components = source.components.items.map((it) => {
          const values = { ...it.values }
          delete values.sku
          let group = it.productGroup ?? null
          if (group) {
            if (!groupMap.has(group)) groupMap.set(group, crypto.randomUUID())
            group = groupMap.get(group)!
          }
          return {
            type: it.type,
            alias: it.alias ?? null,
            values,
            productGroup: group,
            productName: it.productName ?? null,
            productSets: it.productSets ?? null,
          }
        })
        const carry = await listCarryCandidates(source.id)
        const res = await createOrder({
          customerId: source.customerId,
          title: source.title,
          poNumber: null,
          currency: source.currency,
          totalAmount: null,
          expectedShipDate: null,
          notes: `复制自订单 ${source.code}`,
          components,
          carryFromOrderId: source.id,
          carryFileIds: carry.slice(0, 100).map((c) => c.id),
        }, { allowMissingCardBackMode: true })
        if (!res.ok) return fail(res.errors.map((e) => e.message))
        return succeed(
          {
            summary: `已复制 ${source.code} 为新草稿订单 ${res.orderCode}（PO/交期/金额已清空待填）`,
            href: `/orders/${res.orderId}`,
            code: res.orderCode,
          },
          res.orderId,
        )
      }

      if (action.type === 'update_tax_rebate') {
        const p = action.payload
        const data = await loadTaxRebates({})
        const rec = data.records.find((r) => r.id === p.recordId)
        if (!rec) return fail(['退税记录不存在或已被删除'])
        if (
          rec.status !== p.expectedBefore.status ||
          rec.receivedAmountCents !== p.expectedBefore.receivedAmountCents
        ) {
          return fail(['退税记录在确认卡生成后已被修改，请重新下指令核对最新值'])
        }
        await updateRebateRecord(
          p.recordId,
          {
            customsNo: rec.customsNo,
            exportDate: rec.exportDate,
            contractNo: rec.contractNo,
            hsCode: rec.hsCode,
            exportAmountCents: rec.exportAmountCents,
            currency: rec.currency,
            rateToCny: rec.rateToCny,
            rebateRate: rec.rebateRate,
            status: p.status,
            declaredOn: p.status === 'declared' ? p.date : rec.declaredOn,
            reviewedOn: p.status === 'reviewed' ? p.date : rec.reviewedOn,
            receivedOn: p.status === 'received' ? p.date : rec.receivedOn,
            receivedAmountCents:
              p.receivedAmountCents !== null ? p.receivedAmountCents : rec.receivedAmountCents,
            agentFeeCents: rec.agentFeeCents,
            note: rec.note,
            invoiceLinks: rec.links.map((l) => ({
              invoiceId: l.invoiceId,
              allocatedTaxCents: l.allocatedTaxCents,
            })),
          },
          user.id,
        )
        return succeed(
          {
            summary: `退税记录 ${p.orderCode ?? ''} 已登记为${{ declared: '已申报', reviewed: '审核中', received: '已到账' }[p.status]}`,
            href: '/tax-rebates',
            code: p.orderCode,
          },
          p.recordId,
        )
      }

      if (action.type === 'convert_quote') {
        const p = action.payload
        const res = await convertQuoteToOrder(p.quoteId, user.id)
        return succeed(
          {
            summary: `报价 ${p.quoteCode} 已转成草稿订单 ${res.orderCode}`,
            href: `/orders/${res.orderId}`,
            code: res.orderCode,
          },
          res.orderId,
        )
      }

      // ─── 第三批：客户供应商 / 字典 / 文件单证 / 订纸 ─────────────────────
      if (action.type === 'create_party' || action.type === 'update_party') {
        const p = action.payload
        const f = p.fields
        const label = p.partyKind === 'customer' ? '客户' : '供应商'
        if (action.type === 'update_party') {
          if (!p.partyId || !p.expectedBefore) return fail(['缺少往来单位标识，请重新生成确认卡'])
          const current =
            p.partyKind === 'customer' ? await getCustomer(p.partyId) : await getSupplier(p.partyId)
          if (!current) return fail([`${label}不存在或已被删除`])
          const curTax =
            p.partyKind === 'supplier'
              ? (current as { taxRegistrationNo: string | null }).taxRegistrationNo
              : null
          if (
            current.name !== p.expectedBefore.name ||
            current.code !== p.expectedBefore.code ||
            current.contactPerson !== p.expectedBefore.contactPerson ||
            current.phone !== p.expectedBefore.phone ||
            current.email !== p.expectedBefore.email ||
            curTax !== p.expectedBefore.taxRegistrationNo ||
            current.active !== p.expectedBefore.active
          ) {
            return fail([`${label}在确认卡生成后已被修改，请重新下指令核对最新值`])
          }
        }
        let partyId = p.partyId
        if (p.partyKind === 'customer') {
          const billingAddress = f.address ? { line1: f.address } : undefined
          const res =
            action.type === 'create_party'
              ? await createCustomer({
                  code: f.code ?? '',
                  name: f.name ?? p.partyName,
                  contactPerson: f.contactPerson ?? null,
                  phone: f.phone ?? null,
                  email: f.email ?? null,
                  country: f.country ?? null,
                  billingAddress,
                  notes: f.notes ?? null,
                })
              : await updateCustomer({
                  id: p.partyId!,
                  code: f.code,
                  name: f.name,
                  contactPerson: f.contactPerson,
                  phone: f.phone,
                  email: f.email,
                  country: f.country,
                  billingAddress,
                  notes: f.notes,
                })
          if (!res.ok) return fail(res.errors.map((e) => e.message))
          partyId = res.customer.id
        } else {
          const res =
            action.type === 'create_party'
              ? await createSupplier({
                  code: f.code ?? '',
                  name: f.name ?? p.partyName,
                  category: f.category ?? 'other',
                  taxRegistrationNo: f.taxRegistrationNo ?? null,
                  contactPerson: f.contactPerson ?? null,
                  phone: f.phone ?? null,
                  email: f.email ?? null,
                  country: f.country ?? null,
                  rating: f.rating ?? null,
                  notes: f.notes ?? null,
                })
              : await updateSupplier({
                  id: p.partyId!,
                  code: f.code,
                  name: f.name,
                  category: f.category,
                  taxRegistrationNo: f.taxRegistrationNo,
                  contactPerson: f.contactPerson,
                  phone: f.phone,
                  email: f.email,
                  country: f.country,
                  rating: f.rating,
                  notes: f.notes,
                })
          if (!res.ok) return fail(res.errors.map((e) => e.message))
          partyId = res.supplier.id
        }
        if (f.termsDays !== undefined && partyId) {
          // 账期维护仅管理员（已在上方 requireAdmin 复核）
          await updatePaymentTerms(
            {
              partyType: p.partyKind,
              partyId,
              termsDays: f.termsDays,
            },
            user.id,
          )
        }
        return succeed(
          {
            summary: `${action.type === 'create_party' ? '已新建' : '已修改'}${label}「${p.partyName}」`,
            href: p.partyKind === 'customer' ? '/customers' : '/suppliers',
            code: f.code ?? null,
          },
          partyId,
        )
      }

      if (action.type === 'archive_party') {
        const p = action.payload
        const label = p.partyKind === 'customer' ? '客户' : '供应商'
        const current =
          p.partyKind === 'customer' ? await getCustomer(p.partyId) : await getSupplier(p.partyId)
        if (!current) return fail([`${label}不存在或已被删除`])
        if (current.active !== p.expectedBefore.active) {
          return fail([`${label}状态在确认卡生成后已变化，请重新下指令核对`])
        }
        const res =
          p.partyKind === 'customer'
            ? p.active
              ? await restoreCustomer(p.partyId)
              : await archiveCustomer(p.partyId)
            : p.active
              ? await restoreSupplier(p.partyId)
              : await archiveSupplier(p.partyId)
        if (!res.ok) return fail(res.errors.map((e) => e.message))
        return succeed(
          {
            summary: `已${p.active ? '恢复启用' : '归档'}${label}「${p.partyName}」`,
            href: p.partyKind === 'customer' ? '/customers' : '/suppliers',
            code: current.code,
          },
          p.partyId,
        )
      }

      if (action.type === 'update_dictionary') {
        const p = action.payload
        const res = await mutateDictionary({
          mode: p.mode,
          groupKey: p.groupKey,
          value: p.value,
          newValue: p.newValue,
          expectedBefore: p.expectedBefore,
        })
        if (!res.ok) return fail([res.error])
        const modeLabel = { create: '已新增', rename: '已改名', disable: '已停用', restore: '已恢复' }[p.mode]
        return succeed(
          {
            summary: `字典「${p.groupLabel}」${modeLabel}「${res.entry.value}」`,
            href: null,
            code: null,
          },
          null,
        )
      }

      if (action.type === 'set_print_exemption') {
        const p = action.payload
        const exemptions = await listPrintExemptions(p.orderId)
        const current = exemptions.some((e) => e.componentId === p.componentId)
        if (current !== p.expectedBefore.printExempt) {
          return fail(['该部件标记状态在确认卡生成后已被修改，请重新下指令核对最新值'])
        }
        await setPrintExemption({
          orderId: p.orderId,
          componentId: p.componentId,
          exempt: p.exempt,
          actorId: user.id,
          actorRole: user.role,
          source: 'ai',
        })
        return succeed(
          {
            summary: p.exempt
              ? `已确认「${p.componentLabel}」无需印刷稿件，不再出现在缺稿提醒`
              : `已恢复「${p.componentLabel}」需要印刷稿`,
            href: `/orders/${p.orderId}`,
            code: p.orderCode,
          },
          p.orderId,
        )
      }

      if (action.type === 'update_order_file') {
        const p = action.payload
        if (p.mode === 'assign') {
          const files = await listOrderFiles(p.orderId, { includeDeleted: true })
          const current = files.find((f) => f.id === p.fileId)
          if (!current || current.deletedAt) return fail(['文件不存在或已删除'])
          if (
            current.fileName !== p.expectedBefore.fileName ||
            current.category !== p.expectedBefore.category ||
            current.componentId !== p.expectedBefore.componentId
          ) {
            return fail(['文件在确认卡生成后已被修改，请重新下指令核对最新值'])
          }
          const res = await assignOrderFiles({
            orderId: p.orderId,
            fileIds: [p.fileId],
            componentId: p.componentId,
            actorId: user.id,
          })
          return succeed(
            {
              summary: `文件「${p.fileName}」已指派到${p.componentLabel ?? '未归属/整单'}${res.merged ? '（与同名版本链合并）' : ''}`,
              href: `/orders/${p.orderId}`,
              code: p.orderCode,
            },
            p.fileId,
          )
        }
        const res = await renameOrRecategorizeOrderFile({
          fileId: p.fileId,
          newFileName: p.mode === 'rename' ? p.newFileName : null,
          category: p.mode === 'recategorize' ? p.category : null,
          actorId: user.id,
          expectedBefore: {
            fileName: p.expectedBefore.fileName,
            category: p.expectedBefore.category,
            componentId: p.expectedBefore.componentId,
          },
        })
        return succeed(
          {
            summary:
              p.mode === 'rename'
                ? `文件已重命名为「${res.fileName}」（整条版本链 ${res.versions} 个版本）`
                : `文件「${res.fileName}」类别已更新（整条版本链 ${res.versions} 个版本）`,
            href: `/orders/${p.orderId}`,
            code: p.orderCode,
          },
          p.fileId,
        )
      }

      if (action.type === 'delete_order_file') {
        const p = action.payload
        if (p.mode === 'delete') await softDeleteOrderFile(p.fileId, user.id)
        else if (p.mode === 'restore') await restoreOrderFile(p.fileId, user.id)
        else await rollbackOrderFile(p.fileId, user.id)
        const modeLabel = { delete: '已删除', restore: '已恢复', rollback: '已回滚为当前版' }[p.mode]
        return succeed(
          {
            summary: `文件「${p.fileName}」v${p.version} ${modeLabel}`,
            href: `/orders/${p.orderId}`,
            code: p.orderCode,
          },
          p.fileId,
        )
      }

      if (action.type === 'generate_customs') {
        const p = action.payload
        const existing = await getCustomsDeclaration(p.shipmentId)
        if (Boolean(existing) !== p.expectedBefore.exists && !p.regenerate) {
          return fail(['单证草稿状态在确认卡生成后已变化，请重新下指令核对'])
        }
        if (existing && !p.regenerate) {
          return succeed(
            {
              summary: `订单 ${p.orderCode} 第 ${p.batchNo} 批出口六单证已有草稿，已保留不覆盖，可打印/导出`,
              href: `/shipments/${p.shipmentId}/customs`,
              code: p.shipmentCode,
            },
            p.shipmentId,
          )
        }
        const draft = await buildCustomsDraft(p.shipmentId)
        if (!draft) return fail(['发货批次不存在'])
        if (draft.lines.length === 0) return fail(['本批次无发货明细，无法生成出口单证'])
        await saveCustomsDeclaration(
          p.shipmentId,
          { header: draft.header, lines: draft.lines },
          user.id,
        )
        return succeed(
          {
            summary: `订单 ${p.orderCode} 第 ${p.batchNo} 批出口六单证已${p.regenerate ? '重新' : ''}生成，可在单证页打印或导出 Excel${draft.warnings.length ? `（${draft.warnings.length} 条提醒待核对）` : ''}`,
            href: `/shipments/${p.shipmentId}/customs`,
            code: p.shipmentCode,
          },
          p.shipmentId,
        )
      }

      if (action.type === 'create_paper_order') {
        const p = action.payload
        const res = await createPaperOrder({
          plateName: p.plateName,
          paperName: p.paperName,
          paperWeightGsm: p.paperWeightGsm,
          customerId: p.customerId,
          deliveryDate: p.deliveryDate ?? undefined,
          paperTotal: p.paperTotal,
          printQuantity: p.printQuantity,
          sheetSize: p.sheetSize,
          surfaceTreatment: p.surfaceTreatment,
          colorCount: p.colorCount,
          frontPlates: p.frontPlates,
          backPlates: p.backPlates,
        })
        if (!res.ok) return fail(res.errors.map((e) => e.message))
        return succeed(
          {
            summary: `已新建订纸工单 ${res.paperOrder.code}（${p.plateName} · ${p.paperName}${p.paperWeightGsm ? ` ${p.paperWeightGsm}g` : ''}）`,
            href: '/paper-orders',
            code: res.paperOrder.code,
          },
          res.paperOrder.id,
        )
      }

      if (action.type === 'update_paper_order') {
        const p = action.payload
        const current = await getPaperOrder(p.paperOrderId)
        if (!current) return fail(['订纸工单不存在或已被删除'])
        if (
          current.plateName !== p.expectedBefore.plateName ||
          current.paperName !== p.expectedBefore.paperName ||
          current.paperWeightGsm !== p.expectedBefore.paperWeightGsm ||
          current.deliveryDate !== p.expectedBefore.deliveryDate ||
          current.paperTotal !== p.expectedBefore.paperTotal
        ) {
          return fail(['订纸工单在确认卡生成后已被修改，请重新下指令核对最新值'])
        }
        if (!current.plateName || !current.paperName || !current.customerId) {
          return fail(['订纸工单缺少版名/纸名/客户，请在订纸工单页补齐后再改'])
        }
        const ch = p.changes
        const res = await updatePaperOrder({
          id: current.id,
          plateName: ch.plateName ?? current.plateName,
          frontPlates: current.frontPlates,
          backPlates: current.backPlates,
          paperName: ch.paperName ?? current.paperName,
          paperWeightGsm:
            ch.paperWeightGsm !== undefined ? ch.paperWeightGsm : current.paperWeightGsm,
          sheetSize: ch.sheetSize !== undefined ? ch.sheetSize : current.sheetSize,
          cutSize: current.cutSize,
          imposition: current.imposition,
          printQuantity:
            ch.printQuantity !== undefined ? ch.printQuantity : current.printQuantity,
          wasteQuantity: current.wasteQuantity,
          colorCount: ch.colorCount !== undefined ? ch.colorCount : current.colorCount,
          deliveryDate:
            ch.deliveryDate !== undefined ? (ch.deliveryDate ?? undefined) : (current.deliveryDate ?? undefined),
          surfaceTreatment:
            ch.surfaceTreatment !== undefined ? ch.surfaceTreatment : current.surfaceTreatment,
          referenceSample: current.referenceSample,
          orderDate: current.orderDate ?? undefined,
          paperTotal: ch.paperTotal !== undefined ? ch.paperTotal : current.paperTotal,
          thicknessNote: current.thicknessNote,
          customerId: current.customerId,
        })
        if (!res.ok) return fail(res.errors.map((e) => e.message))
        return succeed(
          {
            summary: `订纸工单 ${p.code} 已按确认卡修改`,
            href: '/paper-orders',
            code: p.code,
          },
          p.paperOrderId,
        )
      }

      if (action.type === 'generate_paper_orders') {
        const p = action.payload
        const res = await generatePaperOrdersForOrder(p.orderId)
        if (!res.ok) return fail([res.error])
        return succeed(
          {
            summary: `订单 ${p.orderCode} 订纸工单：新建 ${res.summary.created}、更新草稿 ${res.summary.updated}、过期提示 ${res.summary.stale}、无变化 ${res.summary.unchanged}（草稿待确认）`,
            href: `/orders/${p.orderId}`,
            code: p.orderCode,
          },
          p.orderId,
        )
      }

      if (action.type === 'confirm_paper_order') {
        const p = action.payload
        const current = await getPaperOrder(p.paperOrderId)
        if (!current) return fail(['订纸工单不存在'])
        if (current.status !== p.expectedStatus) {
          return fail(['订纸工单状态已变化，请重新下指令核对'])
        }
        const res = await transitionPaperOrder({ id: p.paperOrderId, to: p.to })
        if (!res.ok) return fail(res.errors.map((e) => e.message))
        return succeed(
          {
            summary: `订纸工单 ${p.code} 已变更状态`,
            href: `/paper-orders/${p.paperOrderId}`,
            code: p.code,
          },
          p.paperOrderId,
        )
      }

      // record_payment（已在上方 requireAdmin）
      if (action.type !== 'record_payment') return fail(['未知行动类型'])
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
    },
  )

  inFlightActions.set(flightKey, run)
  try {
    return await run
  } finally {
    inFlightActions.delete(flightKey)
  }
}
