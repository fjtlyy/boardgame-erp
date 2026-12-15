import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { searchHistoryProducts } from '@/server/smart-order-entry'

export const dynamic = 'force-dynamic'

const BodySchema = z.object({
  customerId: z.string().uuid().nullable().optional(),
  keyword: z.string().trim().max(200).optional(),
})

/** POST /api/smart-order-entry/search 历史商品检索（客户+关键词） */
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
    const cards = await searchHistoryProducts({
      customerId: parsed.data.customerId ?? null,
      keyword: parsed.data.keyword ?? '',
    })
    return NextResponse.json({ ok: true, cards })
  } catch (e) {
    const requestId = logServerError('POST /api/smart-order-entry/search', e)
    return NextResponse.json({ ok: false, error: 'INTERNAL', requestId }, { status: 500 })
  }
}
