import { getAccessoryDef } from '@/config/accessoryConfig'
import type { ExtensionAttrNode } from '@/config/accessory-extensions-schema'

/** 合同/导出用：配件规格纯文本（与 AccessorySpecsInline 口径一致，不含 SKU/alias） */
export function accessorySpecPlainText(accessoryCode: string, values: Record<string, unknown>): string {
  const parts: string[] = []
  const def = getAccessoryDef(accessoryCode)
  if (def) {
    for (const section of def.sections) {
      for (const f of section.fields) {
        const v = values[f.id]
        if (v === undefined || v === null || v === '' || v === false) continue
        if (f.id === 'alias' || f.id === 'sku' || f.id === 'extensions') continue
        const label = f.label
        if (f.kind === 'select') {
          if (Array.isArray(v)) {
            const mapped = v
              .map((x) => f.options.find((o) => o.value === x)?.label ?? String(x))
              .join('，')
            parts.push(`${label}：${mapped}`)
          } else {
            parts.push(`${label}：${f.options.find((o) => o.value === v)?.label ?? String(v)}`)
          }
          continue
        }
        if (f.kind === 'boolean') {
          parts.push(`${label}：${v ? '是' : '否'}`)
          continue
        }
        parts.push(`${label}：${String(v)}`)
      }
    }
  } else {
    for (const [k, v] of Object.entries(values)) {
      if (k === 'extensions' || k === 'alias' || k === 'sku') continue
      if (v === undefined || v === null || v === '' || v === false) continue
      parts.push(`${k}：${String(v)}`)
    }
  }
  const ex = values.extensions
  if (Array.isArray(ex)) {
    for (const n of ex as ExtensionAttrNode[]) {
      parts.push(...extensionNodeToTextParts(n))
    }
  }
  const s = parts.join('；').trim()
  return s || '—'
}

/** extensions 中首张图片 URL（用于合同「图片」列） */
export function accessorySpecFirstImageUrl(values: Record<string, unknown>): string | null {
  const ex = values.extensions
  if (!Array.isArray(ex)) return null
  for (const n of ex as ExtensionAttrNode[]) {
    const u = findFirstImageInNode(n)
    if (u) return u
  }
  return null
}

function findFirstImageInNode(n: ExtensionAttrNode): string | null {
  const val = n.value
  const valueNonempty =
    val !== undefined && val !== null && !(typeof val === 'string' && val.trim() === '')
  if (n.valueType === 'image' && valueNonempty && typeof val === 'string') return val
  const children = Array.isArray(n.children) ? n.children : []
  for (const c of children) {
    const inner = findFirstImageInNode(c)
    if (inner) return inner
  }
  return null
}

function extensionNodeToTextParts(n: ExtensionAttrNode): string[] {
  const name = (n.name ?? '').trim()
  const children = Array.isArray(n.children) ? n.children : []
  const hasChildren = children.length > 0
  const valueNonempty =
    n.value !== undefined &&
    n.value !== null &&
    !(typeof n.value === 'string' && n.value.trim() === '')

  if (n.valueType === 'image') return []

  if (!hasChildren) {
    if (!name || !valueNonempty) return []
    return [`${name}：${String(n.value)}`]
  }

  if (name && children.length >= 2) {
    const allNamed = children.every((c) => (c.name ?? '').trim())
    if (allNamed) {
      const out: string[] = []
      for (const c of children) {
        const entry = flattenEntry(c)
        if (!entry.primary) continue
        const parts = [entry.primary, ...entry.kvs.map((kv) => `${kv.k}：${kv.v}`)]
        out.push(`${name}：${parts.join('，')}`)
      }
      if (out.length) return out
    }
  }

  if (name) {
    const kvs = flattenKVs(children)
    const parts = kvs.map((kv) => `${kv.k}：${kv.v}`)
    if (valueNonempty) parts.unshift(String(n.value))
    if (parts.length) return [`${name}：${parts.join('，')}`]
  }

  return children.flatMap(extensionNodeToTextParts)
}

function flattenEntry(n: ExtensionAttrNode): { primary: string | null; kvs: Array<{ k: string; v: string }> } {
  const primary = (n.name ?? '').trim() || null
  const kvs: Array<{ k: string; v: string }> = []
  const ch = Array.isArray(n.children) ? n.children : []
  for (const c of ch) {
    const cn = (c.name ?? '').trim()
    const val = c.value
    const valueNonempty =
      val !== undefined && val !== null && !(typeof val === 'string' && val.trim() === '')
    if (cn && valueNonempty) kvs.push({ k: cn, v: String(val) })
    kvs.push(...flattenKVs(Array.isArray(c.children) ? c.children : []))
  }
  return { primary, kvs }
}

function flattenKVs(nodes: ExtensionAttrNode[]): Array<{ k: string; v: string }> {
  const out: Array<{ k: string; v: string }> = []
  for (const n of nodes) {
    const name = (n.name ?? '').trim()
    const val = n.value
    const valueNonempty =
      val !== undefined && val !== null && !(typeof val === 'string' && val.trim() === '')
    if (n.valueType === 'image') continue
    if (name && valueNonempty) out.push({ k: name, v: String(val) })
    const children = Array.isArray(n.children) ? n.children : []
    out.push(...flattenKVs(children))
  }
  return out
}
