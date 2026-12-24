/**
 * 控制台加载骨架：与首页模块布局对应（页头 / AI 助手 / 异常卡 /
 * 阶段条 / 图表 / 最近订单与动态），导航进入时不闪白。
 * 注：本文件位于 (dashboard) 段，子页面无自有 loading 时也会用这套
 * 通用卡片骨架；自动/手动刷新走 router.refresh，不触发此骨架，
 * AI 对话状态不受影响。
 */
function Bar({ className }: { className: string }) {
  return <div className={`animate-pulse rounded-md bg-muted ${className}`} />
}

function CardSkeleton({ children, className = '' }: { children?: React.ReactNode; className?: string }) {
  return (
    <div className={`rounded-xl border border-border bg-card p-4 sm:p-5 ${className}`}>
      {children}
    </div>
  )
}

export default function DashboardLoading() {
  return (
    <main
      aria-label="控制台加载中"
      aria-busy="true"
      className="mx-auto w-full max-w-7xl space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8"
    >
      <p role="status" className="sr-only">
        控制台数据加载中…
      </p>
      {/* 页头 + 快捷入口 */}
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-2">
          <Bar className="h-3 w-32" />
          <Bar className="h-8 w-40" />
          <Bar className="h-4 w-72 max-w-full" />
        </div>
        <div className="flex flex-wrap gap-2">
          <Bar className="h-8 w-24" />
          <Bar className="h-8 w-24" />
          <Bar className="h-8 w-24" />
        </div>
      </header>

      {/* AI 助手 */}
      <CardSkeleton className="space-y-4">
        <div className="flex items-center gap-2">
          <Bar className="size-10 rounded-lg" />
          <div className="space-y-1.5">
            <Bar className="h-4 w-28" />
            <Bar className="h-3 w-64 max-w-full" />
          </div>
        </div>
        <Bar className="h-14 w-full rounded-lg" />
        <div className="flex flex-wrap gap-1.5">
          <Bar className="h-6 w-28 rounded-full" />
          <Bar className="h-6 w-32 rounded-full" />
          <Bar className="h-6 w-28 rounded-full" />
        </div>
      </CardSkeleton>

      {/* 经营异常监控：异常卡 + 阶段条 */}
      <CardSkeleton className="space-y-4">
        <Bar className="h-5 w-36" />
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="space-y-2 rounded-xl border border-border p-3">
              <Bar className="h-3 w-16" />
              <Bar className="h-7 w-12" />
              <Bar className="h-3 w-full" />
            </div>
          ))}
        </div>
        <div className="grid grid-cols-4 gap-2 lg:grid-cols-8">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="space-y-1.5">
              <Bar className="h-2 w-full rounded-full" />
              <Bar className="mx-auto h-3 w-10" />
            </div>
          ))}
        </div>
      </CardSkeleton>

      {/* 经营图表 */}
      <CardSkeleton className="space-y-4">
        <Bar className="h-5 w-32" />
        <div className="flex h-40 items-end gap-2 sm:gap-3">
          {[45, 70, 55, 85, 60, 95, 75, 50, 80, 65, 90, 58].map((h, i) => (
            <div
              key={i}
              className="flex-1 animate-pulse rounded-t-md bg-muted"
              style={{ height: `${h}%` }}
            />
          ))}
        </div>
      </CardSkeleton>

      {/* 最近订单 + 业务动态 */}
      <section className="grid items-start gap-4 lg:grid-cols-2">
        {[0, 1].map((col) => (
          <CardSkeleton key={col} className="space-y-3">
            <Bar className="h-5 w-28" />
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="space-y-1.5 border-b border-border pb-3 last:border-0">
                <Bar className="h-4 w-3/4" />
                <Bar className="h-3 w-1/2" />
              </div>
            ))}
          </CardSkeleton>
        ))}
      </section>
    </main>
  )
}
