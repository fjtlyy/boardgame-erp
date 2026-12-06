export type SupplierCategory =
  | 'printing'
  | 'plastic'
  | 'wood'
  | 'metal'
  | 'paper'
  | 'assembly'
  | 'logistics'
  | 'other'

export const SUPPLIER_CATEGORIES: ReadonlyArray<SupplierCategory> = [
  'printing',
  'plastic',
  'wood',
  'metal',
  'paper',
  'assembly',
  'logistics',
  'other',
]

export const SUPPLIER_CATEGORY_LABEL: Record<SupplierCategory, string> = {
  printing: '印刷厂',
  plastic: '塑胶/吸塑',
  wood: '木制品',
  metal: '金属/铁盒',
  paper: '纸品',
  assembly: '组装/包装',
  logistics: '物流仓',
  other: '其他',
}

export type Supplier = {
  id: string
  code: string
  name: string
  category: SupplierCategory
  taxRegistrationNo: string | null
  contactPerson: string | null
  phone: string | null
  email: string | null
  country: string | null
  capabilities: string[]
  rating: number | null
  active: boolean
  notes: string | null
  createdAt: string
}
