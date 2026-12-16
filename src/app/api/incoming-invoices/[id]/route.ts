import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { getAdminUser, getCurrentUser } from '@/server/auth'
import {
  confirmIncomingInvoice,
  deleteIncomingInvoice,
  DuplicateInvoiceError,
  getIncomingInvoiceDetail,
  InvoiceValidationError,
  restoreIncomingInvoice,
  saveIncomingInvoiceSchema,
  updateIncomingInvoice,
} from '@/server/incoming-invoices'

export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ id: string }> }

/** GET /api/incoming-invoices/[id] — 编辑预填详情，登录可读。 */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const user = await getCurrentUser()
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  try {
    const { id } = await params
    const detail = await getIncomingInvoiceDetail(id)
    if (!detail) return NextResponse.json({ ok: false, error: 'NOT_FOUND' }, { status: 404 })
    return NextResponse.json({ ok: true, detail })
  } catch (e) {
    const requestId = logServerError('GET /api/incoming-invoices/[id]', e)
    return NextResponse.json({ ok: false, error: '读取失败', requestId }, { status: 500 })
  }
}

/** PUT /api/incoming-invoices/[id] — 管理员编辑已保存发票（JSON body）。 */
export async function PUT(req: NextRequest, { params }: Ctx) {
  const admin = await getAdminUser()
  if (!admin) return NextResponse.json({ ok: false, error: 'FORBIDDEN' }, { status: 403 })
  try {
    const { id } = await params
    const parsed = saveIncomingInvoiceSchema.safeParse(await req.json())
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: '数据校验失败', issues: parsed.error.issues },
        { status: 400 },
      )
    }
    const result = await updateIncomingInvoice(id, parsed.data, admin.id)
    if (!result) return NextResponse.json({ ok: false, error: 'NOT_FOUND' }, { status: 404 })
    return NextResponse.json({ ok: true, status: result.status })
  } catch (e) {
    if (e instanceof InvoiceValidationError) {
      return NextResponse.json(
        { ok: false, error: e.message, code: e.code, errors: e.errors },
        { status: 422 },
      )
    }
    if (e instanceof DuplicateInvoiceError) {
      return NextResponse.json({ ok: false, error: e.message, code: e.code }, { status: 409 })
    }
    const requestId = logServerError('PUT /api/incoming-invoices/[id]', e)
    return NextResponse.json({ ok: false, error: '保存失败', requestId }, { status: 500 })
  }
}

/** DELETE /api/incoming-invoices/[id] — 管理员软删除，可恢复。 */
export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const admin = await getAdminUser()
  if (!admin) return NextResponse.json({ ok: false, error: 'FORBIDDEN' }, { status: 403 })
  try {
    const { id } = await params
    const deleted = await deleteIncomingInvoice(id, admin.id)
    if (!deleted) return NextResponse.json({ ok: false, error: 'NOT_FOUND' }, { status: 404 })
    return NextResponse.json({ ok: true })
  } catch (e) {
    const requestId = logServerError('DELETE /api/incoming-invoices/[id]', e)
    return NextResponse.json({ ok: false, error: '删除失败', requestId }, { status: 500 })
  }
}

/**
 * PATCH /api/incoming-invoices/[id] — 管理员确认（默认）或恢复软删除。
 * body: { action?: 'confirm' | 'restore' }
 */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const admin = await getAdminUser()
  if (!admin) return NextResponse.json({ ok: false, error: 'FORBIDDEN' }, { status: 403 })
  try {
    const { id } = await params
    const body = (await req.json().catch(() => ({}))) as { action?: string }
    if (body.action === 'restore') {
      const restored = await restoreIncomingInvoice(id, admin.id)
      if (!restored) {
        return NextResponse.json({ ok: false, error: '发票不存在或未删除' }, { status: 409 })
      }
      return NextResponse.json({ ok: true })
    }
    const confirmed = await confirmIncomingInvoice(id, admin.id)
    if (!confirmed) {
      return NextResponse.json({ ok: false, error: '发票不存在或已确认' }, { status: 409 })
    }
    return NextResponse.json({ ok: true })
  } catch (e) {
    if (e instanceof InvoiceValidationError) {
      return NextResponse.json(
        { ok: false, error: e.message, code: e.code, errors: e.errors },
        { status: 422 },
      )
    }
    const requestId = logServerError('PATCH /api/incoming-invoices/[id]', e)
    return NextResponse.json({ ok: false, error: '操作失败', requestId }, { status: 500 })
  }
}
