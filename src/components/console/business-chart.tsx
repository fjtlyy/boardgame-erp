'use client'

import { useMemo, useState } from 'react'

import {
  chartCurrencies,
  type ConsoleChartMonth,
} from '@/lib/console-charts'
import { cn } from '@/lib/utils'

type Metric = 'orderCount' | 'totalSets' | 'shippedSets' | 'amount'

const METRIC_LABELS: Record<Metric, string> = {
  orderCount: '订单数',
  totalSets: '套数',
  shippedSets: '发货套数',
  amount: '金额（仅管理员）',
}

const METRIC_NOTES: Record<Metric, string> = {
  orderCount: '该月新建订单数',
  totalSets: '该月新建订单的总套数',
  shippedSets: '该月新建订单至今累计已发货套数（按创建月归属）',
  amount: '该月新建订单金额合计（按币种分开，金额为空的订单不计入）',
}

function formatValue(metric: Metric, value: number): string {
  if (metric === 'amount') {
    return value.toLocaleString(undefined, {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    })
  }
  return Math.round(value).toLocaleString()
}

/**
 * 经营图表（纯 SVG，不引图表库）：指标 / 近 6·12 月 / 币种切换，
 * 柱子点击跳订单列表同月份筛选对账。金额指标只在管理员数据里出现，
 * staff 的 months 不带金额字段，这里也就不渲染金额按钮。
 */
