import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { ArApValidationError, paymentSchema, savePayment } from '@/server/ar-ap'
import { getAdminUser } from '@/server/auth'

export const dynamic = 'force-dynamic'

const forbidden = () => NextResponse.json({ ok: false, error: 'FORBIDDEN' }, { status: 403 })

/** POST /api/finance/payments：录入收付款（含拆分核销）。资金数据仅管理员。 */
export async function POST(req: NextRequest) {
  const admin = await getAdminUser()
  if (!admin) return forbidden()
  try {
    const parsed = paymentSchema.safeParse(await req.json())
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: '数据校验失败', issues: parsed.error.issues },
        { status: 400 },
      )
    }
    const saved = await savePayment(parsed.data, admin.id)
    return NextResponse.json({ ok: true, ...saved })
  } catch (e) {
    if (e instanceof ArApValidationError) {
      return NextResponse.json({ ok: false, error: e.message, errors: e.errors }, { status: 422 })
    }
    const requestId = logServerError('POST /api/finance/payments', e)
    return NextResponse.json({ ok: false, error: '服务器错误', requestId }, { status: 500 })
  }
}
