/**
* 商品身份层纯函数：商品名归一、子订单按商品/配件拆分规划、数据质量疑似重复。
* 不碰 DB 与网络，可单测；服务端编排在 src/server/products.ts 与
* src/server/ai-control-batch2.ts，页面入口在订单详情 SplitDialog。
*
* 商品身份：erp.products 以 (customer_id, normalized_name) 为唯一身份，
* 订单 BOM 仍是扁平 items[] + productName/productGroup 标签，不改结构。
* 子订单拆分优先按商品整组（选游戏带全部部件），也允许展开按配件拆；
* 规划只算分配量与超分配提示，落库仍走现有 createSubContract 校验
* （订单行锁、状态、DB 触发器上限），商品级只是默认分组入口。
*/
import { formatComponentPieces } from './subcontract-allocation'

/** 商品名归一：NFKC（全角转半角）、去首尾/合并空白、小写（精确匹配口径）。
* SQL 侧 erp.normalize_product_name（迁移 0046）与此对齐。 */
export function normalizeProductName(name: string): string {
return name
.normalize('NFKC')
.trim()
.replace(/\s+/g, ' ')
.toLowerCase()
}

/** 疑似重复判定用弱归一：再去掉空白与常见标点，只用于数据质量报告列候选，
* 绝不据此自动合并商品。 */
export function looseProductNameKey(name: string): string {
return normalizeProductName(name).replace(/[\s\-_·・.。/\\()（）\[\]]+/g, '')
}

// ─── 子订单拆分规划（商品级优先，配件级可选） ────────────────────────────────

export type SplitAllocation = {
componentId: string
componentType: string
alias: string | null
bomQuantity: number
allocatedQuantity: number
unallocatedQuantity: number
}

export type SplitComponentRef = {
alias: string | null
type: string
perSetQty: number | null
productGroup?: string | null
productName?: string | null
/** 订单行投影认领的商品库 ID（第 7 批）；分组仍按 productGroup，
 * 同一商品在订单里出现两组时不合并，productId 只作身份标注。 */
productId?: string | null
}

export type ProductSplitGroup = {
key: string
/** 商品名；散件组为 null */
productName: string | null
productGroup: string | null
/** 投影认领的商品库 ID；未匹配/散件为 null */
productId: string | null
isSolo: boolean
items: SplitAllocation[]
}

/** 按商品分组：有 productGroup 的配件同组（商品级拆分单位），
* 无分组散件各自成组、保持原配件级拆分。组序按首次出现。 */
export function groupAllocationsByProduct(
allocations: SplitAllocation[],
refs: Record<string, SplitComponentRef>,
): ProductSplitGroup[] {
const map = new Map<string, ProductSplitGroup>()
for (const a of allocations) {
const ref = refs[a.componentId]
const group = ref?.productGroup?.trim() || null
const key = group?? `__solo__:${a.componentId}`
let bucket = map.get(key)
if (!bucket) {
bucket = {
key,
productName: group? (ref?.productName?.trim() || null): null,
productGroup: group,
productId: group? (ref?.productId ?? null): null,
isSolo:!group,
items: [],
}
map.set(key, bucket)
}
bucket.items.push(a)
}
return [...map.values()]
}

export type SplitPlanItem = {
componentId: string
componentType: string
label: string
/** 本次分配件数（套数 × 单套用量） */
allocatedQuantity: number
sets: number
perSetQty: number | null
unallocatedBefore: number
unallocatedAfter: number
}

export type SplitPlan = {
mode: 'product' | 'component'
productName: string | null
items: SplitPlanItem[]
/** 非空 = 不可执行（超分配/已分完/数量无效），确认卡展示原因、payload 为空 */
missing: string[]
}


