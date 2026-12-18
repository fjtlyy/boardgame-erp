/**
 * 商品内配件展示 / 落库顺序：盒 → 卡牌 → 说明 → 其它。
 * 同优先级保持原相对顺序（稳定排序）。
 */

import { resolveComponentKind } from './component-kind'

const TYPE_RANK: Record<string, number> = {
  box: 10,
  card: 20,
  manual: 30,
  board: 40,
}

/** 自定义配件中识别为「说明类」的种类文案 */
const MANUAL_LABEL_RE =
  /说明书|说明册|规则书|规则册|规则说明|说明单|rule\s*book|manual|instructions?|booklet/i

const OTHER_RANK = 100

export function componentLabelFromValues(
  alias?: string | null,
  values?: Record<string, unknown> | null,
): string | null {
  if (typeof alias === 'string' && alias.trim()) return alias.trim()
  const kindLabel = values?.kindLabel
  if (typeof kindLabel === 'string' && kindLabel.trim()) return kindLabel.trim()
  return null
}

function isManualLabel(label: string | null | undefined): boolean {
  return !!label && MANUAL_LABEL_RE.test(label)
}

export function accessorySortRank(
  type: string,
  label?: string | null,
  kindCode?: string | null,
): number {
  const resolved = resolveComponentKind({ type, kindCode, kindLabel: label })
  if (resolved.kindCode in TYPE_RANK) return TYPE_RANK[resolved.kindCode]
  if (isManualLabel(label)) return TYPE_RANK.manual
  return OTHER_RANK
}

export function sortComponentsByAccessoryOrder<T>(
  items: readonly T[],
  getMeta: (item: T) => { type: string; label?: string | null; kindCode?: string | null },
): T[] {
  return items
    .map((item, index) => {
      const meta = getMeta(item)
      return {
        item,
        index,
        rank: accessorySortRank(meta.type, meta.label, meta.kindCode),
      }
    })
    .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.index - b.index))
    .map((x) => x.item)
}

/** 按 productGroup 分桶，组内按配件类型排序，组间保持首次出现顺序 */
export function sortBomItemsWithinProducts<
  T extends {
    type: string
    kindCode?: string | null
    alias?: string | null
    values?: Record<string, unknown>
    productGroup?: string | null
  },
>(items: readonly T[]): T[] {
  const order: string[] = []
  const map = new Map<string, T[]>()
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    const key = it.productGroup?.trim() || `__solo__:${i}`
    let bucket = map.get(key)
    if (!bucket) {
      order.push(key)
      bucket = []
      map.set(key, bucket)
    }
    bucket.push(it)
  }
  return order.flatMap((key) =>
    sortComponentsByAccessoryOrder(map.get(key)!, (c) => ({
      type: c.type,
      kindCode: c.kindCode ?? null,
      label: componentLabelFromValues(c.alias, c.values),
    })),
  )
}
