import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { getAdminUser } from '@/server/auth'
import {
  exchangeRateSchema,
  listExchangeRates,
  upsertExchangeRate,
} from '@/server/quote-profit'

export const dynamic = 'force-dynamic'

const forbidden = () => NextResponse.json({ ok: false, error: 'FORBIDDEN' }, { status: 403 })

export async function GET() {
  if (!(await getAdminUser())) return forbidden()
  try {
    return NextResponse.json({ ok: true, rates: await listExchangeRates() })
  } catch (e) {
    const requestId = logServerError('GET /api/quotes/rates', e)
    return NextResponse.json({ ok: false, error: '服务器错误', requestId }, { status: 500 })
  }
}

/** POST：维护汇率（1 单位外币 = rateToCny 元人民币）。仅管理员。 */
export async function POST(req: NextRequest) {
  const admin = await getAdminUser()
  if (!admin) return forbidden()
  try {
    const parsed = exchangeRateSchema.safeParse(await req.json())
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: '数据校验失败', issues: parsed.error.issues },
        { status: 400 },
      )
    }
    await upsertExchangeRate(parsed.data, admin.id)
    return NextResponse.json({ ok: true, rates: await listExchangeRates() })
  } catch (e) {
    const requestId = logServerError('POST /api/quotes/rates', e)
    return NextResponse.json({ ok: false, error: '服务器错误', requestId }, { status: 500 })
  }
}
