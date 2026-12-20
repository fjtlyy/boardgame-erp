import Link from 'next/link'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import type { ProgressDashboard } from '@/server/progress-dashboard'
import { updateProgressMeta } from '@/server/progress-dashboard'

const HEALTH = {
  red: { label: '逾期', bar: 'bg-red-500', text: 'text-red-600 dark:text-red-400' },
  amber: { label: '需关注', bar: 'bg-amber-500', text: 'text-amber-700 dark:text-amber-400' },
  green: { label: '正常', bar: 'bg-emerald-500', text: 'text-emerald-700 dark:text-emerald-400' },
} as const

export function ProgressSection({ data }: { data: ProgressDashboard }) {
  const cards = [
    { label: '已逾期', value: data.alerts.overdue, href: '/orders?progressAlert=overdue', tone: 'text-red-600 dark:text-red-400' },
    { label: '3天内交期', value: data.alerts.due3, href: '/orders?progressAlert=due3', tone: 'text-amber-700 dark:text-amber-400' },
    { label: '卡住超7天', value: data.alerts.stuck7, href: '/orders?progressAlert=stuck7', tone: 'text-amber-700 dark:text-amber-400' },
    { label: '缺印刷稿', value: data.alerts.missing_artwork, href: '/orders?progressAlert=missing_artwork', tone: 'text-red-600 dark:text-red-400' },
    ...(data.isAdmin
      ? [{ label: '未收款', value: data.alerts.unpaid, href: '/finance', tone: '' }]
      : []),
  ]
  return (
    <section aria-label="进度总览" className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">进度总览</h2>
        <p className="text-sm text-muted-foreground">
          先看异常，再看阶段；点卡片或阶段筛选对应订单 / 打样单。
          {!data.migrated ? ' 进度字段迁移 0065 未跑，当前以最后更新时间近似阶段停留。' : ''}
        </p>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {cards.map((c) => (
          <Link key={c.label} href={c.href} className="block">
            <Card className="h-full transition hover:shadow-sm">
              <CardContent className="space-y-1 px-4 py-4">
                <div className={`text-3xl font-semibold tabular-nums ${c.value > 0 ? c.tone : ''}`}>{c.value}</div>
                <div className="text-xs text-muted-foreground">{c.label}</div>
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">订单流水线</CardTitle></CardHeader>
        <CardContent>
          <div className="grid grid-cols-4 gap-2 lg:grid-cols-8">
            {data.orderStages.map((s) => (
              <Link key={s.key} href={s.href} className="rounded-lg border bg-muted/30 px-2 py-3 text-center transition hover:border-primary/40 hover:bg-primary/5">
                <span className="block text-xl font-semibold tabular-nums">{s.count}</span>
                <span className="text-xs text-muted-foreground">{s.label}</span>
              </Link>
            ))}
          </div>
          <div className="mt-4 border-t pt-3">
            <div className="mb-2 text-sm font-medium">打样流水线</div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {data.sampleStages.map((s) => (
                <Link key={s.key} href={s.href} className="rounded-lg border px-2 py-2.5 text-center transition hover:border-primary/40 hover:bg-primary/5">
                  <span className="block text-lg font-semibold tabular-nums">{s.count}</span>
                  <span className="text-xs text-muted-foreground">{s.label}</span>
                </Link>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">需要处理</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {data.actions.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">
              暂无异常。订单和打样单进入逾期、临期、卡住或缺稿状态后会出现在这里。
            </p>
          ) : data.actions.map((a) => (
            <div key={`${a.kind}-${a.id}`} className="rounded-xl border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Link href={a.href} className="min-w-0 font-medium hover:underline">
                  <span className="block truncate">{a.title}</span>
                  <span className="text-xs font-normal text-muted-foreground">{a.subtitle}</span>
                </Link>
                <Badge variant={a.health === 'red' ? 'destructive' : 'warn'}>{a.stageLabel}</Badge>
              </div>
              <div className="my-2.5 flex gap-1" aria-label={`进度 ${a.stageIndex + 1}/${a.stageTotal}`}>
                {Array.from({ length: a.stageTotal }, (_, i) => (
                  <span key={i} className={`h-1.5 flex-1 rounded-full ${
                    i < a.stageIndex ? 'bg-emerald-500' : i === a.stageIndex ? HEALTH[a.health].bar : 'bg-muted'
                  }`} />
                ))}
              </div>
              <div className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
                <span>卡点：{a.reason}</span>
                <span>
                  负责人 {a.ownerName ?? '未指派'} · 预计完成 {a.expectedAt ?? '未填'}
                  {a.stageDays !== null ? ` · 本阶段 ${a.stageDays} 天` : ''}
                </span>
              </div>
              <details className="mt-2">
                <summary className="cursor-pointer text-xs text-primary">维护卡点 / 负责人 / 预计完成</summary>
                <form action={updateProgressMeta} className="mt-2 flex flex-wrap items-end gap-2">
                  <input type="hidden" name="kind" value={a.kind} />
                  <input type="hidden" name="id" value={a.id} />
                  <Input name="blocker" defaultValue={a.blocker ?? ''} placeholder="卡点原因" className="min-w-48 flex-1" maxLength={500} />
                  <select name="ownerId" defaultValue={a.ownerId ?? ''} className="h-9 rounded-md border bg-background px-2 text-sm" aria-label="负责人">
                    <option value="">未指派</option>
                    {data.users.map((u) => <option key={u.id} value={u.id}>{u.username}</option>)}
                  </select>
                  <Input name="expectedAt" type="date" defaultValue={a.expectedAt ?? ''} className="w-40" aria-label="预计完成" />
                  <Button type="submit" size="sm" variant="outline">保存</Button>
                </form>
              </details>
            </div>
          ))}
        </CardContent>
      </Card>
    </section>
  )
}
