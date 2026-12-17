import { requireUser } from '@/server/auth'
import { listCustomers } from '@/server/customers'
import { getMobileDailyBriefing, type MobileBriefing } from '@/server/mobile-briefing'

import { MobileChat } from './MobileChat'

export const dynamic = 'force-dynamic'

/** 手机端一问一答聊天：登录后访问，与电脑端完整界面分离 */
export default async function MobileChatPage() {
  const user = await requireUser()
  const isAdmin = user.role === 'admin'
  let briefing: MobileBriefing = { date: '', items: [] }
  let customers: Array<{ id: string; code: string; name: string }> = []
  try {
    const [b, cs] = await Promise.all([
      getMobileDailyBriefing(isAdmin).catch(() => ({ date: '', items: [] })),
      listCustomers({ activeOnly: true }).catch(() => []),
    ])
    briefing = b
    customers = cs.map((c) => ({ id: c.id, code: c.code, name: c.name }))
  } catch {
    // 晨报与客户预加载异常不阻塞聊天页打开
  }
  return (
    <MobileChat
      userId={user.id}
      username={user.username}
      isAdmin={isAdmin}
      briefing={briefing}
      customers={customers}
    />
  )
}
