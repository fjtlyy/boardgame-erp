import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { getAdminUser } from '@/server/auth'
import { addManualCost, deleteManualCost, manualCostSchema } from '@/server/quote-profit'

export const dynamic = 'force-dynamic'

const forbidden = () => NextResponse.json({ ok: false, error: 'FORBIDDEN' }, { status: 403 })

/** POST：给订单加手动成本项。仅管理员。 */
export async function POST(req: NextRequest) {
  const admin = await getAdminUser()
  if (!admin) return forbidden()
  try {
    const parsed = manualCostSchema.safeParse(await req.json())
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: '数据校验失败', issues: parsed.error.issues },
        { status: 400 },
      )
    }
    await addManualCost(parsed.data, admin.id)
    return NextResponse.json({ ok: true })
  } catch (e) {
    const requestId = logServerError('POST /api/quotes/manual-costs', e)
    return NextResponse.json({ ok: false, error: '服务器错误', requestId }, { status: 500 })
  }
}

/** DELETE ?id=：删除手动成本项。仅管理员。 */
export async function DELETE(req: NextRequest) {
  if (!(await getAdminUser())) return forbidden()
  try {
    const id = req.nextUrl.searchParams.get('id')
    if (!id) return NextResponse.json({ ok: false, error: '缺少 id' }, { status: 400 })
    const ok = await deleteManualCost(id)
    return NextResponse.json({ ok }, { status: ok ? 200 : 404 })
  } catch (e) {
    const requestId = logServerError('DELETE /api/quotes/manual-costs', e)
    return NextResponse.json({ ok: false, error: '服务器错误', requestId }, { status: 500 })
  }
}
