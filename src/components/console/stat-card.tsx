import Link from 'next/link'
import type { LucideIcon } from 'lucide-react'

import { cn } from '@/lib/utils'

export type StatTone = 'neutral' | 'primary' | 'destructive' | 'warning' | 'success'

const TONE_STYLES: Record<
  StatTone,
  { value: string; iconBox: string; border: string; dot: string }
> = {
  neutral: {
    value: 'text-foreground',
    iconBox: 'bg-secondary text-muted-foreground',
    border: '',
    dot: 'bg-muted-foreground/50',
  },
  primary: {
    value: 'text-primary',
    iconBox: 'bg-primary/10 text-primary',
    border: 'border-primary/40',
    dot: 'bg-primary',
  },
  destructive: {
    value: 'text-destructive',
    iconBox: 'bg-destructive/10 text-destructive',
    border: 'border-destructive/50',
    dot: 'bg-destructive',
  },
  warning: {
    // warning token 本身偏亮，小字号/数字用更深的 amber 保证可读，边框与底色走 token
    value: 'text-amber-700 dark:text-amber-400',
    iconBox: 'bg-warning/15 text-amber-700 dark:text-amber-400',
    border: 'border-warning/60',
    dot: 'bg-warning',
  },
  success: {
    value: 'text-emerald-700 dark:text-emerald-400',
    iconBox: 'bg-success/15 text-emerald-700 dark:text-emerald-400',
    border: 'border-success/50',
    dot: 'bg-success',
  },
}

/**
 * 控制台指标卡：图标 / 数值 / 口径说明 / tone / href / 空值态。
 * 数值为 0 时告警 tone 自动收敛为中性（与改版前「0 不标红」一致）；
 * value 为 null/undefined 时显示「—」空值态。纯呈现，不查数据。
 */
export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = 'neutral',
  href,
  emptyHint,
  className,
}: {
  label: string
  value: number | string | null | undefined
  /** 口径说明，写清这个数字按什么算 */
  hint?: string
  icon?: LucideIcon
  tone?: StatTone
  href?: string
  /** 空值（null/undefined）时替代 hint 的说明 */
  emptyHint?: string
  className?: string
}) {
  const isEmpty = value === null || value === undefined
  const active = !isEmpty && (typeof value !== 'number' || value > 0)
  const styles = TONE_STYLES[active ? tone : 'neutral']

  const body = (
    <div
      className={cn(
        'flex h-full flex-col gap-1 rounded-xl border border-border bg-card p-4 shadow-none transition',
        styles.border,
        href && 'hover:border-primary/60 hover:bg-primary/[0.03]',
        className,
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="min-w-0 text-xs text-muted-foreground">{label}</span>
        {Icon ? (
          <span
            className={cn(
              'flex size-7 shrink-0 items-center justify-center rounded-md',
              styles.iconBox,
            )}
          >
            <Icon className="size-4" />
          </span>
        ) : (
          <span className={cn('mt-1 size-2 shrink-0 rounded-full', styles.dot)} aria-hidden />
        )}
      </div>
      <div
        className={cn(
          'text-3xl font-semibold tabular-nums leading-tight',
          isEmpty ? 'text-muted-foreground' : styles.value,
        )}
      >
        {isEmpty ? '—' : value}
      </div>
      {isEmpty ? (
        emptyHint ? (
          <div className="text-xs text-muted-foreground">{emptyHint}</div>
        ) : null
      ) : hint ? (
        <div className="text-xs leading-relaxed text-muted-foreground">{hint}</div>
      ) : null}
    </div>
  )

  if (!href) return body
  return (
    <Link
      href={href}
      className="block h-full rounded-xl outline-none transition-transform duration-150 motion-safe:active:scale-[0.985] focus-visible:ring-[3px] focus-visible:ring-ring/50"
      aria-label={`${label}：${isEmpty ? '暂无数据' : value}${hint ? `，${hint}` : ''}`}
    >
      {body}
    </Link>
  )
}
