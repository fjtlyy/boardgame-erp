import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { parseUploadedInvoice } from '@/server/incoming-invoices'
import { InvalidPdfError, NoTextLayerError } from '@/server/incoming-invoice-pdf'

export const dynamic = 'force-dynamic'

/**
 * POST /api/incoming-invoices/parse（multipart: file）
 * 上传电子发票 PDF 解析预填，不落库。登录即可用（保存才限管理员）。
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser()
  if (!user) {
    return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  }
  try {
    const form = await req.formData()
    const file = form.get('file')
    if (!(file instanceof File)) {
      return NextResponse.json({ ok: false, error: '缺少文件' }, { status: 400 })
    }
    const buffer = new Uint8Array(await file.arrayBuffer())
    const result = await parseUploadedInvoice(buffer)
    return NextResponse.json({ ok: true, ...result })
  } catch (e) {
    if (e instanceof InvalidPdfError) {
      return NextResponse.json({ ok: false, error: e.message, code: e.code }, { status: 400 })
    }
    if (e instanceof NoTextLayerError) {
      return NextResponse.json({ ok: false, error: e.message, code: e.code }, { status: 422 })
    }
    if (e instanceof Error && /PDF|文件/.test(e.message)) {
      return NextResponse.json({ ok: false, error: e.message }, { status: 400 })
    }
    const requestId = logServerError('POST /api/incoming-invoices/parse', e)
    return NextResponse.json({ ok: false, error: '解析失败', requestId }, { status: 500 })
  }
}
