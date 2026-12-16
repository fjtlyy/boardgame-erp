import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { getAdminUser } from '@/server/auth'
import {
  DuplicateInvoiceError,
  InvoiceValidationError,
  saveIncomingInvoice,
  saveIncomingInvoiceSchema,
} from '@/server/incoming-invoices'

export const dynamic = 'force-dynamic'

/**
 * POST /api/incoming-invoices（multipart: file + data JSON）
 * 核对确认后保存进项发票（含原 PDF/图片附件；图片 AI 提取一律待确认）。仅管理员。
 */
export async function POST(req: NextRequest) {
  const admin = await getAdminUser()
  if (!admin) {
    return NextResponse.json({ ok: false, error: 'FORBIDDEN' }, { status: 403 })
  }
  try {
    const form = await req.formData()
    const file = form.get('file')
    const dataRaw = form.get('data')
    if (!(file instanceof File) || typeof dataRaw !== 'string') {
      return NextResponse.json({ ok: false, error: '缺少文件或数据' }, { status: 400 })
    }
    const parsed = saveIncomingInvoiceSchema.safeParse(JSON.parse(dataRaw))
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: '数据校验失败', issues: parsed.error.issues },
        { status: 400 },
      )
    }
    const buffer = new Uint8Array(await file.arrayBuffer())
    const { id, status } = await saveIncomingInvoice(
      parsed.data,
      { buffer, fileName: file.name, mimeType: file.type },
      admin.id,
    )
    return NextResponse.json({ ok: true, id, status })
  } catch (e) {
    if (e instanceof InvoiceValidationError) {
      return NextResponse.json({ ok: false, error: e.message, code: e.code, errors: e.errors }, { status: 422 })
    }
    if (e instanceof DuplicateInvoiceError) {
      return NextResponse.json({ ok: false, error: e.message, code: e.code }, { status: 409 })
    }
    if (e instanceof Error && /PDF|文件|图片|发票/.test(e.message)) {
      return NextResponse.json({ ok: false, error: e.message }, { status: 400 })
    }
    const requestId = logServerError('POST /api/incoming-invoices', e)
    return NextResponse.json({ ok: false, error: '保存失败', requestId }, { status: 500 })
  }
}
