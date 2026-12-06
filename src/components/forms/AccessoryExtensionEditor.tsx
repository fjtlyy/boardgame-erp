'use client'

import { useMemo, useState } from 'react'

import {
  buildPeerNameValueTypeMap,
  defaultValueForExtensionType,
  inferExtensionValueType,
} from '@/lib/extension-attr-infer'
import { ChevronRight, CornerDownRight, Plus, Sparkles, Trash2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

import {
  EXTENSION_VALUE_TYPES,
  type ExtensionAttrNode,
  type ExtensionValueType,
} from '@/config/accessory-extensions-schema'
import { cn } from '@/lib/utils'

import { useDictionary, type DictionaryEntry } from './useDictionary'

const VALUE_TYPE_LABEL: Record<ExtensionValueType, string> = {
  text: '文本',
  number: '数值',
  boolean: '是/否',
  image: '图片',
  file: '文件',
}

import { generateClientId } from '@/lib/client-id'

function newId(): string {
  return generateClientId()
}

export function createEmptyExtensionNode(): ExtensionAttrNode {
  return {
    id: newId(),
    name: '',
    valueType: 'text',
    value: '',
    children: [],
  }
}

function normalizeNodes(nodes: ExtensionAttrNode[] | undefined): ExtensionAttrNode[] {
  if (!Array.isArray(nodes)) return []
  return nodes.map((n) => ({
    ...n,
    children: normalizeNodes(n.children),
  }))
}

function updateAtPath(
  nodes: ExtensionAttrNode[],
  path: number[],
  fn: (n: ExtensionAttrNode) => ExtensionAttrNode,
): ExtensionAttrNode[] {
  if (path.length === 0) return nodes
  const [head, ...rest] = path
  if (rest.length === 0) {
    return nodes.map((n, i) => (i === head ? fn(n) : n))
  }
  return nodes.map((n, i) =>
    i === head ? { ...n, children: updateAtPath(n.children ?? [], rest, fn) } : n,
  )
}

function removeAtPath(nodes: ExtensionAttrNode[], path: number[]): ExtensionAttrNode[] {
  if (path.length === 1) return nodes.filter((_, i) => i !== path[0])
  const [head, ...rest] = path
  return nodes.map((n, i) =>
    i === head ? { ...n, children: removeAtPath(n.children ?? [], rest) } : n,
  )
}

/** 在 parentPath 指定的节点下追加子节点；parentPath 为空表示根级追加兄弟 */
function appendChild(
  nodes: ExtensionAttrNode[],
  parentPath: number[],
  child: ExtensionAttrNode,
): ExtensionAttrNode[] {
  if (parentPath.length === 0) {
    return [...nodes, child]
  }
  const [head, ...rest] = parentPath
  if (rest.length === 0) {
    return nodes.map((n, i) => {
      if (i !== head) return n
      const ch = n.children ?? []
      return { ...n, children: [...ch, child] }
    })
  }
  return nodes.map((n, i) =>
    i === head ? { ...n, children: appendChild(n.children ?? [], rest, child) } : n,
  )
}

type Props = {
  value: ExtensionAttrNode[] | undefined
  onChange: (next: ExtensionAttrNode[]) => void
}

export function AccessoryExtensionEditor({ value, onChange }: Props) {
  const nodes = useMemo(() => normalizeNodes(value), [value])
  const [pickParentMode, setPickParentMode] = useState(false)
  const nameSuggestions = useDictionary('accessory.extension_attr_name')
  const listId = useMemo(() => `ext-attr-${newId()}`, [])

  function patchPath(path: number[], patch: Partial<ExtensionAttrNode>) {
    onChange(updateAtPath(nodes, path, (n) => ({ ...n, ...patch })))
  }

  function removePath(path: number[]) {
    onChange(removeAtPath(nodes, path))
  }

  function onRowClick(path: number[]) {
    if (!pickParentMode) return
    onChange(appendChild(nodes, path, createEmptyExtensionNode()))
    setPickParentMode(false)
  }

  return (
    <div className="space-y-3 rounded-lg border bg-muted/20 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label className="text-sm font-medium">扩展属性（可选多级嵌套）</Label>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setPickParentMode(false)
              onChange([...nodes, createEmptyExtensionNode()])
            }}
          >
            <Plus className="size-3.5" />
            增加其它属性
          </Button>
          <Button
            type="button"
            size="sm"
            variant={pickParentMode ? 'default' : 'outline'}
            onClick={() => setPickParentMode((v) => !v)}
          >
            <ChevronRight className="size-3.5" />
            {pickParentMode ? '取消子属性' : '增加子属性'}
          </Button>
        </div>
      </div>
      {pickParentMode && (
        <p className="text-xs text-amber-700 dark:text-amber-300">
          请点击要成为父级的属性行，将在其下新增一条子属性。
        </p>
      )}

      {nodes.length === 0 ? (
        <p className="text-xs text-muted-foreground">暂无扩展属性，可使用上方按钮添加。</p>
      ) : (
        <ul className="space-y-2">
          {nodes.map((node, index) => (
            <ExtensionBranch
              key={node.id}
              node={node}
              path={[index]}
              depth={0}
              allRoots={nodes}
              listId={listId}
              nameSuggestions={nameSuggestions}
              pickParentMode={pickParentMode}
              onRowClick={onRowClick}
              onPatch={patchPath}
              onRemove={removePath}
            />
          ))}
        </ul>
      )}
    </div>
  )
}

