/**
* 订单合并纯逻辑：同一客人漏下又补下两单，合并为一单。
* 保留先下的订单号（target），后单（source）游戏/金额/文稿并入，
* 后单标记 merged 不删、可追溯。本模块只做计划计算，不碰数据库；
* 服务端执行层按计划在事务内迁移指针并复核。
*/
import { normalizeProductName} from './product-identity'

export type MergeItem = {
id: string
type: string
kindCode?: string | null
alias?: string | null
values?: Record<string, unknown> | null
productGroup?: string | null
productName?: string | null
productSets?: number | null
supplierId?: string | null
[key: string]: unknown
}

export type MergeOrderSnapshot = {
id: string
code: string
customerId: string
status: string
currency: string
totalAmount: number | null
expectedShipDate: string | null
poNumber?: string | null
notes?: string | null
createdAt: string
items: MergeItem[]
}

/** 下游占用计数（服务端查库后传入；纯逻辑据此判定阻止/警告） */
export type MergeDownstream = {
/** 未取消发货批次（任一单 >0 阻止） */
shipments: number
/** 已开票（出货发票/报关确认，>0 阻止） */
invoices: number
/** 付款核销分配到订单（>0 阻止） */
paymentAllocations: number
/** 子订单数（警告，确认后迁移） */
subContracts: number
/** 订纸工单关联数（警告，确认后迁移） */
paperOrders: number
/** 文稿文件数（迁移） */
files: number
/** 保留单已有子订单数（不动，仅清单说明口径） */
targetSubContracts?: number
/** 保留单已有未取消订纸工单数 */
targetPaperOrders?: number
/** 后单未取消订纸工单的部件 id（算同部件冲突用） */
sourcePaperComponentIds?: string[]
/** 保留单未取消订纸工单的部件 id */
targetPaperComponentIds?: string[]
}

export const MERGEABLE_STATUSES = new Set([
'draft',
'confirmed',
'in_production',
'production_complete_awaiting_qc',
'in_rework',
'qc_passed_awaiting_stock_in',
'partially_stocked_awaiting_shipment',
'stocked_awaiting_shipment',
])

export type MergeGameLine = {
productName: string
targetSets: number | null
sourceSets: number | null
/** combined=同游戏同规格套数相加；separate=保留两行；added=后单独有游戏并入 */
mode: 'combined' | 'separate' | 'added'
note: string
}

export type OrderMergePlan = {
ok: boolean
blockers: string[]
warnings: string[]
targetCode: string
sourceCode: string
games: MergeGameLine[]
mergedItems: MergeItem[]
/** 后单部件 id → 合并后部件 id（相加时指向目标部件，改 id 时指向新 id） */
componentIdMap: Record<string, string>
totalAmount: number | null
expectedShipDate: string | null
notes: string | null
}

function groupSets(items: MergeItem[]): number | null {
const vals = items
.map((i) => i.productSets)
.filter((v): v is number => typeof v === 'number' && v > 0)
return vals.length? Math.max(...vals): null
}

function gamesOf(items: MergeItem[]): Map<string, { name: string; items: MergeItem[]}> {
const map = new Map<string, { name: string; items: MergeItem[]}>()
for (const it of items) {
const name = it.productName?.trim() || ''
const key = name? normalizeProductName(name): `__solo__:${it.id}`
const g = map.get(key)?? { name: name || '（未命名游戏）', items: []}
g.items.push(it)
map.set(key, g)
}
return map
}

/** 规格签名：种类 + 别名 + values 全量（含每套数量，卡牌张/套不同即规格不同） */
function signature(it: MergeItem): string {
const values = it.values?? {}
const sorted = Object.keys(values)
.sort()
.map((k) => [k, values[k]])
return JSON.stringify([it.type, it.kindCode?? null, it.alias?? null, sorted])
}

function sameSpec(a: MergeItem[], b: MergeItem[]): boolean {
if (a.length!== b.length) return false
const sa = a.map(signature).sort()
const sb = b.map(signature).sort()
return sa.every((s, i) => s === sb[i])
}

