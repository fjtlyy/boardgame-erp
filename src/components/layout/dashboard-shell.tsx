'use client'

import { Menu, PackagePlus, PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { MotionConfig, motion } from 'motion/react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import * as React from 'react'

import { PageTransition } from '@/components/motion/fade-in'
import { Button } from '@/components/ui/button'
import { CONTENT_SCROLL_ID } from '@/lib/scroll-content'
import { cn } from '@/lib/utils'

import { GlobalAssistant } from '@/components/ai-control/GlobalAssistant'

import { AppSidebar } from './app-sidebar'
import { ModeToggle } from './mode-toggle'

const STORAGE_KEY = 'erp-sidebar-collapsed'

export function DashboardShell({
  children,
  username,
  isAdmin,
}: {
  children: React.ReactNode
  username?: string | null
  isAdmin?: boolean
}) {
  const [collapsed, setCollapsed] = React.useState(false)
  const [mobileOpen, setMobileOpen] = React.useState(false)
  React.useEffect(() => {
    try {
      const v = localStorage.getItem(STORAGE_KEY)
      if (v === '1') React.startTransition(() => setCollapsed(true))
    } catch {
      /* ignore */
    }
  }, [])

  const toggleCollapsed = React.useCallback(() => {
    setCollapsed((c) => {
      const next = !c
      try {
        localStorage.setItem(STORAGE_KEY, next ? '1' : '0')
      } catch {
        /* ignore */
      }
      return next
    })
  }, [])

  const closeMobile = React.useCallback(() => setMobileOpen(false), [])

  // 固定窗口：页面本身不滚动，内容区内部滚动。换页时内容区回顶部
  // （带 #锚点 的深链不回顶，交给浏览器锚点定位；同页刷新/筛选 pathname 不变不触发）。
  const pathname = usePathname()
  const contentRef = React.useRef<HTMLDivElement>(null)
  const firstPathRef = React.useRef(true)
  React.useEffect(() => {
    if (firstPathRef.current) {
      firstPathRef.current = false
      return
    }
    if (window.location.hash) return
    contentRef.current?.scrollTo({ top: 0 })
  }, [pathname])

  return (
    <MotionConfig reducedMotion="user">
    <div className="flex h-dvh w-full overflow-hidden bg-background print:h-auto print:overflow-visible">
      {mobileOpen ? (
        <motion.button
          type="button"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.18, ease: 'easeOut' }}
          className="fixed inset-0 z-40 bg-black/40 md:hidden"
          aria-label="关闭菜单"
          onClick={closeMobile}
        />
      ) : null}

      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-50 flex shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-[width,transform] duration-200 ease-out md:sticky md:top-0 md:h-dvh md:translate-x-0 print:static print:h-auto',
          collapsed ? 'w-60 md:w-[4.25rem]' : 'w-60',
          mobileOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0',
        )}
      >
        <AppSidebar
          collapsed={collapsed}
          onNavigate={closeMobile}
          onToggleCollapsed={toggleCollapsed}
          username={username}
          isAdmin={isAdmin}
        />
      </aside>

      <div className="flex h-dvh min-w-0 flex-1 flex-col print:h-auto">
        <header
          className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b border-border bg-card/85 px-3 backdrop-blur-md supports-[backdrop-filter]:bg-card/75"
        >
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="md:hidden"
            aria-label="打开菜单"
            onClick={() => setMobileOpen(true)}
          >
            <Menu className="size-5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="hidden size-9 md:inline-flex"
            aria-label={collapsed ? '展开侧栏' : '收起侧栏（精简模式）'}
            title={collapsed ? '展开侧栏' : '收起侧栏（精简模式：只显示图标）'}
            aria-pressed={collapsed}
            onClick={toggleCollapsed}
          >
            {collapsed ? <PanelLeftOpen className="size-5" /> : <PanelLeftClose className="size-5" />}
          </Button>
          <div className="min-w-0 flex-1 truncate pl-1 text-sm font-medium">桌游 OEM/ODM 协作</div>
          <Button asChild size="sm" className="hidden shrink-0 md:inline-flex">
            <Link href="/orders/new">
              <PackagePlus className="size-4" />
              新建订单
            </Link>
          </Button>
          <ModeToggle />
        </header>

        <div
          id={CONTENT_SCROLL_ID}
          ref={contentRef}
          className="scrollbar-hidden min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain pb-8 print:overflow-visible"
        >
          <PageTransition>{children}</PageTransition>
          <footer className="px-4 pt-2 text-center text-xs text-muted-foreground print:hidden">
            © 2026 宁波皓驰进出口贸易有限公司
          </footer>
        </div>
      </div>
      <React.Suspense fallback={null}>
        <GlobalAssistant isAdmin={Boolean(isAdmin)} />
      </React.Suspense>
    </div>
    </MotionConfig>
  )
}
