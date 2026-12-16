'use client'

import { useState } from 'react'
import { Boxes, Layers, Package, Pencil, Plus, Trash2 } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { AccessoryFormDialog } from '@/components/forms/AccessoryFormDialog'
import {
  AccessoryTypePickerDialog,
  type AccessoryPickerResult,
} from '@/components/forms/AccessoryTypePickerDialog'
import { ProductDialog, type DraftProduct } from '@/components/forms/ProductDialog'
import { getAccessoryDef } from '@/config/accessoryConfig'
import { generateAccessorySku } from '@/lib/accessory-sku'
import {
  accessoryLastValuesKey,
  stripSkuFromPreset,
} from '@/lib/accessory-last-values-key'
import { generateClientId } from '@/lib/client-id'
import type { HistoryProductCard } from '@/lib/smart-order-entry'

const ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  Layers,
  Package,
  Boxes,
}

export type { DraftProduct } from '@/components/forms/ProductDialog'

export function BomBuilder({
  products,
  onChange,
  customerId,
  onAutoloadSource,
}: {
  products: DraftProduct[]
  onChange: (products: DraftProduct[]) => void
  /** 模板/最近值按客户维度匹配，避免串客户 */
  customerId?: string | null
  onAutoloadSource?: (card: HistoryProductCard) => void
}) {
  const [editing, setEditing] = useState<DraftProduct | null>(null)
  const [creating, setCreating] = useState(false)
  // 散件快捷入口
  const [solePicker, setSolePicker] = useState(false)
  const [soleEditing, setSoleEditing] = useState<{
    type: string
    presetValues?: Record<string, unknown>
  } | null>(null)

  function saveProduct(p: DraftProduct) {
    const exists = products.some((x) => x.draftId === p.draftId)
    onChange(exists ? products.map((x) => (x.draftId === p.draftId ? p : x)) : [...products, p])
    setEditing(null)
    setCreating(false)
  }

  function removeProduct(draftId: string) {
    onChange(products.filter((p) => p.draftId !== draftId))
  }

  function handleSolePick(r: AccessoryPickerResult) {
    setSolePicker(false)
    if (r.kind === 'registered') {
      void (async () => {
        const preset = await fetchAccessoryLastValues(r.code, customerId)
        setSoleEditing({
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
      setSoleEditing({
        type: 'custom',
        presetValues: {
          ...stripSkuFromPreset(preset),
          ...(kindLabel ? { kindLabel } : {}),
        },
      })
    })()
  }

  function saveSole(type: string, values: Record<string, unknown>) {
    const qty = typeof values.quantity === 'number' ? values.quantity : 1000
    const sku =
      typeof values.sku === 'string' && values.sku.trim()
        ? values.sku.trim()
        : generateAccessorySku()
    const alias =
      typeof values.alias === 'string' && values.alias.trim()
        ? values.alias.trim()
        : typeof values.kindLabel === 'string' && values.kindLabel.trim()
          ? values.kindLabel.trim()
          : undefined
    const mergedValues = { ...values, sku, quantity: qty }
    onChange([
      ...products,
      {
        draftId: generateClientId(),
        name: null,
        sets: 1,
        components: [
          {
            draftId: generateClientId(),
            type,
            alias,
            values: mergedValues,
          },
        ],
      },
    ])
    setSoleEditing(null)
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div>
          <CardTitle className="text-base">订单内容</CardTitle>
          <CardDescription>
            按「商品」组织（一个商品下多个配件，整套发货）；散件可直接添加单个配件
          </CardDescription>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => setSolePicker(true)}>
            <Plus className="size-4" /> 添加配件（散件）
          </Button>
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus className="size-4" /> 添加商品
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {products.length === 0 ? (
          <div className="border border-dashed rounded-md py-12 flex flex-col items-center justify-center text-sm text-muted-foreground">
            <Boxes className="size-8 mb-2 opacity-50" />
            还未添加内容，点「添加商品」或「添加配件（散件）」
          </div>
        ) : (
          <ul className="space-y-3">
            {products.map((p) => (
              <li key={p.draftId}>
                <ProductCard
                  product={p}
                  onEdit={p.name ? () => setEditing(p) : undefined}
                  onRemove={() => removeProduct(p.draftId)}
                />
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      {creating && (
        <ProductDialog customerId={customerId} onClose={() => setCreating(false)} onSave={saveProduct} onAutoloadSource={onAutoloadSource} />
      )}
      {editing && (
        <ProductDialog initial={editing} customerId={customerId} onClose={() => setEditing(null)} onSave={saveProduct} onAutoloadSource={onAutoloadSource} />
      )}

      {/* 散件快捷入口 */}
      <AccessoryTypePickerDialog
        open={solePicker}
        onOpenChange={setSolePicker}
        onPick={handleSolePick}
      />
      {soleEditing && (
        <AccessoryFormDialog
          key={`sole-${soleEditing.type}-${JSON.stringify(soleEditing.presetValues ?? {})}`}
          accessoryCode={soleEditing.type}
          defaultValues={soleEditing.presetValues}
          onSave={(values) => saveSole(soleEditing.type, values)}
          onCancel={() => setSoleEditing(null)}
        />
      )}
    </Card>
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

function ProductCard({
  product,
  onEdit,
  onRemove,
}: {
  product: DraftProduct
  onEdit?: () => void
  onRemove: () => void
}) {
  const isSolo = !product.name
  const estimatedPieces = product.components.reduce((sum, c) => {
    const per = typeof c.values.quantity === 'number' ? c.values.quantity : 0
    return sum + per * product.sets
  }, 0)
  return (
    <div className="border rounded-md p-3 hover:bg-accent/20 transition-colors">
      <div className="flex items-center gap-3">
        <div className="size-10 shrink-0 rounded-md bg-primary/10 text-primary flex items-center justify-center">
          <Package className="size-5" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-semibold">{product.name || '散件'}</span>
            <Badge variant="secondary">{product.sets.toLocaleString()} 套</Badge>
            <Badge variant="outline">{product.components.length} 个配件</Badge>
            <span className="text-xs text-muted-foreground">
              预估 <strong className="text-foreground">{estimatedPieces.toLocaleString()}</strong> 件
            </span>
            {isSolo && <Badge variant="outline" className="text-muted-foreground">无商品名</Badge>}
          </div>
        </div>
        <div className="flex items-center gap-1">
          {onEdit && (
            <Button variant="ghost" size="icon" onClick={onEdit} title="编辑商品">
              <Pencil className="size-4" />
            </Button>
          )}
          <Button variant="ghost" size="icon" onClick={onRemove} title="删除" className="text-destructive">
            <Trash2 className="size-4" />
          </Button>
        </div>
      </div>
      <div className="mt-3 pl-13 grid grid-cols-1 sm:grid-cols-2 gap-2">
        {product.components.map((c) => {
          const def = getAccessoryDef(c.type)
          const Icon = (def?.icon ? ICONS[def.icon] : undefined) ?? Boxes
          return (
            <div
              key={c.draftId}
              className="flex items-center gap-2 border rounded-md px-2.5 py-1.5 bg-card text-xs"
            >
              <Icon className="size-3.5 text-muted-foreground" />
              <span className="font-medium truncate">{c.alias || def?.name || c.type}</span>
              <span className="text-muted-foreground">·</span>
              <span className="text-muted-foreground">{def?.name ?? c.type}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
