import Link from 'next/link'
import { AlertTriangle, Check } from 'lucide-react'

import { Card, CardContent } from '@/components/ui/card'
import type { MetroStation } from '@/lib/order-metro-progress'

const STATE_STYLE: Record<
  MetroStation['state'],
  { dot: string; label: string; note: string; line: string }
> = {
  done: {
    dot: 'bg-emerald-500 text-white border-emerald-500',
    label: 'text-foreground font-medium',
    note: 'text-muted-foreground',
    line: 'bg-emerald-500',
  },
  current: {
    dot: 'bg-primary text-primary-foreground border-primary ring-4 ring-primary/25 shadow-[0_0_12px_var(--primary)]',
    label: 'text-primary font-semibold',
    note: 'text-foreground',
    line: 'bg-border',
  },
  todo: {
    dot: 'bg-muted text-muted-foreground border-border',
    label: 'text-muted-foreground',
    note: 'text-muted-foreground/70',
    line: 'bg-border',
  },
  alert: {
    dot: 'bg-destructive text-destructive-foreground border-destructive ring-4 ring-destructive/25',
    label: 'text-destructive font-semibold',
    note: 'text-destructive',
    line: 'bg-border',
  },
}

/**
 * 订单地铁流程图：走过的站亮绿带勾、当前站高亮发光、未到站灰色、异常站红色。
 * 每站可点，跳到对应区块/页面；移动端横向滚动不挤压。
 */
export function OrderMetroProgress({ stations }: { stations: MetroStation[] }) {
  return (
    <Card aria-label="订单流程进度">
      <CardContent className="px-3 py-4 sm:px-6">
        <p className="mb-2 text-center text-[11px] text-muted-foreground sm:hidden">← 左右滑动查看全部 9 站 →</p>
        <div className="snap-x overflow-x-auto pb-2">
          <ol className="flex min-w-[900px] px-2">
            {stations.map((s, i) => {
              const st = STATE_STYLE[s.state]
              const prevDone = i > 0 && stations[i - 1].state === 'done'
              return (
                <li key={s.key} className="relative min-w-[100px] flex-1 snap-center">
                  {i > 0 && (
                    <span
                      aria-hidden
                      className={`absolute top-[13px] right-1/2 h-0.5 w-full ${prevDone ? STATE_STYLE.done.line : st.line}`}
                    />
                  )}
                  <Link
                    href={s.href}
                    className="group relative flex flex-col items-center gap-1 px-1.5 text-center"
                    aria-current={s.state === 'current' ? 'step' : undefined}
                    title={`${s.label}：${s.note}（点击前往）`}
                  >
                    <span
                      className={`z-10 flex h-7 w-7 items-center justify-center rounded-full border-2 text-xs font-semibold transition group-hover:scale-110 ${st.dot}`}
                    >
                      {s.state === 'done' ? (
                        <Check className="h-4 w-4" />
                      ) : s.state === 'alert' ? (
                        <AlertTriangle className="h-3.5 w-3.5" />
                      ) : (
                        i + 1
                      )}
                    </span>
                    <span className={`text-xs leading-tight break-keep ${st.label}`}>{s.label}</span>
                    <span className={`w-full text-[11px] leading-tight break-words ${st.note}`}>{s.note}</span>
                  </Link>
                </li>
              )
            })}
          </ol>
        </div>
      </CardContent>
    </Card>
  )
}
