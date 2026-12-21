/**
 * 子合同分配纯逻辑：以游戏（商品组）套数为主、配件套数为辅。
 *
 * 落库口径不变：子合同明细仍逐配件存 allocatedQuantity（件数），
 * 件数 = 分配套数 × 单套用量（卡牌单套用量即每套张数，如 151 张/套）。
 * 整游戏分配只是把同一游戏套数展开到全部配件；配件微调保留各自套数，
 * 与游戏套数的差异必须显式列出待确认，不静默抹平。
 */

export type AllocatableComponent = {
  componentId: string
  componentType: string
  alias: string | null
  bomQuantity: number
  allocatedQuantity: number
  unallocatedQuantity: number
}

export type AllocatableRef = {
  alias: string | null
  type: string
  perSetQty: number | null
  productGroup?: string | null
  productName?: string | null
  productId?: string | null
  productSets?: number | null
}

export type GameAllocationGroup = {
  key: string
  /** 游戏名；散件为 null */
  gameName: string | null
  isSolo: boolean
  items: AllocatableComponent[]
}

export function perSetQtyOf(ref: AllocatableRef | undefined): number {
  return ref?.perSetQty && ref.perSetQty > 0 ? ref.perSetQty : 1
}

/** 单套用量单位：卡牌按张，其余按件。 */
export function perSetUnit(componentType: string): '张' | '件' {
  return componentType === 'card' ? '张' : '件'
}

export function groupAllocationsByGame(
  allocations: AllocatableComponent[],
  refs: Record<string, AllocatableRef>,
): GameAllocationGroup[] {
  const map = new Map<string, GameAllocationGroup>()
  for (const a of allocations) {
    const ref = refs[a.componentId]
    const group = ref?.productGroup?.trim() || null
    const key = group ?? `__solo__:${a.componentId}`
    let bucket = map.get(key)
    if (!bucket) {
      bucket = {
        key,
        gameName: group ? ref?.productName?.trim() || null : null,
        isSolo: !group,
        items: [],
      }
      map.set(key, bucket)
    }
    bucket.items.push(a)
  }
  return [...map.values()]
}

/**
 * 某配件当前最多可分配套数。
 * 编辑已有子合同时，本子合同原有分配件数加回可分配量。
 */
export function maxAllocatableSets(
  alloc: AllocatableComponent,
  ref: AllocatableRef | undefined,
  ownExistingPieces = 0,
): number {
  const per = perSetQtyOf(ref)
  return Math.floor((alloc.unallocatedQuantity + ownExistingPieces) / per)
}

/** 整游戏可分配上限：受可分配套数最少的配件限制。 */
export function maxGameAllocatableSets(
  group: GameAllocationGroup,
  refs: Record<string, AllocatableRef>,
  ownExistingPieces: Record<string, number> = {},
): number {
  if (group.items.length === 0) return 0
  return Math.min(
    ...group.items.map((a) =>
      maxAllocatableSets(a, refs[a.componentId], ownExistingPieces[a.componentId] ?? 0),
    ),
  )
}

/** 游戏订单套数（BOM productSets）；取组内首个有效值，无则 null。 */
export function gameOrderSets(
  group: GameAllocationGroup,
  refs: Record<string, AllocatableRef>,
): number | null {
  for (const a of group.items) {
    const sets = refs[a.componentId]?.productSets
    if (sets && sets > 0) return sets
  }
  return null
}

export function parseSets(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return 0
  const n = Number(raw)
  return Number.isFinite(n) ? n : NaN
}

/** 套数换算件数（卡牌即总张数）：套数 × 单套用量，整数。 */
export function setsToPieces(sets: number, perSetQty: number): number {
  return Math.floor(sets * perSetQty)
}

/** 已有分配件数回填套数（向下取整，余数不虚报套数）。 */
export function piecesToSets(pieces: number, perSetQty: number): number {
  return perSetQty > 0 ? Math.floor(pieces / perSetQty) : 0
}

/**
 * 旧数据编辑回填时推导游戏套数：
 * 全部配件套数一致取该值；不一致取最大值作游戏基准，
 * 低于基准的配件即差异项（如盒子 9024、卡牌 8964 → 基准 9024，卡牌差 -60）。
 * 全未分配返回 0。
 */
export function deriveGameSets(
  group: GameAllocationGroup,
  allocSets: Record<string, string>,
): number {
  const values = group.items.map((a) => parseSets(allocSets[a.componentId]))
  const positive = values.filter((v) => Number.isFinite(v) && v > 0)
  if (positive.length === 0) return 0
  return Math.max(...positive)
}

export type AllocationMode = 'game' | 'component' | 'none'

export type ComponentDifference = {
  componentId: string
  label: string
  sets: number
  gameSets: number
  /** sets - gameSets，负数表示比游戏套数少 */
  delta: number
}

/** 整游戏 / 部分配件模式判定与差异清单。 */
export function analyzeGameAllocation(
  group: GameAllocationGroup,
  refs: Record<string, AllocatableRef>,
  allocSets: Record<string, string>,
  gameSets: number,
): { mode: AllocationMode; differences: ComponentDifference[] } {
  const differences: ComponentDifference[] = []
  let anyAllocated = false
  for (const a of group.items) {
    const sets = parseSets(allocSets[a.componentId])
    if (Number.isFinite(sets) && sets > 0) anyAllocated = true
    if (gameSets > 0 && sets !== gameSets) {
      differences.push({
        componentId: a.componentId,
        label: refs[a.componentId]?.alias ?? a.alias ?? a.componentType,
        sets: Number.isFinite(sets) ? sets : 0,
        gameSets,
        delta: (Number.isFinite(sets) ? sets : 0) - gameSets,
      })
    }
  }
  if (!anyAllocated && gameSets <= 0) return { mode: 'none', differences: [] }
  return { mode: differences.length === 0 && gameSets > 0 ? 'game' : 'component', differences }
}

