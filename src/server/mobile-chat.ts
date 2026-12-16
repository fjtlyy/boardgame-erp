'use server'

import { query } from '@/lib/db'
import { draftToOrderInput, mobileChatMarker } from '@/lib/mobile-chat'
import type { SmartParseResult } from '@/lib/smart-order-entry'

import { requireUser } from './auth'
import { createOrder } from './orders'

export type MobileConfirmResult =
  | { ok: true; orderId: string; orderCode: string; alreadyExisted: boolean }
  | { ok: false; errors: string[] }

/**
 * 手机聊天授权确认建单：用户在聊天确认卡点「允许」后才调用。
 * 草稿由客户端回传不可信，先经 draftToOrderInput 逐字段校验，
 * 再走 createOrder 的完整 BOM/权限/服务端校验；幂等标记写进备注，
 * 重复确认（连点/重试）返回已建订单，不重复建单。
 */
export async function confirmMobileOrderDraft(
  draft: SmartParseResult,
  idempotencyKey: string,
): Promise<MobileConfirmResult> {
  await requireUser()
  if (!draft || typeof draft !== 'object' || !draft.fields) {
    return { ok: false, errors: ['草稿数据不完整，请重新描述一遍'] }
  }
  const built = draftToOrderInput(draft, idempotencyKey)
  if (!built.ok) return { ok: false, errors: built.errors }

  const marker = mobileChatMarker(idempotencyKey)
  const existing = await query<{ id: string; code: string }>(
    `SELECT id, code FROM erp.orders WHERE notes LIKE $1 ORDER BY created_at ASC LIMIT 1`,
    [`%${marker}%`],
  )
  if (existing.rows[0]) {
    return { ok: true, orderId: existing.rows[0].id, orderCode: existing.rows[0].code, alreadyExisted: true }
  }

  const r = await createOrder(built.input)
  if (!r.ok) {
    return { ok: false, errors: r.errors.map((e) => `${e.path.join('.')}: ${e.message}`) }
  }
  return { ok: true, orderId: r.orderId, orderCode: r.orderCode, alreadyExisted: false }
}
