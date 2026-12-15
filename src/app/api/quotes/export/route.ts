import { buildProfitExcelXml } from '@/lib/quote-profit'
import { logServerError } from '@/lib/server-errors'
import { getAdminUser } from '@/server/auth'
import { listOrderProfits } from '@/server/quote-profit'

export const dynamic = 'force-dynamic'

/** GET：导出利润报表 Excel（明细+按月/客户/游戏汇总），仅管理员。 */
export async function GET(req: Request): Promise<Response> {
  if (!(await getAdminUser())) return new Response('需要管理员权限', { status: 403 })
  try {
    const sp = new URL(req.url).searchParams
    const rows = await listOrderProfits({
      month: sp.get('month') ?? undefined,
      customerId: sp.get('customerId') ?? undefined,
      keyword: sp.get('keyword') ?? undefined,
    })
    const xml = buildProfitExcelXml(rows)
    return new Response(xml, {
      headers: {
        'Content-Type': 'application/vnd.ms-excel; charset=utf-8',
        'Content-Disposition': 'attachment; filename="profit-report.xls"',
      },
    })
  } catch (e) {
    const requestId = logServerError('GET /api/quotes/export', e)
    return new Response(`服务器错误，requestId=${requestId}`, {
      status: 500,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }
}