/** 先下单为目标（保留其订单号）；同刻按订单号定序，保证幂等方向一致 */
export function pickMergeTarget(
a: MergeOrderSnapshot,
b: MergeOrderSnapshot,
): { target: MergeOrderSnapshot; source: MergeOrderSnapshot} {
if (a.createdAt!== b.createdAt)
return a.createdAt < b.createdAt? { target: a, source: b}: { target: b, source: a}
return a.code <= b.code? { target: a, source: b}: { target: b, source: a}
}

export function planOrderMerge(
target: MergeOrderSnapshot,
source: MergeOrderSnapshot,
opts: { combineSameGame: boolean; downstream: MergeDownstream},
): OrderMergePlan {
const blockers: string[] = []
const warnings: string[] = []
const d = opts.downstream

if (target.id === source.id) blockers.push('不能把订单与它自己合并')
if (target.customerId!== source.customerId)
blockers.push('两个订单不是同一个客人，不能合并')
if (target.currency!== source.currency)
blockers.push(`两个订单币种不同（${target.currency} / ${source.currency}），金额无法相加，不能合并`)
for (const o of [target, source]) {
if (o.status === 'merged') blockers.push(`${o.code} 已经合并到其他订单，不能再合并`)
else if (!MERGEABLE_STATUSES.has(o.status))
blockers.push(`${o.code} 当前状态不允许合并（已出货/已收款/已取消/已归档的订单不能合并）`)
}
if (d.shipments > 0) blockers.push('已有发货批次，不能合并；请先处理发货后再议')
if (d.invoices > 0) blockers.push('已开票，不能合并')
if (d.paymentAllocations > 0) blockers.push('已有付款核销分配到订单，不能合并')
if (d.subContracts > 0)
warnings.push(`后单已有 ${d.subContracts} 个子订单，确认后同供应商同游戏的合并为一张、其余迁移到保留单`)
if (d.paperOrders > 0)
warnings.push(`后单已有 ${d.paperOrders} 张订纸工单关联，确认后一并迁移`)
if (d.files > 0) warnings.push(`后单 ${d.files} 份文稿将迁移到保留单（按游戏/部件归属不变）`)

const targetGames = gamesOf(target.items)
const sourceGames = gamesOf(source.items)
const games: MergeGameLine[] = []
const mergedItems: MergeItem[] = target.items.map((i) => ({...i}))
const componentIdMap: Record<string, string> = {}
const usedIds = new Set(mergedItems.map((i) => i.id))
const usedGroups = new Set(
mergedItems.map((i) => i.productGroup).filter(Boolean) as string[],
)

for (const [key, sg] of sourceGames) {
const tg = targetGames.get(key)
const sourceSets = groupSets(sg.items)
if (!tg) {
games.push({
productName: sg.name,
targetSets: null,
sourceSets,
mode: 'added',
note: `后单游戏并入${sourceSets? `（${sourceSets} 套）`: ''}`,
})
} else if (opts.combineSameGame && sameSpec(tg.items, sg.items)) {
const targetSets = groupSets(tg.items)
games.push({
productName: sg.name,
targetSets,
sourceSets,
mode: 'combined',
note: `同游戏同规格，套数相加：${targetSets?? '?'} + ${sourceSets?? '?'} = ${(targetSets?? 0) + (sourceSets?? 0)} 套（卡牌张/套不变）`,
})
// 部件一一对应（按规格签名），目标部件套数加上后单套数
const pool = [...tg.items]
for (const sItem of sg.items) {
const idx = pool.findIndex((t) => signature(t) === signature(sItem))
const tItem = pool.splice(idx, 1)[0]
const merged = mergedItems.find((i) => i.id === tItem.id)!
merged.productSets = (merged.productSets?? targetSets?? 0) + (sItem.productSets?? sourceSets?? 0)
componentIdMap[sItem.id] = tItem.id
}
continue
} else {
const specDiff =!sameSpec(tg.items, sg.items)
games.push({
productName: sg.name,
targetSets: groupSets(tg.items),
sourceSets,
mode: 'separate',
note: specDiff
? '同游戏但规格不同，保留两行并标明来源订单'
: '同游戏同规格，按你的选择保留两行并标明来源订单',
})
}
// 并入后单部件：组 id / 部件 id 与目标冲突时换新 id 并记录映射
const groupRemap = new Map<string, string>()
for (const sItem of sg.items) {
const item: MergeItem = {...sItem, mergedFromOrderCode: source.code}
if (item.productGroup && usedGroups.has(item.productGroup)) {
if (!groupRemap.has(item.productGroup))
groupRemap.set(item.productGroup, `${item.productGroup}__${source.code}`)
item.productGroup = groupRemap.get(item.productGroup)!
}
if (item.productGroup) usedGroups.add(item.productGroup)
if (usedIds.has(item.id)) {
const newId = `${item.id}__${source.code}`
componentIdMap[sItem.id] = newId
item.id = newId
} else {
componentIdMap[sItem.id] = item.id
}
usedIds.add(item.id)
mergedItems.push(item)
}
}

// 同部件两单都有未取消订纸工单（套数相加映射到同一部件）：
// 唯一索引只允许一张，执行时保留单工单标过期刷新、后单工单作废留痕。
const targetPaperComps = new Set(d.targetPaperComponentIds ?? [])
const paperConflicts = (d.sourcePaperComponentIds ?? []).filter((cid) =>
targetPaperComps.has(componentIdMap[cid] ?? cid),
)
if (paperConflicts.length > 0)
warnings.push(
`两单同部件都有订纸工单（${paperConflicts.length} 张冲突）：合并为保留单一张汇总工单、标过期按合并后总套数刷新数量，另一张作废留痕（不删）说明来源，请合并后核对订纸数量`,
)

let totalAmount: number | null = null
if (target.totalAmount!= null && source.totalAmount!= null) {
totalAmount = Math.round((target.totalAmount + source.totalAmount) * 100) / 100
} else {
warnings.push('有一单金额为空，合并后金额留空，请合并后核对补填')
}

const dates = [target.expectedShipDate, source.expectedShipDate].filter(
Boolean,
) as string[]
const expectedShipDate = dates.length? dates.sort()[0]: null
if (
target.expectedShipDate &&
source.expectedShipDate &&
target.expectedShipDate!== source.expectedShipDate
)
warnings.push(
`两单交期不同（${target.expectedShipDate} / ${source.expectedShipDate}），取较早的 ${expectedShipDate}，请核对`,
)

const noteParts = [target.notes?.trim()].filter(Boolean) as string[]
const sourceNote = [
source.poNumber? `PO ${source.poNumber}`: null,
source.notes?.trim() || null,
]
.filter(Boolean)
.join('；')
noteParts.push('【合并 ' + source.code + '】' + (sourceNote || '后单并入本单'))

return {
ok: blockers.length === 0,
blockers,
warnings,
targetCode: target.code,
sourceCode: source.code,
games,
mergedItems,
componentIdMap,
totalAmount,
expectedShipDate,
notes: noteParts.join('\n'),
}
}

