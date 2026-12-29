import type { ReactNode } from 'react'
import Link from 'next/link'
import {
  AlarmClock,
  CalendarClock,
  CheckCircle2,
  FileWarning,
  Hourglass,
  Wallet,
  type LucideIcon,
} from 'lucide-react'

import { SectionCard } from '@/components/console/section-card'
import { StageBar } from '@/components/console/stage-bar'
import { EmptyState } from '@/components/console/states'
import { StatCard, type StatTone } from '@/components/console/stat-card'
import { FadeIn } from '@/components/motion/fade-in'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { ProgressDashboard } from '@/server/progress-dashboard'
import { updateProgressMeta } from '@/server/progress-dashboard'

const HEALTH = {
  red: { label: '逾期', bar: 'bg-destructive', border: 'border-l-destructive' },
  amber: { label: '需关注', bar: 'bg-warning', border: 'border-l-warning' },
  green: { label: '正常', bar: 'bg-success', border: 'border-l-success' },
} as const

/**
 * 进度总览（纯呈现层重构，数据与链接与改版前逐字一致）：
 * 经营异常监控（进度口径异常卡 + 页面传入的出货/资金口径 KPI 插槽，两组口径分开标注、不合并数字）
 * → 订单生产生命周期阶段条 → 打样进度 → 异常任务中心（需要处理，维护表单不变）。
 * kpiSlot 由首页传入：进度查询失败降级时首页单独渲染 KPI，不受本组件影响。
 */
