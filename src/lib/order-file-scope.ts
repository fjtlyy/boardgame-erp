import { componentKindLabel, resolveComponentKind } from './component-kind'
import { normalizeProductName } from './product-identity'
import { normalizeRequiredCategories, type OrderFileCategory } from './order-files'
import { componentLabelFromValues, sortComponentsByAccessoryOrder } from './sort-components'

/** 订单 BOM 部件的文稿归属选项（游戏=产品组，部件=BOM component）。 */
export type OrderFileScopeOption = {
  productGroup: string | null
  productName: string | null
  componentId: string
  componentType: string
  /** 受控种类码（kind_code）：文件归属判断走种类码，不靠标签字符串 */
  kindCode: string
  label: string
}

export type BomComponentLike = {
  id: string
  type: string
  kindCode?: string | null
  alias?: string | null
  values?: Record<string, unknown> | null
  productGroup?: string | null
  productName?: string | null
}

const TYPE_LABELS: Record<string, string> = {
  box: '盒子',
  card: '卡牌',
  manual: '说明书',
  custom: '其他配件',
}

export function componentTypeLabel(
  type: string,
  label?: string | null,
  kindCode?: string | null,
): string {
  const resolved = resolveComponentKind({ type, kindCode, kindLabel: label })
  if (resolved.known) return componentKindLabel(resolved.kindCode) ?? label ?? type
  return TYPE_LABELS[type] ?? label ?? type
}

export function scopeOptionsFromBom(items: readonly BomComponentLike[]): OrderFileScopeOption[] {
  return sortComponentsByAccessoryOrder(items, (c) => ({
    type: c.type,
    label: componentLabelFromValues(c.alias, c.values),
  })).map((it) => {
    const alias = componentLabelFromValues(it.alias, it.values)
    const kindCode = resolveComponentKind({
      type: it.type,
      kindCode: it.kindCode ?? null,
      alias: it.alias ?? null,
      values: it.values ?? {},
    }).kindCode
    const typeLabel = componentTypeLabel(it.type, alias, kindCode)
    return {
      productGroup: it.productGroup?.trim() || null,
      productName: it.productName?.trim() || null,
      componentId: it.id,
      componentType: it.type,
      kindCode,
      label: alias && alias !== typeLabel ? `${typeLabel}（${alias}）` : typeLabel,
    }
  })
}

export type ScopedFileLike = {
  versionGroupId: string
  category: OrderFileCategory
  productGroup?: string | null
  productName: string | null
  componentId: string | null
  componentType?: string | null
  componentLabel: string | null
  isCurrent: boolean
  deletedAt: string | null
}

export type ComponentNode<T extends ScopedFileLike> = {
  option: OrderFileScopeOption
  files: T[]
  missing: OrderFileCategory[]
}
export type ProductNode<T extends ScopedFileLike> = {
  key: string
  productName: string
  components: ComponentNode<T>[]
}

/**
 * 按 订单→游戏→部件 建树。部件已删除/改名：componentId 不在 BOM 的文件
 * 落入 orphan（保留快照标签，不丢文件）；无 componentId 的旧文件进 unassigned，
 * 其中合同等整单类别由界面归到整单组展示。
 */
export function buildOrderFileTree<T extends ScopedFileLike>(
  options: readonly OrderFileScopeOption[],
  files: readonly T[],
  requiredCategories: readonly OrderFileCategory[],
  /** 已人工确认「无需印刷稿件」的部件 id：缺稿判定统一排除（见 lib/print-exemption） */
  exemptComponentIds?: ReadonlySet<string>,
): { products: ProductNode<T>[]; unassigned: T[]; orphan: T[] } {
  const byComponent = new Map<string, T[]>()
  const unassigned: T[] = []
  const orphan: T[] = []
  const known = new Set(options.map((o) => o.componentId))
  for (const f of files) {
    if (!f.componentId) unassigned.push(f)
    else if (!known.has(f.componentId)) orphan.push(f)
    else {
      const arr = byComponent.get(f.componentId) ?? []
      arr.push(f)
      byComponent.set(f.componentId, arr)
    }
  }
  const productMap = new Map<string, ProductNode<T>>()
  for (const option of options) {
    const key = option.productGroup ?? `name:${option.productName ?? '未命名游戏'}`
    let product = productMap.get(key)
    if (!product) {
      product = { key, productName: option.productName ?? '未命名游戏', components: [] }
      productMap.set(key, product)
    }
    const compFiles = byComponent.get(option.componentId) ?? []
    product.components.push({
      option,
      files: compFiles,
      missing: missingForComponent(compFiles, requiredCategories, exemptComponentIds?.has(option.componentId) ?? false),
    })
  }
  return { products: [...productMap.values()], unassigned, orphan }
}

/**
 * 每部件必备类别：只有印刷稿件是必备（用户规则）；
 * 刀模/合同/打样/客户确认/其他缺了不提示。
 */
