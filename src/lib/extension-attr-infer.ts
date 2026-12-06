import type { ExtensionAttrNode, ExtensionValueType } from '@/config/accessory-extensions-schema'

/** 根据值类型给出切换类型时的默认 value（与 AccessoryExtensionEditor 中 Select 一致） */
export function defaultValueForExtensionType(vt: ExtensionValueType): string | number | boolean | null {
  if (vt === 'boolean') return false
  if (vt === 'number') return 0
  return ''
}

/** 整棵扩展树里，除 excludeId 外「同名属性」→ 当前使用的值类型（后遍历覆盖先遍历，更接近最近编辑） */
export function buildPeerNameValueTypeMap(
  roots: ExtensionAttrNode[],
  excludeId: string,
): Map<string, ExtensionValueType> {
  const m = new Map<string, ExtensionValueType>()
  function walk(list: ExtensionAttrNode[]) {
    for (const x of list) {
      const k = x.name.trim().toLowerCase()
      if (k && x.id !== excludeId) m.set(k, x.valueType)
      walk(x.children ?? [])
    }
  }
  walk(roots)
  return m
}

/**
 * 由属性名启发式推断值类型；无把握时返回 null（不自动改类型）。
 * 优先级：布尔语义 → 数量/度量 → 描述类文本。
 */
export function inferExtensionValueType(name: string): ExtensionValueType | null {
  const n = name.trim()
  if (!n) return null

  const lower = n.toLowerCase()

  // 布尔：是否 / 要不要 / 启用 等
  if (
    /是否/.test(n) ||
    /要不要|需不需要|有没有|能不能|可不可以|支不支持/.test(n) ||
    /^(启用|关闭|开关)\b/.test(n) ||
    /^is[A-Z]/i.test(lower)
  ) {
    return 'boolean'
  }

  // 数值：数量、件数、度量词等
  if (
    /数量|件数|张数|套数|个数|盒数|页数|本数|层数|路数|颗数|枚数|条数|块数|根数|卷数|份数|款数/.test(n) ||
    /^(克重|重量|净重|单重|毛重|厚度|宽度|长度|高度|直径|半径|容积|体积|面积|周长|间距|边距|字号|磅数|线宽)/.test(
      n,
    ) ||
    /(?:^|_)sku$/i.test(lower)
  ) {
    return 'number'
  }

  // 文本：颜色、形状、说明类（含常见工艺/规格描述）
  if (
    /颜色|色号|色值|形状|外形|轮廓|材质|规格|型号|工艺|说明|备注|描述|标题|名称|代号|编码|版本|批次|产地|成分|款式|纹理|光泽|字体|印刷|表面|镀层|贴膜|覆膜|烫印|刀模/.test(
      n,
    )
  ) {
    return 'text'
  }

  return null
}
