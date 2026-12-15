import Link from 'next/link'
import { notFound } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { requireUser } from '@/server/auth'
import { getCustomsDeclaration } from '@/server/customs-declarations'

import { PrintButton } from '../../../../invoices/[id]/print/PrintButton'
import { DOC_KINDS, DocumentByKind, type DocKind } from './documents'

export const dynamic = 'force-dynamic'

const DOC_LABELS: Record<DocKind, string> = {
  customs: '出口报关单',
  invoice: 'INVOICE',
  contract: 'CONTRACT',
  entrustment: '代理报关委托书',
  packing: 'PACKING LIST',
  agency: '代理出口委托书',
}

/**
 * 六单证打印页：?doc=customs|invoice|contract|entrustment|packing|agency 逐份，
 * ?doc=all 一键打印全部（报关单横版、其余竖版，命名页规则）。
 * PDF 由浏览器打印另存，项目无 PDF 生成依赖。
 */
export default async function CustomsPrintPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ doc?: string }>
}) {
  await requireUser()
  const { id } = await params
  const { doc } = await searchParams
  const view = await getCustomsDeclaration(id)
  if (!view) notFound()
  const { meta, header, lines, totals, missing, warnings } = view
  const kinds: DocKind[] =
    doc && (DOC_KINDS as string[]).includes(doc) ? [doc as DocKind] : DOC_KINDS

  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-6 space-y-6 print:max-w-none print:py-0">
      <style>{`
        @media print {
          .doc-landscape { page: landscape-page; }
          .doc-page { break-after: page; }
          .doc-page:last-child { break-after: auto; }
        }
        @page landscape-page { size: A4 landscape; margin: 10mm; }
        @page { size: A4 portrait; margin: 12mm; }
      `}</style>
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <Button variant="outline" size="sm" asChild>
          <Link href={`/shipments/${id}/customs`}>返回编辑</Link>
        </Button>
        <Button variant="outline" size="sm" asChild>
          <Link href={`/shipments/${id}/customs/print?doc=all`}>全部六份</Link>
        </Button>
        {DOC_KINDS.map((k) => (
          <Button key={k} variant="outline" size="sm" asChild>
            <Link href={`/shipments/${id}/customs/print?doc=${k}`}>{DOC_LABELS[k]}</Link>
          </Button>
        ))}
        <span className="ml-auto">
          <PrintButton />
        </span>
      </div>

      <div className="text-sm print:hidden">
        <p className="text-muted-foreground">
          发货批次 {meta.shipmentCode}（第 {meta.batchNo} 批）· 订单 {meta.orderCode} ·{' '}
          {meta.customerName}
          {meta.shipDate ? ` · 发货日 ${meta.shipDate}` : ''}
        </p>
        <p className="text-xs text-muted-foreground">
          金额口径：{header.amountBasis ?? '—'}。打印时可在浏览器中另存为 PDF；
          HS 编码与申报要素以报关行确认为准。
        </p>
        {missing.length > 0 && (
          <p className="mt-2 text-xs">
            <strong>待补清单：</strong>
            {missing.join('；')}
          </p>
        )}
        {warnings.map((w, i) => (
          <p key={i} className="mt-1 text-xs text-amber-700">⚠ {w}</p>
        ))}
      </div>

      {kinds.map((kind) => (
        <div key={kind} className="doc-page bg-white p-2 text-black">
          <DocumentByKind kind={kind} header={header} lines={lines} totals={totals} />
        </div>
      ))}
    </main>
  )
}
