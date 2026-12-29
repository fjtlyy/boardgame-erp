import Link from 'next/link'
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clock,
  Factory,
  FileWarning,
  Landmark,
  PackageCheck,
  PackagePlus,
  Receipt,
  Scale,
  Settings2,
  Truck,
  type LucideIcon,
} from 'lucide-react'

import { BusinessChart } from '@/components/console/business-chart'
import {
  ConsoleRefreshProvider,
  ConsoleRetryButton,
} from '@/components/console/console-refresh'
import {
  RecentActivityCard,
  RecentOrdersCard,
} from '@/components/console/recent-activity'
import { SectionCard } from '@/components/console/section-card'
import { EmptyState } from '@/components/console/states'
import { StatCard, type StatTone } from '@/components/console/stat-card'
import { FadeIn } from '@/components/motion/fade-in'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { formatVersionDetail, formatVersionLabel, getAppVersion } from '@/lib/app-version'
import { orderStatusBadgeVariant } from '@/lib/order-status-workflow'
import { loadArApAlerts, type ArApAlerts } from '@/server/ar-ap'
import { loadTaxRebateAlerts, type TaxRebateAlerts } from '@/server/tax-rebate'
import { listMissingFileOrders, type MissingFileOrder } from '@/server/order-files'
import {
  getDashboardData,
  updateDeliveryReminderSettings,
  type DeliveryBoardOrder,
  type DeliveryBoardPartialOrder,
  type DeliveryBoardSubcontract,
} from '@/server/dashboard'

import {
  getConsoleCharts,
  getRecentActivity,
  getRecentOrders,
} from '@/server/console-charts'

import { AssistantPanel } from './AssistantPanel'
import { ProgressSection } from './ProgressSection'
import { getProgressDashboard } from '@/server/progress-dashboard'

export const dynamic = 'force-dynamic'

const SETTINGS_ERROR_LABELS: Record<string, string> = {
  forbidden: '只有管理员可以修改提醒规则。',
  invalid: '天数填写不合法：订单/子合同提前天数须为 0–90 的整数，停滞天数须为 1–365 的整数。',
  not_migrated: '提醒规则表还没迁移（需先跑迁移 0029），暂时无法保存，当前使用默认值。',
}

