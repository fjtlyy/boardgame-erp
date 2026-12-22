import { normalizeFileNameKey, type OrderFileCategory } from './order-files'
import { normalizeProductName } from './product-identity'

/**
 * 历史文稿带入规划（纯函数）：新草稿从同客户同产品历史订单带入文稿引用。
 * - 只带印刷稿件/打样稿件（文稿），合同等整单文件不带；
 * - 每条版本链优先客户确认生产版，其次当前版；
 * - 跨历史订单同游戏/部件/类别/文件名只取一份：确认版优先，再取最近订单；
 * - 目标订单已有同名同类文件则跳过（补救入口可重复点、幂等）。
 */

export const CARRY_ARTWORK_CATEGORIES: OrderFileCategory[] = ['artwork', 'sample_photo']

export type HistoricalFileCandidate = {
  id: string
  orderId: string
  orderCode: string
  orderCreatedAt: string
  versionGroupId: string
  version: number
  isCurrent: boolean
  versionStatus: string | null
  category: string
  productName: string | null
  componentId: string | null
  componentType: string | null
  componentLabel: string | null
  fileName: string
}

export type ExistingTargetFile = {
  category: string
  productName: string | null
  componentId: string | null
  fileName: string
  sourceFileId: string | null
}

function scopeKey(f: {
  productName: string | null
  componentType?: string | null
  componentLabel?: string | null
  category: string
  fileName: string
}): string {
  return [
    f.productName ? normalizeProductName(f.productName) : '',
    f.componentType ?? '',
    (f.componentLabel ?? '').trim().toLowerCase(),
    f.category,
    normalizeFileNameKey(f.fileName),
  ].join('::')
}

function rank(f: HistoricalFileCandidate): [number, string, number] {
  // 确认生产版优先，其次当前版；再按订单创建时间、版本号取新
  return [
    f.versionStatus === 'confirmed' ? 2 : f.isCurrent ? 1 : 0,
    f.orderCreatedAt,
    f.version,
  ]
}

function better(a: HistoricalFileCandidate, b: HistoricalFileCandidate): boolean {
  const ra = rank(a)
  const rb = rank(b)
  if (ra[0] !== rb[0]) return ra[0] > rb[0]
  if (ra[1] !== rb[1]) return ra[1] > rb[1]
  return ra[2] > rb[2]
}

export function planHistoricalArtworkCarry(input: {
  /** 目标订单的游戏名（BOM productName） */
  targetProductNames: string[]
  candidates: HistoricalFileCandidate[]
  existing: ExistingTargetFile[]
  limit?: number
}): HistoricalFileCandidate[] {
  const wanted = new Set(
    input.targetProductNames.filter(Boolean).map((n) => normalizeProductName(n)),
  )
  if (wanted.size === 0) return []
  const existingSourceIds = new Set(
    input.existing.map((f) => f.sourceFileId).filter(Boolean) as string[],
  )
  const existingKeys = new Set(
    input.existing.map((f) =>
      scopeKey({
        productName: f.productName,
        componentType: null,
        componentLabel: null,
        category: f.category,
        fileName: f.fileName,
      }),
    ),
  )
  // 每条版本链先选一版：确认生产版 > 当前版 > 最新版（作废版不带）
  const byChain = new Map<string, HistoricalFileCandidate>()
  for (const c of input.candidates) {
    if (!CARRY_ARTWORK_CATEGORIES.includes(c.category as OrderFileCategory)) continue
    if (c.versionStatus === 'void') continue
    if (!c.productName || !wanted.has(normalizeProductName(c.productName))) continue
    if (existingSourceIds.has(c.id)) continue
    const prev = byChain.get(c.versionGroupId)
    if (!prev || better(c, prev)) byChain.set(c.versionGroupId, c)
  }
  // 跨订单去重：同游戏/部件/类别/文件名只留最优一份
  const byScope = new Map<string, HistoricalFileCandidate>()
  for (const c of byChain.values()) {
    const key = scopeKey(c)
    const prev = byScope.get(key)
    if (!prev || better(c, prev)) byScope.set(key, c)
  }
  return [...byScope.values()]
    .filter(
      (c) =>
        !existingKeys.has(
          scopeKey({
            productName: c.productName,
            componentType: null,
            componentLabel: null,
            category: c.category,
            fileName: c.fileName,
          }),
        ),
    )
    .sort((a, b) =>
      `${a.productName}::${a.componentLabel}::${a.fileName}`.localeCompare(
        `${b.productName}::${b.componentLabel}::${b.fileName}`,
      ),
    )
    .slice(0, input.limit ?? 100)
}
