export const SAMPLE_STATUSES = ['pending','sampling','shipped','confirmed','void'] as const
export type SampleStatus = (typeof SAMPLE_STATUSES)[number]
export const SAMPLE_STATUS_LABELS: Record<SampleStatus,string> = {
  pending:'待打样', sampling:'打样中', shipped:'已寄出', confirmed:'客户确认', void:'作废',
}
export const SAMPLE_TYPES = ['physical','digital','preproduction'] as const
export type SampleType = (typeof SAMPLE_TYPES)[number]
export const SAMPLE_TYPE_LABELS: Record<SampleType,string> = {
  physical:'实物打样', digital:'电子样', preproduction:'产前样',
}
const FLOW: Record<SampleStatus, SampleStatus[]> = {
  pending:['sampling','void'], sampling:['shipped','void'],
  shipped:['confirmed','sampling','void'], confirmed:['sampling'], void:[],
}
export function canTransitionSample(from: SampleStatus, to: SampleStatus): boolean {
  return FLOW[from].includes(to)
}
export function isSampleIntent(text: string): boolean {
  return /打样单|做个样|打个样|样品单/.test(text)
}
export function samplePrefillHref(input:{customerName?:string|null;gameName?:string|null;quantity?:number|null;remark?:string|null}): string {
  const p = new URLSearchParams()
  if (input.customerName) p.set('customerName', input.customerName)
  if (input.gameName) p.set('gameName', input.gameName)
  if (input.quantity) p.set('quantity', String(input.quantity))
  if (input.remark) p.set('remark', input.remark)
  const q = p.toString()
  return `/sample-orders/new${q ? `?${q}` : ''}`
}
