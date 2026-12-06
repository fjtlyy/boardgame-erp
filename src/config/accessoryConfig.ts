/**
 * 配件配置 - 主入口
 *
 * 此文件是整个 ERP 中关于"配件 / BOM"的【唯一事实源】。
 * 任何 UI / 校验 / 拆单逻辑都必须读此处，禁止在其他地方硬编码字段。
 *
 * 新增配件流程：
 *   1) 在 src/config/accessories/ 下新建 xxx.ts，使用 defineAccessory 定义
 *   2) 在下方 ACCESSORY_REGISTRY 中注册
 *   3) UI 自动渲染、Zod 自动校验、拆单自动可分配
 */

import { boxConfig } from './accessories/box'
import { cardConfig } from './accessories/card'
import { customConfig } from './accessories/custom'
import {
  buildAccessorySchema,
  buildDefaultValues,
  evalCondition,
  visibleFields,
} from './accessory-schema'
import type { AccessoryDef, ComponentsBom, ValuesOf } from './accessory-types'

// ─── 注册表 ───────────────────────────────────────────────────────────────────
export const ACCESSORY_REGISTRY = {
  card: cardConfig,
  box: boxConfig,
  custom: customConfig,
  // 未来添加：board, dice, manual, token, miniature, pieces, sticker, ...
} as const satisfies Record<string, AccessoryDef>

export type AccessoryCode = keyof typeof ACCESSORY_REGISTRY
export type AccessoryDefByCode<C extends AccessoryCode> = (typeof ACCESSORY_REGISTRY)[C]
export type ValuesByCode<C extends AccessoryCode> = ValuesOf<AccessoryDefByCode<C>>

// ─── 列表化 / 查找 ────────────────────────────────────────────────────────────
export const ACCESSORY_LIST: ReadonlyArray<AccessoryDef> = Object.values(ACCESSORY_REGISTRY)

export function getAccessoryDef(code: string): AccessoryDef | undefined {
  return (ACCESSORY_REGISTRY as Record<string, AccessoryDef>)[code]
}

export function requireAccessoryDef(code: string): AccessoryDef {
  const def = getAccessoryDef(code)
  if (!def) throw new Error(`Unknown accessory code: ${code}`)
  return def
}

// ─── Schema / 默认值（带缓存）────────────────────────────────────────────────
const _schemaCache = new Map<string, ReturnType<typeof buildAccessorySchema>>()

export function getAccessorySchema(code: string) {
  let s = _schemaCache.get(code)
  if (!s) {
    s = buildAccessorySchema(requireAccessoryDef(code))
    _schemaCache.set(code, s)
  }
  return s
}

export function getAccessoryDefaults(code: string): Record<string, unknown> {
  return buildDefaultValues(requireAccessoryDef(code))
}

// ─── 辅助：收集一份 BOM 中用到的所有 dictKey（用于一次性预取字典）──────────
export function collectDictKeys(): string[] {
  const set = new Set<string>()
  set.add('accessory.kind_label')
  set.add('accessory.extension_attr_name')
  set.add('accessory.extension_text_value')
  for (const def of ACCESSORY_LIST) {
    for (const section of def.sections) {
      for (const field of section.fields) {
        if (field.kind === 'datalist') set.add(field.dictKey)
      }
    }
  }
  return Array.from(set)
}

// ─── 整体校验：校验一个 ComponentsBom（订单的 components JSONB）──────────────
export function validateBom(bom: ComponentsBom): { ok: true } | { ok: false; errors: BomError[] } {
  const errors: BomError[] = []

  for (let i = 0; i < bom.items.length; i++) {
    const item = bom.items[i]
    const def = getAccessoryDef(item.type)
    if (!def) {
      errors.push({ itemIndex: i, itemId: item.id, path: ['type'], message: `未知配件类型: ${item.type}` })
      continue
    }
    const schema = getAccessorySchema(item.type)
    const result = schema.safeParse(item.values)
    if (!result.success) {
      for (const issue of result.error.issues) {
        errors.push({
          itemIndex: i,
          itemId: item.id,
          path: issue.path.map(String),
          message: issue.message,
        })
      }
    }
  }

  return errors.length === 0 ? { ok: true } : { ok: false, errors }
}

export type BomError = {
  itemIndex: number
  itemId: string
  path: string[]
  message: string
}

// ─── 重新导出常用 API ─────────────────────────────────────────────────────────
export { evalCondition, visibleFields, buildAccessorySchema, buildDefaultValues }
export type {
  AccessoryDef,
  ComponentItem,
  ComponentsBom,
  Field,
  Section,
  Condition,
  ValuesOf,
} from './accessory-types'
