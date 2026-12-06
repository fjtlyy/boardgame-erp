import { DashboardShell } from '@/components/layout/dashboard-shell'
import { getCurrentUser } from '@/server/auth'

export default async function DashboardLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const user = await getCurrentUser()
  return <DashboardShell username={user?.username ?? null}>{children}</DashboardShell>
}
