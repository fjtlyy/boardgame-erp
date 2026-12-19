import { Badge } from '@/components/ui/badge'
import { getAccessoryDef } from '@/config/accessoryConfig'
import type { ExtensionAttrNode } from '@/config/accessory-extensions-schema'
import { cardBackModeSpecText } from '@/lib/card-back-mode'

type Chip =
  | { kind: 'text'; text: string }
  | { kind: 'image'; label: string; src: string }

export function AccessorySpecsInline({
  accessoryCode,
  values,
}: {
  accessoryCode: string
  values: Record<string, unknown>
}) {
  const def = getAccessoryDef(accessoryCode)
  const chips: Chip[] = []

  // 1) 基础字段（按配置顺序输出）
  if (def) {
    for (const section of def.sections) {
      for (const f of section.fields) {
        const v = values[f.id]
        if (v === undefined || v === null || v === '' || v === false) continue
        if (f.id === 'alias') continue
        if (f.id === 'sku') continue
        if (f.id === 'extensions') continue
        const label = f.label

        if (f.kind === 'select') {
          if (Array.isArray(v)) {
            const mapped = v
              .map((x) => f.options.find((o) => o.value === x)?.label ?? String(x))
              .join('，')
            chips.push({ kind: 'text', text: `${label}：${mapped}` })
          } else {
            const mapped = f.options.find((o) => o.value === v)?.label ?? String(v)
            chips.push({ kind: 'text', text: `${label}：${mapped}` })
          }
          continue
        }

        if (f.kind === 'boolean') {
          chips.push({ kind: 'text', text: `${label}：${v ? '是' : '否'}` })
          continue
        }

        // text/number/datalist/textarea
        chips.push({ kind: 'text', text: `${label}：${String(v)}` })
      }
    }
  } else {
    // fallback：未知配件，展示除 extensions 以外的值
    for (const [k, v] of Object.entries(values)) {
      if (k === 'extensions' || k === 'alias' || k === 'sku') continue
      if (v === undefined || v === null || v === '' || v === false) continue
      chips.push({ kind: 'text', text: `${k}：${String(v)}` })
    }
  }

  if (accessoryCode === 'card' && !values.cardBackMode) {
    chips.push({ kind: 'text', text: `卡牌背面：${cardBackModeSpecText(values)}` })
  }

  // 2) extensions（按业务风格组合为 [材质：塑料] [颜色：红，数量：6]）
  const ex = values.extensions
  if (Array.isArray(ex)) {
    chips.push(...extensionsToChips(ex as ExtensionAttrNode[]))
  }

  if (chips.length === 0) {
    return <span className="text-xs text-muted-foreground">（无规格）</span>
  }

  return (
    <div className="flex flex-wrap gap-1.5">
      {chips.map((c, idx) => {
        if (c.kind === 'image') {
          return (
            <span key={`${c.src}-${idx}`} className="inline-flex items-center gap-1.5 border rounded-md px-2 py-1">
              <span className="text-xs text-muted-foreground">{c.label}</span>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={c.src}
                alt={c.label}
                width={50}
                height={50}
                className="w-[50px] h-[50px] rounded object-cover border"
              />
            </span>
          )
        }
        return (
          <Badge key={`${c.text}-${idx}`} variant="secondary" className="font-normal">
            [{c.text}]
          </Badge>
        )
      })}
    </div>
  )
}

function extensionsToChips(nodes: ExtensionAttrNode[]): Chip[] {
  const out: Chip[] = []
  for (const n of nodes) {
    out.push(...nodeToChips(n))
  }
  return out
}

function nodeToChips(n: ExtensionAttrNode): Chip[] {
  const name = (n.name ?? '').trim()
  const children = Array.isArray(n.children) ? n.children : []
  const hasChildren = children.length > 0
  const valueNonempty =
    n.value !== undefined &&
    n.value !== null &&
    !(typeof n.value === 'string' && n.value.trim() === '')

  // image leaf
  if (n.valueType === 'image' && valueNonempty && typeof n.value === 'string') {
    return [{ kind: 'image', label: name || '图片', src: n.value }]
  }

  // plain leaf
  if (!hasChildren) {
    if (!name || !valueNonempty) return []
    return [{ kind: 'text', text: `${name}：${String(n.value)}` }]
  }

  // group node：如果有多个子节点，把每个子节点当成一个“条目”（例如 颜色：红… / 颜色：绿…）
  if (name && children.length >= 2) {
    const allChildrenNamed = children.every((c) => (c.name ?? '').trim())
    if (allChildrenNamed) {
      const chips: Chip[] = []
      for (const c of children) {
        const entry = flattenEntry(c)
        if (!entry.primary) continue
        const parts = [entry.primary, ...entry.kvs.map((kv) => `${kv.k}：${kv.v}`)]
        chips.push({ kind: 'text', text: `${name}：${parts.join('，')}` })
      }
      if (chips.length) return chips
    }
  }

  // 默认：把当前节点作为一条，后面跟所有后代 key/value
  if (name) {
    const kvs = flattenKVs(children)
    const parts = kvs.map((kv) => `${kv.k}：${kv.v}`)
    if (valueNonempty) parts.unshift(String(n.value))
    if (parts.length) return [{ kind: 'text', text: `${name}：${parts.join('，')}` }]
  }

  // 没名字：展开 children
  return children.flatMap(nodeToChips)
}

function flattenEntry(n: ExtensionAttrNode): { primary: string | null; kvs: Array<{ k: string; v: string }> } {
  const primary = (n.name ?? '').trim() || null
  const kvs: Array<{ k: string; v: string }> = []
  const children = Array.isArray(n.children) ? n.children : []
  for (const c of children) {
    const name = (c.name ?? '').trim()
    const val = c.value
    const valueNonempty =
      val !== undefined && val !== null && !(typeof val === 'string' && val.trim() === '')
    if (name && valueNonempty) kvs.push({ k: name, v: String(val) })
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
    if (n.valueType === 'image') continue // 图片单独 chip
    if (name && valueNonempty) out.push({ k: name, v: String(val) })
    const children = Array.isArray(n.children) ? n.children : []
    out.push(...flattenKVs(children))
  }
  return out
}

