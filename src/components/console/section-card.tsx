import type { ReactNode } from 'react'

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { cn } from '@/lib/utils'

import { EmptyState, ErrorState, NoPermissionState } from './states'

export type SectionState = 'ready' | 'empty' | 'error' | 'no-permission'

/**
 * 控制台模块卡片壳：标题 / 副标题 / 右侧操作 / 状态位。
 * state 非 ready 时用统一状态组件替代 children（空 / 错 / 无权限），
 * 数据与权限判断仍由调用方在服务端完成，这里只负责呈现。
 */
export function SectionCard({
  title,
  subtitle,
  action,
  state = 'ready',
  stateTitle,
  stateDescription,
  stateAction,
  className,
  contentClassName,
  children,
}: {
  title: string
  subtitle?: string
  /** 右侧操作区，如「全部订单」链接 */
  action?: ReactNode
  state?: SectionState
  stateTitle?: string
  stateDescription?: string
  stateAction?: ReactNode
  className?: string
  contentClassName?: string
  children?: ReactNode
}) {
  return (
    <Card className={cn('gap-3 py-4 sm:py-5', className)}>
      <CardHeader className="px-4 pb-0 sm:px-5">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            <CardTitle className="text-base">{title}</CardTitle>
            {subtitle ? (
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground sm:text-[13px]">
                {subtitle}
              </p>
            ) : null}
          </div>
          {action ? <div className="shrink-0">{action}</div> : null}
        </div>
      </CardHeader>
      <CardContent className={cn('px-4 sm:px-5', contentClassName)}>
        {state === 'empty' ? (
          <EmptyState title={stateTitle} description={stateDescription} action={stateAction} />
        ) : state === 'error' ? (
          <ErrorState title={stateTitle} description={stateDescription} action={stateAction} />
        ) : state === 'no-permission' ? (
          <NoPermissionState
            title={stateTitle}
            description={stateDescription}
            action={stateAction}
          />
        ) : (
          children
        )}
      </CardContent>
    </Card>
  )
}
