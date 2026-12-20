import { getAccessoryDef } from '@/config/accessoryConfig'
import type { ExtensionAttrNode } from '@/config/accessory-extensions-schema'
import { resolveComponentKind } from '@/lib/component-kind'
import { cardBackModeSpecText } from '@/lib/card-back-mode'

export type AccessorySpecEntry = { label: string; value: string }

/** 提取配件结构化规格键值对（与 accessorySpecPlainText 口径完全一致） */
export function accessorySpecEntries(
  accessoryCode: string,
  values: Record<string, unknown>,
): AccessorySpecEntry[] {
  const entries: AccessorySpecEntry[] = []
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
            entries.push({ label, value: mapped })
          } else {
            entries.push({
              label,
              value: f.options.find((o) => o.value === v)?.label ?? String(v),
            })
          }
          continue
        }
        if (f.kind === 'boolean') {
          entries.push({ label, value: v ? '是' : '否' })
          continue
        }
        entries.push({ label, value: String(v) })
      }
    }
  } else {
    for (const [k, v] of Object.entries(values)) {
      if (k === 'extensions' || k === 'alias' || k === 'sku') continue
      if (v === undefined || v === null || v === '' || v === false) continue
      entries.push({ label: k, value: String(v) })
    }
  }
  if (accessoryCode === 'card' && !values.cardBackMode) {
    entries.push({ label: '卡牌背面', value: cardBackModeSpecText(values) })
  }
  const ex = values.extensions
  if (Array.isArray(ex)) {
    for (const n of ex as ExtensionAttrNode[]) {
      entries.push(...extensionNodeToEntries(n))
    }
  }
  return entries
}