/** 子订单（定制工单）快照：订单合并时同供应商同游戏的自动合并为一张 */
export type MergeSubContractItem = {
  componentId: string
  allocatedQuantity: number
  unitPriceIncTax: number | null
  notes?: string | null
}

export type MergeSubContract = {
  id: string
  code: string
  supplierId: string
  supplierName?: string | null
  status: string
  amount: number | null
  currency: string
  expectedDelivery: string | null
  notes?: string | null
  items: MergeSubContractItem[]
}

export type SubContractMergePair = {
  targetId: string
  targetCode: string
  sourceId: string
  sourceCode: string
  supplierName: string
  /** 合并后分配行（同部件套数相加） */
  mergedItems: MergeSubContractItem[]
  /** 合并后金额：全行有单价按单价重算，否则两单金额相加，一单为空则留空 */
  amount: number | null
  currency: string
  /** 合并后状态：取更靠后的进度（已确认不回退草稿） */
  status: string
  expectedDelivery: string | null
  note: string
}

/** 合并后未分配套数补分配到既有子订单（同一工厂） */
export type AllocationTopUp = {
  subContractId: string
  subCode: string
  supplierName: string
  componentId: string
  from: number
  to: number
  unitPriceIncTax: number | null
  /** true=已并入子订单合并对的 mergedItems/金额，服务端随合并对写入，不再单独加量 */
  appliedViaPair: boolean
}