function ExtensionBranch({
  node,
  path,
  depth,
  allRoots,
  listId,
  nameSuggestions,
  pickParentMode,
  onRowClick,
  onPatch,
  onRemove,
}: {
  node: ExtensionAttrNode
  path: number[]
  depth: number
  allRoots: ExtensionAttrNode[]
  listId: string
  nameSuggestions: DictionaryEntry[]
  pickParentMode: boolean
  onRowClick: (path: number[]) => void
  onPatch: (path: number[], patch: Partial<ExtensionAttrNode>) => void
  onRemove: (path: number[]) => void
}) {
  const children = node.children ?? []

  return (
    <li className="space-y-2">
      <ExtensionRow
        node={node}
        depth={depth}
        allRoots={allRoots}
        listId={listId}
        nameSuggestions={nameSuggestions}
        pickParentMode={pickParentMode}
        onRowClick={() => onRowClick(path)}
        onPatch={(patch) => onPatch(path, patch)}
        onRemove={() => onRemove(path)}
      />
      {children.length > 0 && (
        <div
          className={cn(
            'mt-3 rounded-lg border border-primary/25 border-l-4 border-l-primary',
            'bg-primary/[0.06] py-3 pr-2 shadow-inner dark:bg-primary/[0.12]',
            'pl-3 sm:pl-4',
            depth === 0 ? 'ml-0' : 'ml-1 sm:ml-2',
          )}
        >
          <div className="mb-2.5 flex items-center gap-2 text-primary">
            <CornerDownRight className="size-4 shrink-0 opacity-90" aria-hidden />
            <span className="text-xs font-semibold tracking-wide">
              子属性
              <span className="ml-1.5 font-mono text-[11px] font-normal text-primary/80 tabular-nums">
                第 {depth + 1} 层 · {children.length} 项
              </span>
            </span>
          </div>
          <ul className="space-y-3 border-l-2 border-primary/35 pl-3 sm:pl-4">
            {children.map((ch, i) => (
              <ExtensionBranch
                key={ch.id}
                node={ch}
                path={[...path, i]}
                depth={depth + 1}
                allRoots={allRoots}
                listId={listId}
                nameSuggestions={nameSuggestions}
                pickParentMode={pickParentMode}
                onRowClick={onRowClick}
                onPatch={onPatch}
                onRemove={onRemove}
              />
            ))}
          </ul>
        </div>
      )}
    </li>
  )
}

