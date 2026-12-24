import Link from 'next/link'

import { cn } from '@/lib/utils'

import { EmptyState } from './states'

export type StageItem = {
  key: string
  label: string
  count: number
  href: string
}

/**
 * 生命周期阶段条：订单 8 阶段与打样 4 阶段共用。
 * 每格 = 名称 / 计数 / 占比条，点击跳同口径筛选列表（href 由调用方逐字传入）。
 * 占比 = 该阶段计数 / 全部阶段计数之和；总数为 0 时占比显示 0%，不编造数据。
 * 窄屏 2 列、平板 4 列，桌面按 gridClassName 展开（订单默认 8 列）。
 */
export function StageBar({
  stages,
  ariaLabel,
  gridClassName = 'grid-cols-2 sm:grid-cols-4 xl:grid-cols-8',
  emptyTitle = '暂无阶段数据',
  emptyDescription,
}: {
  stages: StageItem[]
  ariaLabel: string
  gridClassName?: string
  emptyTitle?: string
  emptyDescription?: string
}) {
  if (stages.length === 0) {
    return <EmptyState title={emptyTitle} description={emptyDescription} size="sm" />
  }
  const total = stages.reduce((n, s) => n + s.count, 0)
  return (
    <div aria-label={ariaLabel} className={cn('grid gap-2', gridClassName)}>
      {stages.map((s) => {
        const pct = total > 0 ? Math.round((s.count / total) * 100) : 0
        return (
          <Link
            key={s.key}
            href={s.href}
            aria-label={`${s.label}：${s.count}，占 ${pct}%`}
            className="rounded-lg border border-border bg-muted/40 px-2.5 py-3 text-center transition outline-none hover:border-primary/60 hover:bg-primary/[0.05] focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <span
              className={cn(
                'block text-xl font-semibold tabular-nums leading-tight',
                s.count === 0 && 'text-muted-foreground',
              )}
            >
              {s.count}
            </span>
            <span className="mt-0.5 flex items-baseline justify-center gap-1 text-xs text-muted-foreground">
              <span className="truncate">{s.label}</span>
              <span className="tabular-nums">{pct}%</span>
            </span>
            <span
              className="mt-2 block h-1.5 overflow-hidden rounded-full bg-muted"
              aria-hidden
            >
              <span
                className="block h-full rounded-full bg-primary"
                style={{ width: s.count > 0 ? `${Math.max(4, pct)}%` : '0%' }}
              />
            </span>
          </Link>
        )
      })}
    </div>
  )
}
