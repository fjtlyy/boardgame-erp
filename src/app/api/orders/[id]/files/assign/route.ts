import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { OrderFileError, assignOrderFiles } from '@/server/order-files'

export const dynamic = 'force-dynamic'

const Body = z.object({
  fileIds: z.array(z.string().uuid()).min(1).max(100),
  componentId: z.string().min(1).max(200).nullable(),
})

/** POST /api/orders/[id]/files/assign — 批量指派文稿到游戏部件（登录可用，服务端按 BOM 复核） */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser()
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  try {
    const { id } = await params
    const parsed = Body.safeParse(await req.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ ok: false, error: '指派参数不合法' }, { status: 400 })
    }
    const result = await assignOrderFiles({
      orderId: id,
      fileIds: parsed.data.fileIds,
      componentId: parsed.data.componentId,
      actorId: user.id,
    })
    return NextResponse.json({ ok: true, ...result })
  } catch (e) {
    if (e instanceof OrderFileError) {
      return NextResponse.json({ ok: false, error: e.message }, { status: e.status })
    }
    const requestId = logServerError('POST /api/orders/[id]/files/assign', e)
    return NextResponse.json({ ok: false, error: '指派失败', requestId }, { status: 500 })
  }
}
