import { buildStatementExcelXml } from '@/lib/ar-ap'
import { logServerError } from '@/lib/server-errors'
import { ArApValidationError, loadStatement } from '@/server/ar-ap'
import { getAdminUser } from '@/server/auth'

export const dynamic = 'force-dynamic'

/** GET：导出对账单 Excel。参数 partyType/partyId/currency/from/to。仅管理员。 */
export async function GET(req: Request): Promise<Response> {
  if (!(await getAdminUser())) return new Response('需要管理员权限', { status: 403 })
  try {
    const sp = new URL(req.url).searchParams
    const partyType = sp.get('partyType') === 'supplier' ? 'supplier' : 'customer'
    const partyId = sp.get('partyId') ?? ''
    const currency = (sp.get('currency') ?? 'USD').toUpperCase()
    const from = sp.get('from') ?? ''
    const to = sp.get('to') ?? ''
    if (!partyId || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
      return new Response('参数不完整', { status: 400 })
    }
    const st = await loadStatement({ partyType, partyId, currency, from, to })
    return new Response(buildStatementExcelXml(st), {
      headers: {
        'Content-Type': 'application/vnd.ms-excel; charset=utf-8',
        'Content-Disposition': 'attachment; filename="statement.xls"',
      },
    })
  } catch (e) {
    if (e instanceof ArApValidationError) {
      return new Response(e.message, {
        status: 422,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      })
    }
    const requestId = logServerError('GET /api/finance/statement-export', e)
    return new Response(`服务器错误，requestId=${requestId}`, {
      status: 500,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }
}
