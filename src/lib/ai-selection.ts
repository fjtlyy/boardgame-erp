/** 对话选中集：订单与配件单选/多选共用纯逻辑。 */
export type SelectionMode = 'single' | 'multi'
export type SelectedOrderRef = { id: string; code: string; title: string; customerName: string }
export type SelectedComponentRef = {
  orderId: string
  orderCode: string
  componentId: string
  productName: string | null
  label: string
}

export function toggleByKey<T>(list: T[], item: T, key: (x: T) => string, mode: SelectionMode): T[] {
  const exists = list.some((x) => key(x) === key(item))
  if (mode === 'single') return exists && list.length === 1 ? [] : [item]
  return exists ? list.filter((x) => key(x) !== key(item)) : [...list, item]
}

export const orderKey = (o: SelectedOrderRef) => o.id
export const componentKey = (c: SelectedComponentRef) => `${c.orderId}:${c.componentId}`

export function selectionScopeLabel(orders: SelectedOrderRef[], components: SelectedComponentRef[]): string {
  const parts: string[] = []
  if (orders.length) parts.push(`已选 ${orders.length} 单：${orders.map((o) => o.code).join('、')}`)
  if (components.length)
    parts.push(`已选 ${components.length} 个配件：${components.map((c) => `${c.orderCode} ${c.productName ?? ''} ${c.label}`.trim()).join('、')}`)
  return parts.join('；')
}
