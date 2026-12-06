import { logServerError } from '@/lib/server-errors'
import { listInvoiceSuppliersForShipment } from '@/server/shipment-invoice-export'

export const dynamic = 'force-dynamic'

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await context.params
  try {
    const suppliers = await listInvoiceSuppliersForShipment(id)
    return Response.json({ suppliers })
  } catch (e) {
    const requestId = logServerError('GET /api/shipments/[id]/invoice-suppliers', e)
    return Response.json({ ok: false, error: 'INTERNAL', requestId }, { status: 500 })
  }
}

