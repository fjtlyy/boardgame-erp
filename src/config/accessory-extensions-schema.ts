import { z } from 'zod'

/** 扩展属性值类型（与 UI 下拉一致） */
export const EXTENSION_VALUE_TYPES = ['text', 'number', 'boolean', 'image', 'file'] as const
export type ExtensionValueType = (typeof EXTENSION_VALUE_TYPES)[number]

export type ExtensionAttrNode = {
  id: string
  name: string
  valueType: ExtensionValueType
  value?: string | number | boolean | null
  children?: ExtensionAttrNode[]
}

const MAX_EXTENSION_DEPTH = 32
const MAX_EXTENSION_NODES = 300

const extensionNodeSchema: z.ZodType<ExtensionAttrNode> = z.lazy(() =>
  z.object({
    id: z.string().min(1).max(80),
    name: z.string().max(500),
    valueType: z.enum(EXTENSION_VALUE_TYPES),
    value: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
    children: z.array(extensionNodeSchema).optional(),
  }),
)

/** 顶层 extensions 数组 schema（供合并进配件 values） */
export const extensionsFieldSchema = z.array(extensionNodeSchema).max(MAX_EXTENSION_NODES).optional()

const SKU_RE = /^ACC-[A-Za-z0-9_-]{4,40}$/

export function isValidAccessorySku(s: string): boolean {
  return SKU_RE.test(s)
}

/** 可选；空串视为未填；有值须符合 ACC- 前缀格式 */
export const skuFieldSchema = z.preprocess(
  (val) => (val === '' || val === null || val === undefined ? undefined : val),
  z
    .string()
    .max(80)
    .regex(SKU_RE, { message: 'SKU 格式无效' })
    .optional(),
)

/**
 * 在 Zod superRefine 中校验扩展树：深度、节点数、名称与非空内容、值与类型一致。
 */
export function refineExtensionsInValues(
  extensions: unknown,
  ctx: z.RefinementCtx,
  pathRoot: string,
): void {
  if (extensions === undefined || extensions === null) return
  if (!Array.isArray(extensions)) {
    ctx.addIssue({ code: 'custom', path: [pathRoot], message: 'extensions 必须为数组' })
    return
  }
  if (extensions.length > MAX_EXTENSION_NODES) {
    ctx.addIssue({ code: 'custom', path: [pathRoot], message: '扩展属性节点过多' })
    return
  }

  let nodeCount = 0

  function walk(nodes: unknown[], depth: number, path: (string | number)[]): void {
    if (depth > MAX_EXTENSION_DEPTH) {
      ctx.addIssue({ code: 'custom', path: [pathRoot], message: '扩展属性嵌套过深' })
      return
    }
    for (let i = 0; i < nodes.length; i++) {
      nodeCount++
      if (nodeCount > MAX_EXTENSION_NODES) {
        ctx.addIssue({ code: 'custom', path: [pathRoot], message: '扩展属性节点过多' })
        return
      }
      const n = nodes[i]
      if (!n || typeof n !== 'object') {
        ctx.addIssue({
          code: 'custom',
          path: [pathRoot, ...path, i],
          message: '无效的扩展节点',
        })
        continue
      }
      const node = n as Record<string, unknown>
      const basePath = [pathRoot, ...path, i] as (string | number)[]

      const name = typeof node.name === 'string' ? node.name : ''
      const valueType = node.valueType
      const value = node.value
      const children = node.children

      const hasChildArr = Array.isArray(children) && children.length > 0
      const valueNonempty =
        value !== undefined &&
        value !== null &&
        !(typeof value === 'string' && value.trim() === '')

      if ((valueNonempty || hasChildArr) && !name.trim()) {
        ctx.addIssue({
          code: 'custom',
          path: [...basePath, 'name'],
          message: '请填写属性名称',
        })
      }

      if (
        valueType !== 'text' &&
        valueType !== 'number' &&
        valueType !== 'boolean' &&
        valueType !== 'image' &&
        valueType !== 'file'
      ) {
        ctx.addIssue({
          code: 'custom',
          path: [...basePath, 'valueType'],
          message: '无效的值类型',
        })
        continue
      }

      switch (valueType) {
        case 'text':
        case 'image':
        case 'file':
          if (value !== undefined && value !== null && typeof value !== 'string') {
            ctx.addIssue({
              code: 'custom',
              path: [...basePath, 'value'],
              message: '应为文本',
            })
          }
          if (typeof value === 'string' && value.length > 8000) {
            ctx.addIssue({
              code: 'custom',
              path: [...basePath, 'value'],
              message: '文本过长',
            })
          }
          break
        case 'number':
          if (value !== undefined && value !== null && typeof value !== 'number') {
            ctx.addIssue({
              code: 'custom',
              path: [...basePath, 'value'],
              message: '应为数值',
            })
          }
          break
        case 'boolean':
          if (value !== undefined && value !== null && typeof value !== 'boolean') {
            ctx.addIssue({
              code: 'custom',
              path: [...basePath, 'value'],
              message: '应为是/否',
            })
          }
          break
      }

      if (Array.isArray(children)) {
        walk(children, depth + 1, [...path, i, 'children'])
      } else if (children !== undefined && children !== null) {
        ctx.addIssue({
          code: 'custom',
          path: [...basePath, 'children'],
          message: 'children 必须为数组',
        })
      }
    }
  }

  walk(extensions as unknown[], 0, [])
}

/** 下单时把扩展树里的名称、短文本值写入字典（频次排序用） */
export function collectExtensionDictionaryTouches(
  extensions: unknown,
): Array<{ groupKey: string; value: string }> {
  const out: Array<{ groupKey: string; value: string }> = []
  function walk(nodes: unknown): void {
    if (!Array.isArray(nodes)) return
    for (const n of nodes) {
      if (!n || typeof n !== 'object') continue
      const node = n as Record<string, unknown>
      if (typeof node.name === 'string' && node.name.trim()) {
        out.push({ groupKey: 'accessory.extension_attr_name', value: node.name.trim() })
      }
      const vt = node.valueType
      const v = node.value
      if (
        (vt === 'text' || vt === 'image' || vt === 'file') &&
        typeof v === 'string' &&
        v.trim() &&
        v.length <= 500
      ) {
        out.push({ groupKey: 'accessory.extension_text_value', value: v.trim() })
      }
      walk(node.children)
    }
  }
  walk(extensions)
  return out
}
