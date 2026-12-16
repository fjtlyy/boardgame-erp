import { randomUUID } from 'node:crypto'

import type { DraftProduct } from '@/components/forms/ProductDialog'
import { listCustomers } from '@/server/customers'
import { getOrder } from '@/server/orders'
import { listCarryCandidates } from '@/server/order-files'

import { NewOrderForm, type NewOrderInitial } from './NewOrderForm'

export const dynamic = 'force-dynamic'

export default async function NewOrderPage(props: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}) {
  const sp = (await props.searchParams) ?? {}
  const copyFrom = Array.isArray(sp.copyFrom) ? sp.copyFrom[0] : sp.copyFrom
  const customers = await listCustomers()

  // 复制为新订单：带入客户/标题/币种/商品规格，清空 PO/交期/金额待重新填写
  let initial: NewOrderInitial | undefined
  if (copyFrom) {
    const order = await getOrder(copyFrom)
    if (order) {
      const groups = new Map<string, DraftProduct>()
      order.components.items.forEach((it, i) => {
        const key = it.productGroup || `__solo__:${i}`
        let product = groups.get(key)
        if (!product) {
          product = {
            draftId: randomUUID(),
            name: it.productName ?? null,
            sets: it.productSets ?? 1000,
            components: [],
          }
          groups.set(key, product)
        }
        const values = { ...it.values }
        delete values.sku
        product.components.push({
          draftId: randomUUID(),
          type: it.type,
          alias: it.alias,
          values,
        })
      })
      initial = {
        customerId: order.customerId,
        title: order.title,
        currency: order.currency,
        products: [...groups.values()],
        sourceOrderCode: order.code,
        carryFromOrderId: order.id,
        carryCandidates: await listCarryCandidates(order.id),
      }
    }
  }

  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-6 md:px-8 space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">新建订单</h1>
        <p className="text-sm text-muted-foreground">
          可用智能录入找历史订单带入或一句话拆字段，也可手动填写客户信息与 BOM 配件清单。
        </p>
      </header>
      <NewOrderForm customers={customers} initial={initial} />
    </main>
  )
}
