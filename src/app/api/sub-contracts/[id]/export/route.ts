import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import {
  buildSubContractDocxBuffer,
  buildSubContractXlsxBuffer,
  getSubContractPrintModel,
} from '@/server/subcontract-export'

export const dynamic = 'force-dynamic'

function asciiFilename(code: string, ext: 'docx' | 'xlsx'): string {
  const safe = code.replace(/[^\w.-]+/g, '_').replace(/_+/g, '_')
  return `${safe || 'subcontract'}.${ext}`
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
  if (format !== 'docx' && format !== 'xlsx') {
    return new Response(
      '请使用 ?format=docx 下载 Word 文档，或 ?format=xlsx 下载 Excel 文档。PDF 请使用订单详情中的「打印为 PDF」页面。',
      {
        status: 400,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      },
    )
  }

  try {
    const model = await getSubContractPrintModel(id)
    if (!model) {
      return new Response('未找到子合同', { status: 404 })
    }

    if (format === 'xlsx') {
      const buf = buildSubContractXlsxBuffer(model)
      return new Response(new Uint8Array(buf), {
        headers: {
          'Content-Type':
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="${asciiFilename(model.code, 'xlsx')}"`,
        },
      })
    }

    const buf = await buildSubContractDocxBuffer(model)
    return new Response(new Uint8Array(buf), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'Content-Disposition': `attachment; filename="${asciiFilename(model.code, 'docx')}"`,
      },
    })
  } catch (e) {
    const requestId = logServerError('GET /api/sub-contracts/[id]/export', e)
    return new Response(`服务器错误，requestId=${requestId}`, {
      status: 500,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }
}
