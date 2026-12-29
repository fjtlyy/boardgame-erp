'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import {
  Box,
  Boxes,
  Calculator,
  ClipboardList,
  Factory,
  FileText,
  FolderOpen,
  KeyRound,
  Landmark,
  Layers,
  LayoutDashboard,
  LogOut,
  MessageCircle,
  Package,
  PackagePlus,
  PanelLeftClose,
  PanelLeftOpen,
  Receipt,
  Scissors,
  ScrollText,
  Scale,
  TrendingUp,
  Bot,
  UserCog,
  Users,
} from 'lucide-react'

import { logoutAction } from '@/server/auth-actions'
import { cn } from '@/lib/utils'

const mainNav = [
  { href: '/', label: '控制台', icon: LayoutDashboard, match: (p: string) => p === '/' },
  { href: '/m', label: '手机一问一答', icon: MessageCircle, match: (p: string) => p === '/m' },
  {
    href: '/orders',
    label: '订单',
    icon: ClipboardList,
    match: (p: string) => p === '/orders' || (p.startsWith('/orders/') && !p.startsWith('/orders/new')),
  },
  { href: '/orders/new', label: '新建订单', icon: PackagePlus, match: (p: string) => p.startsWith('/orders/new') },
  { href: '/products', label: '游戏商品库', icon: Layers, match: (p: string) => p.startsWith('/products') },
  { href: '/tools/card-cost', label: '成本计算器', icon: Calculator, match: (p: string) => p.startsWith('/tools/card-cost') },
  { href: '/tools/pack', label: '装箱装托', icon: Package, match: (p: string) => p.startsWith('/tools/pack') },
  { href: '/tools/box-3d', label: '盒型3D预览', icon: Box, match: (p: string) => p.startsWith('/tools/box-3d') },
  { href: '/sample-orders', label: '打样单', icon: Package, match: (p: string) => p.startsWith('/sample-orders') },
  { href: '/paper-orders', label: '订纸工单', icon: FileText, match: (p: string) => p.startsWith('/paper-orders') },
  { href: '/customers', label: '客户', icon: Users, match: (p: string) => p.startsWith('/customers') },
  { href: '/suppliers', label: '供应商', icon: Factory, match: (p: string) => p.startsWith('/suppliers') },
  { href: '/order-files', label: '订单文件', icon: FolderOpen, match: (p: string) => p.startsWith('/order-files') },
  { href: '/incoming-invoices', label: '进项发票', icon: Receipt, match: (p: string) => p.startsWith('/incoming-invoices') },
  // 报价与利润仅管理员可见（成本/利润敏感，单独收紧）
  { href: '/quotes', label: '报价与利润', icon: TrendingUp, adminOnly: true, match: (p: string) => p.startsWith('/quotes') },
  // 应收应付资金数据仅管理员可见
  { href: '/finance', label: '应收应付', icon: Scale, adminOnly: true, match: (p: string) => p.startsWith('/finance') },
  // 退税数据仅管理员可见
  { href: '/tax-rebates', label: '退税跟踪', icon: Landmark, adminOnly: true, match: (p: string) => p.startsWith('/tax-rebates') },
  // 操作日志含金额变更，仅管理员可见
  { href: '/audit', label: '操作日志', icon: ScrollText, adminOnly: true, match: (p: string) => p.startsWith('/audit') },
  // 账号管理仅管理员可见
  { href: '/users', label: '账号管理', icon: UserCog, adminOnly: true, match: (p: string) => p.startsWith('/users') },
  // 智能体接入（MCP 令牌/待确认单）仅管理员可见
  { href: '/agent-access', label: '智能体接入', icon: Bot, adminOnly: true, match: (p: string) => p.startsWith('/agent-access') },
  { href: '/account', label: '修改我的密码', icon: KeyRound, match: (p: string) => p.startsWith('/account') },
  { href: '/card-dies', label: '已有刀模', icon: Scissors, match: (p: string) => p.startsWith('/card-dies') },
  { href: '/#accessories', label: '配件表单', icon: Boxes, match: (p: string) => p.startsWith('/accessories') },
] as const

