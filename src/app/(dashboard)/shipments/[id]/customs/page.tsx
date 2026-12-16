import Link from 'next/link'
import { notFound } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { getCurrentUser, requireUser } from '@/server/auth'
import { buildCustomsDraft, getCustomsDeclaration } from '@/server/customs-declarations'

import { CustomsEditor } from './CustomsEditor'

export const dynamic = 'force-dynamic'

export default async function ShipmentCustomsPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  await requireUser()
  const user = await getCurrentUser()
  const { id } = await params
  // 校验批次存在（buildCustomsDraft 只读不落库）
  const probe = await buildCustomsDraft(id).catch(() => null)
  if (!probe) notFound()
  const view = await getCustomsDeclaration(id)

  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-6 md:px-8 space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground mb-1">
            <Link href="/orders" className="hover:text-foreground hover:underline">
              订单
            </Link>
            <span className="mx-1.5 text-border">/</span>
            <span>发货批次</span>
            <span className="mx-1.5 text-border">/</span>
            <span className="font-mono">{probe.meta.shipmentCode}</span>
          </p>
          <h1 className="text-2xl font-semibold tracking-tight">出口单证（分批发货 · 六单证）</h1>
          <p className="text-sm text-muted-foreground mt-1">
            按本批次发货明细自动生成六份单证（报关单、INVOICE、CONTRACT、代理报关委托书、
            PACKING LIST、代理出口委托书）：数量汇总、金额按累计发货套数比例分摊、
            箱规带入计算箱数与毛净重体积。生成后可编辑修正再保存打印，缺失项列入待补清单。
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          {user?.role === 'admin' && (
            <Button variant="outline" size="sm" asChild>
              <Link href="/tax-rebates">退税跟踪</Link>
            </Button>
          )}
          <Button variant="outline" size="sm" asChild>
            <Link href="/orders">返回订单</Link>
          </Button>
        </div>
      </div>
      <CustomsEditor shipmentId={id} initialView={view} isAdmin={user?.role === 'admin'} />
    </main>
  )
}
