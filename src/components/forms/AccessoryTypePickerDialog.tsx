'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Boxes, Layers, Package, Sparkles } from 'lucide-react'

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogScrollBody,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { ACCESSORY_LIST } from '@/config/accessoryConfig'

import { useDictionary } from './useDictionary'

const ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  Layers,
  Package,
  Boxes,
}

export type AccessoryPickerResult =
  | { kind: 'registered'; code: string }
  | { kind: 'custom'; kindLabel?: string }

export function AccessoryTypePickerDialog({
  open,
  onOpenChange,
  onPick,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  onPick: (r: AccessoryPickerResult) => void
}) {
  const [filter, setFilter] = useState('')
  const [manualKind, setManualKind] = useState('')
  const [registeredCodes, setRegisteredCodes] = useState<string[] | null>(null)
  const kindLabels = useDictionary('accessory.kind_label')
  const wasOpenRef = useRef(false)

  function handleOpenChange(v: boolean) {
    if (!v) setRegisteredCodes(null)
    onOpenChange(v)
  }

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false
      return
    }
    const becameOpen = !wasOpenRef.current
    wasOpenRef.current = true
    if (becameOpen) setRegisteredCodes(null)

    let cancelled = false
    void (async () => {
      try {
        const res = await fetch('/api/accessories/registered-codes', { cache: 'no-store' })
        const j = (await res.json()) as { ok?: boolean; codes?: string[] }
        if (!cancelled) setRegisteredCodes(Array.isArray(j.codes) ? j.codes : [])
      } catch {
        if (!cancelled) setRegisteredCodes([])
      }
    })()
    return () => {
      cancelled = true
    }
  }, [open])

  const registeredSet = useMemo(
    () => (registeredCodes === null ? null : new Set(registeredCodes)),
    [registeredCodes],
  )

  const standardDefs = useMemo(() => {
    const base = ACCESSORY_LIST.filter((d) => d.code !== 'custom')
    if (!registeredSet) return []
    return base.filter((d) => registeredSet.has(d.code))
  }, [registeredSet])

  const customDef = useMemo(() => ACCESSORY_LIST.find((d) => d.code === 'custom'), [])

  const f = filter.trim().toLowerCase()
  const filteredStandard = useMemo(
    () =>
      standardDefs.filter(
        (d) =>
          !f ||
          d.name.toLowerCase().includes(f) ||
          d.code.includes(f) ||
          (d.description?.toLowerCase().includes(f) ?? false),
      ),
    [standardDefs, f],
  )

  const filteredKinds = useMemo(
    () =>
      kindLabels.filter(
        (k) =>
          !f ||
          k.value.toLowerCase().includes(f) ||
          (k.label?.toLowerCase().includes(f) ?? false),
      ),
    [kindLabels, f],
  )

  function closeAndReset() {
    handleOpenChange(false)
    setFilter('')
    setManualKind('')
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>选择配件类型</DialogTitle>
          <DialogDescription>
            「标准配件」仅列出已在订单或商品模板中保存过 SKU 的类型；其余请用自定义配件或下方种类 / 手填。
          </DialogDescription>
        </DialogHeader>

        <DialogScrollBody className="space-y-4">
        <div className="space-y-1.5">
          <Label className="text-xs">筛选</Label>
          <Input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="按名称筛选…"
            autoComplete="off"
          />
        </div>

        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">标准配件（已注册 SKU）</p>
          {registeredCodes === null ? (
            <p className="text-xs text-muted-foreground py-4 text-center border rounded-md border-dashed">
              正在加载已注册类型…
            </p>
          ) : filteredStandard.length === 0 ? (
            <p className="text-xs text-muted-foreground py-4 px-2 border rounded-md border-dashed leading-relaxed">
              暂无已注册 SKU 的标准配件。请先通过订单录入配件并保存 SKU，或使用下方自定义配件。
            </p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {filteredStandard.map((def) => {
                const Icon = (def.icon ? ICONS[def.icon] : undefined) ?? Boxes
                return (
                  <button
                    key={def.code}
                    type="button"
                    onClick={() => {
                      onPick({ kind: 'registered', code: def.code })
                      closeAndReset()
                    }}
                    className="text-left border rounded-md p-3 hover:border-primary/40 hover:bg-accent/30 transition-colors flex items-start gap-2"
                  >
                    <div className="size-8 rounded-md bg-secondary text-secondary-foreground flex items-center justify-center shrink-0">
                      <Icon className="size-3.5" />
                    </div>
                    <div className="min-w-0 space-y-0.5">
                      <div className="font-medium text-sm">{def.name}</div>
                      <div className="text-[11px] text-muted-foreground line-clamp-2">{def.description}</div>
                    </div>
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {customDef && (
          <div className="space-y-2">
            <Separator />
            <p className="text-xs font-medium text-muted-foreground">自定义配件</p>
            <button
              type="button"
              onClick={() => {
                onPick({ kind: 'custom' })
                closeAndReset()
              }}
              className="w-full text-left border rounded-md p-3 hover:border-primary/40 hover:bg-accent/30 transition-colors flex items-start gap-2"
            >
              <div className="size-8 rounded-md bg-secondary text-secondary-foreground flex items-center justify-center shrink-0">
                <Boxes className="size-3.5" />
              </div>
              <div className="min-w-0 space-y-0.5">
                <div className="font-medium text-sm">{customDef.name}</div>
                <div className="text-[11px] text-muted-foreground">{customDef.description}</div>
              </div>
            </button>
          </div>
        )}

        <div className="space-y-2">
          <Separator />
          <p className="text-xs font-medium text-muted-foreground flex items-center gap-1">
            <Sparkles className="size-3" />
            常用种类（按使用频次排序）
          </p>
          {filteredKinds.length === 0 ? (
            <p className="text-xs text-muted-foreground py-2">暂无历史种类，可用手填添加。</p>
          ) : (
            <ul className="max-h-40 overflow-y-auto space-y-1 border rounded-md p-1">
              {filteredKinds.map((k) => (
                <li key={k.value}>
                  <button
                    type="button"
                    onClick={() => {
                      onPick({ kind: 'custom', kindLabel: k.value })
                      closeAndReset()
                    }}
                    className="w-full text-left text-sm px-2 py-1.5 rounded hover:bg-accent"
                  >
                    {k.label ?? k.value}
                    <span className="text-muted-foreground text-[11px] ml-1">· {k.usageCount} 次</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="space-y-2">
          <Separator />
          <Label className="text-xs">手填种类（新建字典项）</Label>
          <div className="flex gap-2">
            <Input
              value={manualKind}
              onChange={(e) => setManualKind(e.target.value)}
              placeholder="例：二战全面战争 — 基础卡牌"
              maxLength={200}
              autoComplete="off"
            />
            <Button
              type="button"
              variant="secondary"
              disabled={!manualKind.trim()}
              onClick={() => {
                onPick({ kind: 'custom', kindLabel: manualKind.trim() })
                closeAndReset()
              }}
            >
              确定
            </Button>
          </div>
        </div>
        </DialogScrollBody>

        <DialogFooter className="sm:justify-end">
          <Button type="button" variant="ghost" onClick={() => handleOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
