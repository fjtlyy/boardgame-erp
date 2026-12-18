import { resolveComponentKind } from './component-kind'

/**
 * 配件「最近填写值」存储键（DB 审计第 4 批按 kind_code 收口）：
 *  - card/box 标准类型沿用原键（存量最近值不失效）；
 *  - custom 已知种类用 `kind:<code>`（说明书/规则书/manual 同键，
 *    不再因写法不同分裂最近值）；
 *  - custom 未知种类保留 `custom:<kindLabel>`（不猜归类，人工归类后自然并键）。
 * 读取侧旧键 `custom:<kindLabel>` 由服务端 getAccessoryLastValues 兜底兼容。
 */
export function accessoryLastValuesKey(
  type: string,
  values?: Record<string, unknown> | null,
  kindCode?: string | null,
): string {
  const code = type.trim()
  if (!code) return ''
  const resolved = resolveComponentKind({ type: code, kindCode, values })
  if (resolved.kindCode === 'card' || resolved.kindCode === 'box') {
    return resolved.kindCode
  }
  if (resolved.known) return `kind:${resolved.kindCode}`

  const kindLabel =
    typeof values?.kindLabel === 'string' ? values.kindLabel.trim() : ''
  if (kindLabel) return `custom:${kindLabel}`

  const alias = typeof values?.alias === 'string' ? values.alias.trim() : ''
  if (alias) return `custom:${alias}`

  return 'custom'
}

/** 旧最近值键（kind_code 收口前）：读取兜底用，如 custom:说明书 */
export function legacyAccessoryLastValuesKey(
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