export default async function HomePage(props: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}) {
  const sp = (await props.searchParams) ?? {}
  const get = (k: string) => (Array.isArray(sp[k]) ? (sp[k] as string[])[0] : (sp[k] as string | undefined))
  const settingsSaved = get('settingsSaved') === '1'
  const settingsError = SETTINGS_ERROR_LABELS[get('settingsError') ?? '']

  const data = await getDashboardData()
  // 资金提醒仅管理员；应收应付表未迁移（0031）时降级不显示，不拖垮首页
  let financeAlerts: ArApAlerts | null = null
  if (data.isAdmin) {
    try {
      financeAlerts = await loadArApAlerts()
    } catch {
      financeAlerts = null
    }
  }
  // 退税提醒仅管理员；退税表未迁移（0033）时降级不显示，不拖垮首页
  let taxRebateAlerts: TaxRebateAlerts | null = null
  if (data.isAdmin) {
    try {
      taxRebateAlerts = await loadTaxRebateAlerts()
    } catch {
      taxRebateAlerts = null
    }
  }
  // 缺必备文件提醒（0032 未迁移时降级不显示）
  let missingFileOrders: MissingFileOrder[] = []
  try {
    missingFileOrders = await listMissingFileOrders(8)
  } catch {
    missingFileOrders = []
  }
  const progress = await getProgressDashboard().catch(() => null)
  // 第 2 批：经营图表 / 最近订单 / 业务动态，单模块失败只降级该模块
  const [consoleCharts, recentOrders, recentActivity] = await Promise.all([
    getConsoleCharts().catch(() => null),
    getRecentOrders(8).catch(() => null),
    getRecentActivity(10).catch(() => null),
  ])
  const { board } = data
  const { settings, counts } = board
  const totalOrders = data.statusBuckets.reduce((n, b) => n + b.count, 0)
  const maxBucket = Math.max(1, ...data.statusBuckets.map((b) => b.count))

  const kpis: Array<{
    label: string
    value: number
    href: string
    tone: StatTone
    hint: string
    icon: LucideIcon
  }> = [
    {
      label: '出货逾期',
      value: counts.overdueOrders,
      href: '/orders?deliveryOverdue=1',
      tone: counts.overdueOrders > 0 ? 'destructive' : 'neutral',
      hint: '出货口径：未发完且已过预计出货日',
      icon: Truck,
    },
    {
      label: '临近出货',
      value: counts.dueSoonOrders,
      href: '/orders?deliveryDueSoon=1',
      tone: counts.dueSoonOrders > 0 ? 'warning' : 'neutral',
      hint: `出货口径：预计出货日 ${settings.orderLeadDays} 天内到期`,
      icon: Clock,
    },
    {
      label: '子合同逾期',
      value: counts.overdueSubcontracts,
      href: '/orders?subcontractOverdue=1',
      tone: counts.overdueSubcontracts > 0 ? 'destructive' : 'neutral',
      hint: `另有 ${counts.dueSoonSubcontracts} 个临近到期`,
      icon: Factory,
    },
    {
      label: '批次未发完',
      value: counts.partialUnfinished,
      href: '/orders?partialUnfinished=1',
      tone: counts.partialStale > 0 ? 'destructive' : counts.partialUnfinished > 0 ? 'warning' : 'neutral',
      hint: counts.partialStale > 0 ? `${counts.partialStale} 单停滞标红` : '部分发货待续发',
      icon: PackageCheck,
    },
    ...(data.isAdmin && financeAlerts
      ? [
          {
            label: '逾期应收',
            value: financeAlerts.overdueReceivableCount,
            href: '/finance',
            tone: (financeAlerts.overdueReceivableCount > 0 ? 'destructive' : 'neutral') as
              | 'destructive'
              | 'neutral',
            hint: '仅管理员可见',
            icon: Scale,
          },
        ]
      : []),
    ...(data.isAdmin && taxRebateAlerts
      ? [
          {
            label: '退税待申报',
            value: taxRebateAlerts.warnCount + taxRebateAlerts.overdueCount,
            href: '/tax-rebates',
            tone: (taxRebateAlerts.overdueCount > 0
              ? 'destructive'
              : taxRebateAlerts.warnCount > 0
                ? 'warning'
                : 'neutral') as 'destructive' | 'warning' | 'neutral',
            hint: `异常 ${taxRebateAlerts.exceptionCount} 条`,
            icon: Landmark,
          },
        ]
      : []),
  ]

  const quickLinks = [
    { href: '/orders/new', label: '新建订单', icon: PackagePlus },
    { href: '/incoming-invoices', label: '进项发票', icon: Receipt },
    { href: '/order-files', label: '订单文件', icon: FileWarning },
    ...(data.isAdmin
      ? [
          { href: '/finance', label: '应收应付', icon: Scale },
          { href: '/tax-rebates', label: '退税跟踪', icon: Landmark },
        ]
      : []),
  ]

  // 出货/资金口径 KPI：与进度口径异常卡同属「经营异常监控」但分开标注、不合并数字。
  // 进度查询失败降级时本块独立渲染，KPI 不受影响（与改版前降级行为一致）。
  const kpiBlock = (
    <div className="space-y-2">
      <h3 className="text-sm font-medium">
        出货与资金异常
        <span className="ml-2 text-xs font-normal text-muted-foreground">
          出货口径 · 按预计出货日 / 子合同交付日 / 资金到期
        </span>
      </h3>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {kpis.map((k, i) => (
          <FadeIn key={k.label} delay={Math.min(i * 0.04, 0.2)} className="h-full">
          <StatCard
            label={k.label}
            value={k.value}
            hint={k.hint}
            icon={k.icon}
            tone={k.tone}
            href={k.href}
          />
          </FadeIn>
        ))}
      </div>
    </div>
  )

  return (
    <main className="mx-auto w-full max-w-7xl space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <FadeIn delay={0}>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <p className="text-xs uppercase tracking-widest text-muted-foreground">Console · {board.today}</p>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">控制台</h1>
            <Badge
              variant="outline"
              className="bg-card font-mono text-[11px] font-normal text-muted-foreground"
              title={formatVersionDetail(getAppVersion())}
            >
              {formatVersionLabel(getAppVersion())}
            </Badge>
          </div>
          <p className="max-w-2xl text-sm text-muted-foreground">
            共 {totalOrders} 个订单。逾期与异常优先，点指标卡直达对应筛选列表。
          </p>
        </div>
        <nav aria-label="快捷入口" className="flex flex-wrap gap-2">
          {quickLinks.map((l, i) => (
            <Button key={l.href} asChild variant={i === 0 ? 'default' : 'outline'} size="sm">
              <Link href={l.href}>
                <l.icon className="size-4" />
                {l.label}
              </Link>
            </Button>
          ))}
        </nav>
      </header>
      </FadeIn>

      {settingsSaved ? (
        <p className="rounded-xl border border-success/40 bg-success/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-400">
          提醒规则已保存，看板已按新规则刷新。
        </p>
      ) : null}
      {settingsError ? (
        <p className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {settingsError}
        </p>
      ) : null}
      {data.degraded ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <span>部分统计数据加载失败，下面的数字可能不完整（已记录服务端日志）。</span>
          <ConsoleRetryButton />
        </div>
      ) : null}
      {!board.settingsPersisted ? (
        <p className="rounded-xl border border-warning/50 bg-warning/10 px-4 py-3 text-sm text-amber-700 dark:text-amber-400">
          提醒规则表还没迁移（0029），当前使用默认值，部署时请先跑迁移再改规则。
        </p>
      ) : null}

      <FadeIn delay={0.05}>
      <ConsoleRefreshProvider>
        <AssistantPanel isAdmin={data.isAdmin} />
      </ConsoleRefreshProvider>
      </FadeIn>

      <FadeIn delay={0.1} className="space-y-5">
      {progress ? (
        <ProgressSection data={progress} kpiSlot={kpiBlock} />
      ) : (
        <section aria-label="经营异常监控">
          <SectionCard
            title="经营异常监控"
            subtitle="进度数据暂时加载不出来，已隐藏进度异常与阶段条；出货与资金异常不受影响，点卡片跳对应筛选列表。"
            action={<ConsoleRetryButton />}
          >
            {kpiBlock}
          </SectionCard>
        </section>
      )}
      </FadeIn>

      <FadeIn delay={0.15}>
      <section aria-label="经营图表">
        <SectionCard
          title="订单经营数据"
          subtitle="按订单创建月统计（上海时区月界），不含已取消/已合并，与订单列表默认口径一致；发货套数是该月订单至今累计已发。点柱子跳订单列表同月份对账。"
          state={consoleCharts === null ? 'error' : 'ready'}
          stateTitle="经营图表暂时加载不出来"
          stateDescription="数据查询失败，其他模块不受影响。可以刷新整页数据重试（保留 AI 对话）。"
          stateAction={consoleCharts === null ? <ConsoleRetryButton /> : undefined}
        >
          {consoleCharts ? (
            <BusinessChart
              months={consoleCharts.months}
              isAdmin={consoleCharts.isAdmin}
            />
          ) : null}
        </SectionCard>
      </section>
      </FadeIn>

      <FadeIn delay={0.2}>
      <section
        aria-label="最近订单及业务动态"
        className="grid items-start gap-4 lg:grid-cols-2"
      >
        <RecentOrdersCard orders={recentOrders} />
        <RecentActivityCard activity={recentActivity} />
      </section>
      </FadeIn>

      {(counts.delayedShipments > 0 ||
        counts.exceptionShipments > 0 ||
        counts.missingShipDateOrders > 0 ||
        counts.missingDeliverySubcontracts > 0 ||
        missingFileOrders.length > 0) && (
        <section aria-label="提醒" className="grid gap-3 md:grid-cols-2">
          {(counts.missingShipDateOrders > 0 || counts.missingDeliverySubcontracts > 0) && (
            <div className="rounded-xl border border-warning/50 bg-warning/10 px-4 py-3 text-sm">
              <span className="font-medium">有单据没填日期，提醒不了：</span>
              {counts.missingShipDateOrders > 0 ? (
                <>
                  {' '}
                  <Link href="/orders?missingShipDate=1" className="underline hover:no-underline">
                    {counts.missingShipDateOrders} 个待发货订单未填预计出货日
                  </Link>
                </>
              ) : null}
              {counts.missingDeliverySubcontracts > 0 ? (
                <span> · {counts.missingDeliverySubcontracts} 个未交付子合同未填交付日</span>
              ) : null}
            </div>
          )}
          {(counts.delayedShipments > 0 || counts.exceptionShipments > 0) && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-4 py-3 text-sm">
              <span className="font-medium">物流：</span>
              <Link href="/orders?shipmentDelayed=1" className="hover:underline">
                <Badge variant={counts.delayedShipments > 0 ? 'warn' : 'secondary'}>
                  <Truck className="size-3" /> 物流延误 {counts.delayedShipments}
                </Badge>
              </Link>
              <Link href="/orders?shipmentException=1" className="hover:underline">
                <Badge variant={counts.exceptionShipments > 0 ? 'destructive' : 'secondary'}>
                  <PackageCheck className="size-3" /> 物流异常 {counts.exceptionShipments}
                </Badge>
              </Link>
            </div>
          )}
          {missingFileOrders.length > 0 && (
            <div className="rounded-xl border border-warning/50 bg-warning/10 px-4 py-3 text-sm md:col-span-2">
              <span className="font-medium">缺必备印刷稿件：</span>{' '}
              {missingFileOrders.map((o, i) => (
                <span key={o.orderId}>
                  {i > 0 ? '；' : ''}
                  <Link href={`/orders/${o.orderId}`} className="underline hover:no-underline">
                    {o.orderCode} {o.title}
                  </Link>
                  （{o.missingLabels.slice(0, 4).join('；')}{o.missingLabels.length > 4 ? ` 等 ${o.missingLabels.length} 项` : ''}）
                </span>
              ))}{' '}
              <Link href="/order-files" className="underline hover:no-underline">
                去文件库 →
              </Link>
            </div>
          )}
        </section>
      )}

      {data.isAdmin && financeAlerts && (financeAlerts.overdueReceivableCount > 0 || financeAlerts.dueSoonPayableCount > 0) && (
        <div className="rounded-xl border border-warning/50 bg-warning/10 px-4 py-3 text-sm">
          <span className="font-medium">资金提醒（仅管理员）：</span>
          {financeAlerts.overdueReceivableCount > 0 && (
            <span className="text-destructive">
              {' '}
              逾期应收 {financeAlerts.overdueReceivableCount} 单（
              {Object.entries(financeAlerts.overdueReceivableByCurrency)
                .map(([cur, cents]) => `${cur} ${(cents / 100).toFixed(2)}`)
                .join('；')}
              ）
            </span>
          )}
          {financeAlerts.dueSoonPayableCount > 0 && (
            <span>
              {' · '}7 天内到期应付 {financeAlerts.dueSoonPayableCount} 单
              {financeAlerts.overduePayableCount > 0
                ? `（其中逾期 ${financeAlerts.overduePayableCount} 单）`
                : ''}
              （
              {Object.entries(financeAlerts.dueSoonPayableByCurrency)
                .map(([cur, cents]) => `${cur} ${(cents / 100).toFixed(2)}`)
                .join('；')}
              ）
            </span>
          )}{' '}
          <Link href="/finance" className="underline hover:no-underline">
            去应收应付对账 →
          </Link>
        </div>
      )}

      {data.isAdmin &&
        taxRebateAlerts &&
        (taxRebateAlerts.warnCount > 0 || taxRebateAlerts.overdueCount > 0 || taxRebateAlerts.exceptionCount > 0) && (
          <div
            className={`rounded-xl border px-4 py-3 text-sm ${
              taxRebateAlerts.overdueCount > 0 || taxRebateAlerts.exceptionCount > 0
                ? 'border-destructive/40 bg-destructive/10'
                : 'border-warning/50 bg-warning/10'
            }`}
          >
            <span className="font-medium">退税提醒（仅管理员）：</span>
            {taxRebateAlerts.overdueCount > 0 && (
              <span className="text-destructive">
                {' '}
                {taxRebateAlerts.overdueCount} 条出口超过 {taxRebateAlerts.overdueDays} 天未申报退税
              </span>
            )}
            {taxRebateAlerts.warnCount > 0 && (
              <span>
                {' · '}
                {taxRebateAlerts.warnCount} 条超过 {taxRebateAlerts.warnDays} 天待申报
              </span>
            )}
            {taxRebateAlerts.exceptionCount > 0 && (
              <span className="text-destructive">
                {' · '}
                {taxRebateAlerts.exceptionCount} 条退税异常待处理
              </span>
            )}
            {taxRebateAlerts.urgentEstimatedCents > 0 && (
              <span>（涉及应退估算 ¥{(taxRebateAlerts.urgentEstimatedCents / 100).toFixed(2)}）</span>
            )}{' '}
            <Link href="/tax-rebates" className="underline hover:no-underline">
              去退税跟踪 →
            </Link>
          </div>
        )}

      <FadeIn delay={0.25}>
      <section aria-label="生产看板">
        <SectionCard
          title="生产看板"
          subtitle={`按预计出货日提醒：订单提前 ${settings.orderLeadDays} 天、子合同提前 ${settings.subcontractLeadDays} 天、部分发货停滞 ${settings.partialStaleDays} 天标红。每组列最紧急的 8 条，点右上角数字跳对应筛选列表。`}
          contentClassName="space-y-4"
        >
        <div className="grid gap-4 lg:grid-cols-2">
          <BoardCard
            icon={AlertTriangle}
            title="出货逾期未发完"
            count={counts.overdueOrders}
            href="/orders?deliveryOverdue=1"
            tone="destructive"
            emptyText="没有逾期未发完的订单。"
          >
            {board.overdueOrders.map((o) => (
              <OrderRow key={o.id} order={o} badge={<DaysBadge days={o.daysUntilShip} />} />
            ))}
          </BoardCard>
          <BoardCard
            icon={Clock}
            title={`临近出货（${settings.orderLeadDays} 天内）`}
            count={counts.dueSoonOrders}
            href="/orders?deliveryDueSoon=1"
            tone="warn"
            emptyText="提醒窗口内没有待发货订单。"
          >
            {board.dueSoonOrders.map((o) => (
              <OrderRow key={o.id} order={o} badge={<DaysBadge days={o.daysUntilShip} />} />
            ))}
          </BoardCard>
          <BoardCard
            icon={Factory}
            title="子合同逾期"
            count={counts.overdueSubcontracts}
            href="/orders?subcontractOverdue=1"
            tone="destructive"
            emptyText="没有逾期的子合同。"
            footer={
              counts.dueSoonSubcontracts > 0 ? (
                <Link href="/orders?subcontractDueSoon=1" className="text-sm hover:underline">
                  另有 {counts.dueSoonSubcontracts} 个子合同 {settings.subcontractLeadDays} 天内到期 →
                </Link>
              ) : null
            }
          >
            {board.overdueSubcontracts.map((sc) => (
              <SubcontractRow key={sc.id} subcontract={sc} />
            ))}
          </BoardCard>
          <BoardCard
            icon={CalendarClock}
            title="批次未发完"
            count={counts.partialUnfinished}
            href="/orders?partialUnfinished=1"
            tone={counts.partialStale > 0 ? 'destructive' : 'warn'}
            emptyText="没有发了一部分还没发完的订单。"
            footer={
              counts.partialStale > 0 ? (
                <span className="text-sm text-destructive">
                  其中 {counts.partialStale} 个已停滞 {settings.partialStaleDays} 天以上（标红）
                </span>
              ) : null
            }
          >
            {board.partialOrders.map((o) => (
              <PartialRow key={o.id} order={o} />
            ))}
          </BoardCard>
        </div>

        <details className="rounded-xl border border-border bg-muted/30 px-4 py-3">
          <summary className="flex cursor-pointer items-center gap-2 text-sm font-medium">
            <Settings2 className="size-4" /> 提醒规则
            <span className="font-normal text-muted-foreground">
              订单 {settings.orderLeadDays} 天 · 子合同 {settings.subcontractLeadDays} 天 · 停滞{' '}
              {settings.partialStaleDays} 天
            </span>
          </summary>
          <div className="pt-3">
            {data.isAdmin ? (
              <form action={updateDeliveryReminderSettings} className="flex flex-wrap items-end gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="orderLeadDays">订单提前提醒（天）</Label>
                  <Input id="orderLeadDays" name="orderLeadDays" type="number" min={0} max={90} step={1} required defaultValue={settings.orderLeadDays} className="w-32" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="subcontractLeadDays">子合同提前提醒（天）</Label>
                  <Input id="subcontractLeadDays" name="subcontractLeadDays" type="number" min={0} max={90} step={1} required defaultValue={settings.subcontractLeadDays} className="w-32" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="partialStaleDays">部分发货停滞标红（天）</Label>
                  <Input id="partialStaleDays" name="partialStaleDays" type="number" min={1} max={365} step={1} required defaultValue={settings.partialStaleDays} className="w-32" />
                </div>
                <Button type="submit">保存规则</Button>
                <p className="text-xs text-muted-foreground">0 天 = 只提醒当天到期；保存后看板立即按新规则计算。</p>
              </form>
            ) : (
              <p className="text-sm text-muted-foreground">规则由管理员维护。</p>
            )}
          </div>
        </details>
        </SectionCard>
      </section>
      </FadeIn>

      <FadeIn delay={0.28}>
      <section aria-label="待办与状态" className="grid gap-4 lg:grid-cols-2">
        <SectionCard title="我的待办" contentClassName="grid gap-2 sm:grid-cols-2">
            {data.todos.length === 0 ? (
              <div className="sm:col-span-2">
                <EmptyState
                  icon={CheckCircle2}
                  size="sm"
                  title="暂无待办"
                  description="有需要你处理的单据时会出现在这里。"
                />
              </div>
            ) : null}
            {data.todos.map((c) => (
              <div key={c.key} className="space-y-2 rounded-lg border border-border p-3">
                <div className="text-sm font-medium">{c.title}</div>
                <TodoLink href={c.primary.href} label={c.primary.label} count={c.primary.count} />
                {c.secondary ? (
                  <TodoLink href={c.secondary.href} label={c.secondary.label} count={c.secondary.count} subtle />
                ) : null}
              </div>
            ))}
        </SectionCard>

        <SectionCard
          title="订单状态分布"
          subtitle="点状态跳订单列表同口径筛选。"
          action={
            <Link href="/orders" className="text-sm text-primary hover:underline">
              全部订单
            </Link>
          }
          contentClassName="space-y-2.5"
        >
            {data.statusBuckets.length === 0 ? (
              <EmptyState
                size="sm"
                title="还没有订单"
                description="用上方 AI 助手一句话生成草稿，或点「新建订单」开始。"
              />
            ) : (
              data.statusBuckets.map((b) => (
                <Link key={b.status} href={b.href} className="block space-y-1">
                  <span className="flex items-center justify-between gap-3 text-sm">
                    <span className="truncate">{b.label}</span>
                    <span className="font-semibold tabular-nums">{b.count}</span>
                  </span>
                  <span className="block h-2 overflow-hidden rounded-full bg-muted">
                    <span
                      className="block h-full rounded-full bg-primary"
                      style={{ width: `${Math.max(4, Math.round((b.count / maxBucket) * 100))}%` }}
                    />
                  </span>
                </Link>
              ))
            )}
            {data.subcontractStatusBuckets.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2 pt-1 text-sm">
                <span className="text-muted-foreground">子合同：</span>
                {data.subcontractStatusBuckets.map((b) => (
                  <Badge key={b.status} variant="secondary" className="tabular-nums">
                    {b.label} {b.count}
                  </Badge>
                ))}
              </div>
            ) : null}
        </SectionCard>
      </section>
      </FadeIn>

      <FadeIn delay={0.3}>
      <section aria-label="重点订单">
        <SectionCard
          title="重点订单"
          subtitle="风险优先：出货逾期 → 临近出货 → 预计出货日近（不是按创建时间排序）。"
          action={
            <Link href="/orders" className="text-sm text-primary hover:underline">
              去订单列表
            </Link>
          }
          contentClassName="px-0 sm:px-2"
        >
            {data.focusOrders.length === 0 ? (
              <EmptyState
                title="暂无重点订单"
                description="还没有订单。用上方 AI 助手输入一句话生成草稿，或手动新建订单；有订单后这里按风险优先列出。"
                action={
                  <Button asChild size="sm">
                    <Link href="/orders/new">新建订单</Link>
                  </Button>
                }
              />
            ) : (
              <>
                <ul className="divide-y sm:hidden">
                  {data.focusOrders.map((o) => (
                    <li key={o.id} className={o.isOverdue ? 'bg-destructive/5' : undefined}>
                      <Link href={`/orders/${o.id}`} className="block space-y-1 px-4 py-3">
                        <span className="flex items-center justify-between gap-2">
                          <span className="min-w-0 truncate text-sm font-medium">
                            <span className="font-mono text-xs">{o.code}</span> {o.title}
                          </span>
                          <DaysBadge days={o.daysUntilShip} />
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {o.customerName} · {o.statusLabel} · 已发 {o.shippedSets.toLocaleString()}/
                          {o.totalSets.toLocaleString()} 套 · 预计 {o.expectedShipDate ?? '未填'}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
                <div className="hidden overflow-x-auto sm:block">
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-muted/50 hover:bg-muted/50">
                        <TableHead>订单号</TableHead>
                        <TableHead>标题</TableHead>
                        <TableHead>客户</TableHead>
                        <TableHead>状态</TableHead>
                        <TableHead>交期</TableHead>
                        <TableHead className="text-right">发货（套）</TableHead>
                        <TableHead className="text-muted-foreground">预计出货</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.focusOrders.map((o) => (
                        <TableRow key={o.id} className={o.isOverdue ? 'bg-destructive/5' : undefined}>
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
                            <DaysBadge days={o.daysUntilShip} />
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {o.shippedSets.toLocaleString()}/{o.totalSets.toLocaleString()}
                          </TableCell>
                          <TableCell className={o.isOverdue ? 'font-medium text-destructive' : 'text-muted-foreground'}>
                            {o.expectedShipDate ?? '未填'}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </>
            )}
        </SectionCard>
      </section>
      </FadeIn>
    </main>
  )
}
function BoardCard({
  icon: Icon,
  title,
  count,
  href,
  tone,
  emptyText,
  footer,
  children,
}: {
  icon: React.ComponentType<{ className?: string }>
  title: string
  count: number
  href: string
  tone: 'warn' | 'destructive'
  emptyText: string
  footer?: React.ReactNode
  children: React.ReactNode
}) {
  const alert = count > 0
  return (
    <Card
      className={[
        'gap-3 bg-muted/30 py-4',
        alert && tone === 'destructive' ? 'border-destructive/50' : '',
        alert && tone === 'warn' ? 'border-warning/60' : '',
      ].join(' ')}
    >
      <CardHeader className="px-4 pb-0">
        <div className="flex items-start justify-between gap-4">
          <CardTitle className="text-base flex items-center gap-2">
            <span
              className={[
                'size-9 rounded-md flex items-center justify-center',
                alert && tone === 'destructive'
                  ? 'bg-destructive/10 text-destructive'
                  : alert
                    ? 'bg-warning/15 text-amber-700 dark:text-amber-400'
                    : 'bg-secondary text-secondary-foreground',
              ].join(' ')}
            >
              <Icon className="size-4" />
            </span>
            {title}
          </CardTitle>
          <Link href={href} className="text-right hover:underline" aria-label={`查看全部${title}`}>
            <span
              className={[
                'text-3xl font-semibold tabular-nums',
                alert && tone === 'destructive'
                  ? 'text-destructive'
                  : alert
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-muted-foreground',
              ]
                .filter(Boolean)
                .join(' ')}
            >
              {count}
            </span>
          </Link>
        </div>
      </CardHeader>
      <CardContent className="space-y-2 px-4">
        {count === 0 ? (
          <EmptyState icon={CheckCircle2} size="sm" title={emptyText} />
        ) : (
          <ul className="divide-y">{children}</ul>
        )}
        {footer ? <div className="pt-1">{footer}</div> : null}
      </CardContent>
    </Card>
  )
}

function OrderRow({ order, badge }: { order: DeliveryBoardOrder; badge: React.ReactNode }) {
  const overdue = order.daysUntilShip !== null && order.daysUntilShip < 0
  return (
    <li className="py-2 flex items-center justify-between gap-3 text-sm">
      <div className="min-w-0">
        <Link href={`/orders/${order.id}`} className="font-medium hover:underline">
          <span className="font-mono text-xs">{order.code}</span> {order.title}
        </Link>
        <div className="text-xs text-muted-foreground truncate">
          {order.customerName} · {order.statusLabel} · 已发 {order.shippedSets.toLocaleString()}/
          {order.totalSets.toLocaleString()} 套 · 预计{' '}
          <span className={overdue ? 'text-destructive font-medium' : undefined}>
            {order.expectedShipDate ?? '未填'}
          </span>
        </div>
      </div>
      {badge}
    </li>
  )
}

function PartialRow({ order }: { order: DeliveryBoardPartialOrder }) {
  const remaining = Math.max(0, order.totalSets - order.shippedSets)
  return (
    <li
      className={[
        'py-2 flex items-center justify-between gap-3 text-sm',
        order.isStale ? 'bg-destructive/5 -mx-2 px-2 rounded-md' : undefined,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div className="min-w-0">
        <Link href={`/orders/${order.id}`} className="font-medium hover:underline">
          <span className="font-mono text-xs">{order.code}</span> {order.title}
        </Link>
        <div className="text-xs text-muted-foreground truncate">
          {order.customerName} · {order.activeShipmentCount} 个批次 · 已发{' '}
          {order.shippedSets.toLocaleString()}/{order.totalSets.toLocaleString()} 套，还差{' '}
          {remaining.toLocaleString()} 套 · 上次发货 {order.lastShipmentDate ?? '—'}
          {order.expectedShipDate ? ` · 预计 ${order.expectedShipDate}` : ' · 未填预计出货日'}
        </div>
      </div>
      {order.staleDays !== null ? (
        <Badge variant={order.isStale ? 'destructive' : 'warn'} className="tabular-nums">
          {order.staleDays === 0 ? '今天发过' : `${order.staleDays} 天未发`}
        </Badge>
      ) : null}
    </li>
  )
}

function SubcontractRow({ subcontract: sc }: { subcontract: DeliveryBoardSubcontract }) {
  return (
    <li className="py-2 flex items-center justify-between gap-3 text-sm">
      <div className="min-w-0">
        <Link href={`/orders/${sc.orderId}`} className="font-medium hover:underline">
          <span className="font-mono text-xs">{sc.code}</span> {sc.supplierName}
        </Link>
        <div className="text-xs text-muted-foreground truncate">
          订单 <span className="font-mono">{sc.orderCode}</span> {sc.orderTitle} · {sc.statusLabel} ·
          应交付 <span className="text-destructive font-medium">{sc.expectedDelivery ?? '未填'}</span>
        </div>
      </div>
      <DaysBadge days={sc.daysUntilDelivery} />
    </li>
  )
}

function DaysBadge({ days }: { days: number | null }) {
  if (days === null) return <span className="text-muted-foreground text-sm">—</span>
  if (days < 0) {
    return (
      <Badge variant="destructive" className="tabular-nums">
        逾期 {-days} 天
      </Badge>
    )
  }
  if (days === 0) {
    return (
      <Badge variant="warn" className="tabular-nums">
        今天到期
      </Badge>
    )
  }
  return (
    <Badge variant="warn" className="tabular-nums">
      还剩 {days} 天
    </Badge>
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
        'flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-sm transition',
        subtle ? 'bg-muted/30 hover:bg-muted/60' : 'hover:border-primary/50 hover:bg-primary/[0.05]',
      ].join(' ')}
    >
      <span className="min-w-0 truncate">{label}</span>
      <span className="tabular-nums font-semibold">{count}</span>
    </Link>
  )
}
