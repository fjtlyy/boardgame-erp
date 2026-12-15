import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { listInvoiceSuppliersForShipment } from '@/server/shipment-invoice-export'

export const dynamic = 'force-dynamic'

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  // 纵深防御：不只靠 middleware，路由自身校验登录（返回 401 JSON 而非重定向）
  const user = await getCurrentUser()
  if (!user) {
    return Response.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  }
  const { id } = await context.params
  try {
    const suppliers = await listInvoiceSuppliersForShipment(id)
    return Response.json({ suppliers })
  } catch (e) {
    const requestId = logServerError('GET /api/shipments/[id]/invoice-suppliers', e)
    return Response.json({ ok: false, error: 'INTERNAL', requestId }, { status: 500 })
  }
}