function ExtensionRow({
  node,
  depth,
  allRoots,
  listId,
  nameSuggestions,
  pickParentMode,
  onRowClick,
  onPatch,
  onRemove,
}: {
  node: ExtensionAttrNode
  depth: number
  allRoots: ExtensionAttrNode[]
  listId: string
  nameSuggestions: DictionaryEntry[]
  pickParentMode: boolean
  onRowClick: () => void
  onPatch: (patch: Partial<ExtensionAttrNode>) => void
  onRemove: () => void
}) {
  const peerNameToVt = useMemo(
    () => buildPeerNameValueTypeMap(allRoots, node.id),
    [allRoots, node.id],
  )

  const idSuffix = node.id
  const valueStr =
    node.value === undefined || node.value === null
      ? ''
      : typeof node.value === 'boolean'
        ? ''
        : String(node.value)

  const isNewName =
    node.name.trim() !== '' &&
    !nameSuggestions.some((it) => it.value.toLowerCase() === node.name.trim().toLowerCase())

  return (
    <div
      className={cn(
        'rounded-md border bg-background p-3 grid gap-2 sm:grid-cols-12 sm:gap-x-2 sm:items-end',
        depth === 0 && 'ring-1 ring-border/80',
        depth > 0 && 'border-primary/30 bg-background shadow-sm ring-1 ring-primary/15',
        pickParentMode && 'cursor-pointer ring-2 ring-primary/40 hover:bg-accent/40',
      )}
      onClick={pickParentMode ? onRowClick : undefined}
      role={pickParentMode ? 'button' : undefined}
    >
      {depth > 0 && (
        <div className="sm:col-span-12 -mx-0.5 mb-1 flex items-center gap-2 border-b border-primary/15 pb-2">
          <span className="inline-flex items-center gap-1 rounded-md bg-primary/12 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary dark:bg-primary/20">
            <CornerDownRight className="size-3" aria-hidden />
            子项 · 层级 {depth}
          </span>
        </div>
      )}
      <div className="sm:col-span-4 space-y-1">
        <Label className="text-[11px] text-muted-foreground">属性名（可选可填）</Label>
        <div className="relative">
          <Input
            list={`${listId}-${idSuffix}`}
            value={node.name}
            onChange={(e) => {
              const name = e.target.value
              const key = name.trim().toLowerCase()
              const fromPeerOrHeuristic =
                key.length > 0 ? peerNameToVt.get(key) ?? inferExtensionValueType(name) : null
              if (fromPeerOrHeuristic && fromPeerOrHeuristic !== node.valueType) {
                onPatch({
                  name,
                  valueType: fromPeerOrHeuristic,
                  value: defaultValueForExtensionType(fromPeerOrHeuristic),
                })
              } else {
                onPatch({ name })
              }
            }}
            onClick={(e) => e.stopPropagation()}
            placeholder="例：颜色、数量、是否覆膜"
            maxLength={200}
            autoComplete="off"
            className={isNewName ? 'pr-7' : undefined}
          />
          <datalist id={`${listId}-${idSuffix}`}>
            {nameSuggestions.map((it) => (
              <option key={it.value} value={it.value}>
                {it.label ?? `${it.value}（用过 ${it.usageCount} 次）`}
              </option>
            ))}
          </datalist>
          {isNewName && node.name.trim() && (
            <Sparkles
              aria-label="新名称，提交后加入字典"
              className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 size-3.5 text-amber-500"
            />
          )}
        </div>
      </div>

      <div className="sm:col-span-3 space-y-1">
        <Label className="text-[11px] text-muted-foreground">值类型</Label>
        <Select
          value={node.valueType}
          onValueChange={(v) => {
            const vt = v as ExtensionValueType
            let nextVal: string | number | boolean | null = ''
            if (vt === 'boolean') nextVal = false
            if (vt === 'number') nextVal = 0
            onPatch({ valueType: vt, value: nextVal })
          }}
        >
          <SelectTrigger className="w-full" onClick={(e) => e.stopPropagation()}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {EXTENSION_VALUE_TYPES.map((vt) => (
              <SelectItem key={vt} value={vt}>
                {VALUE_TYPE_LABEL[vt]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="sm:col-span-4 space-y-1">
        <Label className="text-[11px] text-muted-foreground">值</Label>
        <div onClick={(e) => e.stopPropagation()}>
          {node.valueType === 'boolean' ? (
            <div className="flex items-center gap-2 h-9 px-1">
              <Checkbox
                checked={node.value === true}
                onCheckedChange={(c) => onPatch({ value: c === true })}
              />
              <span className="text-sm text-muted-foreground">{node.value === true ? '是' : '否'}</span>
            </div>
          ) : node.valueType === 'number' ? (
            <Input
              type="number"
              step="any"
              value={typeof node.value === 'number' ? node.value : ''}
              onChange={(e) => {
                const n = parseFloat(e.target.value)
                onPatch({ value: Number.isFinite(n) ? n : 0 })
              }}
            />
          ) : (
            <Input
              placeholder={node.valueType === 'image' ? '图片 URL' : node.valueType === 'file' ? '文件 URL / 路径' : '文本'}
              value={valueStr}
              onChange={(e) => onPatch({ value: e.target.value })}
              maxLength={8000}
            />
          )}
        </div>
      </div>

      <div className="sm:col-span-1 flex justify-end pb-1">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="text-destructive"
          title="删除"
          onClick={(e) => {
            e.stopPropagation()
            onRemove()
          }}
        >
          <Trash2 className="size-4" />
        </Button>
      </div>

      {depth > 6 && (
        <p className="sm:col-span-12 text-[11px] text-amber-700 dark:text-amber-400">
          嵌套较深，若保存失败请减少层级。
        </p>
      )}
    </div>
  )
}
