import { getCurrentUser } from '@/server/auth'
import { listCardDies } from '@/server/card-dies'

import { CardDiesClient } from './CardDiesClient'

export const dynamic = 'force-dynamic'

export default async function CardDiesPage() {
  const user = await getCurrentUser()
  const { dies, migrated } = await listCardDies()
  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-6 md:px-8 space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">已有刀模</h1>
        <p className="text-sm text-muted-foreground">
          输入卡牌尺寸（mm）自动查是否有适合的现成刀模；没有则显示前后最接近的两个尺寸。
          订单卡牌配件尺寸输入处也会即时提示，手机聊天问「63x88有刀模吗」同样可查。
        </p>
      </header>
      <CardDiesClient dies={dies} migrated={migrated} isAdmin={user?.role === 'admin'} />
    </main>
  )
}
