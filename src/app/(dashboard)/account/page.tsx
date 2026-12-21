import { requireUser } from '@/server/auth'

import { ChangePasswordClient } from './ChangePasswordClient'

export const dynamic = 'force-dynamic'

/** 修改我的密码（所有登录用户） */
export default async function AccountPage() {
  const me = await requireUser()
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-6 md:px-8 space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">修改我的密码</h1>
        <p className="text-sm text-muted-foreground">
          当前账号 {me.username}。改密后其他设备上的登录会失效，本机保持登录。
        </p>
      </div>
      <ChangePasswordClient />
    </main>
  )
}
