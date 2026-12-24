import Link from 'next/link'
import { Plus, Search } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { parseCreatedMonth } from '@/lib/console-charts'
import type { MindmapOrder } from '@/lib/order-mindmap'
import { ORDER_STATUS_LABELS, orderStatusBadgeVariant, type OrderStatus } from '@/lib/order-status-workflow'
import { mindmapPageNotice, paginationMeta } from '@/lib/pagination'
import { listOrdersPage, type OrderListFilter } from '@/server/orders'
import { ORDER_PROGRESS_STAGES, type OrderProgressStage, type ProgressAlert } from '@/lib/progress-dashboard'

import { OrdersView } from './OrdersView'

export const dynamic = 'force-dynamic'

export default async function OrdersListPage(props: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}) {
  const sp = (await props.searchParams) ?? {}
  const get = (k: string) =>
    Array.isArray(sp[k]) ? (sp[k] as string[])[0] : (sp[k] as string | undefined)
  const isOn = (k: string) => get(k) === '1'
  const statuses = (get('status') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean) as OrderStatus[]

  const keyword = (get('q') ?? '').trim()
  const createdFrom = (get('from') ?? '').trim()
  const createdTo = (get('to') ?? '').trim()
  // 控制台图表柱子跳转：month=YYYY-MM，严格校验，不合法忽略
  const createdMonth = parseCreatedMonth(get('month'))?.month
  const customerId = (get('customerId') ?? '').trim()
  const initialView = get('view') === 'mindmap' ? 'mindmap' : 'table'
  const filter: OrderListFilter = {
    keyword: keyword || undefined,
    customerId: customerId || undefined,
    createdFrom: /^\d{4}-\d{2}-\d{2}$/.test(createdFrom) ? createdFrom : undefined,
    createdTo: /^\d{4}-\d{2}-\d{2}$/.test(createdTo) ? createdTo : undefined,
    createdMonth,
    statuses: statuses.length ? statuses : undefined,
    showAll: isOn('showAll'),
    exceptions: isOn('exceptions'),
    overdue: isOn('overdue'),
    subcontractDue3: isOn('subcontractDue3'),
    subcontractOverdue: isOn('subcontractOverdue'),
    subcontractBehindProgress: isOn('subcontractBehindProgress'),
    shipmentException: isOn('shipmentException'),
    shipmentDelayed: isOn('shipmentDelayed'),
    partialThenIdle6m: isOn('partialThenIdle6m'),
    unshipped: isOn('unshipped'),
    deliveryOverdue: isOn('deliveryOverdue'),
    deliveryDueSoon: isOn('deliveryDueSoon'),
    partialUnfinished: isOn('partialUnfinished'),
    missingShipDate: isOn('missingShipDate'),
    subcontractDueSoon: isOn('subcontractDueSoon'),
    progressStage: ORDER_PROGRESS_STAGES.some((x) => x.key === get('progressStage'))
      ? (get('progressStage') as OrderProgressStage) : undefined,
    progressAlert: (['overdue','due3','stuck7','missing_artwork','unpaid'] as const)
      .includes(get('progressAlert') as ProgressAlert) ? (get('progressAlert') as ProgressAlert) : undefined,
  }
  const hasFilter =
    !!keyword ||
    !!filter.customerId ||
    !!filter.createdFrom ||
    !!filter.createdTo ||
    !!filter.createdMonth ||
    !!filter.statuses ||
    !!filter.exceptions ||
    !!filter.overdue ||
    !!filter.subcontractDue3 ||
    !!filter.subcontractOverdue ||
    !!filter.subcontractBehindProgress ||
    !!filter.shipmentException ||
    !!filter.shipmentDelayed ||
    !!filter.partialThenIdle6m ||
    !!filter.unshipped ||
    !!filter.deliveryOverdue ||
    !!filter.deliveryDueSoon ||
    !!filter.partialUnfinished ||
    !!filter.missingShipDate ||
    !!filter.subcontractDueSoon ||
    !!filter.progressStage ||
    !!filter.progressAlert

  const pageResult = await listOrdersPage(filter, get('page'), get('pageSize'))
  const orders = pageResult.orders
  const meta = paginationMeta(pageResult.total, pageResult.page, pageResult.pageSize)
  const pageNotice = mindmapPageNotice(pageResult.total, orders.length)
  const pageHref = (targetPage: number) => {
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries(sp)) {
      if (k === 'page') continue
      const val = Array.isArray(v) ? v[0] : v
      if (val) params.set(k, val)
    }
    if (targetPage > 1) params.set('page', String(targetPage))
    const qs = params.toString()
    return qs ? `/orders?${qs}` : '/orders'
  }

  const activeFilters: string[] = []
  if (keyword) activeFilters.push(`关键词=${keyword}`)
  if (filter.createdFrom || filter.createdTo) {
    activeFilters.push(`下单日期=${filter.createdFrom ?? '不限'}~${filter.createdTo ?? '不限'}`)
  }
  if (filter.createdMonth) {
    activeFilters.push(
      `创建月份=${filter.createdMonth}（控制台图表对账口径，不含已取消/已合并）`,
    )
  }
  if (statuses.length) {
    activeFilters.push(
      '状态=' + statuses.map((s) => ORDER_STATUS_LABELS[s] ?? s).join(' / '),
    )
  }
  if (filter.showAll) activeFilters.push('显示全部（含已取消/已合并）')
  if (filter.exceptions) activeFilters.push('异常处理')
  if (filter.overdue) activeFilters.push('拆单交期逾期（旧筛选）')
  if (filter.subcontractDue3) activeFilters.push('拆单交期 D-3')
  if (filter.subcontractOverdue) activeFilters.push('拆单逾期')
  if (filter.subcontractBehindProgress) activeFilters.push('拆单进度滞后')
  if (filter.shipmentException) activeFilters.push('物流异常')
  if (filter.shipmentDelayed) activeFilters.push('物流延误')
  if (filter.partialThenIdle6m) activeFilters.push('部分发货后半年无新批次')
  if (filter.unshipped) activeFilters.push('未发完')
  if (filter.deliveryOverdue) activeFilters.push('出货逾期未发完')
  if (filter.deliveryDueSoon) activeFilters.push('临近出货未发完')
  if (filter.partialUnfinished) activeFilters.push('批次未发完')
  if (filter.missingShipDate) activeFilters.push('未填预计出货日')
  if (filter.subcontractDueSoon) activeFilters.push('子合同临近交付')
  if (filter.progressStage) activeFilters.push('进度阶段=' + (ORDER_PROGRESS_STAGES.find((x) => x.key === filter.progressStage)?.label ?? filter.progressStage))
  if (filter.progressAlert) activeFilters.push('进度异常=' + ({overdue:'已逾期',due3:'3天内交期',stuck7:'卡住超7天',missing_artwork:'缺印刷稿',unpaid:'未收款'} as const)[filter.progressAlert])

  return (
    <main className="mx-auto w-full min-w-0 max-w-6xl space-y-4 px-3 py-4 sm:space-y-6 sm:px-4 sm:py-6 md:px-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">订单列表</h1>
          <p className="text-sm text-muted-foreground">
            {pageResult.total} 个订单{pageResult.total > orders.length ? `（第 ${meta.page}/${meta.totalPages} 页，显示 ${meta.from}–${meta.to}）` : ''}
            {activeFilters.length > 0 && (
              <>
                <span className="mx-1">·</span>
                <span>已过滤：{activeFilters.join('、')}</span>
                <span className="mx-1">·</span>
                <Link href="/orders" className="underline hover:no-underline">
                  清除筛选
                </Link>
              </>
            )}
            {hasFilter && activeFilters.length === 0 && (
              <>
                <span className="mx-1">·</span>
                <Link href="/orders" className="underline hover:no-underline">
                  清除筛选
                </Link>
              </>
            )}
          </p>
        </div>
        <div className="grid w-full grid-cols-2 gap-2 [&>a]:w-full sm:flex sm:w-auto sm:[&>a]:w-auto"><Button variant="outline" asChild><Link href="/sample-orders/new">新建打样单</Link></Button>
        <Button asChild>
          <Link href="/orders/new">
            <Plus className="size-4" /> 新建订单
          </Link>
        </Button></div>
      </div>

      <form method="get" action="/orders" className="flex flex-wrap items-center gap-2">
        {initialView === 'mindmap' && <input type="hidden" name="view" value="mindmap" />}
        {filter.createdMonth && (
          <input type="hidden" name="month" value={filter.createdMonth} />
        )}
        <div className="relative w-full min-w-0 flex-1 sm:min-w-60 sm:max-w-md">
          <Search className="size-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            name="q"
            defaultValue={keyword}
            placeholder="搜订单号 / 标题 / PO / 客户 / 商品 / 规格（多词 AND）"
            className="pl-8"
          />
        </div>
        <Input
          type="date"
          name="from"
          defaultValue={filter.createdFrom ?? ''}
          aria-label="下单开始日期"
          className="min-w-0 flex-1 sm:w-36 sm:flex-none"
        />
        <span className="text-xs text-muted-foreground">至</span>
        <Input
          type="date"
          name="to"
          defaultValue={filter.createdTo ?? ''}
          aria-label="下单结束日期"
          className="min-w-0 flex-1 sm:w-36 sm:flex-none"
        />
        <label className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <input type="checkbox" name="showAll" value="1" defaultChecked={filter.showAll} className="size-4" />
          显示全部（含已取消/已合并）
        </label>
        <Button type="submit" variant="outline">
          搜索
        </Button>
        {(keyword || filter.createdFrom || filter.createdTo || filter.createdMonth) && (
          <Button asChild variant="ghost">
            <Link href="/orders">清除</Link>
          </Button>
        )}
      </form>
      {(filter.createdFrom || filter.createdTo || filter.createdMonth || keyword) && orders.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          <span>
            当前页统计：共 <strong className="text-foreground">{orders.length}</strong> 单
            {pageResult.total > orders.length ? `（总筛选 ${pageResult.total} 单）` : ''}
          </span>
          <span>
            总套数 <strong className="text-foreground">{orders.reduce((s, o) => s + o.totalSets, 0).toLocaleString()}</strong> 套
          </span>
          <span>
            已发 <strong className="text-foreground">{orders.reduce((s, o) => s + o.shippedSets, 0).toLocaleString()}</strong> 套
          </span>
        </div>
      )}

      <OrdersView
        initialView={initialView}
        orders={orders.map(
          (o): MindmapOrder => ({
            id: o.id,
            code: o.code,
            title: o.title,
            customerName: o.customerName,
            status: o.status,
            statusLabel: ORDER_STATUS_LABELS[o.status as OrderStatus] ?? o.status,
            totalSets: o.totalSets,
            shippedSets: o.shippedSets,
            expectedShipDate: o.expectedShipDate,
            subContractCount: o.subContractCount,
            subContractsDelivered: o.subContractsDelivered,
            currency: o.currency,
            totalAmount: o.totalAmount,
            progressStageSince: o.updatedAt,
          }),
        )}
        centerTitle={activeFilters.length > 0 ? '筛选结果' : '订单列表'}
        centerSub={`${activeFilters.length > 0 ? '当前筛选' : '全部订单'} · 共 ${pageResult.total} 个订单${pageNotice ? ` · ${pageNotice}` : ''}`}
      >
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{pageResult.total > orders.length ? `订单（第 ${meta.page}/${meta.totalPages} 页）` : '全部订单'}</CardTitle>
        </CardHeader>
        <CardContent>
          {orders.length === 0 ? (
            <div className="border border-dashed rounded-md py-16 text-center text-sm text-muted-foreground">
              暂无订单。点击 “新建订单” 创建第一个订单。
            </div>
          ) : (
            <>
            <p className="mb-1 text-[11px] text-muted-foreground sm:hidden">表格可左右滑动查看全部列 →</p>
            <Table className="min-w-[860px]">
              <TableHeader>
                <TableRow>
                  <TableHead>订单号</TableHead>
                  <TableHead>标题</TableHead>
                  <TableHead>客户</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead className="text-right">配件</TableHead>
                  <TableHead className="text-right">套数</TableHead>
                  <TableHead className="text-right">拆单</TableHead>
                  <TableHead className="text-right">发货（套）</TableHead>
                  <TableHead className="text-right">金额</TableHead>
                  <TableHead>预计出货</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {orders.map((o) => {
                  const st = o.status as OrderStatus
                  return (
                    <TableRow key={o.id} className="cursor-pointer">
                      <TableCell className="font-mono text-xs">
                        <Link href={`/orders/${o.id}`} className="hover:underline">
                          {o.code}
                        </Link>
                      </TableCell>
                      <TableCell className="max-w-[260px] truncate">
                        <Link href={`/orders/${o.id}`} className="hover:underline">
                          {o.title}
                        </Link>
                      </TableCell>
                      <TableCell>
                        <span className="text-muted-foreground font-mono text-xs mr-1">{o.customerCode}</span>
                        {o.customerName}
                      </TableCell>
                      <TableCell>
                        <Badge variant={orderStatusBadgeVariant(st)}>{ORDER_STATUS_LABELS[st]}</Badge>
                      </TableCell>
                      <TableCell className="text-right">{o.itemCount}</TableCell>
                      <TableCell className="text-right">{o.totalSets.toLocaleString()} 套</TableCell>
                      <TableCell className="text-right">
                        {o.subContractCount > 0 ? `${o.subContractsDelivered}/${o.subContractCount}` : '—'}
                      </TableCell>
                      <TableCell className="text-right">
                        {o.shippedSets > 0 || o.shipmentCount > 0
                          ? `${o.shippedSets.toLocaleString()}/${o.totalSets.toLocaleString()} 套 (${o.shipmentCount} 批)`
                          : '—'}
                      </TableCell>
                      <TableCell className="text-right">
                        {o.totalAmount !== null ? (
                          <span>
                            {o.currency} {o.totalAmount.toLocaleString()}
                          </span>
                        ) : (
                          '—'
                        )}
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {o.expectedShipDate ?? '—'}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
            </>
          )}
        </CardContent>
      </Card>
      </OrdersView>

      {meta.totalPages > 1 && (
        <nav className="flex items-center justify-between gap-3 text-sm" aria-label="订单分页">
          <span className="text-muted-foreground">
            共 {pageResult.total} 个订单 · 第 {meta.page}/{meta.totalPages} 页 · 显示 {meta.from}–{meta.to}
          </span>
          <span className="flex gap-2">
            {meta.page > 1 && (
              <Button asChild variant="outline" size="sm"><Link href={pageHref(meta.page - 1)}>上一页</Link></Button>
            )}
            {meta.page < meta.totalPages && (
              <Button asChild variant="outline" size="sm"><Link href={pageHref(meta.page + 1)}>下一页</Link></Button>
            )}
          </span>
        </nav>
      )}
    </main>
  )
}
