import { NextResponse, type NextRequest } from 'next/server'

import {
  detectInvoiceImageKind,
  invoiceImageImportDenial,
  isInvoiceImageFileName,
} from '@/lib/incoming-invoice-image'
import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { parseUploadedInvoice, parseUploadedInvoiceImage } from '@/server/incoming-invoices'
import { InvalidPdfError, NoTextLayerError } from '@/server/incoming-invoice-pdf'
import { InvoiceImageAiError } from '@/server/incoming-invoice-image'

export const dynamic = 'force-dynamic'

/**
 * POST /api/incoming-invoices/parse（multipart: file，图片另需 aiPrivacyAck=1）
 * 电子发票 PDF 解析预填，登录即可用（保存才限管理员）；
 * JPG/PNG/WebP 发票图片走视觉模型 AI 提取，图片含税号金额会发送给模型，
 * 仅管理员且须先确认隐私提示。不落库，保存一律待确认核对。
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
    const isImage =
      isInvoiceImageFileName(file.name) || detectInvoiceImageKind(buffer.slice(0, 16)) !== null
    if (isImage) {
      const denial = invoiceImageImportDenial(
        user.role === 'admin',
        form.get('aiPrivacyAck') === '1',
      )
      if (denial) {
        return NextResponse.json(
          { ok: false, error: denial, code: 'IMAGE_AI_DENIED' },
          { status: user.role === 'admin' ? 400 : 403 },
        )
      }
      const result = await parseUploadedInvoiceImage(buffer, {
        fileName: file.name,
        mimeType: file.type,
      })
      return NextResponse.json({ ok: true, ...result })
    }
    const result = await parseUploadedInvoice(buffer)
    return NextResponse.json({ ok: true, ...result })
  } catch (e) {
    if (e instanceof InvoiceImageAiError) {
      return NextResponse.json(
        { ok: false, error: e.message, code: e.code },
        { status: e.code === 'AI_NOT_CONFIGURED' ? 422 : 502 },
      )
    }
    if (e instanceof InvalidPdfError) {
      return NextResponse.json({ ok: false, error: e.message, code: e.code }, { status: 400 })
    }
    if (e instanceof NoTextLayerError) {
      return NextResponse.json({ ok: false, error: e.message, code: e.code }, { status: 422 })
    }
    if (e instanceof Error && /PDF|文件|图片|发票/.test(e.message)) {
      return NextResponse.json({ ok: false, error: e.message }, { status: 400 })
    }
    const requestId = logServerError('POST /api/incoming-invoices/parse', e)
    return NextResponse.json({ ok: false, error: '解析失败', requestId }, { status: 500 })
  }
}