export function missingForComponent(
  files: readonly ScopedFileLike[],
  requiredCategories: readonly OrderFileCategory[],
  /** 已确认无需印刷稿件：印刷稿类别不再报缺（其他必备类别不受影响，现只有印刷稿是必备） */
  printExempt = false,
): OrderFileCategory[] {
  const present = new Set(
    files.filter((f) => f.isCurrent && !f.deletedAt).map((f) => f.category),
  )
  return normalizeRequiredCategories(requiredCategories).filter(
    (c) => !present.has(c) && !(printExempt && c === 'artwork'),
  )
}

export function missingComponentLabels<T extends ScopedFileLike>(
  options: readonly OrderFileScopeOption[],
  files: readonly T[],
  requiredCategories: readonly OrderFileCategory[],
  categoryLabels: Record<OrderFileCategory, string>,
  exemptComponentIds?: ReadonlySet<string>,
): string[] {
  const { products } = buildOrderFileTree(options, files, requiredCategories, exemptComponentIds)
  const out: string[] = []
  for (const p of products)
    for (const c of p.components)
      for (const cat of c.missing)
        out.push(`${p.productName}·${c.option.label}缺${categoryLabels[cat]}`)
  return out
}

export function orderFilePath(file: {
  productName: string | null
  componentLabel: string | null
  componentId: string | null
}): string {
  if (!file.componentId) return file.productName ? `${file.productName} / 未归属` : '整单 / 未归属'
  return `${file.productName ?? '未命名游戏'} / ${file.componentLabel ?? '部件'}`
}

const COMPONENT_KEYWORDS: Array<{ re: RegExp; kindCodes: string[] }> = [
  { re: /盒子|盒|box/i, kindCodes: ['box'] },
  { re: /卡牌|卡片|牌|cards?/i, kindCodes: ['card'] },
  { re: /说明书|规则书|手册|manual|rule\s*book/i, kindCodes: ['manual'] },
  { re: /棋盘|版图|board/i, kindCodes: ['board'] },
  { re: /骰子|dice/i, kindCodes: ['dice'] },
  { re: /棋子|meeple|pawn/i, kindCodes: ['pawn'] },
]

/**
 * 助手上传时从一句话识别游戏+部件：游戏名必须在句中出现（多游戏时），
 * 部件关键词唯一命中才归属；说不清返回 null 进未归属，绝不乱归。
 */
export function resolveScopeFromText(
  text: string,
  options: readonly OrderFileScopeOption[],
): OrderFileScopeOption | null {
  const t = text.trim()
  if (!t || options.length === 0) return null
  const productNames = [...new Set(options.map((o) => o.productName).filter(Boolean))] as string[]
  const named = productNames.filter((n) => t.toLowerCase().includes(n.toLowerCase()))
  let pool = options
  if (productNames.length > 1) {
    if (named.length !== 1) return null
    pool = options.filter((o) => o.productName === named[0])
  } else if (named.length === 1) {
    pool = options.filter((o) => o.productName === named[0])
  }
  // 部件别名/标签直接命中优先
  const labelHits = pool.filter(
    (o) => o.label.length >= 2 && t.includes(o.label.replace(/（.*）$/, '')),
  )
  const kw = COMPONENT_KEYWORDS.filter((k) => k.re.test(t))
  if (kw.length !== 1) return labelHits.length === 1 ? labelHits[0] : null
  const hits = pool.filter((o) => kw[0].kindCodes.includes(o.kindCode))
  return hits.length === 1 ? hits[0] : null
}

export function categoryFromText(text: string): OrderFileCategory {
  if (/刀模|die/i.test(text)) return 'die'
  if (/打样|样机|sample/i.test(text)) return 'sample_photo'
  if (/客户确认|确认稿|proof/i.test(text)) return 'customer_confirm'
  if (/合同|contract/i.test(text)) return 'contract'
  return 'artwork'
}

/**
 * 返单带出映射：来源文件按 游戏名+部件类型+标签+同类序号 对应到新订单部件；
 * 对应不上返回 null（进未归属并保留快照），不串到别的游戏。
 */
export function mapCarryScope(
  source: {
    productName: string | null
    componentId: string | null
    componentType?: string | null
    componentLabel: string | null
  },
  sourceOptions: readonly OrderFileScopeOption[],
  targetOptions: readonly OrderFileScopeOption[],
): OrderFileScopeOption | null {
  if (!source.componentId) return null
  const src = sourceOptions.find((o) => o.componentId === source.componentId)
  const productName = src?.productName ?? source.productName
  const type = src?.componentType ?? source.componentType ?? null
  const label = src?.label ?? source.componentLabel
  if (!type) return null
  const sameProduct = targetOptions.filter(
    (o) =>
      normalizeProductName(o.productName ?? '') === normalizeProductName(productName ?? '') &&
      o.componentType === type,
  )
  const pool = sameProduct.length > 0 ? sameProduct : []
  if (pool.length === 0) return null
  const exact = pool.filter((o) => o.label === label)
  if (exact.length === 1) return exact[0]
  // 同类型多个时按来源同类序号对应
  const srcSiblings = sourceOptions.filter(
    (o) =>
      normalizeProductName(o.productName ?? '') === normalizeProductName(productName ?? '') &&
      o.componentType === type,
  )
  const idx = srcSiblings.findIndex((o) => o.componentId === source.componentId)
  return idx >= 0 && pool[idx] ? pool[idx] : pool.length === 1 ? pool[0] : null
}
