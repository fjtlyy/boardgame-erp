/**
 * 报价转订单配件映射（DB 审计第 5 批，纯函数）。
 * 报价 components（模板形 {accessoryCode, alias, values} 或订单形）映射为
 * 正常建单输入；缺省注入 productName=游戏名、productSets=报价套数，
 * 使转出订单 BOM 与手工建单同口径（有 id/kindCode/商品分组由建单核心补）。
 */

export type QuoteOrderComponentInput = {
  type: string
  kindCode?: string | null
  alias?: string | null
  values: Record<string, unknown>
  productGroup?: string | null
  productName?: string | null
  productSets?: number | null
  supplierId?: string | null
}

export function quoteComponentsToOrderInput(
  rawComponents: unknown,
  gameName: string,
  sets: number,
): { components: QuoteOrderComponentInput[]; placeholder: boolean } {
  const items = Array.isArray(rawComponents) ? rawComponents : []
  const components: QuoteOrderComponentInput[] = []
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    const type =
      typeof r.type === 'string' && r.type
        ? r.type
        : typeof r.accessoryCode === 'string'
          ? r.accessoryCode
          : null
    if (!type) continue
    components.push({
      type,
      kindCode: typeof r.kindCode === 'string' ? r.kindCode : null,
      alias: typeof r.alias === 'string' ? r.alias : null,
      values:
        r.values && typeof r.values === 'object'
          ? (r.values as Record<string, unknown>)
          : {},
      productGroup:
        typeof r.productGroup === 'string' && r.productGroup
          ? r.productGroup
          : 'quote-game',
      productName:
        typeof r.productName === 'string' && r.productName
          ? r.productName
          : gameName,
      productSets:
        typeof r.productSets === 'number' && r.productSets > 0
          ? r.productSets
          : sets,
      supplierId: typeof r.supplierId === 'string' ? r.supplierId : null,
    })
  }
  if (components.length > 0) return { components, placeholder: false }
  // 现行报价不录配件：合成占位配件保转单流程，草稿订单里补规格；
  // 占位不进商品库/字典学习（skipLearning），避免污染部件集
  return {
    placeholder: true,
    components: [
      {
        type: 'custom',
        alias: '待补规格',
        values: { kindLabel: '待补规格', quantity: 1 },
        productGroup: 'quote-game',
        productName: gameName,
        productSets: sets,
      },
    ],
  }
}

