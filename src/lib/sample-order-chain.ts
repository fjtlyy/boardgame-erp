/** 打样单变更链条纯逻辑：全字段 diff（卡尺寸/盒样式/印刷方式/稿件/材质表面/数量费用交期状态） */
export type SampleChange = { field: string; label: string; before: unknown; after: unknown }
export const SAMPLE_REVISION_KIND_LABELS: Record<string,string> = {
  created:'原始版创建', updated:'数据调整', status:'状态变更',
  customer_confirmed:'客户确认', converted:'转正式订单', file_changed:'稿件调整',
}
export const SAMPLE_FIELD_LABELS: Record<string,string> = {
  customerName:'客户', gameName:'游戏名称', componentName:'配件', quantity:'数量',
  sampleType:'打样类型', feeCents:'费用(分)', currency:'币种', dueDate:'交期', status:'状态',
  artworkFileId:'印刷稿件', sampleFileId:'打样稿件', artworkFileName:'印刷稿件文件', sampleFileName:'打样稿件文件',
  remark:'备注', specText:'规格说明', convertedOrderId:'转正式订单',
}
const VALUE_LABELS: Record<string,string> = {
  size:'尺寸', cardSize:'卡牌尺寸', boxSize:'盒子尺寸', boxStyle:'盒子样式', style:'样式',
  printMethod:'印刷方式', colorMode:'印刷色数', material:'材质', grammage:'克重', surface:'表面处理',
  finish:'表面处理', quantity:'数量', cardsPerSet:'每套张数', cardBackMode:'卡牌背面', specText:'规格',
}
function fmt(v: unknown): string {
  if (v === null || v === undefined || v === '') return '（空）'
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}
export function formatSampleValue(v: unknown): string { return fmt(v) }
function flatten(data: Record<string,unknown>): Map<string,{label:string;value:unknown}> {
  const out = new Map<string,{label:string;value:unknown}>()
  for (const [k,v] of Object.entries(data)) {
    if (k === 'components' || k === 'id' || k === 'code' || k === 'createdAt' || k === 'updatedAt') continue
    out.set(k, { label: SAMPLE_FIELD_LABELS[k] ?? k, value: v ?? null })
  }
  const comps = Array.isArray(data.components) ? data.components as Array<Record<string,unknown>> : []
  comps.forEach((c,i) => {
    const name = String(c.alias ?? c.accessoryCode ?? c.type ?? `配件${i+1}`)
    const values = (c.values && typeof c.values === 'object') ? c.values as Record<string,unknown> : {}
    const keys = Object.keys(values)
    if (!keys.length) out.set(`components.${i}`, { label:`${name}·规格`, value:null })
    for (const k of keys) out.set(`components.${name}.${k}`, { label:`${name}·${VALUE_LABELS[k] ?? k}`, value: values[k] ?? null })
  })
  return out
}
/** 前后快照全字段 diff；配件按名称+字段展开，卡尺寸/盒样式等逐项可见 */
export function diffSampleData(before: Record<string,unknown>|null, after: Record<string,unknown>): SampleChange[] {
  const b = before ? flatten(before) : new Map()
  const a = flatten(after)
  const changes: SampleChange[] = []
  for (const key of new Set([...b.keys(), ...a.keys()])) {
    const bv = b.get(key)?.value ?? null, av = a.get(key)?.value ?? null
    if (JSON.stringify(bv) !== JSON.stringify(av))
      changes.push({ field:key, label:(a.get(key) ?? b.get(key))!.label, before:bv, after:av })
  }
  return changes
}
export function sampleRevisionKindFor(changes: SampleChange[]): string {
  if (changes.length && changes.every(c => /FileId$|FileName$/.test(c.field))) return 'file_changed'
  return 'updated'
}
