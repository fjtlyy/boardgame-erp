import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { searchOrderFiles } from '@/server/order-files'

export const dynamic = 'force-dynamic'

/** GET /api/order-files/search?q=&category=&allVersions=1 — 全局文件搜索（登录可用） */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser()
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  try {
    const sp = req.nextUrl.searchParams
    const files = await searchOrderFiles({
      keyword: sp.get('q') ?? undefined,
      category: sp.get('category') ?? undefined,
      currentOnly: sp.get('allVersions') !== '1',
    })
    return NextResponse.json({ ok: true, files })
  } catch (e) {
    const requestId = logServerError('GET /api/order-files/search', e)
    return NextResponse.json({ ok: false, error: '搜索失败', requestId }, { status: 500 })
  }
}
