import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { getOrderMindmapDetail } from '@/server/order-mindmap'

export const dynamic = 'force-dynamic'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * GET /api/orders/[id]/mindmap 思维导图深层明细（登录可查，选中订单时按需加载）。
 * 不含订单金额与拆单金额/单价，口径与订单详情页一致。
 */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser()
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  try {
    const { id } = await ctx.params
    if (!UUID_RE.test(id)) {
      return NextResponse.json({ ok: false, error: '订单不存在' }, { status: 404 })
    }
    const detail = await getOrderMindmapDetail(id)
    if (!detail) {
      return NextResponse.json({ ok: false, error: '订单不存在' }, { status: 404 })
    }
    return NextResponse.json({ ok: true, detail })
  } catch (e) {
    const requestId = logServerError('GET /api/orders/[id]/mindmap', e)
    return NextResponse.json({ ok: false, error: 'INTERNAL', requestId }, { status: 500 })
  }
}
