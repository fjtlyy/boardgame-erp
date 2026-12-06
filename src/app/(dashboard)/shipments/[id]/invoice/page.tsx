import Link from 'next/link'
import { notFound } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { listInvoiceSuppliersForShipment } from '@/server/shipment-invoice-export'

import { ShipmentInvoiceEditor } from './shipment-invoice-editor'

export const dynamic = 'force-dynamic'

export default async function ShipmentInvoiceWebPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params

  // 先仅校验“该批次是否能识别到供应商”，避免死链。
  // 具体发票/合同的数据加载会在后续 todo 中接入数据库持久化。
  const suppliers = await listInvoiceSuppliersForShipment(id).catch(() => null)
  if (!suppliers) notFound()

  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-6 md:px-8 space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground mb-1">
            <Link href="/orders" className="hover:text-foreground hover:underline">
              订单
            </Link>
            <span className="mx-1.5 text-border">/</span>
            <span className="text-muted-foreground">发货批次</span>
            <span className="mx-1.5 text-border">/</span>
            <span className="font-mono">{id}</span>
          </p>
          <h1 className="text-2xl font-semibold tracking-tight">开票（网页）</h1>
          <p className="text-sm text-muted-foreground mt-1">
            购货单位固定为 <strong>宁波皓驰进出口贸易有限公司</strong>。请先保存开票信息；保存后将提供下载/打印入口（均基于用户保存内容）。
          </p>
        </div>
        <div className="shrink-0 flex items-center gap-2">
          <Button variant="outline" size="sm" asChild>
            <Link href="javascript:history.back()">返回</Link>
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">开票信息（网页可编辑）</CardTitle>
          <CardDescription>保存后会写入数据库，并可用于导出 Word/PDF 与生成合同</CardDescription>
        </CardHeader>
        <CardContent>
          {suppliers.length === 0 ? (
            <div className="text-sm text-muted-foreground py-8 text-center border border-dashed rounded">
              该批次未识别到可开票的供应商（需先完成拆单分配并确保本批次装箱包含对应配件）。
            </div>
          ) : (
            <ShipmentInvoiceEditor shipmentId={id} suppliers={suppliers} />
          )}
        </CardContent>
      </Card>
    </main>
  )
}

