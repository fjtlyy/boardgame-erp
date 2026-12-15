import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { getInvoiceByShipmentSupplier, upsertInvoice, type UpsertInvoiceInput } from '@/server/invoices'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  // 纵深防御：不只靠 middleware，路由自身校验登录（返回 401 JSON 而非重定向）
  const user = await getCurrentUser()
  if (!user) {
    return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  }
  const { id } = await context.params
  const url = new URL(req.url)
  const supplierId = url.searchParams.get('supplierId')
  if (!supplierId) {
    return NextResponse.json({ ok: false, error: 'Missing query: supplierId' }, { status: 400 })
  }
  try {
    const invoice = await getInvoiceByShipmentSupplier({ shipmentId: id, supplierId })
    return NextResponse.json({ ok: true, invoice })
  } catch (e) {
    const requestId = logServerError('GET /api/shipments/[id]/web-invoice', e)
    return NextResponse.json({ ok: false, error: 'INTERNAL', requestId }, { status: 500 })
  }
}

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  // 纵深防御：不只靠 middleware，路由自身校验登录（返回 401 JSON 而非重定向）
  const user = await getCurrentUser()
  if (!user) {
    return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  }
  const { id } = await context.params
  try {
    const body = (await req.json()) as unknown
    const obj = body && typeof body === 'object' ? (body as Record<string, unknown>) : null
    if (!obj) {
      return NextResponse.json({ ok: false, errors: [{ path: [], message: 'Invalid JSON body' }] }, { status: 400 })
    }
    const r = await upsertInvoice({ ...obj, shipmentId: id } as unknown as UpsertInvoiceInput)
    return NextResponse.json(r, { status: r.ok ? 200 : 400 })
  } catch (e) {
    const requestId = logServerError('POST /api/shipments/[id]/web-invoice', e)
    return NextResponse.json({ ok: false, error: 'INTERNAL', requestId }, { status: 500 })
  }
}

