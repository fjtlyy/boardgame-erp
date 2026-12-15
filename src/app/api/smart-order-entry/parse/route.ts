import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { parseSmartOrderEntry } from '@/server/smart-order-entry'

export const dynamic = 'force-dynamic'

const BodySchema = z.object({
  text: z.string().trim().min(1).max(20_000),
  customerId: z.string().uuid().nullable().optional(),
})

/** POST /api/smart-order-entry/parse 一句话/合同文本解析，只预填不保存 */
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
    const result = await parseSmartOrderEntry({
      text: parsed.data.text,
      customerId: parsed.data.customerId ?? null,
    })
    return NextResponse.json({ ok: true, result })
  } catch (e) {
    const requestId = logServerError('POST /api/smart-order-entry/parse', e)
    return NextResponse.json({ ok: false, error: 'INTERNAL', requestId }, { status: 500 })
  }
}
