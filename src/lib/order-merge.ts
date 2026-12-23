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
/** 合并后币种（币种冲突选定后为选定币种） */
currency: string
poNumber: string | null
expectedShipDate: string | null
notes: string | null
/** 问题清单：有问题不直接关闭合并，逐项交给用户选择处理方式 */
problems: MergeProblem[]
amountCalc: MergeAmountCalc | null
artworkActions: MergeArtworkAction[]
/** 每项选择的说明（写操作日志） */
resolutionSummary: string[]
}

/** 汇率（折人民币；CNY 恒为 1） */
export type ExchangeRateInfo = {
currency: string
rateToCny: number
rateDate: string
note?: string | null
}

/** 合并时当前版文件快照（图稿冲突比对用） */
export type MergeFileSnapshot = {
id: string
category: string
productName: string | null
componentId: string | null
componentLabel: string | null
componentType: string | null
fileName: string
version: number
isCurrent: boolean
versionStatus: string | null
sha256: string
sizeBytes: number
createdAt: string
versionGroupId: string
}

/** 用户在问题弹窗里的选择（结构化传服务端，服务端重新预览校验） */
export type MergeResolutions = {
currencyChoice?: 'target' | 'source' | 'custom'
customCurrency?: string
/** 指定币种无系统汇率时手填的折人民币汇率 */
manualRateToCny?: number | null
/** 金额为空的单补填金额（按该单原币种；明确确认 0 填 0） */
targetAmountFill?: number | null
sourceAmountFill?: number | null
/** 用户修改的合并后最终金额（确认值，日志标明手改） */
finalAmountOverride?: number | null
specChoices?: Record<string, 'target' | 'source' | 'separate'>
artworkChoices?: Record<string, 'target' | 'source' | 'both'>
shipDateChoice?: 'target' | 'source' | 'earlier'
poChoice?: 'target' | 'source' | 'both'
}

export type MergeSpecDiff = {
componentLabel: string
field: string
label: string
targetValue: string
sourceValue: string
}

export type MergeArtworkConflict = {
id: string
gameKey: string
productName: string
category: string
categoryLabel: string
componentLabel: string
targetFiles: MergeFileSnapshot[]
sourceFiles: MergeFileSnapshot[]
}

export type MergeArtworkAction = {
conflictId: string
choice: 'target' | 'source' | 'both'
productName: string
category: string
targetFileIds: string[]
sourceFileIds: string[]
note: string
}

export type MergeAmountCalc = {
currency: string
targetAmount: number
sourceAmount: number
targetConverted: number
sourceConverted: number
systemTotal: number
finalTotal: number
manualOverride: boolean
lines: string[]
ratesUsed: ExchangeRateInfo[]
}

