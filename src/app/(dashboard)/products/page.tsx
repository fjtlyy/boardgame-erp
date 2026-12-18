import Link from 'next/link'
import { Layers, Search } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { accessorySpecPlainText } from '@/lib/accessory-spec-summary'
import { componentKindLabel, resolveComponentKind } from '@/lib/component-kind'
import { normalizeProductName } from '@/lib/product-identity'
import { componentLabelFromValues, sortComponentsByAccessoryOrder } from '@/lib/sort-components'
import { getCurrentUser } from '@/server/auth'
import { listCustomers } from '@/server/customers'
import { listOrderLineStats } from '@/server/order-projection'
import { listCustomerProducts } from '@/server/products'

export const dynamic = 'force-dynamic'

const selectClass = 'h-9 rounded-md border border-input bg-background px-2 text-sm'

/**
 * 游戏商品库：按游戏名/客户查询包含的全部配件及规格，
 * 并可按日期区间查看各游戏的客户下单数、累计套数（管理员可见分币种金额）。
 */
export default async function ProductsPage(props: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}) {
  const user = await getCurrentUser()
  const isAdmin = user?.role === 'admin'
  const sp = (await props.searchParams) ?? {}
  const get = (k: string) =>
    Array.isArray(sp[k]) ? (sp[k] as string[])[0] : (sp[k] as string | undefined)

  const keyword = (get('q') ?? '').trim()
  const customerId = (get('customerId') ?? '').trim() || undefined
  const rawFrom = (get('from') ?? '').trim()
  const rawTo = (get('to') ?? '').trim()
  const dateFrom = /^\d{4}-\d{2}-\d{2}$/.test(rawFrom) ? rawFrom : undefined
  const dateTo = /^\d{4}-\d{2}-\d{2}$/.test(rawTo) ? rawTo : undefined

  const [products, customers, statsRes] = await Promise.all([
    listCustomerProducts({
      customerId,
      keyword: keyword || undefined,
      limit: 200,
    }),
    listCustomers({ activeOnly: true }),
    listOrderLineStats({
      customerId,
      dateFrom,
      dateTo,
      limit: 500,
    }),
  ])

  const statsByProductId = new Map(
    statsRes.rows.filter((r) => r.productId).map((r) => [r.productId as string, r]),
  )
  const statsByCustomerName = new Map(
    statsRes.rows
      .filter((r) => !r.productId && r.productName)
      .map((r) => [
        `${r.customerId ?? ''}:${normalizeProductName(r.productName as string)}`,
        r,
      ]),
  )

  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-6 md:px-8 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <Layers className="size-6" /> 游戏商品库
          </h1>
          <p className="text-sm text-muted-foreground">
            按游戏名称直接调出包含的全部配件与规格，支持按客户和指定日期区间统计历史下单量。
          </p>
        </div>
        <Button asChild variant="outline">
          <Link href="/orders">去订单列表</Link>
        </Button>
      </div>

      <form method="get" action="/products" className="flex flex-wrap items-end gap-2">
        <label className="text-xs text-muted-foreground">
          游戏名关键词
          <div className="relative mt-1 w-56">
            <Search className="size-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              name="q"
              defaultValue={keyword}
              placeholder="输入游戏名搜索"
              className="pl-8"
            />
          </div>
        </label>
        <label className="text-xs text-muted-foreground">
          客户
          <select name="customerId" defaultValue={customerId ?? ''} className={`mt-1 block ${selectClass}`}>
            <option value="">全部客户</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-muted-foreground">
          统计开始日期
          <Input
            type="date"
            name="from"
            defaultValue={dateFrom ?? ''}
            className="mt-1 w-36"
          />
        </label>
        <label className="text-xs text-muted-foreground">
          统计结束日期
          <Input
            type="date"
            name="to"
            defaultValue={dateTo ?? ''}
            className="mt-1 w-36"
          />
        </label>
        <Button type="submit">查询</Button>
        {(keyword || customerId || dateFrom || dateTo) && (
          <Button asChild variant="ghost">
            <Link href="/products">重置</Link>
          </Button>
        )}
      </form>

      <div className="text-sm text-muted-foreground">
        共找到 <strong className="text-foreground">{products.length}</strong> 个游戏
        {(dateFrom || dateTo) ? `（统计区间：${dateFrom ?? '不限'} 至 ${dateTo ?? '不限'}）` : ''}
      </div>

      {products.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            暂无匹配的游戏商品。新建订单填写游戏名称并保存后，会自动沉淀到此处。
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {products.map((prod) => {
            const stat =
              statsByProductId.get(prod.id) ??
              statsByCustomerName.get(
                `${prod.customerId}:${normalizeProductName(prod.name)}`,
              )
            const sortedComponents = sortComponentsByAccessoryOrder(
              prod.components,
              (c) => ({
                type: c.accessoryCode,
                label: componentLabelFromValues(c.alias ?? null, c.values),
              }),
            )
            const amountText = isAdmin && stat
              ? Object.entries(stat.amountByCurrency)
                  .map(([cur, val]) => `${cur} ${val.toLocaleString()}`)
                  .join(' + ')
              : ''

            return (
              <Card key={prod.id}>
                <CardHeader className="pb-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <CardTitle className="truncate text-base">{prod.name}</CardTitle>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        客户：{prod.customerName} · {sortedComponents.length} 个配件 · 用过 {prod.usageCount} 次
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-1.5">
                      {prod.sourceOrderId && prod.sourceOrderCode && (
                        <Button asChild size="sm" variant="outline" className="h-7 px-2 text-xs">
                          <Link href={`/orders/${prod.sourceOrderId}`}>
                            来源 {prod.sourceOrderCode}
                          </Link>
                        </Button>
                      )}
                      <Button asChild size="sm" variant="secondary" className="h-7 px-2 text-xs">
                        <Link
                          href={`/orders?q=${encodeURIComponent(prod.name)}${dateFrom ? `&from=${dateFrom}` : ''}${dateTo ? `&to=${dateTo}` : ''}`}
                        >
                          历史订单
                        </Link>
                      </Button>
                    </div>
                  </div>
                  {stat ? (
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
                      <Badge variant="secondary">
                        区间下单：{stat.orderCount} 单 · {stat.totalSets.toLocaleString()} 套
                      </Badge>
                      {amountText ? (
                        <span className="text-muted-foreground">
                          单游戏行金额：{amountText}
                        </span>
                      ) : null}
                    </div>
                  ) : (dateFrom || dateTo) ? (
                    <p className="mt-1 text-xs text-muted-foreground">该日期区间内无下单记录</p>
                  ) : null}
                </CardHeader>
                <CardContent>
                  <ul className="divide-y rounded-md border bg-muted/20 text-xs">
                    {sortedComponents.map((comp, idx) => {
                      const resolved = resolveComponentKind({
                        type: comp.accessoryCode,
                        kindCode: comp.kindCode ?? null,
                        alias: comp.alias ?? null,
                        values: comp.values ?? {},
                      })
                      const kindLabel = componentKindLabel(resolved.kindCode) ?? resolved.kindLabel
                      const displayAlias =
                        comp.alias?.trim() ||
                        (typeof comp.values?.alias === 'string' ? comp.values.alias.trim() : '') ||
                        null
                      const spec = accessorySpecPlainText(comp.accessoryCode, comp.values ?? {})
                      return (
                        <li key={`${prod.id}-${idx}`} className="px-3 py-2">
                          <div className="flex flex-wrap items-center gap-1.5 font-medium">
                            <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                              {kindLabel}
                            </Badge>
                            {displayAlias && displayAlias !== kindLabel ? (
                              <span>{displayAlias}</span>
                            ) : null}
                          </div>
                          <div className="mt-0.5 text-muted-foreground">{spec || '未填规格'}</div>
                        </li>
                      )
                    })}
                  </ul>
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}
    </main>
  )
}