export function ProgressSection({
  data,
  kpiSlot,
}: {
  data: ProgressDashboard
  kpiSlot?: ReactNode
}) {
  const cards: Array<{
    label: string
    value: number
    href: string
    tone: StatTone
    hint: string
    icon: LucideIcon
  }> = [
    {
      label: '已逾期',
      value: data.alerts.overdue,
      href: '/orders?progressAlert=overdue',
      tone: 'destructive',
      hint: '进度口径：已过交期未完成',
      icon: AlarmClock,
    },
    {
      label: '3天内交期',
      value: data.alerts.due3,
      href: '/orders?progressAlert=due3',
      tone: 'warning',
      hint: '进度口径：3 天内到期',
      icon: CalendarClock,
    },
    {
      label: '卡住超7天',
      value: data.alerts.stuck7,
      href: '/orders?progressAlert=stuck7',
      tone: 'warning',
      hint: '进度口径：同一阶段停留 7 天以上',
      icon: Hourglass,
    },
    {
      label: '缺印刷稿',
      value: data.alerts.missing_artwork,
      href: '/orders?progressAlert=missing_artwork',
      tone: 'destructive',
      hint: '进度口径：缺必备印刷稿件',
      icon: FileWarning,
    },
    ...(data.isAdmin
      ? [
          {
            label: '未收款',
            value: data.alerts.unpaid,
            href: '/finance',
            tone: 'neutral' as StatTone,
            hint: '仅管理员可见计数，不显示金额',
            icon: Wallet,
          },
        ]
      : []),
  ]
  return (
    <>
      <section aria-label="经营异常监控">
        <SectionCard
          title="经营异常监控"
          subtitle={
            '先看异常：上组是进度口径（按交期与阶段停留），下组是出货/资金口径（按预计出货日等），两组数字口径不同、不要相加；点卡片跳对应筛选列表。' +
            (!data.migrated
              ? ' 进度字段迁移 0065 未跑，当前以最后更新时间近似阶段停留。'
              : '')
          }
        >
          <div className="space-y-4">
            <div className="space-y-2">
              <h3 className="text-sm font-medium">
                进度异常
                <span className="ml-2 text-xs font-normal text-muted-foreground">
                  进度口径 · 订单与打样单
                </span>
              </h3>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
                {cards.map((c, i) => (
                  <FadeIn key={c.label} delay={Math.min(i * 0.04, 0.16)} className="h-full">
                  <StatCard
                    label={c.label}
                    value={c.value}
                    hint={c.hint}
                    icon={c.icon}
                    tone={c.tone}
                    href={c.href}
                  />
                  </FadeIn>
                ))}
              </div>
            </div>
            {kpiSlot}
          </div>
        </SectionCard>
      </section>

      <section aria-label="订单生产生命周期">
        <SectionCard
          title="订单生产生命周期"
          subtitle="点阶段跳订单列表同口径筛选，数字与列表一致；占比为该阶段订单数占流水线总数的比例。"
        >
          <StageBar stages={data.orderStages} ariaLabel="订单流水线阶段" />
        </SectionCard>
      </section>

      <section aria-label="打样进度">
        <SectionCard
          title="打样进度"
          subtitle="点阶段跳打样列表同口径筛选；占比为该阶段打样单数占打样总数的比例。"
        >
          <StageBar
            stages={data.sampleStages}
            ariaLabel="打样流水线阶段"
            gridClassName="grid-cols-2 sm:grid-cols-4"
          />
        </SectionCard>
      </section>

      <section aria-label="异常任务中心">
        <SectionCard
          title="异常任务中心"
          subtitle="需要处理：逾期、临期、卡住或缺稿的订单与打样单，可维护卡点、负责人与预计完成。"
        >
          {data.actions.length === 0 ? (
            <EmptyState
              icon={CheckCircle2}
              title="暂无需要处理的异常"
              description="订单和打样单进入逾期、临期、卡住或缺稿状态后会出现在这里。"
            />
          ) : (
            <div className="space-y-3">
              {data.actions.map((a) => (
                <div
                  key={`${a.kind}-${a.id}`}
                  className={`rounded-xl border border-border border-l-4 bg-card p-3 sm:p-4 ${HEALTH[a.health].border}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Link href={a.href} className="min-w-0 font-medium hover:underline">
                      <span className="block truncate">{a.title}</span>
                      <span className="text-xs font-normal text-muted-foreground">
                        {a.subtitle}
                      </span>
                    </Link>
                    <Badge
                      variant={
                        a.health === 'red'
                          ? 'destructive'
                          : a.health === 'amber'
                            ? 'warn'
                            : 'success'
                      }
                    >
                      {a.stageLabel}
                    </Badge>
                  </div>
                  <div
                    className="my-2.5 flex gap-1"
                    aria-label={`进度 ${a.stageIndex + 1}/${a.stageTotal}`}
                  >
                    {Array.from({ length: a.stageTotal }, (_, i) => (
                      <span
                        key={i}
                        className={`h-1.5 flex-1 rounded-full ${
                          i < a.stageIndex
                            ? 'bg-success'
                            : i === a.stageIndex
                              ? HEALTH[a.health].bar
                              : 'bg-muted'
                        }`}
                      />
                    ))}
                  </div>
                  <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span>卡点：{a.reason}</span>
                    <span>
                      负责人 {a.ownerName ?? '未指派'} · 预计完成 {a.expectedAt ?? '未填'}
                      {a.stageDays !== null ? ` · 本阶段 ${a.stageDays} 天` : ''}
                    </span>
                  </div>
                  <details className="mt-2">
                    <summary className="cursor-pointer text-xs text-primary">
                      维护卡点 / 负责人 / 预计完成
                    </summary>
                    <form action={updateProgressMeta} className="mt-2 flex flex-wrap items-end gap-2">
                      <input type="hidden" name="kind" value={a.kind} />
                      <input type="hidden" name="id" value={a.id} />
                      <Input
                        name="blocker"
                        defaultValue={a.blocker ?? ''}
                        placeholder="卡点原因"
                        className="min-w-0 flex-1 basis-48"
                        maxLength={500}
                      />
                      <select
                        name="ownerId"
                        defaultValue={a.ownerId ?? ''}
                        className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm sm:w-auto"
                        aria-label="负责人"
                      >
                        <option value="">未指派</option>
                        {data.users.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.username}
                          </option>
                        ))}
                      </select>
                      <Input
                        name="expectedAt"
                        type="date"
                        defaultValue={a.expectedAt ?? ''}
                        className="w-full sm:w-40"
                        aria-label="预计完成"
                      />
                      <Button type="submit" size="sm">
                        保存
                      </Button>
                    </form>
                  </details>
                </div>
              ))}
            </div>
          )}
        </SectionCard>
      </section>
    </>
  )
}