export type SubContractMergePlan = {
  pairs: SubContractMergePair[]
  /** 不合并、只迁移到保留单的后单子订单 id */
  migratedSourceIds: string[]
  /** 合并套数相加后仍未分配的部分，补分配到既有子订单使未分配归零 */
  allocationTopUps: AllocationTopUp[]
  warnings: string[]
  /** 清单展示行：哪些合并、数量金额变化、哪些只迁移 */
  lines: string[]
}

/**
 * 把未分配套数分给既有分配行：单行全给；多工厂按原分配比例
 * （最大余数法凑整，合计严格等于 shortfall）。原分配全为 0 时全给第一行（主工厂）。
 */
export function distributeAllocationShortfall(
  quantities: number[],
  shortfall: number,
): number[] {
  if (quantities.length === 0 || shortfall <= 0) return quantities.map(() => 0)
  const total = quantities.reduce((s, q) => s + Math.max(0, q), 0)
  if (total <= 0) return quantities.map((_, i) => (i === 0 ? shortfall : 0))
  const exact = quantities.map((q) => (Math.max(0, q) / total) * shortfall)
  const base = exact.map((v) => Math.floor(v))
  let rest = shortfall - base.reduce((s, v) => s + v, 0)
  const order = exact
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i)
  for (const { i } of order) {
    if (rest <= 0) break
    base[i] += 1
    rest -= 1
  }
  return base
}

const SUB_STATUS_RANK: Record<string, number> = {
  draft: 0,
  issued: 1,
  in_production: 2,
  qc: 3,
  delivered: 4,
}
export const SUB_STATUS_LABELS: Record<string, string> = {
  draft: '草稿',
  issued: '已确认下发',
  in_production: '生产中',
  qc: '质检',
  delivered: '已交付',
  cancelled: '已取消',
}

/**
 * 子订单合并计划（纯逻辑）：
 * - 同供应商、同币种、分配涉及同一游戏（部件映射后重叠或同游戏名）→ 合并为一张；
 *   同部件分配套数相加，金额全行有单价时按单价重算。
 * - 同部件单价不同（含一单一价一单未填）默认不混算：保留两张、后单迁移并警告。
 * - 任一已交付不合并（数量已交付不能再往上加），只迁移并警告。
 * - 不同供应商/不同游戏/候选不唯一 → 不合并，只迁移到保留单。
 */
