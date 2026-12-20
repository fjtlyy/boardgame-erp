import { NextResponse, type NextRequest } from 'next/server'

import { isPreviewableImage } from '@/lib/order-files'
import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { downloadOrderFile } from '@/server/order-files'

export const dynamic = 'force-dynamic'

/**
 * GET /api/order-files/[id]/download — 下载/预览订单文件（登录可用）。
 * 图片与 PDF inline 预览，其余 attachment；一律 CSP sandbox + nosniff，
 * 防 SVG/HTML 类内容在本站源下执行。
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser()
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  try {
    const { id } = await params
    const file = await downloadOrderFile(id)
    if (!file) return NextResponse.json({ ok: false, error: 'NOT_FOUND' }, { status: 404 })
    const inline =
      req.nextUrl.searchParams.get('download') !== '1' &&
      (isPreviewableImage(file.mimeType) || file.mimeType === 'application/pdf')
    const body = 'stream' in file ? (file.stream as unknown as BodyInit) : new Uint8Array(file.buffer)
    return new NextResponse(body, {
      headers: {
        'Content-Type': file.mimeType,
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
        'Cache-Control': 'private, no-store',
        'Content-Security-Policy': 'sandbox',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (e) {
    const requestId = logServerError('GET /api/order-files/[id]/download', e)
    return NextResponse.json({ ok: false, error: '读取失败', requestId }, { status: 500 })
  }
}
