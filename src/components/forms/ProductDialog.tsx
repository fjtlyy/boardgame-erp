'use client'

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Boxes, Layers, Loader2, Package, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogScrollBody,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useDictionary } from '@/components/forms/useDictionary'
import { getAccessoryDef, type AccessoryDef } from '@/config/accessoryConfig'
import { generateAccessorySku } from '@/lib/accessory-sku'
import {
  accessoryLastValuesKey,
  stripSkuFromPreset,
} from '@/lib/accessory-last-values-key'
import { generateClientId } from '@/lib/client-id'
import {
  componentLabelFromValues,
  sortComponentsByAccessoryOrder,
} from '@/lib/sort-components'

import { AccessoryFormDialog } from './AccessoryFormDialog'
import {
  AccessoryTypePickerDialog,
  type AccessoryPickerResult,
} from './AccessoryTypePickerDialog'

const ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  Layers,
  Package,
  Boxes,
}

export type DraftComponent = {
  draftId: string
  type: string
  alias?: string
  values: Record<string, unknown>
}

export type DraftProduct = {
  draftId: string
  name: string | null
  /** 商品套数 */
  sets: number
  components: DraftComponent[]
}

function sortDraftComponents(components: DraftComponent[]): DraftComponent[] {
  return sortComponentsByAccessoryOrder(components, (c) => ({
    type: c.type,
    label: componentLabelFromValues(c.alias, c.values),
  }))
}

type TemplateMatch = {
  name: string
  components: Array<{ accessoryCode: string; values: Record<string, unknown> }>
}

