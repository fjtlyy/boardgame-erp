import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { getAdminUser } from '@/server/auth'
import { confirmIncomingInvoice, deleteIncomingInvoice } from '@/server/incoming-invoices'

export const dynamic = 'force-dynamic'

/** DELETE /api/incoming-invoices/[id] — 仅管理员。 */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = await getAdminUser()
  if (!admin) {
    return NextResponse.json({ ok: false, error: 'FORBIDDEN' }, { status: 403 })
  }
  try {
    const { id } = await params
    const deleted = await deleteIncomingInvoice(id)
    if (!deleted) {
      return NextResponse.json({ ok: false, error: 'NOT_FOUND' }, { status: 404 })
    }
    return NextResponse.json({ ok: true })
  } catch (e) {
    const requestId = logServerError('DELETE /api/incoming-invoices/[id]', e)
    return NextResponse.json({ ok: false, error: '删除失败', requestId }, { status: 500 })
  }
}

/** PATCH /api/incoming-invoices/[id] — 管理员确认待确认发票（pending → confirmed）。 */
export async function PATCH(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = await getAdminUser()
  if (!admin) {
    return NextResponse.json({ ok: false, error: 'FORBIDDEN' }, { status: 403 })
  }
  try {
    const { id } = await params
    const confirmed = await confirmIncomingInvoice(id)
    if (!confirmed) {
      return NextResponse.json(
        { ok: false, error: '发票不存在或已确认' },
        { status: 409 },
      )
    }
    return NextResponse.json({ ok: true })
  } catch (e) {
    const requestId = logServerError('PATCH /api/incoming-invoices/[id]', e)
    return NextResponse.json({ ok: false, error: '确认失败', requestId }, { status: 500 })
  }
}
