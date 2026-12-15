import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { buildShipmentInvoiceDocxBuffer } from '@/server/shipment-invoice-export'

export const dynamic = 'force-dynamic'

function asciiFilename(name: string): string {
  const safe = name.replace(/[^\w.-]+/g, '_').replace(/_+/g, '_')
  return `${safe || 'shipment-invoice'}.docx`
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  // 合同/发票导出仅管理员（不只靠 middleware 的登录校验）
  const user = await getCurrentUser()
  if (!user) return new Response('未登录', { status: 401 })
  if (user.role !== 'admin') return new Response('需要管理员权限', { status: 403 })

  const { id } = await context.params
  const url = new URL(request.url)
  const format = url.searchParams.get('format')
  const supplierId = url.searchParams.get('supplierId')
  if (format !== 'docx') {
    return new Response('请使用 ?format=docx 下载 Word 文档。', {
      status: 400,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }
  if (!supplierId) {
    return new Response('缺少 supplierId', { status: 400 })
  }

  try {
    const { filename, buf } = await buildShipmentInvoiceDocxBuffer({ shipmentId: id, supplierId })
    return new Response(new Uint8Array(buf), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'Content-Disposition': `attachment; filename="${asciiFilename(filename)}"`,
      },
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : ''
    if (msg === '未找到发货批次' || msg === '未找到供应商') {
      return new Response(msg, {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      })
    }
    const requestId = logServerError('GET /api/shipments/[id]/invoice', e)
    return new Response(`服务器错误，requestId=${requestId}`, {
      status: 500,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }
}