export function ProductDialog({
  initial,
  customerId,
  onClose,
  onSave,
}: {
  initial?: DraftProduct
  /** 模板/最近值按客户维度匹配，避免串客户 */
  customerId?: string | null
  onClose: () => void
  onSave: (product: DraftProduct) => void
}) {
  const isEdit = !!initial
  const [name, setName] = useState(initial?.name ?? '')
  const [sets, setSets] = useState<number>(initial?.sets ?? 1000)
  const [components, setComponents] = useState<DraftComponent[]>(() =>
    sortDraftComponents(initial?.components ?? []),
  )
  const [pickerOpen, setPickerOpen] = useState(false)
  const [editingCmp, setEditingCmp] = useState<{
    draftId?: string
    type: string
    presetValues?: Record<string, unknown>
  } | null>(null)

  // 模板匹配
  const [templateMatch, setTemplateMatch] = useState<TemplateMatch | null>(null)
  const [matchLoading, setMatchLoading] = useState(false)
  const lastFetchedRef = useRef<string>('')

  // 商品名建议（来自 dictionary group=product_name）
  const productNameSuggestions = useDictionary('product_name')
  const datalistId = useId()

  // 当 name 变化时，去后端尝试匹配模板
  useEffect(() => {
    const trimmed = name.trim()
    if (!trimmed || trimmed === lastFetchedRef.current) return
    const id = window.setTimeout(async () => {
      lastFetchedRef.current = trimmed
      setMatchLoading(true)
      try {
        const res = await fetch(
          `/api/product-templates?name=${encodeURIComponent(trimmed)}${customerId ? `&customerId=${encodeURIComponent(customerId)}` : ''}`,
        )
        const j = await res.json()
        if (j?.ok && j.template) {
          setTemplateMatch({
            name: j.template.name,
            components: j.template.components ?? [],
          })
        } else {
          setTemplateMatch(null)
        }
      } catch {
        setTemplateMatch(null)
      } finally {
        setMatchLoading(false)
      }
    }, 250)
    return () => window.clearTimeout(id)
  }, [name, customerId])

  function loadTemplate() {
    if (!templateMatch) return
    const next: DraftComponent[] = templateMatch.components.map((c) => {
      const restValues = { ...(c.values ?? {}) } as Record<string, unknown>
      delete restValues.sku
      return {
        draftId: generateClientId(),
        type: c.accessoryCode,
        values: { ...restValues },
        alias: typeof c.values?.alias === 'string' ? c.values.alias : undefined,
      }
    })
    setComponents(sortDraftComponents(next))
  }

  function handlePickerPick(r: AccessoryPickerResult) {
    setPickerOpen(false)
    if (r.kind === 'registered') {
      void (async () => {
        const preset = await fetchAccessoryLastValues(r.code, customerId)
        setEditingCmp({
          type: r.code,
          presetValues: preset ? stripSkuFromPreset(preset) : undefined,
        })
      })()
      return
    }
    const kindLabel = r.kindLabel?.trim() || ''
    void (async () => {
      const key = accessoryLastValuesKey('custom', kindLabel ? { kindLabel } : {})
      const preset = await fetchAccessoryLastValues(key, customerId)
      setEditingCmp({
        type: 'custom',
        presetValues: {
          ...stripSkuFromPreset(preset),
          ...(kindLabel ? { kindLabel } : {}),
        },
      })
    })()
  }

  function handleCmpSave(type: string, values: Record<string, unknown>, draftId?: string) {
    const alias =
      typeof values.alias === 'string' && values.alias.trim()
        ? values.alias.trim()
        : typeof values.kindLabel === 'string' && values.kindLabel.trim()
          ? values.kindLabel.trim()
          : undefined
    const prev = draftId ? components.find((x) => x.draftId === draftId)?.values : undefined
    const skuFromForm = typeof values.sku === 'string' && values.sku.trim() ? values.sku.trim() : ''
    const skuFromPrev = typeof prev?.sku === 'string' && prev.sku.trim() ? prev.sku.trim() : ''
    const sku = skuFromForm || skuFromPrev || generateAccessorySku()
    const mergedValues = { ...values, sku }

    if (draftId) {
      setComponents((cs) =>
        sortDraftComponents(
          cs.map((c) => (c.draftId === draftId ? { ...c, type, values: mergedValues, alias } : c)),
        ),
      )
    } else {
      setComponents((cs) =>
        sortDraftComponents([
          ...cs,
          { draftId: generateClientId(), type, values: mergedValues, alias },
        ]),
      )
    }
    setEditingCmp(null)
  }

  function removeCmp(draftId: string) {
    setComponents((cs) => cs.filter((c) => c.draftId !== draftId))
  }

  const canSubmit = sets > 0 && components.length > 0

  function handleSubmit() {
    if (!canSubmit) return
    onSave({
      draftId: initial?.draftId ?? generateClientId(),
      name: name.trim() || null,
      sets,
      components: sortDraftComponents(
        components.map((c) => ({ ...c, values: { ...c.values } })),
      ),
    })
  }

  return (
    <>
      <Dialog open onOpenChange={(v) => !v && onClose()}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{isEdit ? '编辑商品' : '新建商品'}</DialogTitle>
            <DialogDescription>
              一个商品下可挂多个配件（盒子 + 卡牌 + …），整套发货时按「商品套数」统一计算
            </DialogDescription>
          </DialogHeader>

          <DialogScrollBody className="space-y-4">
            <div className="grid grid-cols-12 gap-3">
              <div className="col-span-12 md:col-span-7 space-y-1.5">
                <Label className="text-xs">商品名（可空 → 散件）</Label>
                <div className="relative">
                  <Input
                    list={datalistId}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="如：卡特岛 / 龙腾世界（留空则视为散件）"
                    maxLength={200}
                    autoComplete="off"
                  />
                  <datalist id={datalistId}>
                    {productNameSuggestions.map((e) => (
                      <option key={e.value} value={e.value} />
                    ))}
                  </datalist>
                  {matchLoading && (
                    <Loader2 className="absolute right-2 top-1/2 -translate-y-1/2 size-3.5 animate-spin text-muted-foreground" />
                  )}
                </div>
              </div>
              <div className="col-span-12 md:col-span-5 space-y-1.5">
                <Label className="text-xs">套数 <span className="text-destructive">*</span></Label>
                <Input
                  type="number"
                  min={1}
                  step={1}
                  value={Number.isFinite(sets) ? sets : ''}
                  onChange={(e) => setSets(Math.max(1, parseInt(e.target.value || '0', 10)))}
                />
              </div>
            </div>

            {templateMatch && (
              <div className="border rounded-md px-3 py-2 bg-amber-500/5 border-amber-500/30 text-amber-900 dark:text-amber-200 flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm">
                  <Sparkles className="size-4" />
                  <span>
                    找到历史模板 <strong>{templateMatch.name}</strong>，含 {templateMatch.components.length} 个配件
                  </span>
                </div>
                <Button size="sm" variant="outline" onClick={loadTemplate}>
                  {components.length > 0 ? '替换为模板' : '加载模板'}
                </Button>
              </div>
            )}

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs">配件清单（{components.length}）</Label>
                <Button size="sm" onClick={() => setPickerOpen(true)}>
                  <Plus className="size-4" /> 添加配件
                </Button>
              </div>

              {components.length === 0 ? (
                <div className="border border-dashed rounded-md py-10 text-center text-sm text-muted-foreground">
                  还未添加配件
                </div>
              ) : (
                <ul className="space-y-2">
                  {components.map((c) => (
                    <li key={c.draftId}>
                      <ComponentRow
                        component={c}
                        onEdit={() => setEditingCmp({ draftId: c.draftId, type: c.type })}
                        onRemove={() => removeCmp(c.draftId)}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </DialogScrollBody>

          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>取消</Button>
            <Button onClick={handleSubmit} disabled={!canSubmit}>
              {isEdit ? '保存修改' : '加入订单'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AccessoryTypePickerDialog open={pickerOpen} onOpenChange={setPickerOpen} onPick={handlePickerPick} />

      {editingCmp && (
        <AccessoryFormDialog
          key={`${editingCmp.type}-${editingCmp.draftId ?? 'new'}`}
          accessoryCode={editingCmp.type}
          defaultValues={
            editingCmp.draftId
              ? components.find((c) => c.draftId === editingCmp.draftId)?.values
              : editingCmp.presetValues
          }
          onSave={(values) => handleCmpSave(editingCmp.type, values, editingCmp.draftId)}
          onCancel={() => setEditingCmp(null)}
        />
      )}
    </>
  )
}

async function fetchAccessoryLastValues(
  code: string,
  customerId?: string | null,
): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(
      `/api/accessory-last-values?code=${encodeURIComponent(code)}${customerId ? `&customerId=${encodeURIComponent(customerId)}` : ''}`,
      { cache: 'no-store' },
    )
    const j = await res.json()
    if (j?.ok && j.values) return j.values as Record<string, unknown>
    return null
  } catch {
    return null
  }
}

function ComponentRow({
  component,
  onEdit,
  onRemove,
}: {
  component: DraftComponent
  onEdit: () => void
  onRemove: () => void
}) {
  const def = getAccessoryDef(component.type)
  const Icon = (def?.icon ? ICONS[def.icon] : undefined) ?? Boxes
  const summary = useMemo(() => buildSummary(def, component.values), [def, component.values])

  return (
    <div className="flex items-center gap-3 border rounded-md p-3 hover:bg-accent/30 transition-colors">
      <div className="size-9 shrink-0 rounded-md bg-secondary text-secondary-foreground flex items-center justify-center">
        <Icon className="size-4" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-medium truncate">{component.alias || def?.name || component.type}</span>
          <Badge variant="outline" className="font-mono shrink-0">{def?.name ?? component.type}</Badge>
          {typeof component.values.sku === 'string' && component.values.sku.trim() && (
            <Badge variant="secondary" className="font-mono text-[10px] shrink-0">
              {component.values.sku.trim()}
            </Badge>
          )}
        </div>
        <p className="text-xs text-muted-foreground truncate mt-0.5">{summary}</p>
      </div>
      <div className="flex items-center gap-1">
        <Button variant="ghost" size="icon" onClick={onEdit} title="编辑">
          <Pencil className="size-4" />
        </Button>
        <Button variant="ghost" size="icon" onClick={onRemove} title="删除" className="text-destructive">
          <Trash2 className="size-4" />
        </Button>
      </div>
    </div>
  )
}

function buildSummary(def: AccessoryDef | undefined, values: Record<string, unknown>): string {
  const parts: string[] = []
  const sku = typeof values.sku === 'string' ? values.sku.trim() : ''
  if (sku) parts.push(`SKU ${sku}`)
  const ext = values.extensions
  if (Array.isArray(ext) && ext.length > 0) parts.push(`${ext.length} 项扩展`)
  if (!def) return parts.join(' · ') || ''

  for (const section of def.sections.slice(0, 2)) {
    for (const f of section.fields) {
      if (f.id === 'alias' || f.id === 'quantity') continue
      const v = values[f.id]
      if (v === undefined || v === null || v === '' || v === false) continue
      let display: string = String(v)
      if (f.kind === 'select') {
        display = f.options.find((o) => o.value === v)?.label ?? display
      }
      parts.push(`${f.label}: ${display}`)
      if (parts.length >= 6) return parts.join(' · ')
    }
  }
  return parts.join(' · ') || '（无规格摘要）'
}
