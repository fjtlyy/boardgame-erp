import { z } from 'zod'

import {
  extensionsFieldSchema,
  refineExtensionsInValues,
  skuFieldSchema,
} from './accessory-extensions-schema'
import type {
  AccessoryDef,
  Condition,
  DeclarativeCondition,
  Field,
  Section,
} from './accessory-types'

// ─── 条件求值 ─────────────────────────────────────────────────────────────────
export function evalCondition(cond: Condition | undefined, values: Record<string, unknown>): boolean {
  if (!cond) return true
  if (typeof cond === 'function') return cond(values)
  return evalDeclarative(cond, values)
}

function evalDeclarative(cond: DeclarativeCondition, values: Record<string, unknown>): boolean {
  if ('all' in cond) return cond.all.every((c) => evalDeclarative(c, values))
  if ('any' in cond) return cond.any.some((c) => evalDeclarative(c, values))
  if ('not' in cond) return !evalDeclarative(cond.not, values)

  const v = values[cond.field]
  switch (cond.op) {
    case 'eq':
      return v === cond.value
    case 'neq':
      return v !== cond.value
    case 'in':
      return cond.value.includes(v as never)
    case 'nin':
      return !cond.value.includes(v as never)
    case 'truthy':
      return Boolean(v)
    case 'falsy':
      return !v
    case 'gt':
      return typeof v === 'number' && v > cond.value
    case 'gte':
      return typeof v === 'number' && v >= cond.value
    case 'lt':
      return typeof v === 'number' && v < cond.value
    case 'lte':
      return typeof v === 'number' && v <= cond.value
  }
}

// ─── 单字段的"宽松"基础 schema（必填校验在 superRefine 里做）────────────────
function baseFieldSchema(field: Field): z.ZodTypeAny {
  switch (field.kind) {
    case 'text': {
      let s: z.ZodString = z.string()
      if (field.maxLength !== undefined) s = s.max(field.maxLength)
      if (field.pattern) s = s.regex(new RegExp(field.pattern), field.patternMessage)
      return s
    }
    case 'textarea': {
      let s: z.ZodString = z.string()
      if (field.maxLength !== undefined) s = s.max(field.maxLength)
      return s
    }
    case 'number': {
      let s: z.ZodNumber = z.number()
      if (field.min !== undefined) s = s.min(field.min)
      if (field.max !== undefined) s = s.max(field.max)
      if (field.integer) s = s.int()
      return s
    }
    case 'boolean':
      return z.boolean()
    case 'select': {
      const values = field.options.map((o) => o.value) as [string, ...string[]]
      const single = z.enum(values)
      return field.multiple ? z.array(single) : single
    }
    case 'datalist': {
      let s: z.ZodString = z.string()
      if (field.maxLength !== undefined) s = s.max(field.maxLength)
      return s
    }
  }
}

function isEmpty(value: unknown): boolean {
  if (value === undefined || value === null) return true
  if (typeof value === 'string') return value.trim() === ''
  if (Array.isArray(value)) return value.length === 0
  return false
}

/**
 * 表单默认用 `''` 占位；条件隐藏字段仍留在 values 里时，会先撞上 z.enum / z.number。
 * JSONB 也可能把数字存成字符串。在 object 解析前统一清理。
 */
function sanitizeAccessoryInput(def: AccessoryDef, raw: unknown): unknown {
  if (raw === null || raw === undefined) return raw
  if (typeof raw !== 'object' || Array.isArray(raw)) return raw
  const o = raw as Record<string, unknown>
  const out: Record<string, unknown> = { ...o }
  for (const section of def.sections) {
    for (const field of section.fields) {
      const k = field.id
      if (!Object.prototype.hasOwnProperty.call(out, k)) continue
      const v = out[k]
      if (v === null || v === '') {
        delete out[k]
        continue
      }
      if (field.kind === 'number' && typeof v === 'string') {
        const t = v.trim()
        if (t === '') {
          delete out[k]
          continue
        }
        const n = field.integer ? parseInt(t, 10) : Number(t)
        if (!Number.isNaN(n)) out[k] = n
      }
    }
  }
  return out
}

/**
 * 由 AccessoryDef 构建 Zod schema：
 *   - 所有字段在 base shape 里都标记为 optional（隐藏时不入校验）
 *   - 必填校验由 superRefine 按 showIf 动态判定
 *   - 不支持的字段值（schema 不通过）会抛对应 path 的错误
 */
export function buildAccessorySchema(def: AccessoryDef): z.ZodObject<Record<string, z.ZodTypeAny>> {
  const shape: Record<string, z.ZodTypeAny> = {}

  for (const section of def.sections) {
    for (const field of section.fields) {
      shape[field.id] = baseFieldSchema(field).optional().nullable()
    }
  }

  shape.extensions = extensionsFieldSchema
  shape.sku = skuFieldSchema

  // Zod v4: superRefine remains supported via .check() in newer APIs;
  // we use the classical superRefine for clarity.
  const objectSchema = z.object(shape).superRefine((values, ctx) => {
    for (const section of def.sections) {
      const sectionVisible = evalCondition(section.showIf, values as Record<string, unknown>)
      if (!sectionVisible) continue

      for (const field of section.fields) {
        const fieldVisible = evalCondition(field.showIf, values as Record<string, unknown>)
        if (!fieldVisible) continue

        const v = (values as Record<string, unknown>)[field.id]

        if (field.required && isEmpty(v)) {
          ctx.addIssue({
            code: 'custom',
            path: [field.id],
            message: `${field.label} 为必填项`,
          })
        }
      }
    }

    const vals = values as Record<string, unknown>
    refineExtensionsInValues(vals.extensions, ctx, 'extensions')
  })

  return z.preprocess((raw) => sanitizeAccessoryInput(def, raw), objectSchema) as unknown as z.ZodObject<
    Record<string, z.ZodTypeAny>
  >
}

// ─── 默认值生成 ───────────────────────────────────────────────────────────────
export function buildDefaultValues(def: AccessoryDef): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const section of def.sections) {
    for (const field of section.fields) {
      if (field.defaultValue !== undefined) {
        out[field.id] = field.defaultValue
      } else if (field.kind === 'boolean') {
        out[field.id] = false
      } else if (field.kind === 'select' && field.multiple) {
        out[field.id] = []
      } else {
        out[field.id] = ''
      }
    }
  }
  return out
}

// ─── 工具：可见字段列表（给表单组件用）───────────────────────────────────────
export function visibleFields(def: AccessoryDef, values: Record<string, unknown>): Section[] {
  return def.sections
    .filter((s) => evalCondition(s.showIf, values))
    .map((s) => ({
      ...s,
      fields: s.fields.filter((f) => evalCondition(f.showIf, values)),
    }))
}
