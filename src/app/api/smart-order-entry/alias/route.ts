import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { rememberProductAlias } from '@/server/smart-order-entry'

export const dynamic = 'force-dynamic'

const BodySchema = z.object({
  alias: z.string().trim().min(1).max(100),
  target: z.string().trim().min(1).max(200),
  customerId: z.string().uuid().nullable().optional(),
})

/** POST /api/smart-order-entry/alias 记住产品叫法（别名学习） */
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
    const r = await rememberProductAlias({
      alias: parsed.data.alias,
      target: parsed.data.target,
      customerId: parsed.data.customerId ?? null,
    })
    return NextResponse.json({ ok: r.ok })
  } catch (e) {
    const requestId = logServerError('POST /api/smart-order-entry/alias', e)
    return NextResponse.json({ ok: false, error: 'INTERNAL', requestId }, { status: 500 })
  }
}
