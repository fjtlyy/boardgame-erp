import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { getAdminUser } from '@/server/auth'
import {
  convertQuoteToOrder,
  quoteStatusSchema,
  updateQuoteStatus,
} from '@/server/quote-profit'

export const dynamic = 'force-dynamic'

const forbidden = () => NextResponse.json({ ok: false, error: 'FORBIDDEN' }, { status: 403 })

/** PATCH：改报价状态，或 {action:'convert'} 转订单。仅管理员。 */
export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const admin = await getAdminUser()
  if (!admin) return forbidden()
  const { id } = await context.params
  try {
    const body = (await req.json()) as { action?: string; status?: string }
    if (body.action === 'convert') {
      const result = await convertQuoteToOrder(id, admin.id)
      return NextResponse.json({ ok: true, ...result })
    }
    const parsed = quoteStatusSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ ok: false, error: '数据校验失败' }, { status: 400 })
    }
    const ok = await updateQuoteStatus(id, parsed.data.status, admin.id)
    return NextResponse.json({ ok }, { status: ok ? 200 : 409 })
  } catch (e) {
    if (e instanceof Error && /报价|客户/.test(e.message)) {
      return NextResponse.json({ ok: false, error: e.message }, { status: 400 })
    }
    const requestId = logServerError('PATCH /api/quotes/[id]', e)
    return NextResponse.json({ ok: false, error: '服务器错误', requestId }, { status: 500 })
  }
}
