import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { ArApValidationError, termsSchema, updatePaymentTerms } from '@/server/ar-ap'
import { getAdminUser } from '@/server/auth'

export const dynamic = 'force-dynamic'

/** PUT /api/finance/terms：维护客户/供应商账期天数。仅管理员。 */
export async function PUT(req: NextRequest) {
  const admin = await getAdminUser()
  if (!admin) {
    return NextResponse.json({ ok: false, error: 'FORBIDDEN' }, { status: 403 })
  }
  try {
    const parsed = termsSchema.safeParse(await req.json())
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: '数据校验失败', issues: parsed.error.issues },
        { status: 400 },
      )
    }
    await updatePaymentTerms(parsed.data, admin.id)
    return NextResponse.json({ ok: true })
  } catch (e) {
    if (e instanceof ArApValidationError) {
      return NextResponse.json({ ok: false, error: e.message }, { status: 422 })
    }
    const requestId = logServerError('PUT /api/finance/terms', e)
    return NextResponse.json({ ok: false, error: '服务器错误', requestId }, { status: 500 })
  }
}
