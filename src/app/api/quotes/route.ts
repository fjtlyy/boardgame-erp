import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { getAdminUser } from '@/server/auth'
import { listQuotes, saveQuote, saveQuoteSchema } from '@/server/quote-profit'

export const dynamic = 'force-dynamic'

const forbidden = () => NextResponse.json({ ok: false, error: 'FORBIDDEN' }, { status: 403 })

/** GET /api/quotes：报价记录列表。利润/成本敏感，仅管理员。 */
export async function GET() {
  if (!(await getAdminUser())) return forbidden()
  try {
    return NextResponse.json({ ok: true, quotes: await listQuotes() })
  } catch (e) {
    const requestId = logServerError('GET /api/quotes', e)
    return NextResponse.json({ ok: false, error: '服务器错误', requestId }, { status: 500 })
  }
}

/** POST /api/quotes：保存报价记录。仅管理员。 */
export async function POST(req: NextRequest) {
  const admin = await getAdminUser()
  if (!admin) return forbidden()
  try {
    const parsed = saveQuoteSchema.safeParse(await req.json())
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: '数据校验失败', issues: parsed.error.issues },
        { status: 400 },
      )
    }
    const saved = await saveQuote(parsed.data, admin.id)
    return NextResponse.json({ ok: true, ...saved })
  } catch (e) {
    const requestId = logServerError('POST /api/quotes', e)
    return NextResponse.json({ ok: false, error: '服务器错误', requestId }, { status: 500 })
  }
}
