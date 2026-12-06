import Link from 'next/link'
import { AlertTriangle, Clock, PackageCheck, Truck } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Separator } from '@/components/ui/separator'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { orderStatusBadgeVariant } from '@/lib/order-status-workflow'
import { getDashboardData } from '@/server/dashboard'

export const dynamic = 'force-dynamic'

export default async function HomePage() {
  const data = await getDashboardData()

  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-8 md:px-8 md:py-10 space-y-10">
      <header className="space-y-2">
        <p className="text-xs uppercase tracking-widest text-muted-foreground">Console</p>
        <h1 className="text-3xl font-semibold tracking-tight">控制台</h1>
        <p className="text-muted-foreground max-w-2xl">订单全流程概览与重点风险，口径：超时未确认 24h、交期临近 D-3、应到进度按拆单创建日计算。</p>
      </header>

      <section className="space-y-4">
        <div className="flex items-end justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold">我的待办</h2>
            <p className="text-sm text-muted-foreground">统一首页，后续可由管理员配置模块开关与排序。</p>
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-5">
          {data.todos.map((c) => (
            <Card key={c.key} className="h-full">
              <CardHeader className="pb-2">
                <CardTitle className="text-base">{c.title}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                <TodoLink href={c.primary.href} label={c.primary.label} count={c.primary.count} />
                {c.secondary ? (
                  <TodoLink href={c.secondary.href} label={c.secondary.label} count={c.secondary.count} subtle />
                ) : null}
              </CardContent>
            </Card>
          ))}
        </div>
      </section>

      <Separator />

      <section className="space-y-4">
        <div className="flex items-end justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold">订单概览</h2>
            <p className="text-sm text-muted-foreground">按主订单状态聚合。</p>
          </div>
          <Link href="/orders" className="text-sm text-primary hover:underline">
            查看全部订单
          </Link>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {data.statusBuckets.map((b) => (
            <Link key={b.status} href={b.href} className="block">
              <Card className="transition hover:shadow-sm hover:border-primary/30">
                <CardContent className="py-4 flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="text-sm font-medium truncate">{b.label}</div>
                    <div className="text-xs text-muted-foreground mt-0.5">{b.status}</div>
                  </div>
                  <div className="text-2xl font-semibold tabular-nums">{b.count}</div>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      </section>

      <Separator />

      <section className="space-y-4">
        <h2 className="text-xl font-semibold">重点预警</h2>
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          <RiskCard icon={AlertTriangle} title="交期逾期" value={data.risk.overdueOrders} href="/orders?overdue=1" tone="destructive" />
          <RiskCard icon={Clock} title="交期临近（D-3）" value={data.risk.dueSoonOrders} href="/orders?subcontractDue3=1" tone="warn" />
          <RiskCard icon={Truck} title="物流延误" value={data.risk.delayedShipments} href="/orders?shipmentDelayed=1" tone="warn" />
          <RiskCard icon={PackageCheck} title="物流异常" value={data.risk.exceptionShipments} href="/orders?shipmentException=1" tone="destructive" />
        </div>
      </section>

      <Separator />

      <section className="space-y-4">
        <div className="flex items-end justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold">重点订单</h2>
            <p className="text-sm text-muted-foreground">风险优先：逾期 → D-3 → 最近更新。</p>
          </div>
          <Link href="/orders" className="text-sm text-primary hover:underline">
            去订单列表
          </Link>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">订单清单</CardTitle>
          </CardHeader>
          <CardContent>
            {data.focusOrders.length === 0 ? (
              <div className="border border-dashed rounded-md py-14 text-center text-sm text-muted-foreground">暂无订单。</div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>订单号</TableHead>
                    <TableHead>标题</TableHead>
                    <TableHead>客户</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead>应到进度</TableHead>
                    <TableHead>逾期</TableHead>
                    <TableHead className="text-right">发货（套）</TableHead>
                    <TableHead className="text-muted-foreground">预计出货</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.focusOrders.map((o) => (
                    <TableRow key={o.id}>
                      <TableCell className="font-mono text-xs">
                        <Link href={`/orders/${o.id}`} className="hover:underline">
                          {o.code}
                        </Link>
                      </TableCell>
                      <TableCell className="max-w-[320px] truncate">
                        <Link href={`/orders/${o.id}`} className="hover:underline">
                          {o.title}
                        </Link>
                      </TableCell>
                      <TableCell className="truncate">{o.customerName}</TableCell>
                      <TableCell>
                        <Badge variant={orderStatusBadgeVariant(o.status)}>{o.statusLabel}</Badge>
                      </TableCell>
                      <TableCell>
                        <TimeProgress value={o.orderTimeProgress} />
                      </TableCell>
                      <TableCell>
                        {o.isOverdue ? <Badge variant="destructive">逾期 {o.overdueDays} 天</Badge> : <span className="text-muted-foreground">—</span>}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {o.shippedSets.toLocaleString()}/{o.totalSets.toLocaleString()}
                      </TableCell>
                      <TableCell className="text-muted-foreground">{o.expectedShipDate ?? '—'}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </section>
    </main>
  )
}

function TodoLink({
  href,
  label,
  count,
  subtle = false,
}: {
  href: string
  label: string
  count: number
  subtle?: boolean
}) {
  return (
    <Link
      href={href}
      className={[
        'flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-sm transition',
        subtle ? 'bg-muted/20 hover:bg-muted/40 border-muted' : 'hover:border-primary/30 hover:bg-primary/5',
      ].join(' ')}
    >
      <span className="min-w-0 truncate">{label}</span>
      <span className="tabular-nums font-semibold">{count}</span>
    </Link>
  )
}

function RiskCard({
  icon: Icon,
  title,
  value,
  href,
  tone,
}: {
  icon: React.ComponentType<{ className?: string }>
  title: string
  value: number
  href: string
  tone: 'warn' | 'destructive'
}) {
  const badge: 'destructive' | 'warn' = tone === 'destructive' ? 'destructive' : 'warn'
  return (
    <Link href={href} className="block">
      <Card className="transition hover:shadow-sm hover:border-primary/30">
        <CardContent className="py-5 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <div className="size-9 rounded-md bg-secondary text-secondary-foreground flex items-center justify-center">
                <Icon className="size-4" />
              </div>
              <div className="font-semibold truncate">{title}</div>
            </div>
          </div>
          <div className="text-right">
            <Badge variant={badge} className="tabular-nums">
              {value}
            </Badge>
          </div>
        </CardContent>
      </Card>
    </Link>
  )
}

function TimeProgress({ value }: { value: number | null }) {
  if (value === null) return <span className="text-muted-foreground">—</span>
  const pct = Math.round(clamp01(value) * 100)
  return (
    <div className="min-w-[140px]">
      <div className="flex items-center justify-between text-xs">
        <span className="text-muted-foreground">应到</span>
        <span className="tabular-nums">{pct}%</span>
      </div>
      <div className="mt-1 h-2 w-full rounded-full bg-muted overflow-hidden">
        <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n))
}
