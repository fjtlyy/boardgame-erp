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
warnings.push(`后单已有 ${d.subContracts} 个子订单，确认后一并迁移到保留单`)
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