export function planSubContractMerge(
  targetSubs: MergeSubContract[],
  sourceSubs: MergeSubContract[],
  componentIdMap: Record<string, string>,
  componentProduct: Record<string, string>,
  /**
   * 套数相加部件的合并后总套数（componentId → 套数）。
   * 给了就把合并后仍未分配的套数全部分配到既有子订单（同一工厂；
   * 多工厂按原比例），未分配归零——后单没拆子订单时新增套数不再悬空。
   */
  combinedComponentSets?: Record<string, number>,
): SubContractMergePlan {
  const pairs: SubContractMergePair[] = []
  const migratedSourceIds: string[] = []
  const allocationTopUps: AllocationTopUp[] = []
  const warnings: string[] = []
  const lines: string[] = []
  // 目标子订单的当前合并后状态（多个后单子订单可并入同一张）
  const targetState = new Map(
    targetSubs
      .filter((s) => s.status !== 'cancelled')
      .map((s) => [s.id, { sub: s, items: s.items.map((i) => ({ ...i })), amount: s.amount, status: s.status, expectedDelivery: s.expectedDelivery }]),
  )
  const gamesOfSub = (items: MergeSubContractItem[], mapped: boolean) =>
    new Set(
      items
        .map((i) => componentProduct[mapped ? (componentIdMap[i.componentId] ?? i.componentId) : i.componentId])
        .filter(Boolean),
    )

  for (const src of sourceSubs) {
    if (src.status === 'cancelled') continue
    const srcItems = src.items.map((i) => ({
      ...i,
      componentId: componentIdMap[i.componentId] ?? i.componentId,
    }))
    const srcGames = gamesOfSub(src.items, true)
    const candidates = [...targetState.values()].filter(
      (t) => t.sub.supplierId === src.supplierId,
    )
    const scored = candidates
      .map((t) => {
        const overlap = srcItems.filter((i) =>
          t.items.some((ti) => ti.componentId === i.componentId),
        ).length
        const sameGame = [...gamesOfSub(t.items, false)].some((g) => srcGames.has(g))
        return { t, overlap, sameGame }
      })
      .filter((c) => c.overlap > 0 || c.sameGame)
      .sort((a, b) => b.overlap - a.overlap)

    const migrate = (reason: string) => {
      migratedSourceIds.push(src.id)
      lines.push(`子订单 ${src.code}（${src.supplierName ?? '供应商'}）不合并，迁移到保留单：${reason}`)
    }
    if (scored.length === 0) {
      migrate(
        candidates.length === 0
          ? '保留单没有同供应商子订单'
          : '与保留单同供应商子订单不是同一游戏/部件',
      )
      continue
    }
    if (scored.length > 1 && scored[0].overlap === scored[1].overlap && scored[0].overlap === 0) {
      warnings.push(
        `子订单 ${src.code} 同供应商同游戏候选不唯一，为免并错不自动合并，迁移后请人工核对`,
      )
      migrate('同供应商同游戏候选不唯一')
      continue
    }
    const { t } = scored[0]
    const tgt = t.sub
    if (tgt.currency !== src.currency) {
      warnings.push(`子订单 ${src.code} 与 ${tgt.code} 币种不同（${src.currency} / ${tgt.currency}），不合并、只迁移`)
      migrate('币种不同')
      continue
    }
    if (t.status === 'delivered' || src.status === 'delivered') {
      warnings.push(`子订单 ${src.code} 与 ${tgt.code} 有一张已交付，已交付数量不能再合并相加，不合并、只迁移`)
      migrate('有一张已交付')
      continue
    }
    // 同部件单价核对：不同（含一填一未填）默认不混算
    const priceConflicts: string[] = []
    for (const si of srcItems) {
      const ti = t.items.find((x) => x.componentId === si.componentId)
      if (ti && ti.unitPriceIncTax !== si.unitPriceIncTax) {
        priceConflicts.push(
          `${componentProduct[si.componentId] ?? si.componentId} 单价 ${ti.unitPriceIncTax ?? '未填'} vs ${si.unitPriceIncTax ?? '未填'}`,
        )
      }
    }
    if (priceConflicts.length > 0) {
      warnings.push(
        `子订单 ${src.code} 与 ${tgt.code} 同部件单价不同（${priceConflicts.join('；')}），默认不混算，保留两张、后单迁移，请核对单价后人工处理`,
      )
      migrate('同部件单价不同')
      continue
    }

    const mergedItems = t.items.map((i) => ({ ...i }))
    const qtyNotes: string[] = []
    for (const si of srcItems) {
      const ti = mergedItems.find((x) => x.componentId === si.componentId)
      if (ti) {
        qtyNotes.push(
          `${componentProduct[si.componentId] ?? '部件'} ${ti.allocatedQuantity} + ${si.allocatedQuantity} = ${ti.allocatedQuantity + si.allocatedQuantity} 套`,
        )
        ti.allocatedQuantity += si.allocatedQuantity
        if (si.notes && si.notes !== ti.notes)
          ti.notes = [ti.notes, si.notes].filter(Boolean).join('；')
      } else {
        mergedItems.push({ ...si })
        qtyNotes.push(`${componentProduct[si.componentId] ?? '部件'} 新增分配 ${si.allocatedQuantity} 套`)
      }
    }
    let amount: number | null
    if (mergedItems.every((i) => i.unitPriceIncTax != null)) {
      amount =
        Math.round(
          mergedItems.reduce((s, i) => s + i.allocatedQuantity * (i.unitPriceIncTax ?? 0), 0) * 100,
        ) / 100
    } else if (t.amount != null && src.amount != null) {
      amount = Math.round((t.amount + src.amount) * 100) / 100
    } else {
      amount = null
      warnings.push(`子订单 ${tgt.code} 合并后金额留空（有一张金额未填且分配行单价不全），请合并后核对补填`)
    }
    const status =
      (SUB_STATUS_RANK[src.status] ?? 0) > (SUB_STATUS_RANK[t.status] ?? 0)
        ? src.status
        : t.status
    const dates = [t.expectedDelivery, src.expectedDelivery].filter(Boolean) as string[]
    const expectedDelivery = dates.length ? dates.sort()[0] : null
    const note =
      `子订单合并：${src.code} 并入 ${tgt.code}（${src.supplierName ?? tgt.supplierName ?? '同供应商'}），` +
      `${qtyNotes.join('；')}；金额 ${t.amount ?? '—'} + ${src.amount ?? '—'} → ${amount ?? '留空待核对'} ${src.currency}；` +
      `状态保留「${SUB_STATUS_LABELS[status] ?? status}」` +
      (t.status !== src.status
        ? `（${SUB_STATUS_LABELS[t.status] ?? t.status} + ${SUB_STATUS_LABELS[src.status] ?? src.status}，确认记录保留）`
        : '') +
      `；合同草稿按合并后数量金额重新生成，${src.code} 作废留痕不可拆回`
    pairs.push({
      targetId: tgt.id,
      targetCode: tgt.code,
      sourceId: src.id,
      sourceCode: src.code,
      supplierName: src.supplierName ?? tgt.supplierName ?? '',
      mergedItems,
      amount,
      currency: src.currency,
      status,
      expectedDelivery,
      note,
    })
    lines.push(note)
    t.items = mergedItems
    t.amount = amount
    t.status = status
    t.expectedDelivery = expectedDelivery
  }

  // 合并套数相加后未分配补分配：后单没拆子订单（或只分配一部分）时，
  // 新增套数全部分配到保留单同部件既有子订单（同一工厂），未分配归零；
  // 多工厂按原分配比例分，清单逐张明示；已交付只警告不加量。
  for (const [componentId, sets] of Object.entries(combinedComponentSets ?? {})) {
    if (!(sets > 0)) continue
    const name = componentProduct[componentId] ?? '部件'
    type AllocEntry = {
      subId: string
      subCode: string
      supplierName: string
      status: string
      qty: number
      unitPriceIncTax: number | null
      pair: SubContractMergePair | null
    }
    const entries: AllocEntry[] = []
    for (const t of targetState.values())
      for (const i of t.items)
        if (i.componentId === componentId)
          entries.push({
            subId: t.sub.id,
            subCode: t.sub.code,
            supplierName: t.sub.supplierName ?? '供应商',
            status: t.status,
            qty: i.allocatedQuantity,
            unitPriceIncTax: i.unitPriceIncTax,
            pair: pairs.find((p) => p.targetId === t.sub.id) ?? null,
          })
    for (const src of sourceSubs) {
      if (src.status === 'cancelled' || !migratedSourceIds.includes(src.id)) continue
      for (const i of src.items)
        if ((componentIdMap[i.componentId] ?? i.componentId) === componentId)
          entries.push({
            subId: src.id,
            subCode: src.code,
            supplierName: src.supplierName ?? '供应商',
            status: src.status,
            qty: i.allocatedQuantity,
            unitPriceIncTax: i.unitPriceIncTax,
            pair: null,
          })
    }
    if (entries.length === 0) continue // 两单都没拆该部件，不凭空建子订单
    const allocated = entries.reduce((s, e) => s + e.qty, 0)
    const shortfall = sets - allocated
    if (shortfall === 0) continue
    if (shortfall < 0) {
      warnings.push(
        `${name} 合并后分配合计 ${allocated} 套超过订单 ${sets} 套，不自动减量，请人工核对分配`,
      )
      continue
    }
    if (entries.some((e) => e.status === 'delivered')) {
      warnings.push(
        `${name} 合并后还有 ${shortfall} 套未分配，但既有子订单已交付，不自动加量，请人工核对后新建子订单分配`,
      )
      continue
    }
    const shares = distributeAllocationShortfall(
      entries.map((e) => e.qty),
      shortfall,
    )
    const detail: string[] = []
    entries.forEach((e, idx) => {
      const add = shares[idx]
      if (add <= 0) return
      const to = e.qty + add
      allocationTopUps.push({
        subContractId: e.subId,
        subCode: e.subCode,
        supplierName: e.supplierName,
        componentId,
        from: e.qty,
        to,
        unitPriceIncTax: e.unitPriceIncTax,
        appliedViaPair: e.pair != null,
      })
      detail.push(`${e.subCode}（${e.supplierName}）${e.qty} → ${to} 套`)
      if (e.pair) {
        const item = e.pair.mergedItems.find((i) => i.componentId === componentId)
        if (item) item.allocatedQuantity = to
        // 金额随补分配重算：全行有单价按单价合计，否则按差额×单价调整
        if (e.pair.mergedItems.every((i) => i.unitPriceIncTax != null)) {
          e.pair.amount =
            Math.round(
              e.pair.mergedItems.reduce(
                (s, i) => s + i.allocatedQuantity * (i.unitPriceIncTax ?? 0),
                0,
              ) * 100,
            ) / 100
        } else if (e.pair.amount != null && e.unitPriceIncTax != null) {
          e.pair.amount = Math.round((e.pair.amount + add * e.unitPriceIncTax) * 100) / 100
        }
        const st = targetState.get(e.subId)
        if (st) {
          const ti = st.items.find((i) => i.componentId === componentId)
          if (ti) ti.allocatedQuantity = to
          st.amount = e.pair.amount
        }
      }
    })
    lines.push(
      entries.length === 1
        ? `${name} 合并后未分配 ${shortfall} 套全部分配到同一工厂子订单 ${detail.join('；')}，分配合计 = 合并后 ${sets} 套，未分配归零，金额按单价重算`
        : `${name} 合并后未分配 ${shortfall} 套按原分配比例补分配到多工厂子订单：${detail.join('；')}，分配合计 = 合并后 ${sets} 套，未分配归零，金额按单价重算`,
    )
  }
  return { pairs, migratedSourceIds, allocationTopUps, warnings, lines }
}

