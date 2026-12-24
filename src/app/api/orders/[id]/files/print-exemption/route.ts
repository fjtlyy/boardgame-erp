import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { OrderFileError, setPrintExemption } from '@/server/order-files'

export const dynamic = 'force-dynamic'

/**
 * POST /api/orders/[id]/files/print-exemption { componentId, exempt }
 * 标记/撤销部件「无需印刷稿件」。权限沿用文稿上传：登录可用（admin/staff），
 * 服务端按角色复核；已有印刷稿的部件拒绝标记，终态（含已合并）订单拒绝。
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser()
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  try {
    const { id } = await params
    const body = (await req.json().catch(() => null)) as {
      componentId?: unknown
      exempt?: unknown
    } | null
    if (typeof body?.componentId !== 'string' || !body.componentId) {
      return NextResponse.json({ ok: false, error: '缺少部件' }, { status: 400 })
    }
    if (typeof body.exempt !== 'boolean') {
      return NextResponse.json({ ok: false, error: '缺少 exempt 布尔值' }, { status: 400 })
    }
    const exemptions = await setPrintExemption({
      orderId: id,
      componentId: body.componentId,
      exempt: body.exempt,
      actorId: user.id,
      actorRole: user.role,
    })
    return NextResponse.json({ ok: true, exemptions })
  } catch (e) {
    if (e instanceof OrderFileError) {
      return NextResponse.json({ ok: false, error: e.message }, { status: e.status })
    }
    const requestId = logServerError('POST /api/orders/[id]/files/print-exemption', e)
    return NextResponse.json({ ok: false, error: '保存失败', requestId }, { status: 500 })
  }
}
