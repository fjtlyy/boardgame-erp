import { notFound } from 'next/navigation'

import { PrintButton } from './PrintButton'
import { requireAdmin } from '@/server/auth'
import { getInvoiceById } from '@/server/invoices'

export const dynamic = 'force-dynamic'

export default async function InvoicePrintPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}) {
  // 发票/合同打印与导出同级，仅管理员
  await requireAdmin()
  const { id } = await params
  const inv = await getInvoiceById(id)
  if (!inv) notFound()

  const sp = (await searchParams) ?? {}
  const get = (k: string) => (Array.isArray(sp[k]) ? (sp[k] as string[])[0] : (sp[k] as string | undefined))
  const type = get('type') ?? 'invoice'
  if (type !== 'invoice' && type !== 'contract') notFound()

  const contractHtml = inv.contract?.contentHtml ?? null
  const contractJson = (inv.contract?.contentJson ?? {}) as Record<string, unknown>
  const contractConfirmed = !!contractJson.confirmedAt

  return (
    <main className="mx-auto w-full max-w-4xl px-6 py-10 print:px-0 print:py-0">
      <PrintButton />

      {type === 'invoice' ? (
        <section className="space-y-4">
        <div className="text-center">
          <div className="text-xl font-semibold">发票信息（系统打印）</div>
          <div className="text-xs text-muted-foreground mt-1">
            发票ID <span className="font-mono">{inv.id}</span> · 开票日期 {inv.invoiceDate}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4 border rounded-md p-4">
          <div>
            <div className="text-sm font-medium">购方</div>
            <div className="text-sm">{inv.buyerName}</div>
          </div>
          <div>
            <div className="text-sm font-medium">销方</div>
            <div className="text-sm">
              {inv.supplierName}{' '}
              <span className="text-xs text-muted-foreground font-mono">({inv.supplierCode})</span>
            </div>
            <div className="text-xs text-muted-foreground mt-1">
              税务登记号：{inv.supplierTaxRegistrationNo?.trim() ? inv.supplierTaxRegistrationNo : '—'}
            </div>
          </div>
        </div>

        <div className="border rounded-md overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/40">
              <tr>
                <th className="text-left p-2">货物或应税劳务名称</th>
                <th className="text-left p-2">单位</th>
                <th className="text-right p-2">数量</th>
                <th className="text-right p-2">单价</th>
                <th className="text-right p-2">行小计</th>
                <th className="text-left p-2">备注</th>
              </tr>
            </thead>
            <tbody>
              {inv.lines.map((ln) => (
                <tr key={ln.lineNo} className="border-t">
                  <td className="p-2">{ln.itemName}</td>
                  <td className="p-2">{ln.unit ?? '—'}</td>
                  <td className="p-2 text-right tabular-nums">{ln.quantity}</td>
                  <td className="p-2 text-right tabular-nums">{ln.unitPrice}</td>
                  <td className="p-2 text-right tabular-nums">{ln.lineSubtotal.toFixed(2)}</td>
                  <td className="p-2">{ln.remark ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="border rounded-md p-4">
          <div className="text-sm font-medium">价税合计</div>
          <div className="text-lg font-semibold tabular-nums">
            {inv.currency} {inv.totals.amountIncTax.toFixed(2)}
          </div>
          <div className="text-xs text-muted-foreground mt-1">
            中文大写 {inv.totals.amountIncTaxCnUpper}
          </div>
          <div className="text-xs text-muted-foreground mt-2">
            订单号：<span className="font-mono">{inv.orderNo?.trim() ? inv.orderNo : '—'}</span>
          </div>
          {inv.memo?.trim() ? (
            <div className="text-xs text-muted-foreground mt-1 whitespace-pre-wrap">备注：{inv.memo}</div>
          ) : null}
        </div>
      </section>
      ) : (
        <section className="space-y-3">
          <div className="text-center text-lg font-semibold">合同（系统打印）</div>
          {!contractConfirmed ? (
            <div className="border border-dashed rounded-md p-6 text-center text-sm text-muted-foreground">
              合同尚未确认，确认后才能打印/导出。
            </div>
          ) : contractHtml ? (
            // contractHtml 由服务端 renderContractHtml 从规范化 JSON 生成（字段均转义），
            // 不再渲染库里存的原始 HTML，见 src/server/invoices.ts toContractModel
            <div className="border rounded-md p-4" dangerouslySetInnerHTML={{ __html: contractHtml }} />
          ) : (
            <div className="whitespace-pre-wrap border rounded-md p-4 text-sm leading-6">—</div>
          )}
        </section>
      )}

    </main>
  )
}

