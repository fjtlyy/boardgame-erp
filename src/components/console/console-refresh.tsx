'use client'

import {
  createContext,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, PauseCircle, RefreshCw } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  AUTO_REFRESH_PAUSE_LABELS,
  CONSOLE_AUTO_REFRESH_MS,
  IDLE_ASSISTANT_ACTIVITY,
  autoRefreshPauseReason,
  formatRefreshCountdown,
  formatUpdatedAt,
  type AssistantActivity,
} from '@/lib/console-refresh'

type ConsoleRefreshContextValue = {
  /** AssistantPanel 上报活动状态，决定自动刷新是否暂停 */
  reportAssistantActivity: (activity: AssistantActivity) => void
}

const ConsoleRefreshContext = createContext<ConsoleRefreshContextValue>({
  reportAssistantActivity: () => {},
})

export function useConsoleRefreshActivity() {
  return useContext(ConsoleRefreshContext)
}

/**
 * 控制台刷新容器：手动刷新 + 5 分钟自动刷新。
 * 用 router.refresh() 只重跑服务端数据，客户端状态（AI 对话、输入框、
 * 滚动位置）由 Next 保留。页面后台 / 助手忙 / 有待确认卡片时暂停自动
 * 刷新并标注原因，倒计时冻结，恢复后继续；手动刷新不受暂停限制。
 */
export function ConsoleRefreshProvider({ children }: { children: ReactNode }) {
  const router = useRouter()
  const [activity, setActivity] = useState<AssistantActivity>(IDLE_ASSISTANT_ACTIVITY)
  const [documentHidden, setDocumentHidden] = useState(false)
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null)
  const [nextRefreshAt, setNextRefreshAt] = useState<number | null>(null)
  const [now, setNow] = useState<number | null>(null)
  const [isRefreshing, startRefreshTransition] = useTransition()
  const wasRefreshingRef = useRef(false)

  const reportAssistantActivity = useCallback((next: AssistantActivity) => {
    setActivity((prev) =>
      prev.typing === next.typing &&
      prev.voiceBusy === next.voiceBusy &&
      prev.uploading === next.uploading &&
      prev.pendingConfirm === next.pendingConfirm
        ? prev
        : next,
    )
  }, [])

  const refresh = useCallback(() => {
    startRefreshTransition(() => {
      router.refresh()
    })
  }, [router])

  // 挂载后初始化时间（避免服务端/客户端时间不一致的水合问题）
  useEffect(() => {
    const mountedAt = Date.now()
    startTransition(() => {
      setLastUpdatedAt(new Date(mountedAt))
      setNextRefreshAt(mountedAt + CONSOLE_AUTO_REFRESH_MS)
      setNow(mountedAt)
      setDocumentHidden(document.visibilityState === 'hidden')
    })
    const onVisibility = () => setDocumentHidden(document.visibilityState === 'hidden')
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])

  // 刷新完成：更新「上次更新」并重置倒计时
  useEffect(() => {
    if (isRefreshing) {
      wasRefreshingRef.current = true
      return
    }
    if (wasRefreshingRef.current) {
      wasRefreshingRef.current = false
      const doneAt = Date.now()
      startTransition(() => {
        setLastUpdatedAt(new Date(doneAt))
        setNextRefreshAt(doneAt + CONSOLE_AUTO_REFRESH_MS)
        setNow(doneAt)
      })
    }
  }, [isRefreshing])

  const pauseReason = autoRefreshPauseReason({ documentHidden, activity })

  // 每秒 tick：暂停时冻结倒计时（把下次时间往后推），到期且未暂停则自动刷新
  useEffect(() => {
    if (nextRefreshAt === null) return
    const timer = setInterval(() => {
      const tickAt = Date.now()
      setNow(tickAt)
      if (pauseReason !== null) {
        setNextRefreshAt((prev) => (prev === null ? prev : prev + 1000))
        return
      }
      if (!isRefreshing && tickAt >= nextRefreshAt) {
        refresh()
      }
    }, 1000)
    return () => clearInterval(timer)
  }, [nextRefreshAt, pauseReason, isRefreshing, refresh])

  return (
    <ConsoleRefreshContext.Provider value={{ reportAssistantActivity }}>
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isRefreshing}
            onClick={refresh}
            aria-label="手动刷新控制台数据（保留 AI 对话和输入内容）"
          >
            {isRefreshing ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <RefreshCw className="size-4" />
            )}
            {isRefreshing ? '正在刷新…' : '刷新数据'}
          </Button>
          <p role="status" className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span className="tabular-nums">
              上次更新 {lastUpdatedAt ? formatUpdatedAt(lastUpdatedAt) : '—'}
            </span>
            {pauseReason ? (
              <span className="flex items-center gap-1 text-amber-700 dark:text-amber-400">
                <PauseCircle className="size-3.5" />
                自动刷新已暂停：{AUTO_REFRESH_PAUSE_LABELS[pauseReason]}，恢复后继续
              </span>
            ) : (
              <span className="tabular-nums">
                每 5 分钟自动刷新
                {nextRefreshAt !== null && now !== null
                  ? `（下次 ${formatRefreshCountdown(nextRefreshAt - now)}）`
                  : ''}
                ，刷新保留 AI 对话与输入内容
              </span>
            )}
          </p>
        </div>
        {children}
      </div>
    </ConsoleRefreshContext.Provider>
  )
}

/** 模块错误态重试：刷新整页服务端数据（保留 AI 对话），标注清楚范围。 */
export function ConsoleRetryButton() {
  // 卡片组件会被单测静态渲染（无 app router 上下文），useRouter 会抛错；
  // 真实页面里始终有 router，取不到时退回整页 reload，语义一致。
  let router: ReturnType<typeof useRouter> | null = null
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    router = useRouter()
  } catch {
    router = null
  }
  const [isRefreshing, startRefreshTransition] = useTransition()
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={isRefreshing}
      onClick={() =>
        startRefreshTransition(() => {
          if (router) router.refresh()
          else window.location.reload()
        })
      }
    >
      {isRefreshing ? (
        <Loader2 className="size-4 animate-spin" />
      ) : (
        <RefreshCw className="size-4" />
      )}
      {isRefreshing ? '正在刷新…' : '刷新整页数据重试'}
    </Button>
  )
}