/** 整游戏分配：同一游戏套数展开到全部配件。 */
export function applyGameSets(
  group: GameAllocationGroup,
  gameSetsRaw: string,
  allocSets: Record<string, string>,
): Record<string, string> {
  const out = { ...allocSets }
  for (const a of group.items) out[a.componentId] = gameSetsRaw
  return out
}

export type AllocationValidationError = {
  componentId: string
  message: string
}

/**
 * 分配校验（界面与服务端共用口径）：套数须为正整数且不超过可分配上限，
 * 超限逐项说明哪个游戏哪个配件、最多可分配多少套。
 */
export function validateAllocSets(
  allocations: AllocatableComponent[],
  refs: Record<string, AllocatableRef>,
  allocSets: Record<string, string>,
  ownExistingPieces: Record<string, number> = {},
): AllocationValidationError[] {
  const errors: AllocationValidationError[] = []
  for (const a of allocations) {
    const raw = allocSets[a.componentId]
    if (raw === undefined || raw.trim() === '') continue
    const ref = refs[a.componentId]
    const game = ref?.productName?.trim()
    const label = `${game ? `${game}·` : ''}${ref?.alias ?? a.alias ?? a.componentType}`
    const sets = Number(raw)
    if (!Number.isFinite(sets) || sets < 0 || !Number.isInteger(sets)) {
      errors.push({ componentId: a.componentId, message: `${label}分配套数必须是正整数` })
      continue
    }
    if (sets === 0) continue
    const max = maxAllocatableSets(a, ref, ownExistingPieces[a.componentId] ?? 0)
    if (sets > max) {
      errors.push({
        componentId: a.componentId,
        message: `${label}最多可分配 ${max.toLocaleString('zh-CN')} 套，当前填了 ${sets.toLocaleString('zh-CN')} 套，超出上限`,
      })
    }
  }
  return errors
}

/**
 * 服务端落库前校验：明细件数不得超过可分配件数（编辑时加回本单原有件数），
 * 配件必须属于本订单。错误逐项带游戏名与配件名。
 */
export function validateAllocatedPieces(
  items: Array<{ componentId: string; allocatedQuantity: number }>,
  allocations: AllocatableComponent[],
  refs: Record<string, AllocatableRef>,
  ownExistingPieces: Record<string, number> = {},
): string[] {
  const errors: string[] = []
  const byId = new Map(allocations.map((a) => [a.componentId, a]))
  for (const it of items) {
    const alloc = byId.get(it.componentId)
    if (!alloc) {
      errors.push(`配件 ${it.componentId} 不属于本订单，不能分配`)
      continue
    }
    const ref = refs[it.componentId]
    const game = ref?.productName?.trim()
    const label = `${game ? `${game}·` : ''}${ref?.alias ?? alloc.alias ?? alloc.componentType}`
    const available = alloc.unallocatedQuantity + (ownExistingPieces[it.componentId] ?? 0)
    if (it.allocatedQuantity > available) {
      const per = perSetQtyOf(ref)
      const maxSets = Math.floor(available / per)
      errors.push(
        `${label}分配量 ${formatComponentPieces(alloc.componentType, it.allocatedQuantity, per)}` +
          `超过可分配量 ${formatComponentPieces(alloc.componentType, available, per)}` +
          `（最多 ${maxSets.toLocaleString('zh-CN')} 套 · ${per} ${perSetUnit(alloc.componentType)}/套），请改小后重试`,
      )
    }
  }
  return errors
}

/** 卡牌等配件的数量摘要：只显示套数 + 每套用量，不显示总张数。 */
export function componentQuantitySummary(input: {
  componentType: string
  perSetQty: number
  sets: number
}): { perSetLabel: string; totalLabel: string; totalPieces: number } {
  const unit = perSetUnit(input.componentType)
  const totalPieces = setsToPieces(input.sets, input.perSetQty)
  return {
    perSetLabel: `${input.perSetQty.toLocaleString('zh-CN')} ${unit}/套`,
    // 统一口径：只显示套数 + 每套张数，不显示卡牌总张数
    totalLabel: `${input.sets.toLocaleString('zh-CN')} 套 · ${input.perSetQty.toLocaleString('zh-CN')} ${unit}/套`,
    totalPieces,
  }
}

/**
 * 商品明细统一数量显示：卡牌只显示「套数 · 每套张数」，不显示总张数
 * （如 25000 张、25 张/套 → 1,000 套 · 25 张/套）；盒子/说明书等保持件数。
 * 分配量不是每套张数整数倍时标注余数，避免静默丢量。
 */
export function formatComponentPieces(
  componentType: string,
  totalPieces: number,
  perSetQty: number | null | undefined,
): string {
  const fmt = (n: number) => n.toLocaleString('zh-CN')
  if (componentType !== 'card' || !perSetQty || perSetQty <= 0) {
    return `${fmt(totalPieces)} 件`
  }
  const sets = Math.floor(totalPieces / perSetQty)
  const rest = totalPieces - sets * perSetQty
  return `${fmt(sets)} 套 · ${fmt(perSetQty)} 张/套${rest > 0 ? `（余 ${fmt(rest)} 张）` : ''}`
}
