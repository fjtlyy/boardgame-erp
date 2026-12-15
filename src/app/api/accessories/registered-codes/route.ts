import { NextResponse } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { listAccessoryCodesWithPersistedSku } from '@/server/products'

export const dynamic = 'force-dynamic'

export async function GET() {
  // 纵深防御：不只靠 middleware，路由自身校验登录（返回 401 JSON 而非重定向）
  const user = await getCurrentUser()
  if (!user) {
    return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  }
  try {
    const codes = await listAccessoryCodesWithPersistedSku()
    return NextResponse.json({ ok: true as const, codes })
  } catch (e) {
    logServerError('GET /api/accessories/registered-codes', e)
    return NextResponse.json({ ok: false as const, codes: [] as string[] }, { status: 500 })
  }
}