/** 合同/导出用：配件规格纯文本（与 AccessorySpecsInline 口径一致，不含 SKU/alias） */
export function accessorySpecPlainText(accessoryCode: string, values: Record<string, unknown>): string {
  const entries = accessorySpecEntries(accessoryCode, values)
  const s = entries.map((e) => `${e.label}：${e.value}`).join('；').trim()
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

function extensionNodeToEntries(n: ExtensionAttrNode): AccessorySpecEntry[] {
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
    return [{ label: name, value: String(n.value) }]
  }

  if (name && children.length >= 2) {
    const allNamed = children.every((c) => (c.name ?? '').trim())
    if (allNamed) {
      const out: AccessorySpecEntry[] = []
      for (const c of children) {
        const entry = flattenEntry(c)
        if (!entry.primary) continue
        const parts = [entry.primary, ...entry.kvs.map((kv) => `${kv.k}：${kv.v}`)]
        out.push({ label: name, value: parts.join('，') })
      }
      if (out.length) return out
    }
  }

  if (name) {
    const kvs = flattenKVs(children)
    const parts = kvs.map((kv) => `${kv.k}：${kv.v}`)
    if (valueNonempty) parts.unshift(String(n.value))
    if (parts.length) return [{ label: name, value: parts.join('，') }]
  }

  return children.flatMap(extensionNodeToEntries)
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

function formatSelectFieldValue(accessoryCode: string, fieldId: string, val: unknown): string | null {
  if (val === undefined || val === null || val === '') return null
  const def = getAccessoryDef(accessoryCode)
  if (def) {
    for (const section of def.sections) {
      const f = section.fields.find((item) => item.id === fieldId)
      if (f && f.kind === 'select') {
        if (Array.isArray(val)) {
          const mapped = val
            .map((x) => f.options.find((o) => o.value === x)?.label ?? String(x))
            .filter(Boolean)
            .join('，')
          return mapped || null
        }
        return f.options.find((o) => o.value === val)?.label ?? String(val)
      }
    }
  }
  return typeof val === 'string' ? val.trim() || null : String(val)
}

function pushUniqueText(list: string[], value: unknown) {
  if (value === undefined || value === null || value === false) return
  const text = String(value).trim()
  if (!text) return
  if (!list.includes(text)) list.push(text)
}

function collectExtensionLeaves(nodes: ExtensionAttrNode[]): Array<{ k: string; v: string }> {
  const out: Array<{ k: string; v: string }> = []
  for (const n of nodes) {
    if (n.valueType === 'image') continue
    const name = (n.name ?? '').trim()
    const val = n.value
    const valueNonempty =
      val !== undefined && val !== null && !(typeof val === 'string' && val.trim() === '')
    const children = Array.isArray(n.children) ? n.children : []
    if (name && valueNonempty) {
      out.push({ k: name, v: String(val).trim() })
    }
    if (children.length > 0) {
      out.push(...collectExtensionLeaves(children))
    }
  }
  return out
}

/**
 * 子合同「产品名称、规格」列专用精简口径：
 * 只输出最多 1 个尺寸（外尺寸优先，否则尺寸，不输出内尺寸）、纸张克重、印刷要求、表面处理。
 */
export function subcontractAccessorySpecPlainText(
  accessoryCode: string,
  values: Record<string, unknown>,
): string {
  const extLeaves = Array.isArray(values.extensions)
    ? collectExtensionLeaves(values.extensions as ExtensionAttrNode[])
    : []

  // 1. 仅 1 个尺寸（外尺寸优先，其次尺寸，排除内尺寸）
  let sizePart: string | null = null
  const outerSize = typeof values.outerSizeMm === 'string' ? values.outerSizeMm.trim() : ''
  const sizeMm = typeof values.sizeMm === 'string' ? values.sizeMm.trim() : ''
  if (outerSize) {
    sizePart = `外尺寸：${outerSize}`
  } else if (sizeMm) {
    sizePart = `尺寸：${sizeMm}`
  } else {
    const extOuter = extLeaves.find((kv) => /外尺寸|成品尺寸|外径/i.test(kv.k))
    if (extOuter) {
      sizePart = `外尺寸：${extOuter.v}`
    } else {
      const extSize = extLeaves.find(
        (kv) => /尺寸|规格尺寸|展开尺寸|size/i.test(kv.k) && !/内尺寸|内径|圆角/i.test(kv.k),
      )
      if (extSize) sizePart = `尺寸：${extSize.v}`
    }
  }

  // 2. 纸张克重
  const paperParts: string[] = []
  pushUniqueText(paperParts, values.outerPaper)
  pushUniqueText(paperParts, values.innerCardboard)
  const paperType = typeof values.paperType === 'string' ? values.paperType.trim() : ''
  pushUniqueText(paperParts, paperType)
  if (typeof values.paperWeight === 'number' && Number.isFinite(values.paperWeight) && values.paperWeight > 0) {
    const weightStr = `${values.paperWeight}g`
    if (!paperType || !/\d+\s*g/i.test(paperType)) {
      pushUniqueText(paperParts, weightStr)
    }
  }
  for (const kv of extLeaves) {
    if (/纸张|纸质|用纸|克重|外纸|内纸|芯纸|灰板|内页纸|封面纸|面纸|底纸|paper|gsm/i.test(kv.k)) {
      pushUniqueText(paperParts, kv.v)
    }
  }

  // 3. 印刷要求
  const printParts: string[] = []
  pushUniqueText(printParts, formatSelectFieldValue(accessoryCode, 'colorMode', values.colorMode))
  const isCard =
    accessoryCode === 'card' ||
    resolveComponentKind({ type: accessoryCode, values }).kindCode === 'card'
  if (isCard) {
    pushUniqueText(printParts, `卡牌背面：${cardBackModeSpecText(values)}`)
  }
  pushUniqueText(printParts, formatSelectFieldValue(accessoryCode, 'tinPrintMethod', values.tinPrintMethod))
  for (const kv of extLeaves) {
    if (/印刷|印色|颜色|专色|彩印|四色|单黑|双面|单面|print|color/i.test(kv.k)) {
      pushUniqueText(printParts, kv.v)
    }
  }

  // 4. 表面处理
  const finishParts: string[] = []
  pushUniqueText(finishParts, values.finish)
  for (const kv of extLeaves) {
    if (/表面|覆膜|过油|上光|亮膜|哑膜|触感膜|uv|烫金|烫银|压纹|击凸|击凹|finish|lamination|varnish|coating/i.test(kv.k)) {
      pushUniqueText(finishParts, kv.v)
    }
  }

  const out: string[] = []
  if (sizePart) out.push(sizePart)
  if (paperParts.length > 0) out.push(`纸张克重：${paperParts.join(' / ')}`)
  if (printParts.length > 0) out.push(`印刷要求：${printParts.join(' / ')}`)
  if (finishParts.length > 0) out.push(`表面处理：${finishParts.join(' / ')}`)

  return out.join('；') || '—'
}

/** 判定配件是否属于「盒子」（支持标准 type='box' 及自定义 kindCode='box'） */
export function isBoxAccessoryComponent(item: {
  type?: string | null
  kindCode?: string | null
  alias?: string | null
  values?: Record<string, unknown> | null
}): boolean {
  return (
    resolveComponentKind({
      type: item.type ?? null,
      kindCode: item.kindCode ?? null,
      alias: item.alias ?? null,
      values: item.values ?? {},
    }).kindCode === 'box'
  )
}
