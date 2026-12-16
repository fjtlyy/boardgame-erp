import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import {
  ArApValidationError,
  paymentSchema,
  savePayment,
  softDeletePayment,
} from '@/server/ar-ap'
import { getAdminUser } from '@/server/auth'

export const dynamic = 'force-dynamic'

const forbidden = () => NextResponse.json({ ok: false, error: 'FORBIDDEN' }, { status: 403 })

function fail(e: unknown, where: string) {
  if (e instanceof ArApValidationError) {
    return NextResponse.json({ ok: false, error: e.message, errors: e.errors }, { status: 422 })
  }
  const requestId = logServerError(where, e)
  return NextResponse.json({ ok: false, error: '服务器错误', requestId }, { status: 500 })
}

/** PUT：编辑收付款并重跑核销校验。仅管理员。 */
export async function PUT(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const admin = await getAdminUser()
  if (!admin) return forbidden()
  try {
    const { id } = await ctx.params
    const parsed = paymentSchema.safeParse(await req.json())
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: '数据校验失败', issues: parsed.error.issues },
        { status: 400 },
      )
    }
    const saved = await savePayment(parsed.data, admin.id, id)
    return NextResponse.json({ ok: true, ...saved })
  } catch (e) {
    return fail(e, 'PUT /api/finance/payments/[id]')
  }
}

/** DELETE：软删除（核销失效）；?restore=1 恢复。仅管理员。 */
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const admin = await getAdminUser()
  if (!admin) return forbidden()
  try {
    const { id } = await ctx.params
    const restore = new URL(req.url).searchParams.get('restore') === '1'
    await softDeletePayment(id, admin.id, restore)
    return NextResponse.json({ ok: true })
  } catch (e) {
    return fail(e, 'DELETE /api/finance/payments/[id]')
  }
}
