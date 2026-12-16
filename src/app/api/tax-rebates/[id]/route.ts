import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import {
  softDeleteRebateRecord,
  TaxRebateValidationError,
  updateRebateRecord,
  updateRebateSchema,
} from '@/server/tax-rebate'
import { getAdminUser } from '@/server/auth'

export const dynamic = 'force-dynamic'

const forbidden = () => NextResponse.json({ ok: false, error: 'FORBIDDEN' }, { status: 403 })

function fail(e: unknown, where: string) {
  if (e instanceof TaxRebateValidationError) {
    return NextResponse.json({ ok: false, error: e.message, errors: e.errors }, { status: 422 })
  }
  const requestId = logServerError(where, e)
  return NextResponse.json({ ok: false, error: '服务器错误', requestId }, { status: 500 })
}

/** PUT：编辑退税记录（状态流转/专票分配服务端复核）。仅管理员。 */
export async function PUT(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const admin = await getAdminUser()
  if (!admin) return forbidden()
  try {
    const { id } = await ctx.params
    const parsed = updateRebateSchema.safeParse(await req.json())
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: '数据校验失败', issues: parsed.error.issues },
        { status: 400 },
      )
    }
    const saved = await updateRebateRecord(id, parsed.data, admin.id)
    return NextResponse.json({ ok: true, ...saved })
  } catch (e) {
    return fail(e, 'PUT /api/tax-rebates/[id]')
  }
}

/** DELETE：软删除；?restore=1 恢复。仅管理员。 */
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const admin = await getAdminUser()
  if (!admin) return forbidden()
  try {
    const { id } = await ctx.params
    const restore = new URL(req.url).searchParams.get('restore') === '1'
    await softDeleteRebateRecord(id, admin.id, restore)
    return NextResponse.json({ ok: true })
  } catch (e) {
    return fail(e, 'DELETE /api/tax-rebates/[id]')
  }
}