function planItems(
  entries: Array<{
    alloc: SplitAllocation
    ref?: SplitComponentRef
    sets: number | null
    pieces?: number | null
  }>,
  productName: string | null,
): { items: SplitPlanItem[]; missing: string[] } {
  const items: SplitPlanItem[] = []
  const missing: string[] = []
  for (const { alloc, ref, sets, pieces: piecesOverride } of entries) {
    const perSetQty = ref?.perSetQty && ref.perSetQty > 0 ? ref.perSetQty : 1
    const label = `${productName ?? '散件'}·${alloc.alias ?? ref?.alias ?? alloc.componentType}`
    // 未给套数 = 把未分配量全部分出去（整组/整配件外发的默认口径）
    const pieces =
      piecesOverride != null
        ? Math.floor(piecesOverride)
        : sets === null
          ? alloc.unallocatedQuantity
          : Math.floor(sets * perSetQty)
    if (sets !== null && piecesOverride == null && (!Number.isFinite(sets) || sets <= 0)) {
      missing.push(`${label}分配套数必须大于 0`)
      continue
    }
    if (pieces <= 0) {
      missing.push(`${label}已全部分配完（未分配 0），不能再拆`)
      continue
    }
    if (pieces > alloc.unallocatedQuantity) {
      missing.push(
        `${label}分配量 ${formatComponentPieces(alloc.componentType, pieces, perSetQty)} 超过未分配量 ${formatComponentPieces(alloc.componentType, alloc.unallocatedQuantity, perSetQty)}` +
          `（BOM ${formatComponentPieces(alloc.componentType, alloc.bomQuantity, perSetQty)}，已分配 ${formatComponentPieces(alloc.componentType, alloc.allocatedQuantity, perSetQty)}），超分配会被拒绝`,
      )
      continue
    }
    items.push({
      componentId: alloc.componentId,
      componentType: alloc.componentType,
      label,
      allocatedQuantity: pieces,
      sets: sets ?? pieces / perSetQty,
      perSetQty,
      unallocatedBefore: alloc.unallocatedQuantity,
      unallocatedAfter: alloc.unallocatedQuantity - pieces,
    })
  }
  return { items, missing }
}

/** 商品级拆分：整组全部部件按同一套数外发；sets=null 时各部件未分配量全部分出。
* 任一部件超分配则整单不可执行并逐项说明，不静默削减。 */
export function planProductSplit(
group: ProductSplitGroup,
refs: Record<string, SplitComponentRef>,
sets: number | null,
): SplitPlan {
const { items, missing} = planItems(
group.items.map((alloc) => ({ alloc, ref: refs[alloc.componentId], sets})),
group.productName,
)
if (group.items.length === 0) missing.push('该商品没有可拆部件')
return { mode: 'product', productName: group.productName, items, missing}
}

/** 配件级拆分：只拆商品内单个配件（不同配件可给不同供应商，逐单创建）。 */
export function planComponentSplit(
  alloc: SplitAllocation,
  ref: SplitComponentRef | undefined,
  sets: number | null,
  pieces?: number | null,
): SplitPlan {
const productName = ref?.productName?.trim() || null
const { items, missing} = planItems([{ alloc, ref, sets, pieces }], productName)
return { mode: 'component', productName, items, missing}
}

/** 商品组当前可整组外发的最大套数（各部件未分配套数的最小值） */
export function maxProductSplitSets(
group: ProductSplitGroup,
refs: Record<string, SplitComponentRef>,
): number {
if (group.items.length === 0) return 0
return Math.min(
...group.items.map((a) => {
const per = refs[a.componentId]?.perSetQty
return Math.floor(a.unallocatedQuantity / (per && per > 0? per: 1))
}),
)
}

// ─── 数据质量：疑似重复商品名（只报告，不合并） ──────────────────────────────

export type ProductNameRef = {
customerId: string
customerName: string
name: string
}

export type SuspectedDuplicateGroup = {
customerId: string
customerName: string
/** 弱归一键 */
key: string
names: string[]
}

/** 同客户内弱归一相同、但精确归一不同的商品名 = 疑似重复（如「80 S」与「80s」），
* 列出供人工确认；精确同名已由唯一约束合并，不在此列。 */
export function findSuspectedDuplicateProducts(
products: ProductNameRef[],
): SuspectedDuplicateGroup[] {
const byKey = new Map<string, { ref: ProductNameRef; exact: Map<string, string>}>()
for (const p of products) {
const loose = looseProductNameKey(p.name)
if (!loose) continue
const mapKey = `${p.customerId}::${loose}`
let bucket = byKey.get(mapKey)
if (!bucket) {
bucket = { ref: p, exact: new Map()}
byKey.set(mapKey, bucket)
}
bucket.exact.set(normalizeProductName(p.name), p.name)
}
const out: SuspectedDuplicateGroup[] = []
for (const [mapKey, bucket] of byKey) {
if (bucket.exact.size < 2) continue
out.push({
customerId: bucket.ref.customerId,
customerName: bucket.ref.customerName,
key: mapKey.split('::')[1],
names: [...bucket.exact.values()].sort(),
})
}
return out.sort((a, b) => a.customerName.localeCompare(b.customerName) || a.key.localeCompare(b.key))
}
