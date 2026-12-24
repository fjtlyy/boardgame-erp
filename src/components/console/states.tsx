import type { ReactNode } from 'react'
import { Inbox, Lock, TriangleAlert, type LucideIcon } from 'lucide-react'

import { cn } from '@/lib/utils'

function StateShell({
  icon: Icon,
  iconClassName,
  title,
  description,
  action,
  size = 'md',
  role,
}: {
  icon: LucideIcon
  iconClassName: string
  title: string
  description?: string
  action?: ReactNode
  size?: 'sm' | 'md'
  role?: 'alert' | 'status'
}) {
  return (
    <div
      role={role}
      className={cn(
        'flex flex-col items-center justify-center gap-2 text-center',
        size === 'sm' ? 'px-3 py-5' : 'px-4 py-10',
      )}
    >
      <span
        className={cn(
          'flex items-center justify-center rounded-full',
          size === 'sm' ? 'size-9' : 'size-11',
          iconClassName,
        )}
      >
        <Icon className={size === 'sm' ? 'size-4' : 'size-5'} />
      </span>
      <p className="text-sm font-medium">{title}</p>
      {description ? (
        <p className="max-w-md text-xs leading-relaxed text-muted-foreground">{description}</p>
      ) : null}
      {action ? <div className="pt-1">{action}</div> : null}
    </div>
  )
}

/** 零数据空状态：说清现在没有、什么情况下会出现、下一步能做什么。 */
export function EmptyState({
  title = '暂无数据',
  description,
  action,
  icon = Inbox,
  size,
}: {
  title?: string
  description?: string
  action?: ReactNode
  icon?: LucideIcon
  size?: 'sm' | 'md'
}) {
  return (
    <StateShell
      icon={icon}
      iconClassName="bg-secondary text-muted-foreground"
      title={title}
      description={description}
      action={action}
      size={size}
    />
  )
}

/** 查询失败状态：模块降级时用，不拖垮整页；action 可放重试入口。 */
export function ErrorState({
  title = '这个模块暂时加载不出来',
  description = '数据查询失败，其他模块不受影响。可以刷新页面重试；如果一直出现，请联系管理员。',
  action,
  size,
}: {
  title?: string
  description?: string
  action?: ReactNode
  size?: 'sm' | 'md'
}) {
  return (
    <StateShell
      icon={TriangleAlert}
      iconClassName="bg-destructive/10 text-destructive"
      title={title}
      description={description}
      action={action}
      size={size}
      role="alert"
    />
  )
}

/** 无权限状态：只说明权限，不下发也不暗示被隐藏的数据。 */
export function NoPermissionState({
  title = '当前账号无权查看',
  description = '这个模块需要管理员权限。如需开通，请联系管理员。',
  action,
  size,
}: {
  title?: string
  description?: string
  action?: ReactNode
  size?: 'sm' | 'md'
}) {
  return (
    <StateShell
      icon={Lock}
      iconClassName="bg-secondary text-muted-foreground"
      title={title}
      description={description}
      action={action}
      size={size}
    />
  )
}