export type MergeProblem = {
id: string
kind: 'hard' | 'currency' | 'amount' | 'spec' | 'artwork' | 'shipDate' | 'po' | 'warning'
title: string
detail: string
suggestion: string
/** 能否靠用户选择解决；false=必须先处理外部事项，确认禁用 */
resolvable: boolean
resolved: boolean
gameKey?: string
specDiffs?: MergeSpecDiff[]
artwork?: MergeArtworkConflict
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

/** 规格字段中文标签（与配件表单配置一致；未收录字段原样展示键名） */
export const MERGE_SPEC_FIELD_LABELS: Record<string, string> = {
type: '部件种类',
kindCode: '部件类型',
alias: '配件别名',
quantity: '每套数量',
shape: '形状',
sizeMm: '尺寸 (mm)',
customShapeNote: '异形说明',
paperType: '纸张类型',
paperWeight: '克重 (gsm)',
thicknessMm: '厚度 (mm)',
colorMode: '印刷色',
cardBackMode: '卡牌背面',
spotColorCount: '专色数（每面）',
finish: '表面工艺',
roundedCorner: '圆角',
cornerRadiusMm: '圆角半径',
independentPack: '是否独立包装',
packType: '包装方式',
cardsPerPack: '每包数量',
remark: '工艺/质量备注',
boxType: '盒型',
outerSizeMm: '外尺寸 (mm)',
innerSizeMm: '内尺寸 (mm)',
outerPaper: '外纸',
innerCardboard: '芯纸/灰板',
tinThicknessMm: '铁皮厚度 (mm)',
tinPrintMethod: '印刷方式',
kindLabel: '部件名称',
fold: '折法',
pages: '页数',
hasInsert: '是否有内托',
sku: 'SKU',
}

const SPEC_VALUE_LABELS: Record<string, string> = {
same: '同一背面（通用牌背）',
different: '不同背面',
rect: '矩形',
square: '正方形',
round: '圆形',
custom: '异形',
card: '卡牌',
box: '盒子',
}

export function formatMergeSpecValue(v: unknown): string {
if (v == null || v === '') return '（未填）'
if (typeof v === 'boolean') return v ? '是' : '否'
if (typeof v === 'object') return JSON.stringify(v)
const s = String(v)
return SPEC_VALUE_LABELS[s] ?? s
}

function componentLabelOf(it: MergeItem): string {
const alias = it.alias?.trim()
if (alias) return alias
const vAlias = typeof it.values?.alias === 'string' ? it.values.alias.trim() : ''
if (vAlias) return vAlias
return SPEC_VALUE_LABELS[it.type] ?? it.type
}

/** 两部件配对：种类+类型+别名优先，其次同种类 */
function pairItems(
targetItems: MergeItem[],
sourceItems: MergeItem[],
): Array<{ target: MergeItem | null; source: MergeItem | null }> {
const pool = [...targetItems]
const pairs: Array<{ target: MergeItem | null; source: MergeItem | null }> = []
for (const s of sourceItems) {
let idx = pool.findIndex(
(t) => t.type === s.type && (t.kindCode ?? null) === (s.kindCode ?? null) && (t.alias ?? null) === (s.alias ?? null),
)
if (idx < 0) idx = pool.findIndex((t) => t.type === s.type && (t.kindCode ?? null) === (s.kindCode ?? null))
if (idx < 0) idx = pool.findIndex((t) => t.type === s.type)
if (idx >= 0) pairs.push({ target: pool.splice(idx, 1)[0], source: s })
else pairs.push({ target: null, source: s })
}
for (const t of pool) pairs.push({ target: t, source: null })
return pairs
}

/** 同一游戏规格逐字段差异（供弹窗差异表） */
export function diffGameSpec(
targetItems: MergeItem[],
sourceItems: MergeItem[],
): MergeSpecDiff[] {
const diffs: MergeSpecDiff[] = []
for (const { target: t, source: s } of pairItems(targetItems, sourceItems)) {
if (!t || !s) {
const only = (t ?? s)!
diffs.push({
componentLabel: componentLabelOf(only),
field: '__component__',
label: '部件构成',
targetValue: t ? `有「${componentLabelOf(t)}」` : '无此部件',
sourceValue: s ? `有「${componentLabelOf(s)}」` : '无此部件',
})
continue
}
const label = componentLabelOf(t)
const fields: Array<[string, unknown, unknown]> = [
['type', t.type, s.type],
['kindCode', t.kindCode ?? null, s.kindCode ?? null],
['alias', t.alias ?? null, s.alias ?? null],
]
const valueKeys = new Set([
...Object.keys(t.values ?? {}),
...Object.keys(s.values ?? {}),
])
valueKeys.delete('alias')
for (const k of [...valueKeys].sort())
fields.push([k, t.values?.[k] ?? null, s.values?.[k] ?? null])
for (const [field, tv, sv] of fields) {
if (JSON.stringify(tv) === JSON.stringify(sv)) continue
diffs.push({
componentLabel: label,
field,
label: MERGE_SPEC_FIELD_LABELS[field] ?? field,
targetValue: formatMergeSpecValue(tv),
sourceValue: formatMergeSpecValue(sv),
})
}
}
return diffs
}

export const MERGE_FILE_CATEGORY_LABELS: Record<string, string> = {
artwork: '印刷稿件',
die: '刀模',
sample_photo: '打样稿件',
customer_confirm: '客户确认',
contract: '合同',
other: '其他',
}

const ARTWORK_CONFLICT_CATEGORIES = new Set([
'artwork',
'die',
'sample_photo',
'customer_confirm',
])

/**
 * 同一游戏同部件同类别当前版文件哈希比对：
 * 两边都有当前版且哈希集合不同 → 冲突，交给用户选择用哪版。
 */
export function detectArtworkConflicts(
targetFiles: MergeFileSnapshot[],
sourceFiles: MergeFileSnapshot[],
sharedGameKeys: Set<string>,
): MergeArtworkConflict[] {
const groupOf = (f: MergeFileSnapshot) => {
const gameKey = f.productName?.trim() ? normalizeProductName(f.productName) : ''
const compKey = `${f.componentType ?? ''}|${(f.componentLabel ?? '').trim().toLowerCase()}`
return { gameKey, key: `${gameKey}|${compKey}|${f.category}` }
}
const groups = new Map<
string,
{ gameKey: string; target: MergeFileSnapshot[]; source: MergeFileSnapshot[] }
>()
const add = (files: MergeFileSnapshot[], side: 'target' | 'source') => {
for (const f of files) {
if (!f.isCurrent || !ARTWORK_CONFLICT_CATEGORIES.has(f.category)) continue
const { gameKey, key } = groupOf(f)
if (!gameKey || !sharedGameKeys.has(gameKey)) continue
const g = groups.get(key) ?? { gameKey, target: [], source: [] }
g[side].push(f)
groups.set(key, g)
}
}
add(targetFiles, 'target')
add(sourceFiles, 'source')
const conflicts: MergeArtworkConflict[] = []
for (const [key, g] of groups) {
if (g.target.length === 0 || g.source.length === 0) continue
const tHashes = new Set(g.target.map((f) => f.sha256))
const sHashes = new Set(g.source.map((f) => f.sha256))
const same =
tHashes.size === sHashes.size && [...tHashes].every((h) => sHashes.has(h))
if (same) continue
const sample = g.target[0]
conflicts.push({
id: `artwork:${key}`,
gameKey: g.gameKey,
productName: sample.productName ?? '（未命名游戏）',
category: sample.category,
categoryLabel: MERGE_FILE_CATEGORY_LABELS[sample.category] ?? sample.category,
componentLabel: sample.componentLabel ?? sample.componentType ?? '部件',
targetFiles: g.target,
sourceFiles: g.source,
})
}
return conflicts.sort((a, b) => a.id.localeCompare(b.id))
}

function round2(n: number): number {
return Math.round(n * 100) / 100
}

/** 按折人民币汇率换算金额（CNY 恒为 1） */
export function convertMergeAmount(
amount: number,
from: string,
to: string,
rates: Map<string, ExchangeRateInfo>,
): number | null {
if (from === to) return round2(amount)
const rf = from === 'CNY' ? 1 : rates.get(from)?.rateToCny
const rt = to === 'CNY' ? 1 : rates.get(to)?.rateToCny
if (!rf || !rt || rf <= 0 || rt <= 0) return null
return round2((amount * rf) / rt)
}

export function planOrderMerge(
target: MergeOrderSnapshot,
source: MergeOrderSnapshot,
opts: {
combineSameGame: boolean
downstream: MergeDownstream
resolutions?: MergeResolutions
exchangeRates?: ExchangeRateInfo[]
targetFiles?: MergeFileSnapshot[]
sourceFiles?: MergeFileSnapshot[]
},
): OrderMergePlan {
const blockers: string[] = []
const warnings: string[] = []
const problems: MergeProblem[] = []
const resolutionSummary: string[] = []
const d = opts.downstream
const res: MergeResolutions = opts.resolutions ?? {}
const hard = (id: string, title: string, suggestion: string) => {
blockers.push(title)
problems.push({ id, kind: 'hard', title, detail: title, suggestion, resolvable: false, resolved: false })
}

if (target.id === source.id)
hard('hard:self', '不能把订单与它自己合并', '请选择同一客人的另一张订单。')
if (target.customerId !== source.customerId)
hard(
'hard:customer',
'两个订单不是同一个客人，不能合并',
'合并只适用于同一客人漏下又补下的两单；如客户录错，请先在订单里更正客户再合并。',
)
for (const o of [target, source]) {
if (o.status === 'merged')
hard(`hard:merged:${o.code}`, `${o.code} 已经合并到其他订单，不能再合并`, '请打开它合并到的保留单，在保留单上继续操作。')
else if (!MERGEABLE_STATUSES.has(o.status))
hard(
`hard:status:${o.code}`,
`${o.code} 当前状态不允许合并（已出货/已收款/已取消/已归档的订单不能合并）`,
'已进入出货/收款阶段的订单请不要合并；如确需调整，请先处理发货/收款状态后再议。',
)
}
if (d.shipments > 0)
hard('hard:shipments', '已有发货批次，不能合并', '请先处理已有发货批次（作废或完成出货登记）后再议合并。')
if (d.invoices > 0)
hard('hard:invoices', '已开票，不能合并', '已开票订单金额已锁定，请先处理发票/报关确认后再议合并。')
if (d.paymentAllocations > 0)
hard('hard:payments', '已有付款核销分配到订单，不能合并', '请先撤销付款核销分配，再合并。')

// ── 币种 / 金额：有问题交给用户选择，不直接关闭合并 ──
const rates = new Map((opts.exchangeRates ?? []).map((r) => [r.currency, r]))
const currencyDiff = target.currency !== source.currency
let chosenCurrency = target.currency
if (res.currencyChoice === 'source') chosenCurrency = source.currency
else if (res.currencyChoice === 'custom')
chosenCurrency = (res.customCurrency ?? '').trim().toUpperCase() || target.currency
else if (res.currencyChoice === 'target') chosenCurrency = target.currency
if (
res.manualRateToCny != null &&
res.manualRateToCny > 0 &&
chosenCurrency !== 'CNY' &&
!rates.has(chosenCurrency)
) {
rates.set(chosenCurrency, {
currency: chosenCurrency,
rateToCny: res.manualRateToCny,
rateDate: '手填',
note: '用户手填汇率',
})
}
const targetAmount = target.totalAmount ?? res.targetAmountFill ?? null
const sourceAmount = source.totalAmount ?? res.sourceAmountFill ?? null
const amountFillsValid =
(res.targetAmountFill == null || (Number.isFinite(res.targetAmountFill) && res.targetAmountFill >= 0)) &&
(res.sourceAmountFill == null || (Number.isFinite(res.sourceAmountFill) && res.sourceAmountFill >= 0))
let amountCalc: MergeAmountCalc | null = null
let totalAmount: number | null = null
const currencyResolved =
!currencyDiff ||
(res.currencyChoice != null &&
(res.currencyChoice !== 'custom' ||
/^[A-Z]{3}$/.test((res.customCurrency ?? '').trim().toUpperCase())))
if (currencyDiff) {
problems.push({
id: 'currency',
kind: 'currency',
title: `币种不同（保留单 ${target.currency} / 后单 ${source.currency}）`,
detail: `两个订单币种不同（${target.currency} / ${source.currency}），金额不能直接相加。`,
suggestion: `请选择合并币种：以保留单币种 ${target.currency}、以后单币种 ${source.currency}、或指定其他币种合并；系统按最新汇率重新计算金额，算好的金额请核实，可修改后保存。`,
resolvable: true,
resolved: currencyResolved,
})
if (!currencyResolved)
blockers.push(`币种不同（${target.currency} / ${source.currency}）：请在弹窗选择合并币种`)
}
const blankSides: string[] = []
if (target.totalAmount == null && res.targetAmountFill == null) blankSides.push(target.code)
if (source.totalAmount == null && res.sourceAmountFill == null) blankSides.push(source.code)
if (blankSides.length > 0 || !amountFillsValid) {
problems.push({
id: 'amount-blank',
kind: 'amount',
title: `金额为空（${blankSides.join('、') || '补填金额不合法'}）`,
detail: '有一单金额为空，系统无法替你计算这部分金额。',
suggestion: '请在弹窗补填该单金额（按该单原币种填），或明确确认金额为 0。',
resolvable: true,
resolved: false,
})
blockers.push('金额为空：请在弹窗补填金额或确认 0')
}
if (
res.finalAmountOverride != null &&
(!Number.isFinite(res.finalAmountOverride) || res.finalAmountOverride < 0)
) {
blockers.push('合并后金额不合法：请输入不小于 0 的金额')
problems.push({
id: 'amount-override-invalid',
kind: 'amount',
title: '合并后金额不合法',
detail: '手改的合并后金额必须是不小于 0 的数字。',
suggestion: '请修正金额，或恢复系统计算。',
resolvable: true,
resolved: false,
})
}
if (currencyResolved && targetAmount != null && sourceAmount != null && amountFillsValid) {
const tConv = convertMergeAmount(targetAmount, target.currency, chosenCurrency, rates)
const sConv = convertMergeAmount(sourceAmount, source.currency, chosenCurrency, rates)
if (tConv == null || sConv == null) {
const missing = [target.currency, source.currency, chosenCurrency].filter(
(c) => c !== 'CNY' && !rates.has(c),
)
problems.push({
id: 'currency-rate-missing',
kind: 'currency',
title: `缺少汇率（${[...new Set(missing)].join('、')}）`,
detail: '系统汇率表里没有所需币种的汇率，无法重新计算金额。',
suggestion: '请手填该币种折人民币汇率，或先到汇率维护里补汇率再合并。',
resolvable: true,
resolved: false,
})
blockers.push(`缺少汇率（${[...new Set(missing)].join('、')}）：请手填汇率或先维护汇率`)
} else {
const systemTotal = round2(tConv + sConv)
const manualOverride =
res.finalAmountOverride != null &&
Number.isFinite(res.finalAmountOverride) &&
res.finalAmountOverride >= 0 &&
round2(res.finalAmountOverride) !== systemTotal
const finalTotal =
res.finalAmountOverride != null &&
Number.isFinite(res.finalAmountOverride) &&
res.finalAmountOverride >= 0
? round2(res.finalAmountOverride)
: systemTotal
const ratesUsed = [target.currency, source.currency, chosenCurrency]
.filter((c, i, a) => c !== 'CNY' && a.indexOf(c) === i)
.map((c) => rates.get(c))
.filter((r): r is ExchangeRateInfo => r != null)
const lines = [
`${target.code} ${target.currency} ${targetAmount} → ${chosenCurrency} ${tConv}`,
`${source.code} ${source.currency} ${sourceAmount} → ${chosenCurrency} ${sConv}`,
`系统计算合并后金额 ${chosenCurrency} ${systemTotal}` +
(manualOverride ? `，用户手改为 ${chosenCurrency} ${finalTotal}` : ''),
...ratesUsed.map(
(r) => `汇率 1 ${r.currency} = ${r.rateToCny} CNY（${r.note ?? '汇率表'} · ${r.rateDate}）`,
),
]
amountCalc = {
currency: chosenCurrency,
targetAmount,
sourceAmount,
targetConverted: tConv,
sourceConverted: sConv,
systemTotal,
finalTotal,
manualOverride,
lines,
ratesUsed,
}
totalAmount = finalTotal
if (currencyDiff || res.currencyChoice || res.targetAmountFill != null || res.sourceAmountFill != null || manualOverride)
resolutionSummary.push(
`币种/金额：以 ${chosenCurrency} 合并；${lines.join('；')}` +
(target.totalAmount == null ? `；${target.code} 金额补填 ${targetAmount} ${target.currency}` : '') +
(source.totalAmount == null ? `；${source.code} 金额补填 ${sourceAmount} ${source.currency}` : ''),
)
}
}

// ── 游戏 / 规格 / 图稿冲突 ──
const targetGames = gamesOf(target.items)
const sourceGames = gamesOf(source.items)
const sharedGameKeys = new Set(
[...sourceGames.keys()].filter((k) => targetGames.has(k) && !k.startsWith('__solo__:')),
)
const artworkConflicts = detectArtworkConflicts(
opts.targetFiles ?? [],
opts.sourceFiles ?? [],
sharedGameKeys,
)
const artworkActions: MergeArtworkAction[] = []
for (const conflict of artworkConflicts) {
const choice = res.artworkChoices?.[conflict.id]
const targetConfirmed = conflict.targetFiles.some(
(f) => (f.versionStatus ?? 'confirmed') === 'confirmed',
)
const sourceConfirmed = conflict.sourceFiles.some(
(f) => (f.versionStatus ?? 'confirmed') === 'confirmed',
)
problems.push({
id: conflict.id,
kind: 'artwork',
title: `同一产品${conflict.categoryLabel}不一样（${conflict.productName} · ${conflict.componentLabel}）`,
detail: `保留单当前版 ${conflict.targetFiles.map((f) => `${f.fileName} v${f.version}`).join('、')} 与后单当前版 ${conflict.sourceFiles.map((f) => `${f.fileName} v${f.version}`).join('、')} 文件哈希不同。`,
suggestion:
targetConfirmed && !sourceConfirmed
? '保留单是客户已确认生产版，一般以它为准；后单图稿未确认，先让客户确认再选它。'
: '请选择用哪一版生产；未选中的进版本链作历史版，不删除。选后单图稿设为当前版时，如未客户确认，需客户确认后才能锁为生产版。',
resolvable: true,
resolved: choice != null,
gameKey: conflict.gameKey,
artwork: conflict,
})
if (!choice)
blockers.push(
`同一产品${conflict.categoryLabel}不一样（${conflict.productName} · ${conflict.componentLabel}）：请在弹窗选择用哪一版`,
)
else {
const note =
choice === 'target'
? `用保留单${conflict.categoryLabel}，后单文件进版本链作历史版（不设当前版、不删除）`
: choice === 'source'
? `用后单${conflict.categoryLabel}设为当前版，保留单文件进版本链作历史版` +
(sourceConfirmed
? ''
: '；后单图稿未客户确认，需客户确认后才能锁为生产版，子订单已锁定版本不自动更换')
: `两版${conflict.categoryLabel}都保留，产品分两行分别生产`
artworkActions.push({
conflictId: conflict.id,
choice,
productName: conflict.productName,
category: conflict.category,
targetFileIds: conflict.targetFiles.map((f) => f.id),
sourceFileIds: conflict.sourceFiles.map((f) => f.id),
note,
})
resolutionSummary.push(
`图稿冲突（${conflict.productName} · ${conflict.componentLabel} · ${conflict.categoryLabel}）：${note}`,
)
}
}
// 选择失效校验：弹窗打开后数据变化，选择指向已不存在的冲突
for (const id of Object.keys(res.artworkChoices ?? {})) {
if (!artworkConflicts.some((c) => c.id === id)) {
blockers.push('图稿选择已失效：文件已变化，请刷新合并预览重新选择（两单未做任何改动）')
problems.push({
id: `stale:${id}`,
kind: 'artwork',
title: '图稿选择已失效',
detail: '弹窗打开后文件已变化，原选择对应的冲突已不存在。',
suggestion: '请刷新合并预览，按最新文件重新选择。',
resolvable: true,
resolved: false,
})
}
}
const gamesWithArtworkBoth = new Set(
artworkActions.filter((a) => a.choice === 'both').map((a) => {
const c = artworkConflicts.find((x) => x.id === a.conflictId)
return c?.gameKey ?? ''
}),
)

const games: MergeGameLine[] = []
const mergedItems: MergeItem[] = target.items.map((i) => ({ ...i }))
const componentIdMap: Record<string, string> = {}
const usedIds = new Set(mergedItems.map((i) => i.id))
const usedGroups = new Set(
mergedItems.map((i) => i.productGroup).filter(Boolean) as string[],
)
const specConflictKeys = new Set<string>()

for (const [key, sg] of sourceGames) {
const tg = targetGames.get(key)
const sourceSets = groupSets(sg.items)
if (!tg) {
games.push({
productName: sg.name,
targetSets: null,
sourceSets,
mode: 'added',
note: `后单游戏并入${sourceSets ? `（${sourceSets} 套）` : ''}`,
})
} else {
const specSame = sameSpec(tg.items, sg.items)
const specChoice = res.specChoices?.[key]
if (!specSame) {
specConflictKeys.add(key)
const diffs = diffGameSpec(tg.items, sg.items)
problems.push({
id: `spec:${key}`,
kind: 'spec',
title: `同一产品规格不一致（${sg.name}）`,
detail: `两单「${sg.name}」规格有 ${diffs.length} 处不同，不能直接套数相加。`,
suggestion:
'先确认以哪一版规格生产，再选以保留单为准、以以后单为准套数相加，或保留两行分别生产；被覆盖规格作废留痕，订纸工单按选定规格刷新。',
resolvable: true,
resolved: specChoice != null,
gameKey: key,
specDiffs: diffs,
})
if (!specChoice)
blockers.push(`同一产品规格不一致（${sg.name}）：请在弹窗选择处理方式`)
}
const forceSeparateByArtwork = gamesWithArtworkBoth.has(key)
const combine =
!forceSeparateByArtwork &&
(specSame
? opts.combineSameGame
: specChoice === 'target' || specChoice === 'source')
if (combine) {
const targetSets = groupSets(tg.items)
const useSourceSpec = !specSame && specChoice === 'source'
games.push({
productName: sg.name,
targetSets,
sourceSets,
mode: 'combined',
note: specSame
? `同游戏同规格，套数相加：${targetSets ?? '?'} + ${sourceSets ?? '?'} = ${(targetSets ?? 0) + (sourceSets ?? 0)} 套（卡牌张/套不变）`
: `同游戏规格不一致，按选择以${useSourceSpec ? '后单' : '保留单'}规格为准套数相加：${targetSets ?? '?'} + ${sourceSets ?? '?'} = ${(targetSets ?? 0) + (sourceSets ?? 0)} 套，被覆盖规格作废留痕`,
})
if (!specSame)
resolutionSummary.push(
`规格冲突（${sg.name}）：以${useSourceSpec ? '后单' : '保留单'}规格为准套数相加；差异 ${diffGameSpec(tg.items, sg.items)
.map((x) => `${x.componentLabel} ${x.label} ${x.targetValue} vs ${x.sourceValue}`)
.join('；')}`,
)
for (const { target: tItem, source: sItem } of pairItems(tg.items, sg.items)) {
if (tItem && sItem) {
const merged = mergedItems.find((i) => i.id === tItem.id)!
if (useSourceSpec) {
merged.type = sItem.type
merged.kindCode = sItem.kindCode ?? null
merged.alias = sItem.alias ?? null
merged.values = sItem.values ? { ...sItem.values } : sItem.values
merged.supplierId = sItem.supplierId ?? null
}
merged.productSets =
(merged.productSets ?? targetSets ?? 0) + (sItem.productSets ?? sourceSets ?? 0)
componentIdMap[sItem.id] = tItem.id
} else if (sItem) {
// 后单独有部件：并入保留单（不因规格选择丢失）
const item: MergeItem = { ...sItem, mergedFromOrderCode: source.code }
if (usedIds.has(item.id)) {
const newId = `${item.id}__${source.code}`
componentIdMap[sItem.id] = newId
item.id = newId
} else componentIdMap[sItem.id] = item.id
usedIds.add(item.id)
mergedItems.push(item)
}
}
continue
}
games.push({
productName: sg.name,
targetSets: groupSets(tg.items),
sourceSets,
mode: 'separate',
note: forceSeparateByArtwork
? '图稿选择两版都保留，产品分两行分别生产并标明来源订单'
: !specSame
? specChoice === 'separate'
? '同游戏规格不一致，按选择保留两行分别生产并标明来源订单'
: '同游戏但规格不同，待选择处理方式（默认保留两行并标明来源订单）'
: '同游戏同规格，按你的选择保留两行并标明来源订单',
})
if (!specSame && specChoice === 'separate')
resolutionSummary.push(`规格冲突（${sg.name}）：保留两行分别生产，套数不相加`)
}
// 并入后单部件：组 id / 部件 id 与目标冲突时换新 id 并记录映射
const groupRemap = new Map<string, string>()
for (const sItem of sg.items) {
const item: MergeItem = { ...sItem, mergedFromOrderCode: source.code }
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
for (const key of Object.keys(res.specChoices ?? {})) {
if (!specConflictKeys.has(key)) {
blockers.push('规格选择已失效：产品规格已变化，请刷新合并预览重新选择（两单未做任何改动）')
problems.push({
id: `stale-spec:${key}`,
kind: 'spec',
title: '规格选择已失效',
detail: '弹窗打开后产品规格已变化，原选择对应的冲突已不存在。',
suggestion: '请刷新合并预览，按最新规格重新选择。',
resolvable: true,
resolved: false,
gameKey: key,
})
}
}

// ── 下游警告（不阻止，但弹窗明示，确认即按说明处理） ──
const warn = (id: string, title: string, suggestion: string) => {
warnings.push(title)
problems.push({ id, kind: 'warning', title, detail: title, suggestion, resolvable: false, resolved: true })
}
if (d.subContracts > 0)
warn(
'warn:subcontracts',
`后单已有 ${d.subContracts} 个子订单，确认后同供应商同游戏的合并为一张、其余迁移到保留单`,
'同供应商、同币种、同游戏且单价一致未交付的子订单合并；单价不同/币种不同/已交付的只迁移不混算，清单逐张明示。',
)
if (d.paperOrders > 0)
warn('warn:paper', `后单已有 ${d.paperOrders} 张订纸工单关联，确认后一并迁移`, '订纸工单随合并迁移并按合并后套数/选定规格刷新。')
if (d.files > 0)
warn(
'warn:files',
`后单 ${d.files} 份文稿将迁移到保留单（按游戏/部件归属不变）`,
'同游戏同部件图稿不一致的已在上方逐项选择；其余文稿按原归属迁移。',
)

// 同部件两单都有未取消订纸工单（套数相加映射到同一部件）：
// 唯一索引只允许一张，执行时保留单工单标过期刷新、后单工单作废留痕。
const targetPaperComps = new Set(d.targetPaperComponentIds ?? [])
const paperConflicts = (d.sourcePaperComponentIds ?? []).filter((cid) =>
targetPaperComps.has(componentIdMap[cid] ?? cid),
)
if (paperConflicts.length > 0)
warn(
'warn:paper-conflict',
`两单同部件都有订纸工单（${paperConflicts.length} 张冲突）：合并为保留单一张汇总工单、标过期按合并后总套数刷新数量，另一张作废留痕（不删）说明来源，请合并后核对订纸数量`,
'确认合并即按此处理；已下单订纸不静默改量，只标过期警告与供应商核对。',
)

// ── 交期 / PO / 备注不一致 ──
const dates = [target.expectedShipDate, source.expectedShipDate].filter(
Boolean,
) as string[]
const earlierDate = dates.length ? [...dates].sort()[0] : null
let expectedShipDate = earlierDate
if (
target.expectedShipDate &&
source.expectedShipDate &&
target.expectedShipDate !== source.expectedShipDate
) {
if (res.shipDateChoice === 'target') expectedShipDate = target.expectedShipDate
else if (res.shipDateChoice === 'source') expectedShipDate = source.expectedShipDate
problems.push({
id: 'ship-date',
kind: 'shipDate',
title: `交期不同（保留单 ${target.expectedShipDate} / 后单 ${source.expectedShipDate}）`,
detail: `两单预计出货日期不同，默认取较早的 ${earlierDate}。`,
suggestion: '请选择合并后交期：较早日期、保留单日期或后单日期。',
resolvable: true,
resolved: res.shipDateChoice != null,
})
warnings.push(
`两单交期不同（${target.expectedShipDate} / ${source.expectedShipDate}），取 ${expectedShipDate}，请核对`,
)
if (res.shipDateChoice)
resolutionSummary.push(`交期：两单 ${target.expectedShipDate} / ${source.expectedShipDate}，选择 ${expectedShipDate}`)
}
let poNumber = target.poNumber ?? null
if (target.poNumber && source.poNumber && target.poNumber !== source.poNumber) {
if (res.poChoice === 'source') poNumber = source.poNumber
problems.push({
id: 'po',
kind: 'po',
title: `PO 号不同（保留单 ${target.poNumber} / 后单 ${source.poNumber}）`,
detail: '两单 PO 号不同，合并后只能保留一个主 PO 号。',
suggestion: '请选择保留哪个 PO 号；另一个会写进备注留痕，不丢失。',
resolvable: true,
resolved: res.poChoice != null,
})
if (res.poChoice)
resolutionSummary.push(`PO 号：两单 ${target.poNumber} / ${source.poNumber}，选择保留 ${poNumber}，另一个备注留痕`)
} else if (!poNumber && source.poNumber) poNumber = source.poNumber
const noteParts = [target.notes?.trim()].filter(Boolean) as string[]
const sourceNote = [
source.poNumber && source.poNumber !== poNumber ? `PO ${source.poNumber}` : null,
target.poNumber && target.poNumber !== poNumber ? `原保留单 PO ${target.poNumber}` : null,
source.notes?.trim() || null,
]
.filter(Boolean)
.join('；')
noteParts.push('【合并 ' + source.code + '】' + (sourceNote || '后单并入本单'))
if (resolutionSummary.length > 0)
noteParts.push('【合并问题处理】' + resolutionSummary.join('；'))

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
currency: chosenCurrency,
poNumber,
expectedShipDate,
notes: noteParts.join('\n'),
problems,
amountCalc,
artworkActions,
resolutionSummary,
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
