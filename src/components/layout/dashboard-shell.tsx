'use client'

import { Menu, PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import * as React from 'react'

import { Button } from '@/components/ui/button'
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

  return (
    <div className="flex min-h-screen w-full bg-muted/30">
      {mobileOpen ? (
        <button
          type="button"
          className="fixed inset-0 z-40 bg-black/40 md:hidden"
          aria-label="关闭菜单"
          onClick={closeMobile}
        />
      ) : null}

      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-50 flex flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-[width,transform] duration-200 ease-out md:static md:translate-x-0',
          collapsed ? 'w-[4.25rem]' : 'w-60',
          mobileOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0',
        )}
      >
        <AppSidebar collapsed={collapsed} onNavigate={closeMobile} username={username} isAdmin={isAdmin} />
      </aside>

      <div className="flex min-h-screen flex-1 flex-col min-w-0">
        <header
          className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b bg-background/80 px-3 backdrop-blur-md supports-[backdrop-filter]:bg-background/70"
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
            aria-label={collapsed ? '展开侧栏' : '收起侧栏'}
            onClick={toggleCollapsed}
          >
            {collapsed ? <PanelLeftOpen className="size-5" /> : <PanelLeftClose className="size-5" />}
          </Button>
          <div className="min-w-0 flex-1 text-sm text-muted-foreground truncate pl-1">桌游 OEM/ODM 协作</div>
          <ModeToggle />
        </header>

        <div className="flex-1 overflow-x-hidden overflow-y-auto pb-8">{children}</div>
      </div>
      <React.Suspense fallback={null}>
        <GlobalAssistant isAdmin={Boolean(isAdmin)} />
      </React.Suspense>
    </div>
  )
}
