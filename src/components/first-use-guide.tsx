import { Button } from '@/components/ui/button'

export type FirstUseGuideAction = {
  href: string
  label: string
  primary?: boolean
}

/**
 * “第一次使用”引导卡：讲清功能是什么、数据从哪来、第一步点哪里、
 * 前置条件缺什么时页面会显示为空。相关数据为空时默认展开（第一屏可见），
 * 已有数据时收成可折叠的紧凑条，不占屏。纯展示，不涉及权限与金额口径。
 */
export function FirstUseGuide({
  title,
  intro,
  steps,
  emptyReason,
  actions,
  defaultOpen,
}: {
  title: string
  intro: string
  steps: string[]
  emptyReason?: string
  actions: FirstUseGuideAction[]
  defaultOpen: boolean
}) {
  const body = (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{intro}</p>
      <ol className="list-decimal space-y-1 pl-5 text-sm">
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      {emptyReason ? (
        <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          {emptyReason}
        </p>
      ) : null}
      {actions.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {actions.map((action) => (
            <Button
              key={action.href + action.label}
              asChild
              size="sm"
              variant={action.primary ? 'default' : 'outline'}
            >
              <a href={action.href}>{action.label}</a>
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  )

  if (defaultOpen) {
    return (
      <section
        aria-label={title}
        className="rounded-lg border border-primary/40 bg-card p-4 space-y-3"
      >
        <h2 className="font-semibold">{title}</h2>
        {body}
      </section>
    )
  }

  return (
    <details className="rounded-lg border bg-card px-4 py-3">
      <summary className="cursor-pointer text-sm font-medium">{title}（点开查看）</summary>
      <div className="pt-3">{body}</div>
    </details>
  )
}
