import { FirstUseGuide } from '@/components/first-use-guide'
import { getAdminUser } from '@/server/auth'
import { listUserAccounts } from '@/server/users'

import { UsersClient } from './UsersClient'

export const dynamic = 'force-dynamic'

/** 账号管理（仅管理员）：建号/重置/停用/改角色，自己改密；操作全写操作日志 */
export default async function UsersPage() {
  const admin = await getAdminUser()
  if (!admin) {
    return (
      <main className="mx-auto w-full max-w-3xl px-4 py-10">
        <h1 className="text-2xl font-semibold">账号管理</h1>
        <p className="mt-3 text-sm text-muted-foreground">
          账号管理仅管理员可用。如需改自己的密码，请点侧边栏「修改我的密码」。
        </p>
      </main>
    )
  }
  const users = (await listUserAccounts()) ?? []
  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-6 md:px-8 space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">账号管理</h1>
        <p className="text-sm text-muted-foreground">
          管理员在这里建账号、重置密码、停用/启用、改角色。停用或重置后该账号现有会话立即失效；
          不能停用或降级自己，也不能动最后一个在用管理员。所有操作记入操作日志。
        </p>
      </div>
      <FirstUseGuide
        title="账号管理怎么用"
        intro="新同事入职先在这里建账号，临时密码转交本人，提醒他登录后点「修改我的密码」改掉。"
        steps={[
          '新建账号：填用户名，点「生成临时密码」，选员工或管理员，创建。',
          '离职或不用了：点「停用账号」，对方立刻不能登录，已登录的也会被踢下线。',
          '忘密码：点「重置密码」，把新临时密码转交本人。',
        ]}
        actions={[{ href: '/audit', label: '去操作日志' }]}
        defaultOpen={users.length <= 1}
      />
      <UsersClient users={users} meId={admin.id} />
    </main>
  )
}
