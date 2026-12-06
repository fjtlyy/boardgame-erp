import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { listCustomers } from '@/server/customers'
import { listPaperCustomerPrefixRules } from '@/server/paper-orders'

import { PrefixRulesClient } from './PrefixRulesClient'

export const dynamic = 'force-dynamic'

export default async function PaperOrderRulesPage() {
  const [rules, customers] = await Promise.all([
    listPaperCustomerPrefixRules(),
    listCustomers(),
  ])

  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-6 md:px-8 space-y-6">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="sm" asChild>
          <Link href="/paper-orders">
            <ArrowLeft className="size-4" /> 返回列表
          </Link>
        </Button>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">版号前缀规则</h1>
          <p className="text-sm text-muted-foreground">
            版号以此前缀开头时，自动关联对应客户（最长匹配优先）
          </p>
        </div>
      </div>
      <PrefixRulesClient rules={rules} customers={customers} />
    </main>
  )
}
