/** 配件「最近填写值」存储键：标准类型用 code；自定义按种类区分 */
export function accessoryLastValuesKey(
  type: string,
  values?: Record<string, unknown> | null,
): string {
  const code = type.trim()
  if (!code) return ''
  if (code.toLowerCase() !== 'custom') return code

  const kindLabel =
    typeof values?.kindLabel === 'string' ? values.kindLabel.trim() : ''
  if (kindLabel) return `custom:${kindLabel}`

  const alias = typeof values?.alias === 'string' ? values.alias.trim() : ''
  if (alias) return `custom:${alias}`

  return 'custom'
}

/** 作为新配件预设时去掉 sku，避免复用上一件 SKU */
export function stripSkuFromPreset(
  values: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (!values) return {}
  const next = { ...values }
  delete next.sku
  return next
}