export function BusinessChart({
  months,
  isAdmin,
}: {
  months: ConsoleChartMonth[]
  isAdmin: boolean
}) {
  const [metric, setMetric] = useState<Metric>('orderCount')
  const [range, setRange] = useState<6 | 12>(6)
  const [currency, setCurrency] = useState<string | null>(null)

  const visible = useMemo(() => months.slice(-range), [months, range])
  const currencies = useMemo(() => chartCurrencies(visible), [visible])
  const activeCurrency =
    currency && currencies.includes(currency) ? currency : (currencies[0] ?? null)

  const values = visible.map((m) =>
    metric === 'amount'
      ? activeCurrency
        ? (m.amountsByCurrency?.[activeCurrency] ?? 0)
        : 0
      : m[metric],
  )
  const max = Math.max(1, ...values)
  const total = values.reduce((s, v) => s + v, 0)
  const missingAmount = visible.reduce(
    (s, m) => s + (m.missingAmountCount ?? 0),
    0,
  )
  const allZero = values.every((v) => v === 0)

  const W = 720
  const H = 240
  const padL = 8
  const padR = 8
  const padT = 26
  const padB = 34
  const plotW = W - padL - padR
  const plotH = H - padT - padB
  const slot = plotW / Math.max(1, visible.length)
  const barW = Math.min(44, slot * 0.58)

  const metricKeys: Metric[] = isAdmin
    ? ['orderCount', 'totalSets', 'shippedSets', 'amount']
    : ['orderCount', 'totalSets', 'shippedSets']

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div
          className="flex flex-wrap gap-1"
          role="group"
          aria-label="图表指标"
        >
          {metricKeys.map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setMetric(key)}
              aria-pressed={metric === key}
              className={cn(
                'h-8 rounded-md px-2.5 text-sm transition-colors',
                metric === key
                  ? 'bg-primary font-medium text-primary-foreground'
                  : 'bg-secondary text-secondary-foreground hover:bg-secondary/70',
              )}
            >
              {METRIC_LABELS[key]}
            </button>
          ))}
        </div>
        {metric === 'amount' && currencies.length > 1 ? (
          <div className="flex flex-wrap gap-1" role="group" aria-label="币种">
            {currencies.map((cur) => (
              <button
                key={cur}
                type="button"
                onClick={() => setCurrency(cur)}
                aria-pressed={activeCurrency === cur}
                className={cn(
                  'h-8 rounded-md px-2.5 text-sm transition-colors',
                  activeCurrency === cur
                    ? 'bg-primary font-medium text-primary-foreground'
                    : 'bg-secondary text-secondary-foreground hover:bg-secondary/70',
                )}
              >
                {cur}
              </button>
            ))}
          </div>
        ) : null}
        <div
          className="ml-auto flex gap-1"
          role="group"
          aria-label="图表月份范围"
        >
          {([6, 12] as const).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRange(r)}
              aria-pressed={range === r}
              className={cn(
                'h-8 rounded-md px-2.5 text-sm transition-colors',
                range === r
                  ? 'bg-primary font-medium text-primary-foreground'
                  : 'bg-secondary text-secondary-foreground hover:bg-secondary/70',
              )}
            >
              近 {r} 月
            </button>
          ))}
        </div>
      </div>

      <p className="text-xs text-muted-foreground">
        {METRIC_NOTES[metric]}
        {metric === 'amount' && activeCurrency ? ` · 币种 ${activeCurrency}` : ''}
        {' · '}近 {range} 月合计{' '}
        <strong className="text-foreground tabular-nums">
          {metric === 'amount' && activeCurrency ? `${activeCurrency} ` : ''}
          {formatValue(metric, total)}
        </strong>
        {metric === 'amount' && missingAmount > 0
          ? ` · 其中 ${missingAmount} 单金额为空未计入`
          : ''}
        {' · '}点柱子跳订单列表同月份对账
      </p>

      {allZero ? (
        <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
          近 {range} 月该指标暂无数据。新建订单后这里会按创建月自动统计。
        </p>
      ) : (
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="h-auto w-full"
          role="img"
          aria-label={`近 ${range} 月${METRIC_LABELS[metric]}柱状图`}
        >
          {[0.25, 0.5, 0.75, 1].map((f) => (
            <line
              key={f}
              x1={padL}
              x2={W - padR}
              y1={padT + plotH * (1 - f)}
              y2={padT + plotH * (1 - f)}
              className="stroke-border"
              strokeDasharray="3 4"
            />
          ))}
          <line
            x1={padL}
            x2={W - padR}
            y1={padT + plotH}
            y2={padT + plotH}
            className="stroke-border"
          />
          {visible.map((m, i) => {
            const v = values[i]
            const h = Math.max(v > 0 ? 3 : 0, (v / max) * plotH)
            const x = padL + slot * i + (slot - barW) / 2
            const y = padT + plotH - h
            const isCurrent = i === visible.length - 1
            return (
              <a
                key={m.month}
                href={`/orders?month=${m.month}`}
                aria-label={`${m.month} ${METRIC_LABELS[metric]} ${formatValue(metric, v)}，点击查看该月订单`}
              >
                <title>
                  {`${m.month} · ${METRIC_LABELS[metric]} ${
                    metric === 'amount' && activeCurrency
                      ? `${activeCurrency} `
                      : ''
                  }${formatValue(metric, v)} · 点击对账`}
                </title>
                <rect
                  x={padL + slot * i}
                  y={padT}
                  width={slot}
                  height={plotH}
                  fill="transparent"
                />
                <rect
                  x={x}
                  y={y}
                  width={barW}
                  height={h}
                  rx={4}
                  className={cn(
                    'transition-opacity hover:opacity-80',
                    isCurrent ? 'fill-primary' : 'fill-primary/55',
                  )}
                />
                <text
                  x={x + barW / 2}
                  y={y - 6}
                  textAnchor="middle"
                  className="fill-foreground text-[12px] font-medium tabular-nums"
                >
                  {formatValue(metric, v)}
                </text>
                <text
                  x={x + barW / 2}
                  y={padT + plotH + 20}
                  textAnchor="middle"
                  className={cn(
                    'text-[12px] tabular-nums',
                    isCurrent
                      ? 'fill-foreground font-medium'
                      : 'fill-muted-foreground',
                  )}
                >
                  {range === 12 ? m.month.slice(2) : m.month}
                </text>
              </a>
            )
          })}
        </svg>
      )}
    </div>
  )
}
