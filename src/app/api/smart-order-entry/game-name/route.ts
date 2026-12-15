import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { lookupGameName } from '@/server/smart-order-entry'

export const dynamic = 'force-dynamic'

const BodySchema = z.object({
  name: z.string().trim().min(1).max(200),
  customerId: z.string().uuid().nullable().optional(),
})

/** POST /api/smart-order-entry/game-name 游戏名自动加载（精确同名最近一次，模糊给候选） */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser()
  if (!user) {
    return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  }
  const parsed = BodySchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: 'BAD_REQUEST' }, { status: 400 })
  }
  try {
    const match = await lookupGameName({
      name: parsed.data.name,
      customerId: parsed.data.customerId ?? null,
    })
    return NextResponse.json({ ok: true, match })
  } catch (e) {
    const requestId = logServerError('POST /api/smart-order-entry/game-name', e)
    return NextResponse.json({ ok: false, error: 'INTERNAL', requestId }, { status: 500 })
  }
}
