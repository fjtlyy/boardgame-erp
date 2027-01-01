'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { saveOrderProductVolumeSetting } from '@/server/order-product-detail'
import type { ProductVolumeSetting } from '@/lib/unit-volume'

export type VolumeEditorComponent = {
  id: string
  label: string
  /** 三维外尺寸文案；缺尺寸为 null（勾选后体积会标不完整，保存前先提醒） */
  sizeText: string | null
}

/**
 * 单套体积口径指定编辑：自动（按盒外尺寸）/ 指定配件（体积相加）/ 手输长宽高。
 * 保存走服务端复核 + 审计；「恢复自动」删除指定行。
 */
export function VolumeSettingEditor({
  orderId,
  productGroup,
  productLabel,
  components,
  current,
  migrated,
}: {
  orderId: string
  productGroup: string
  productLabel: string
  components: VolumeEditorComponent[]
  current: ProductVolumeSetting | null
  migrated: boolean
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<'auto' | 'components' | 'manual'>(
    current?.mode ?? 'auto',
  )
  const [selected, setSelected] = useState<string[]>(
    current?.mode === 'components' ? current.componentIds : [],
  )
  const [dims, setDims] = useState({
    l: current?.mode === 'manual' ? String(current.lengthMm) : '',
    w: current?.mode === 'manual' ? String(current.widthMm) : '',
    h: current?.mode === 'manual' ? String(current.heightMm) : '',
  })
  const [saving, setSaving] = useState(false)

  if (!migrated) {
    return (
      <p className="text-xs text-amber-600 dark:text-amber-400">
        体积指定表未迁移（0076），部署迁移后可指定配件/手输尺寸；当前按自动口径显示。
      </p>
    )
  }

  async function save() {
    let setting: ProductVolumeSetting | null = null
    if (mode === 'components') {
      if (selected.length === 0) {
        toast.error('请至少勾选一个配件，或改用直接输入长宽高')
        return
      }
      setting = { mode: 'components', componentIds: selected }
    } else if (mode === 'manual') {
      const [l, w, h] = [Number(dims.l), Number(dims.w), Number(dims.h)]
      if ([l, w, h].some((d) => !Number.isFinite(d) || d <= 0 || d > 10000)) {
        toast.error('手输长、宽、高都要填大于 0、且不超过 10000 的毫米数')
        return
      }
      setting = { mode: 'manual', lengthMm: l, widthMm: w, heightMm: h }
    }
    setSaving(true)
    try {
      const r = await saveOrderProductVolumeSetting({ orderId, productGroup, setting })
      if (!r.ok) {
        toast.error(r.message)
        return
      }
      toast.success(
        setting === null
          ? `「${productLabel}」已恢复自动：单套体积只按盒外尺寸`
          : `「${productLabel}」体积口径已保存`,
      )
      setOpen(false)
      router.refresh()
    } finally {
      setSaving(false)
    }
  }

  if (!open) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-7 px-2 text-xs"
        onClick={() => setOpen(true)}
      >
        {current ? '改体积口径' : '指定体积口径'}
      </Button>
    )
  }

  return (
    <div className="w-full space-y-3 rounded-md border bg-muted/30 p-3">
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="体积口径">
        {(
          [
            ['auto', '自动（只按盒外尺寸）'],
            ['components', '指定配件（体积相加）'],
            ['manual', '直接输入长宽高'],
          ] as const
        ).map(([value, label]) => (
          <Button
            key={value}
            type="button"
            size="sm"
            variant={mode === value ? 'default' : 'outline'}
            onClick={() => setMode(value)}
          >
            {label}
          </Button>
        ))}
      </div>

      {mode === 'components' && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            勾选一个或多个配件：单套体积 = 各配件外尺寸体积 × 单套用量后相加（不是长宽高相加）。
          </p>
          {components.map((c) => (
            <label key={c.id} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={selected.includes(c.id)}
                onCheckedChange={(checked) =>
                  setSelected((prev) =>
                    checked ? [...prev, c.id] : prev.filter((id) => id !== c.id),
                  )
                }
              />
              <span>{c.label}</span>
              {c.sizeText ? (
                <span className="text-xs text-muted-foreground">{c.sizeText}</span>
              ) : (
                <span className="text-xs text-amber-600 dark:text-amber-400">
                  缺三维外尺寸，勾选后体积标不完整
                </span>
              )}
            </label>
          ))}
        </div>
      )}

      {mode === 'manual' && (
        <div className="flex flex-wrap items-end gap-2">
          {(
            [
              ['l', '长 mm'],
              ['w', '宽 mm'],
              ['h', '高 mm'],
            ] as const
          ).map(([key, label]) => (
            <div key={key} className="space-y-1">
              <Label htmlFor={`vol-${productGroup}-${key}`} className="text-xs">
                {label}
              </Label>
              <Input
                id={`vol-${productGroup}-${key}`}
                type="number"
                inputMode="decimal"
                min={0}
                className="w-24"
                value={dims[key]}
                onChange={(e) => setDims((prev) => ({ ...prev, [key]: e.target.value }))}
              />
            </div>
          ))}
          <p className="text-xs text-muted-foreground">单套体积 = 长×宽×高</p>
        </div>
      )}

      {mode === 'auto' && (
        <p className="text-xs text-muted-foreground">
          保存后删除现有指定，单套体积恢复只按盒子外尺寸（无盒则显示未估出）。
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={saving} onClick={save}>
          {saving ? '保存中…' : '保存体积口径'}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={saving}
          onClick={() => setOpen(false)}
        >
          取消
        </Button>
      </div>
    </div>
  )
}
