import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { getAdminUser } from '@/server/auth'
import { estimateQuoteForGame, estimateSchema } from '@/server/quote-profit'

export const dynamic = 'force-dynamic'

/** POST /api/quotes/estimate：按游戏名参考历史成本测算报价。仅管理员。 */
export async function POST(req: NextRequest) {
  if (!(await getAdminUser())) {
    return NextResponse.json({ ok: false, error: 'FORBIDDEN' }, { status: 403 })
  }
  try {
    const parsed = estimateSchema.safeParse(await req.json())
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: '数据校验失败', issues: parsed.error.issues },
        { status: 400 },
      )
    }
    const estimate = await estimateQuoteForGame(parsed.data)
    return NextResponse.json({ ok: true, estimate })
  } catch (e) {
    const requestId = logServerError('POST /api/quotes/estimate', e)
    return NextResponse.json({ ok: false, error: '服务器错误', requestId }, { status: 500 })
  }
}
