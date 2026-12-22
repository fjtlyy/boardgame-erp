import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { OrderFileError, carryHistoricalArtwork } from '@/server/order-files'

export const dynamic = 'force-dynamic'

/**
 * POST /api/orders/[id]/files/carry-history
 * 已建空草稿补救：从同客户同产品历史订单带入印刷/打样稿引用
 * （确认生产版优先，字节不复制）。登录可用，重复调用幂等。
 */
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser()
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  try {
    const { id } = await params
    const result = await carryHistoricalArtwork(id, user.id)
    return NextResponse.json({ ok: true, ...result })
  } catch (e) {
    if (e instanceof OrderFileError) {
      return NextResponse.json({ ok: false, error: e.message }, { status: e.status })
    }
    const requestId = logServerError('POST /api/orders/[id]/files/carry-history', e)
    return NextResponse.json({ ok: false, error: '带入历史文稿失败', requestId }, { status: 500 })
  }
}
