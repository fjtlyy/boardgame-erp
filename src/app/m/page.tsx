import { requireUser } from '@/server/auth'

import { MobileChat } from './MobileChat'

export const dynamic = 'force-dynamic'

/** 手机端一问一答聊天页：登录后访问，与电脑端完整界面分离 */
export default async function MobileChatPage() {
  const user = await requireUser()
  return <MobileChat username={user.username} />
}
