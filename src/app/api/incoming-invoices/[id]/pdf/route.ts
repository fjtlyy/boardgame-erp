import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { getIncomingInvoicePdf } from '@/server/incoming-invoices'

export const dynamic = 'force-dynamic'

/** GET /api/incoming-invoices/[id]/pdf — 原发票附件（PDF 或图片），登录可查看。 */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getCurrentUser()
  if (!user) {
    return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  }
  try {
    const { id } = await params
    const pdf = await getIncomingInvoicePdf(id)
    if (!pdf) {
      return NextResponse.json({ ok: false, error: 'NOT_FOUND' }, { status: 404 })
    }
    return new NextResponse(new Uint8Array(pdf.buffer), {
      headers: {
        'Content-Type': pdf.mimeType,
        'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(pdf.fileName)}`,
        'Cache-Control': 'private, no-store',
        'X-Frame-Options': 'SAMEORIGIN',
        'Content-Security-Policy': "frame-ancestors 'self'",
        'Accept-Ranges': 'bytes',
        'Content-Length': String(pdf.buffer.length),
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (e) {
    const requestId = logServerError('GET /api/incoming-invoices/[id]/pdf', e)
    return NextResponse.json({ ok: false, error: '读取失败', requestId }, { status: 500 })
  }
}
