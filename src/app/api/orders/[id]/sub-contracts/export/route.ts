import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import {
  buildSubContractsPackXlsxBuffer,
  getSubContractPrintModel,
} from '@/server/subcontract-export'

export const dynamic = 'force-dynamic'

/**
 * 同一订单多个子订单打包下载 Excel：?ids=id1,id2
 * 一个工作簿：汇总表 + 每子订单一表（表名合同编号）。
 * 仅管理员；子订单必须属于该订单，防跨单打包。
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const user = await getCurrentUser()
  if (!user) return new Response('未登录', { status: 401 })
  if (user.role !== 'admin') return new Response('需要管理员权限', { status: 403 })

  const { id: orderId } = await context.params
  const url = new URL(request.url)
  const ids = [...new Set((url.searchParams.get('ids') ?? '').split(',').map((s) => s.trim()).filter(Boolean))]
  if (ids.length === 0) {
    return new Response('请先选择要打包的子订单', {
      status: 400,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }

  try {
    const models = []
    for (const subId of ids) {
      const model = await getSubContractPrintModel(subId)
      if (!model) return new Response('未找到子合同', { status: 404 })
      if (model.orderId !== orderId) {
        return new Response('所选子订单不属于该订单', {
          status: 400,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        })
      }
      models.push(model)
    }
    const orderCode = models[0].orderCode
    const buf = buildSubContractsPackXlsxBuffer(models, orderCode)
    const safe = orderCode.replace(/[^\w.-]+/g, '_') || 'order'
    return new Response(new Uint8Array(buf), {
      headers: {
        'Content-Type':
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${safe}-subcontracts.xlsx"`,
      },
    })
  } catch (e) {
    const requestId = logServerError('GET /api/orders/[id]/sub-contracts/export', e)
    return new Response(`服务器错误，requestId=${requestId}`, {
      status: 500,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }
}