/** 合并后数量一致性修复计划（存量补救 + 展示口径，纯逻辑） */
export type MergedQtyComponent = {
  componentId: string
  productName: string | null
  sets: number
}
export type MergedQtySubAllocation = {
  itemId: string
  subContractId: string
  subCode: string
  status: string
  componentId: string
  allocatedQuantity: number
  unitPriceIncTax: number | null
}
export type MergedQtyPaper = {
  id: string
  code: string
  status: string
  componentId: string | null
  orderSets: number | null
  isStale: boolean
}
export type MergedQuantityRepairPlan = {
  subFixes: Array<{
    itemId: string
    subContractId: string
    subCode: string
    componentId: string
    from: number
    to: number
    unitPriceIncTax: number | null
  }>
  paperRefreshIds: string[]
  paperRefreshComponentIds: string[]
  warnings: string[]
  lines: string[]
}

/**
 * 检测合并保留单的子订单分配 / 订纸套数与订单部件套数是否一致：
 * - 未分配套数补分配到既有子订单使未分配归零：单张全补到订单套数，
 *   多工厂按原分配比例补；分配合计超过订单套数只警告不减量；
 * - 已交付子订单不自动改数量，只警告；
 * - 未取消订纸套数不一致或已过期 → 草稿/已确认可刷新，
 *   已下单只警告（已向供应商下单不能静默改量）；
 * - 已取消（作废留痕）订纸不参与修复，展示时标作废时数量。
 */
