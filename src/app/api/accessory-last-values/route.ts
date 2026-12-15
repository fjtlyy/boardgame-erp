import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { getAccessoryLastValues } from '@/server/accessory-last-values'
import { getCurrentUser } from '@/server/auth'

export const dynamic = 'force-dynamic'

/**
 * GET /api/accessory-last-values?code=box
 * custom 种类用 code=custom:说明书
 */
export async function GET(req: NextRequest) {
  // 纵深防御：不只靠 middleware，路由自身校验登录（返回 401 JSON 而非重定向）
  const user = await getCurrentUser()
  if (!user) {
    return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  }
  const url = new URL(req.url)
  const code = url.searchParams.get('code')
  const customerId = url.searchParams.get('customerId')
  if (!code) {
    return NextResponse.json({ ok: false, error: 'Missing query: code=...' }, { status: 400 })
  }
  try {
    const row = await getAccessoryLastValues(code, customerId)
    return NextResponse.json({ ok: true, code, values: row?.values ?? null })
  } catch (e) {
    const requestId = logServerError('GET /api/accessory-last-values', e)
    return NextResponse.json({ ok: false, error: 'INTERNAL', requestId }, { status: 500 })
  }
}

