import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { OrderFileError, recomputeOrderFileDiff } from '@/server/order-files'

export const dynamic = 'force-dynamic'

/** POST /api/order-files/[id]/recompute-diff — 重新做印刷稿版本对比（登录可用，对比失败只标注不报错） */
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser()
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  try {
    const { id } = await params
    const result = await recomputeOrderFileDiff(id, user.id)
    return NextResponse.json({ ok: true, ...result })
  } catch (e) {
    if (e instanceof OrderFileError) {
      return NextResponse.json({ ok: false, error: e.message }, { status: e.status })
    }
    const requestId = logServerError('POST /api/order-files/[id]/recompute-diff', e)
    return NextResponse.json(
      { ok: false, error: `重新对比失败：服务器错误（requestId=${requestId}）`, requestId },
      { status: 500 },
    )
  }
}
