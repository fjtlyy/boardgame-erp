import Link from 'next/link'
import { History, PackagePlus } from 'lucide-react'

import { orderStatusBadgeVariant } from '@/lib/order-status-workflow'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import type {
  RecentActivity,
  RecentOrder,
} from '@/server/console-charts'

import { ConsoleRetryButton } from './console-refresh'
import { SectionCard } from './section-card'

/**
 * 最近订单 + 业务动态（控制台第 2 批）。
 * 最近订单不含金额；业务动态沿用审计权限仅管理员，staff 显示无权限占位。
 * 数据为 null 表示查询失败，单模块降级显示错误态，不拖垮首页。
 */
export function RecentOrdersCard({
  orders,
}: {
  orders: RecentOrder[] | null
}) {
  return (
    <SectionCard
      title="最近订单"
      subtitle="按创建时间倒序（不含已取消/已合并），点订单进详情。"
      action={
        <Link href="/orders" className="text-sm text-primary hover:underline">
          全部订单
        </Link>
      }
      state={orders === null ? 'error' : orders.length === 0 ? 'empty' : 'ready'}
      stateTitle={orders === null ? '最近订单暂时加载不出来' : '还没有订单'}
      stateDescription={
        orders === null
          ? '数据查询失败，其他模块不受影响。可以刷新整页数据重试（保留 AI 对话）。'
          : '用上方 AI 助手一句话生成草稿，或手动新建订单；有订单后这里按创建时间列出。'
      }
      stateAction={
        orders === null ? (
          <ConsoleRetryButton />
        ) : orders.length === 0 ? (
          <Button asChild size="sm">
            <Link href="/orders/new">
              <PackagePlus className="size-4" /> 新建订单
            </Link>
          </Button>
        ) : undefined
      }
      contentClassName="px-0 sm:px-2"
    >
      <ul className="divide-y">
        {(orders ?? []).map((o) => (
          <li key={o.id}>
            <Link
              href={`/orders/${o.id}`}
              className="block space-y-1 px-4 py-2.5 hover:bg-muted/40 sm:px-3"
            >
              <span className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-sm font-medium">
                  <span className="font-mono text-xs">{o.code}</span> {o.title}
                </span>
                <Badge variant={orderStatusBadgeVariant(o.status)}>
                  {o.statusLabel}
                </Badge>
              </span>
              <span className="block truncate text-xs text-muted-foreground">
                {o.customerName} · {o.createdDate} 创建 · 已发{' '}
                {o.shippedSets.toLocaleString()}/{o.totalSets.toLocaleString()}{' '}
                套 · 预计出货 {o.expectedShipDate ?? '未填'}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </SectionCard>
  )
}

export function RecentActivityCard({
  activity,
}: {
  activity: RecentActivity | null
}) {
  const state =
    activity === null
      ? 'error'
      : activity.status === 'no-permission'
        ? 'no-permission'
        : activity.items.length === 0
          ? 'empty'
          : 'ready'
  return (
    <SectionCard
      title="业务动态"
      subtitle="操作日志最近动态（仅管理员可见，与审计日志同口径）。"
      action={
        activity?.status === 'ok' ? (
          <Link href="/audit" className="text-sm text-primary hover:underline">
            审计日志
          </Link>
        ) : undefined
      }
      state={state}
      stateTitle={
        activity === null
          ? '业务动态暂时加载不出来'
          : activity.status === 'no-permission'
            ? '业务动态仅管理员可见'
            : activity.status === 'migration-missing'
              ? '操作日志表还没迁移'
              : '暂无业务动态'
      }
      stateDescription={
        activity === null
          ? '数据查询失败，其他模块不受影响。可以刷新整页数据重试（保留 AI 对话）。'
          : activity.status === 'no-permission'
            ? '动态来自操作日志，按现有审计权限只对管理员开放。'
            : activity.status === 'migration-missing'
              ? '迁移 0049 未跑，动态暂时无法显示；业务操作不受影响。'
              : '有人新建或修改订单等单据后，动态会出现在这里。'
      }
      stateAction={activity === null ? <ConsoleRetryButton /> : undefined}
      contentClassName="px-0 sm:px-2"
    >
      <ul className="divide-y">
        {(activity?.items ?? []).map((item) => {
          const body = (
            <>
              <span className="flex items-start gap-2">
                <History className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 text-sm leading-snug">
                  {item.description}
                </span>
              </span>
              <span className="block pl-5.5 text-xs text-muted-foreground tabular-nums">
                {item.createdAt}
              </span>
            </>
          )
          return (
            <li key={item.id}>
              {item.orderId ? (
                <Link
                  href={`/orders/${item.orderId}`}
                  className="block space-y-0.5 px-4 py-2.5 hover:bg-muted/40 sm:px-3"
                >
                  {body}
                </Link>
              ) : (
                <div className="space-y-0.5 px-4 py-2.5 sm:px-3">{body}</div>
              )}
            </li>
          )
        })}
      </ul>
    </SectionCard>
  )
}
