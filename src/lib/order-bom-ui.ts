import type { DraftComponent, DraftProduct } from '@/components/forms/ProductDialog'
import type { ComponentItem } from '@/config/accessory-types'
import {
  componentLabelFromValues,
  sortComponentsByAccessoryOrder,
} from '@/lib/sort-components'

/** 将已落库的 BOM 还原为 BomBuilder / ProductDialog 使用的 Draft 结构 */
export function componentsBomToDraftProducts(items: ComponentItem[]): DraftProduct[] {
  const byGroup = new Map<string, ComponentItem[]>()
  for (const it of items) {
    const key = it.productGroup?.trim() || `__solo__:${it.id}`
    const arr = byGroup.get(key) ?? []
    arr.push(it)
    byGroup.set(key, arr)
  }
  return Array.from(byGroup.entries()).map(([key, groupItems]) => {
    const first = groupItems[0]
    const isSolo = key.startsWith('__solo__:')
    const draftId = isSolo ? key.slice('__solo__:'.length) : key
    const sets = typeof first.productSets === 'number' ? first.productSets : 1
    const components: DraftComponent[] = sortComponentsByAccessoryOrder(
      groupItems.map((c) => {
        const q =
          typeof c.quantity === 'number'
            ? c.quantity
            : typeof c.values?.quantity === 'number'
              ? (c.values.quantity as number)
              : undefined
        return {
          draftId: c.id,
          type: c.type,
          alias: c.alias,
          values: { ...c.values, ...(q !== undefined ? { quantity: q } : {}) },
        }
      }),
      (c) => ({
        type: c.type,
        label: componentLabelFromValues(c.alias, c.values),
      }),
    )
    return {
      draftId,
      name: first.productName ?? null,
      sets,
      components,
    }
  })
}
