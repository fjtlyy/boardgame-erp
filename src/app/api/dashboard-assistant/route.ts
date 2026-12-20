import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { runDashboardAssistant } from '@/server/dashboard-assistant'
import { AiPageContextSchema, parsePageContext } from '@/lib/ai-control'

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

const LastOrderRefSchema = z.object({
  id: z.string().uuid(),
  code: z.string().max(64),
  title: z.string().max(200),
  customerName: z.string().max(200),
})

const BodySchema = z.object({
  text: z.string().trim().min(1).max(20_000),
  context: z
    .object({
      lastOrderFilter: OrderFilterSchema.nullable(),
      lastOrders: z.array(LastOrderRefSchema).max(20).optional(),
      activeDraft: z.unknown().nullable().optional(),
      pageContext: AiPageContextSchema.nullable().optional(),
      pendingPlan: z.unknown().nullable().optional(),
      pendingPlanText: z.string().max(20_000).nullable().optional(),
      orderDialogue: z.unknown().nullable().optional(),
      selectedOrders: z.array(LastOrderRefSchema).max(20).optional(),
      selectedComponents: z.array(z.object({
        orderId: z.string().uuid(), orderCode: z.string().max(64),
        componentId: z.string().max(100), productName: z.string().max(200).nullable(),
        label: z.string().max(100),
      })).max(100).optional(),
    })
    .nullable()
    .optional(),
})

function sseEvent(event: string, data: unknown): Uint8Array {
  return new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

/**
 * POST /api/dashboard-assistant 控制台自然语言助手：
 * 查询只读；写操作只生成草稿或确认卡。
 * 支持普通 JSON 与 SSE 流式进度（?stream=1 或 Accept: text/event-stream）。
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser()
  if (!user) {
    return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  }
  const parsed = BodySchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: 'BAD_REQUEST' }, { status: 400 })
  }

  const context = parsed.data.context
    ? {
        lastOrderFilter: parsed.data.context.lastOrderFilter
          ? {
              ...parsed.data.context.lastOrderFilter,
              statuses: parsed.data.context.lastOrderFilter.statuses as never,
            }
          : null,
        lastOrders: parsed.data.context.lastOrders,
        // 待澄清计划原样透传，服务端用 AiPlanSchema+防编造重新校验，不信任客户端
        pendingPlan: (parsed.data.context.pendingPlan ?? null) as never,
        pendingPlanText: parsed.data.context.pendingPlanText ?? null,
        orderDialogue: parsed.data.context.orderDialogue ?? null,
        selectedOrders: parsed.data.context.selectedOrders,
        selectedComponents: parsed.data.context.selectedComponents,
        // 页面上下文按 pathname 服务端重推导，不信任客户端 kind/label
        pageContext: parsed.data.context.pageContext
          ? {
              ...parsePageContext(parsed.data.context.pageContext.pathname, {}),
              filterLabels: parsed.data.context.pageContext.filterLabels.slice(0, 10),
            }
          : null,
      }
    : null

  const rawDraft = parsed.data.context?.activeDraft
  const activeDraft =
    rawDraft && typeof rawDraft === 'object' && 'fields' in rawDraft
      ? (rawDraft as never)
      : null

  const wantsStream =
    req.nextUrl.searchParams.get('stream') === '1' ||
    req.headers.get('accept')?.includes('text/event-stream')

  if (wantsStream) {
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        // 心跳防局域网代理/浏览器掐断长连接
        const heartbeat = setInterval(() => {
          try { controller.enqueue(new TextEncoder().encode(': ping\n\n')) } catch { /* closed */ }
        }, 15_000)
        try {
          const reply = await runDashboardAssistant({
            text: parsed.data.text,
            context,
            activeDraft,
            onStage: (stage) => {
              controller.enqueue(sseEvent('stage', stage))
            },
          })
          controller.enqueue(sseEvent('done', { ok: true, reply }))
        } catch (e) {
          const requestId = logServerError('POST /api/dashboard-assistant (stream)', e)
          controller.enqueue(sseEvent('error', { ok: false, error: 'INTERNAL', requestId }))
        } finally {
          clearInterval(heartbeat)
          controller.close()
        }
      },
    })
    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    })
  }

  try {
    const reply = await runDashboardAssistant({
      text: parsed.data.text,
      context,
      activeDraft,
    })
    return NextResponse.json({ ok: true, reply })
  } catch (e) {
    const requestId = logServerError('POST /api/dashboard-assistant', e)
    return NextResponse.json({ ok: false, error: 'INTERNAL', requestId }, { status: 500 })
  }
}
