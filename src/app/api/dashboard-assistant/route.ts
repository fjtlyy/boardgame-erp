import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { runDashboardAssistant } from '@/server/dashboard-assistant'

export const dynamic = 'force-dynamic'

const OrderFilterSchema = z.object({
  keyword: z.string().max(200),
  statuses: z.array(z.string().max(60)).max(20),
  unshipped: z.boolean(),
  deliveryOverdue: z.boolean(),
  deliveryDueSoon: z.boolean(),
  partialUnfinished: z.boolean(),
  createdFrom: z.string().max(10).nullable(),
  createdTo: z.string().max(10).nullable(),
  quantityKind: z.enum(['sets', 'cardsPerSet', 'amount']).nullable().optional().default(null),
  minQuantity: z.number().nonnegative().nullable().optional().default(null),
  maxQuantity: z.number().nonnegative().nullable().optional().default(null),
  countOnly: z.boolean().optional().default(false),
  labels: z.array(z.string().max(100)).max(20),
})

const BodySchema = z.object({
  text: z.string().trim().min(1).max(20_000),
  context: z
    .object({ lastOrderFilter: OrderFilterSchema.nullable() })
    .nullable()
    .optional(),
})

/** POST /api/dashboard-assistant 控制台自然语言助手：查询只读，建单只出草稿 */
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
    const reply = await runDashboardAssistant({
      text: parsed.data.text,
      context: parsed.data.context
        ? {
            lastOrderFilter: parsed.data.context.lastOrderFilter
              ? {
                  ...parsed.data.context.lastOrderFilter,
                  statuses: parsed.data.context.lastOrderFilter
                    .statuses as never,
                }
              : null,
          }
        : null,
    })
    return NextResponse.json({ ok: true, reply })
  } catch (e) {
    const requestId = logServerError('POST /api/dashboard-assistant', e)
    return NextResponse.json({ ok: false, error: 'INTERNAL', requestId }, { status: 500 })
  }
}