/**
 * 是否合并导致的订纸过期：作废留痕不算，卡牌规格变化等其他过期不算。
 * 横幅计数与一键修复入口只认这类，避免把 OG 等无关过期说成合并前套数。
 */
export function isMergeStalePaperOrder(input: {
  status: string
  isStale: boolean
  staleReason: string | null
}): boolean {
  if (!input.isStale || input.status === 'cancelled') return false
  const r = input.staleReason ?? ''
  return r.includes('已合并到') || r.includes('合并后') || r.includes('合并为')
}

export function planMergedQuantityRepair(input: {
  components: MergedQtyComponent[]
  subAllocations: MergedQtySubAllocation[]
  paperOrders: MergedQtyPaper[]
  /** 被合并后单包含的游戏名；给了就只修复这些游戏，其他游戏不动 */
  mergedProductNames?: string[]
}): MergedQuantityRepairPlan {
  const subFixes: MergedQuantityRepairPlan['subFixes'] = []
  const paperRefreshIds: string[] = []
  const paperRefreshComponentIds: string[] = []
  const warnings: string[] = []
  const lines: string[] = []
  const mergedNames = (input.mergedProductNames ?? [])
    .map((n) => n.trim().toLowerCase())
    .filter(Boolean)
  for (const comp of input.components) {
    if (!(comp.sets > 0)) continue
    // 只刷新合并相关游戏：OG 等未参与合并的游戏即使过期/套数不一致也不动
    if (
      mergedNames.length > 0 &&
      !mergedNames.includes((comp.productName ?? '').trim().toLowerCase())
    )
      continue
    const name = comp.productName ?? '部件'
    const allocs = input.subAllocations.filter(
      (a) => a.componentId === comp.componentId && a.status !== 'cancelled',
    )
    if (allocs.length >= 1) {
      const sum = allocs.reduce((s, a) => s + a.allocatedQuantity, 0)
      const shortfall = comp.sets - sum
      if (shortfall > 0) {
        if (allocs.some((a) => a.status === 'delivered')) {
          warnings.push(
            `${name} 还有 ${shortfall} 套未分配（分配合计 ${sum} / 订单 ${comp.sets} 套），但既有子订单已交付，不自动加量，请人工核对后新建子订单分配`,
          )
        } else {
          // 未分配全部分配到既有子订单：单张全补，多工厂按原比例补
          const shares = distributeAllocationShortfall(
            allocs.map((a) => a.allocatedQuantity),
            shortfall,
          )
          const detail: string[] = []
          allocs.forEach((a, idx) => {
            const add = shares[idx]
            if (add <= 0) return
            subFixes.push({
              itemId: a.itemId,
              subContractId: a.subContractId,
              subCode: a.subCode,
              componentId: comp.componentId,
              from: a.allocatedQuantity,
              to: a.allocatedQuantity + add,
              unitPriceIncTax: a.unitPriceIncTax,
            })
            detail.push(
              `子订单 ${a.subCode} 分配 ${a.allocatedQuantity} → ${a.allocatedQuantity + add} 套`,
            )
          })
          lines.push(
            allocs.length === 1
              ? `${name} 未分配 ${shortfall} 套全部分配到同一工厂子订单：${detail.join('；')}，未分配归零`
              : `${name} 未分配 ${shortfall} 套按原分配比例补分配到多工厂子订单：${detail.join('；')}，未分配归零`,
          )
        }
      } else if (shortfall < 0) {
        warnings.push(
          `${name} 有 ${allocs.length} 张子订单分配合计 ${sum} 套超过订单 ${comp.sets} 套，不自动减量，请人工核对分配`,
        )
      }
    }
    for (const po of input.paperOrders.filter(
      (p) => p.componentId === comp.componentId && p.status !== 'cancelled',
    )) {
      if (po.orderSets === comp.sets && !po.isStale) continue
      if (po.status === 'ordered') {
        warnings.push(
          `订纸工单 ${po.code}（${name}）已下单，套数 ${po.orderSets ?? '—'} 与订单 ${comp.sets} 套不一致，未自动改量，请与供应商核对后手工调整或新建工单`,
        )
      } else if (po.status === 'draft' || po.status === 'confirmed') {
        paperRefreshIds.push(po.id)
        if (!paperRefreshComponentIds.includes(comp.componentId))
          paperRefreshComponentIds.push(comp.componentId)
        lines.push(
          `订纸工单 ${po.code}（${name}）按合并后 ${comp.sets} 套刷新数量（原 ${po.orderSets ?? '—'} 套${po.isStale ? '，已过期' : ''}）`,
        )
      }
    }
  }
  return { subFixes, paperRefreshIds, paperRefreshComponentIds, warnings, lines }
}

/** 作废订纸展示口径：数量是作废时快照，不是合并后数量 */
export function paperOrderQuantityLabel(input: {
  status: string
  orderSets: number | null
  cardsPerSet: number | null
}): string | null {
  if (input.orderSets === null) return null
  const base = `${input.orderSets.toLocaleString()} 套 × ${input.cardsPerSet ?? 0} 张`
  return input.status === 'cancelled' ? `作废时数量 ${base}（已作废留痕，不代表合并后数量）` : base
}
