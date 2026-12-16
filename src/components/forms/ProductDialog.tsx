'use client'

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Boxes, History, Layers, Loader2, Package, Pencil, Plus, Sparkles, Trash2, Undo2 } from 'lucide-react'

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
  decideGameNameAutoload,
  draftFromHistoryCard,
  gameNameSourceKey,
  type GameNameMatch,
  type HistoryProductCard,
} from '@/lib/smart-order-entry'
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

type LoadedSource = { key: string; card: HistoryProductCard }

function snapshotOf(sets: number, components: DraftComponent[]): string {
  return JSON.stringify({
    sets,
    components: components.map((c) => ({ type: c.type, alias: c.alias ?? null, values: c.values })),
  })
}

export function ProductDialog({
  initial,
  customerId,
  onClose,
  onSave,
  onAutoloadSource,
}: {
  initial?: DraftProduct
  /** 模板/最近值按客户维度匹配，避免串客户 */
  customerId?: string | null
  onClose: () => void
  onSave: (product: DraftProduct) => void
  /** 游戏名自动加载命中历史订单时回调（返单文件引用带入提示用） */
  onAutoloadSource?: (card: HistoryProductCard) => void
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

  // 游戏名自动加载：填名称 → 精确同名自动加载最近一次全部数据，模糊给候选
  const [match, setMatch] = useState<GameNameMatch | null>(null)
  const [matchLoading, setMatchLoading] = useState(false)
  const [loadedSource, setLoadedSource] = useState<LoadedSource | null>(null)
  const [pendingConfirm, setPendingConfirm] = useState<HistoryProductCard | null>(null)
  const nameTouchedRef = useRef(false)
  const loadedKeyRef = useRef<string | null>(null)
  const loadedSnapshotRef = useRef<string | null>(null)
  const dismissedKeyRef = useRef<string | null>(null)
  const undoRef = useRef<{
    sets: number
    components: DraftComponent[]
    loadedSource: LoadedSource | null
    snapshot: string | null
  } | null>(null)
  const stateRef = useRef({ sets, components })
  useEffect(() => {
    stateRef.current = { sets, components }
  }, [sets, components])
  const seqRef = useRef(0)

  // 商品名建议（来自 dictionary group=product_name）
  const productNameSuggestions = useDictionary('product_name')
  const datalistId = useId()

  function hasManualContent(): boolean {
    const cur = stateRef.current
    if (loadedSnapshotRef.current) {
      return snapshotOf(cur.sets, cur.components) !== loadedSnapshotRef.current
    }
    return cur.components.length > 0 || cur.sets !== (initial?.sets ?? 1000)
  }

  function applyCard(card: HistoryProductCard) {
    const draft = draftFromHistoryCard(card)
    const next: DraftComponent[] = sortDraftComponents(
      draft.components.map((c) => ({
        draftId: generateClientId(),
        type: c.type,
        alias: c.alias ?? undefined,
        values: c.values,
      })),
    )
    undoRef.current = {
      sets: stateRef.current.sets,
      components: stateRef.current.components,
      loadedSource,
      snapshot: loadedSnapshotRef.current,
    }
    setSets(draft.sets)
    setComponents(next)
    if (draft.name) setName(draft.name)
    const key = gameNameSourceKey(card)
    loadedKeyRef.current = key
    loadedSnapshotRef.current = snapshotOf(draft.sets, next)
    setLoadedSource({ key, card })
    setPendingConfirm(null)
    onAutoloadSource?.(card)
  }

  function undoAutoload() {
    const prev = undoRef.current
    if (!prev) return
    setSets(prev.sets)
    setComponents(prev.components)
    loadedKeyRef.current = prev.loadedSource?.key ?? null
    loadedSnapshotRef.current = prev.snapshot
    setLoadedSource(prev.loadedSource)
    undoRef.current = null
  }

  // 输入游戏名称防抖查找：不要求先选客户；精确命中自动加载，已手填内容先确认
  useEffect(() => {
    const trimmed = name.trim()
    if (!nameTouchedRef.current || trimmed.length < 2) {
      setMatch(null)
      return
    }
    const seq = ++seqRef.current
    const id = window.setTimeout(async () => {
      setMatchLoading(true)
      try {
        const res = await fetch('/api/smart-order-entry/game-name', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: trimmed, customerId: customerId || null }),
        })
        const j = await res.json()
        if (seq !== seqRef.current) return
        const result = (j?.ok ? j.match : null) as GameNameMatch | null
        setMatch(result)
        if (!result) return
        const decision = decideGameNameAutoload({
          match: result,
          loadedSourceKey: loadedKeyRef.current,
          hasManualContent: hasManualContent(),
        })
        if (decision === 'load' && result.autoLoad) {
          applyCard(result.autoLoad)
        } else if (decision === 'confirm' && result.autoLoad) {
          if (dismissedKeyRef.current !== gameNameSourceKey(result.autoLoad)) {
            setPendingConfirm(result.autoLoad)
          }
        } else {
          setPendingConfirm(null)
        }
      } catch {
        if (seq === seqRef.current) setMatch(null)
      } finally {
        if (seq === seqRef.current) setMatchLoading(false)
      }
    }, 400)
    return () => window.clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, customerId])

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
                <Label className="text-xs">游戏名称（填入自动加载最近一次同名数据，可空 → 散件）</Label>
                <div className="relative">
                  <Input
                    list={datalistId}
                    value={name}
                    onChange={(e) => {
                      nameTouchedRef.current = true
                      setName(e.target.value)
                    }}
                    placeholder="如：卡特岛 / 龙腾世界（同名自动带入套数与全部配件）"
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

            {loadedSource && (
              <div className="border rounded-md px-3 py-2 bg-emerald-500/5 border-emerald-500/30 text-emerald-900 dark:text-emerald-200 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-sm min-w-0">
                  <Sparkles className="size-4 shrink-0" />
                  <span className="truncate">
                    已自动加载「{loadedSource.card.productName}」最近数据：来源
                    {loadedSource.card.source === 'template'
                      ? '商品模板'
                      : `订单 ${loadedSource.card.orderCode}`}
                    （{loadedSource.card.customerName} · {loadedSource.card.orderDate}），套数与全部配件已填入，请核对
                    {loadedSource.card.stale ? '；该订单超 6 个月，价格可能已变动' : ''}
                  </span>
                </div>
                <Button size="sm" variant="outline" onClick={undoAutoload} className="shrink-0">
                  <Undo2 className="size-4" /> 撤销
                </Button>
              </div>
            )}

            {pendingConfirm && (
              <div className="border rounded-md px-3 py-2 bg-amber-500/5 border-amber-500/30 text-amber-900 dark:text-amber-200 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-sm min-w-0">
                  <History className="size-4 shrink-0" />
                  <span className="truncate">
                    找到「{pendingConfirm.productName}」最近数据（{pendingConfirm.customerName} ·{' '}
                    {pendingConfirm.orderCode} · {pendingConfirm.orderDate}），当前已填内容不会自动覆盖
                  </span>
                </div>
                <div className="flex gap-1.5 shrink-0">
                  <Button size="sm" variant="outline" onClick={() => applyCard(pendingConfirm)}>
                    加载替换
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      dismissedKeyRef.current = gameNameSourceKey(pendingConfirm)
                      setPendingConfirm(null)
                    }}
                  >
                    保留当前
                  </Button>
                </div>
              </div>
            )}

            {match && (match.kind === 'fuzzy' || match.candidates.length > 1) && (
              <div className="border rounded-md px-3 py-2 space-y-1.5">
                <p className="text-xs text-muted-foreground">
                  {match.kind === 'fuzzy'
                    ? '没有完全同名的游戏，相近的历史版本（点选加载全部数据）：'
                    : '同名历史版本（已自动加载最近一次，可切换其他版本）：'}
                </p>
                <ul className="space-y-1">
                  {match.candidates.map((card) => {
                    const isLoaded = loadedSource?.key === gameNameSourceKey(card)
                    return (
                      <li
                        key={gameNameSourceKey(card)}
                        className="flex items-center justify-between gap-3 text-sm"
                      >
                        <span className="min-w-0 truncate">
                          <strong>{card.productName}</strong>
                          <span className="text-muted-foreground">
                            {' '}
                            · {card.customerName} · {card.orderDate}
                            {card.sets != null ? ` · ${card.sets.toLocaleString()} 套` : ''} ·{' '}
                            {card.summary || `${card.components.length} 个配件`}
                          </span>
                        </span>
                        {isLoaded ? (
                          <Badge variant="secondary" className="shrink-0">已加载</Badge>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            className="shrink-0"
                            onClick={() => applyCard(card)}
                          >
                            加载此版本
                          </Button>
                        )}
                      </li>
                    )
                  })}
                </ul>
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
