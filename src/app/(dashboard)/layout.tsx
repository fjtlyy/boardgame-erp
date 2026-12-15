import { DashboardShell } from '@/components/layout/dashboard-shell'
import { requireUser } from '@/server/auth'

export default async function DashboardLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // 查库校验会话（用户被删/改角色后旧 token 不再放行），未登录跳 /login
  const user = await requireUser()
  return <DashboardShell username={user.username} isAdmin={user.role === 'admin'}>{children}</DashboardShell>
}
