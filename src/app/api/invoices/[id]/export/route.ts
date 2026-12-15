import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { buildInvoiceContractDocxBuffer, buildInvoiceDocxBuffer } from '@/server/invoice-export'
import { getInvoiceById } from '@/server/invoices'

export const dynamic = 'force-dynamic'

function asciiFilename(name: string): string {
  const safe = name.replace(/[^\w.-]+/g, '_').replace(/_+/g, '_')
  return `${safe || 'invoice'}.docx`
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  // 合同/发票导出仅管理员（不只靠 middleware 的登录校验）
  const user = await getCurrentUser()
  if (!user) return new Response('未登录', { status: 401 })
  if (user.role !== 'admin') return new Response('需要管理员权限', { status: 403 })

  const { id } = await context.params
  const url = new URL(request.url)
  const format = url.searchParams.get('format')
  const type = url.searchParams.get('type') ?? 'invoice'
  if (format !== 'docx') {
    return new Response('请使用 ?format=docx 下载 Word 文档。', {
      status: 400,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }
  if (type !== 'invoice' && type !== 'contract') {
    return new Response('type 仅支持 invoice|contract', {
      status: 400,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }

  try {
    const model = await getInvoiceById(id)
    if (!model) {
      return new Response('未找到发票', { status: 404 })
    }

    if (type === 'contract') {
      const cj = (model.contract?.contentJson ?? {}) as Record<string, unknown>
      if (!cj.confirmedAt) {
        return new Response('合同尚未确认，确认后才能下载。', {
          status: 400,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        })
      }
    }

    const buf =
      type === 'contract' ? await buildInvoiceContractDocxBuffer(model) : await buildInvoiceDocxBuffer(model)
    const filename =
      type === 'contract'
        ? `${model.id.slice(0, 8)}-${model.supplierCode}-contract`
        : `${model.id.slice(0, 8)}-${model.supplierCode}-invoice`

    return new Response(new Uint8Array(buf), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'Content-Disposition': `attachment; filename="${asciiFilename(filename)}"`,
      },
    })
  } catch (e) {
    const requestId = logServerError('GET /api/invoices/[id]/export', e)
    return new Response(`服务器错误，requestId=${requestId}`, {
      status: 500,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }
}

