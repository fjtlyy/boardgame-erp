import { buildTaxRebateExcelXml, REBATE_STATUS_LABELS, type RebateStatus } from '@/lib/tax-rebate'
import { logServerError } from '@/lib/server-errors'
import { loadTaxRebates } from '@/server/tax-rebate'
import { getAdminUser } from '@/server/auth'

export const dynamic = 'force-dynamic'

const STATUSES = Object.keys(REBATE_STATUS_LABELS) as RebateStatus[]

/** GET：导出退税跟踪 Excel（明细+月份汇总，支持状态/月份/关键词筛选），仅管理员。 */
export async function GET(req: Request): Promise<Response> {
  if (!(await getAdminUser())) return new Response('需要管理员权限', { status: 403 })
  try {
    const sp = new URL(req.url).searchParams
    const statusParam = sp.get('status')
    const status = STATUSES.includes(statusParam as RebateStatus)
      ? (statusParam as RebateStatus)
      : null
    const month = sp.get('month')
    const keyword = sp.get('keyword')
    const data = await loadTaxRebates({ status, month, keyword })
    const filterNote =
      [
        status ? `状态：${REBATE_STATUS_LABELS[status]}` : '全部状态',
        month ? `出口月份：${month}` : '全部月份',
        keyword ? `关键词：${keyword}` : '',
      ]
        .filter(Boolean)
        .join('，') + `，共 ${data.records.length} 条`
    const xml = buildTaxRebateExcelXml({
      rows: data.records.map((r) => ({
        ...r,
        invoiceNumbers: r.links.map((l) => l.invoiceNumber),
      })),
      filterNote,
    })
    return new Response(xml, {
      headers: {
        'Content-Type': 'application/vnd.ms-excel; charset=utf-8',
        'Content-Disposition': 'attachment; filename="tax-rebates.xls"',
      },
    })
  } catch (e) {
    const requestId = logServerError('GET /api/tax-rebates/export', e)
    return new Response(`服务器错误，requestId=${requestId}`, {
      status: 500,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }
}
