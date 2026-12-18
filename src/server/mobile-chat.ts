'use server'

import { query } from '@/lib/db'
import { draftToOrderInput, mobileChatMarker } from '@/lib/mobile-chat'
import type { SmartParseResult } from '@/lib/smart-order-entry'

import { requireUser } from './auth'
import { claimAiActionLog, finalizeAiActionLog } from './mobile-actions'
import { createOrder } from './orders'

export type MobileConfirmResult =
  | { ok: true; orderId: string; orderCode: string; alreadyExisted: boolean }
  | { ok: false; errors: string[] }

/** 进程内单飞防重：防止手机弱网双击/重试在 SELECT 与 INSERT 窗口期并发重复建单 */
const inFlightConfirmations = new Map<string, Promise<MobileConfirmResult>>()

/**
 * 手机聊天授权确认建单：用户在聊天确认卡点「允许」后才调用。
 * 草稿由客户端回传不可信，先经 draftToOrderInput 逐字段校验，
 * 再走 createOrder 的完整 BOM/权限/服务端校验；结合 ai_action_logs 原子占坑
 * 与备注幂等标记，重复确认（连点/重试/并发）返回已建订单，不重复建单。
 */
export async function confirmMobileOrderDraft(
  draft: SmartParseResult,
  idempotencyKey: string,
): Promise<MobileConfirmResult> {
  const user = await requireUser()
  if (!draft || typeof draft !== 'object' || !draft.fields) {
    return { ok: false, errors: ['草稿数据不完整，请重新描述一遍'] }
  }
  const built = draftToOrderInput(draft, idempotencyKey)
  if (!built.ok) return { ok: false, errors: built.errors }

  const flightKey = `${user.id}:${idempotencyKey}`
  const inflight = inFlightConfirmations.get(flightKey)
  if (inflight) return inflight

  const run = (async (): Promise<MobileConfirmResult> => {
    const claim = await claimAiActionLog({
      idempotencyKey,
      actionType: 'create_order',
      targetType: 'order',
      targetId: null,
      targetLabel: built.input.title,
      payload: { customerId: built.input.customerId, title: built.input.title },
      userId: user.id,
    })
    if (claim.state === 'cached') {
      const orderId = claim.receipt.href ? (claim.receipt.href.split('/').pop() ?? '') : ''
      return {
        ok: true,
        orderId,
        orderCode: claim.receipt.code ?? '',
        alreadyExisted: true,
      }
    }
    if (claim.state === 'busy') {
      return { ok: false, errors: ['订单正在创建中，请勿重复提交'] }
    }
    if (claim.state === 'conflict') {
      return { ok: false, errors: ['确认标识与已提交操作不一致，请重新描述一遍'] }
    }

    const marker = mobileChatMarker(idempotencyKey)
    const existing = await query<{ id: string; code: string }>(
      `SELECT id, code FROM erp.orders WHERE notes LIKE $1 ORDER BY created_at ASC LIMIT 1`,
      [`%${marker}%`],
    )
    if (existing.rows[0]) {
      const hit = existing.rows[0]
      await finalizeAiActionLog(idempotencyKey, claim.auditTracked, {
        ok: true,
        targetId: hit.id,
        receipt: { summary: `已保存订单 ${hit.code}`, href: `/orders/${hit.id}`, code: hit.code },
      })
      return { ok: true, orderId: hit.id, orderCode: hit.code, alreadyExisted: true }
    }

    const r = await createOrder(built.input)
    if (!r.ok) {
      const msgs = r.errors.map((e) => `${e.path.join('.')}: ${e.message}`)
      await finalizeAiActionLog(idempotencyKey, claim.auditTracked, {
        ok: false,
        error: msgs.join('；'),
      })
      return { ok: false, errors: msgs }
    }
    await finalizeAiActionLog(idempotencyKey, claim.auditTracked, {
      ok: true,
      targetId: r.orderId,
      receipt: {
        summary: `已保存订单 ${r.orderCode}`,
        href: `/orders/${r.orderId}`,
        code: r.orderCode,
      },
    })
    return { ok: true, orderId: r.orderId, orderCode: r.orderCode, alreadyExisted: false }
  })()

  inFlightConfirmations.set(flightKey, run)
  try {
    return await run
  } finally {
    inFlightConfirmations.delete(flightKey)
  }
}
