import { buildCustomsExcelXml } from '@/lib/customs-export'
import { logServerError } from '@/lib/server-errors'
import { getAdminUser } from '@/server/auth'
import { getCustomsDeclaration } from '@/server/customs-declarations'

export const dynamic = 'force-dynamic'

/** GET：导出出口单证 Excel（六单证工作表），仅管理员。 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const admin = await getAdminUser()
  if (!admin) return new Response('需要管理员权限', { status: 403 })
  const { id } = await context.params
  try {
    const view = await getCustomsDeclaration(id)
    if (!view) return new Response('尚未生成出口单证', { status: 404 })
    const xml = buildCustomsExcelXml(view.meta, view.header, view.lines)
    const filename = `export-documents-${view.meta.shipmentCode.replace(/[^\w.-]+/g, '_')}.xls`
    return new Response(xml, {
      headers: {
        'Content-Type': 'application/vnd.ms-excel; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
      },
    })
  } catch (e) {
    const requestId = logServerError('GET /api/shipments/[id]/customs/export', e)
    return new Response(`服务器错误，requestId=${requestId}`, {
      status: 500,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }
}
