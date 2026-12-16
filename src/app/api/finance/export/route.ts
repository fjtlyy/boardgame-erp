import { buildArApExcelXml } from '@/lib/ar-ap'
import { logServerError } from '@/lib/server-errors'
import { loadArAp, type ReceivableBasis } from '@/server/ar-ap'
import { getAdminUser } from '@/server/auth'

export const dynamic = 'force-dynamic'

/** GET：导出应收应付 Excel（明细+汇总四表），仅管理员。 */
export async function GET(req: Request): Promise<Response> {
  if (!(await getAdminUser())) return new Response('需要管理员权限', { status: 403 })
  try {
    const basis: ReceivableBasis =
      new URL(req.url).searchParams.get('basis') === 'customs' ? 'customs' : 'order'
    const data = await loadArAp(basis)
    const xml = buildArApExcelXml({
      receivableItems: data.receivableItems,
      payableItems: data.payableItems,
      receivableBasisNote:
        basis === 'customs'
          ? '出口单证已出金额口径'
          : '订单总金额全额口径',
    })
    return new Response(xml, {
      headers: {
        'Content-Type': 'application/vnd.ms-excel; charset=utf-8',
        'Content-Disposition': 'attachment; filename="ar-ap.xls"',
      },
    })
  } catch (e) {
    const requestId = logServerError('GET /api/finance/export', e)
    return new Response(`服务器错误，requestId=${requestId}`, {
      status: 500,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }
}