export function AppSidebar({
  collapsed,
  onNavigate,
  onToggleCollapsed,
  username,
  isAdmin,
}: {
  /** 精简模式：桌面端只显示图标、不显示文字（小屏抽屉不受影响） */
  collapsed: boolean
  onNavigate?: () => void
  onToggleCollapsed?: () => void
  username?: string | null
  isAdmin?: boolean
}) {
  const pathname = usePathname()

  return (
    <div className="flex h-full min-h-0 flex-col gap-1 px-2 py-3">
      <Link
        href="/"
        onClick={onNavigate}
        className={cn(
          'mb-2 flex shrink-0 items-center gap-2 rounded-md px-2 py-2 text-sm font-semibold tracking-tight text-sidebar-foreground hover:bg-sidebar-accent',
          collapsed && 'md:justify-center md:px-0',
        )}
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-foreground text-background text-xs font-bold">
          ERP
        </span>
        <span className={cn('truncate', collapsed && 'md:hidden')}>
          桌游协作
          <span className="block text-xs font-normal text-muted-foreground">OEM / ODM</span>
        </span>
      </Link>

      <nav className="scrollbar-hidden flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain" aria-label="主导航">
        {mainNav
          .filter((item) => !('adminOnly' in item && item.adminOnly) || isAdmin)
          .map((item) => {
          const active = item.match(pathname)
          const Icon = item.icon
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={onNavigate}
              title={collapsed ? item.label : undefined}
              aria-label={item.label}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'flex items-center gap-3 rounded-md px-2.5 py-2 text-sm transition-[color,background-color,transform] duration-150 motion-safe:active:scale-[0.98]',
                collapsed && 'md:justify-center md:px-0',
                active
                  ? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground shadow-[inset_2px_0_0_0_var(--sidebar-ring)]'
                  : 'text-sidebar-foreground/80 hover:bg-sidebar-accent/80 hover:text-sidebar-accent-foreground',
              )}
            >
              <Icon className="size-4 shrink-0 opacity-90" />
              <span className={cn(collapsed && 'md:hidden')}>{item.label}</span>
            </Link>
          )
        })}
      </nav>

      <div className="mt-auto shrink-0 border-t border-sidebar-border/60 pt-2">
        {onToggleCollapsed ? (
          <button
            type="button"
            onClick={onToggleCollapsed}
            title={collapsed ? '展开侧栏' : '收起侧栏（精简模式：只显示图标）'}
            aria-label={collapsed ? '展开侧栏' : '收起侧栏（精简模式）'}
            aria-pressed={collapsed}
            className={cn(
              'mb-1 hidden w-full items-center gap-3 rounded-md px-2.5 py-2 text-sm text-sidebar-foreground/80 transition-[color,background-color,transform] duration-150 motion-safe:active:scale-[0.98] hover:bg-sidebar-accent/80 hover:text-sidebar-accent-foreground md:flex',
              collapsed && 'md:justify-center md:px-0',
            )}
          >
            {collapsed ? (
              <PanelLeftOpen className="size-4 shrink-0 opacity-90" />
            ) : (
              <PanelLeftClose className="size-4 shrink-0 opacity-90" />
            )}
            <span className={cn(collapsed && 'md:hidden')}>收起侧栏（精简模式）</span>
          </button>
        ) : null}
      <form action={logoutAction}>
        <button
          type="submit"
          title={collapsed ? `登出 ${username ?? ''}`.trim() : undefined}
          aria-label={`登出 ${username ?? ''}`.trim()}
          className={cn(
            'flex w-full items-center gap-3 rounded-md px-2.5 py-2 text-sm text-sidebar-foreground/80 transition-[color,background-color,transform] duration-150 motion-safe:active:scale-[0.98] hover:bg-sidebar-accent/80 hover:text-sidebar-accent-foreground',
            collapsed && 'md:justify-center md:px-0',
          )}
        >
          <LogOut className="size-4 shrink-0 opacity-90" />
          <span
            className={cn(
              'flex min-w-0 flex-1 items-center justify-between gap-2',
              collapsed && 'md:hidden',
            )}
          >
            <span className="truncate">{username ?? '登出'}</span>
            <span className="text-xs text-muted-foreground">登出</span>
          </span>
        </button>
      </form>
      </div>
    </div>
  )
}
