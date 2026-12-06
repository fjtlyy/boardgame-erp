'use client'

import { useMemo, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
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
  CARGO_HEIGHT_PRESETS,
  PALLET_PRESETS,
  planPallet,
  suggestCartons,
  type CartonOption,
  type OrderBox,
} from '@/lib/pack-calc'
import { loadPackOrderBoxes, searchPackOrders, type PackOrderHit } from '@/server/pack-tool'

import { CartonView, PalletView } from './pack-view'

type Mode = 'manual' | 'order'

function mm(n: number) {
  return `${Math.round(n)} mm`
}

function pct(n: number) {
  return `${Math.round(n * 1000) / 10}%`
}

function NumField({
  label,
  value,
  onChange,
  min = 0,
  step = 1,
}: {
  label: string
  value: number
  onChange: (n: number) => void
  min?: number
  step?: number
}) {
  return (
    <div className="space-y-1.5">
      <Label className="text-sm">{label}</Label>
      <Input
        type="number"
        min={min}
        step={step}
        value={Number.isFinite(value) ? value : ''}
        onChange={(e) => onChange(e.target.value === '' ? Number.NaN : Number(e.target.value))}
      />
    </div>
  )
}

function OptionalField({
  label,
  value,
  onChange,
  placeholder = '不限制',
}: {
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
}) {
  return (
    <div className="space-y-1.5">
      <Label className="text-sm">{label}</Label>
      <Input
        type="number"
        min={0}
        step="any"
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  )
}

function optionalNumber(text: string): number | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  const n = Number(trimmed)
  return Number.isFinite(n) && n > 0 ? n : Number.NaN
}

function pairError(min: number | null, max: number | null, label: string) {
  if (Number.isNaN(min) || Number.isNaN(max)) return `${label}请填大于 0 的数，或留空`
  if (min != null && max != null && min > max) return `${label}的最小值不能大于最大值`
  return ''
}

function weightLabel(grams: number) {
  if (grams >= 1000) return `${Math.round(grams / 100) / 10} kg`
  return `${Math.round(grams)} g`
}

function cartonText(option: CartonOption) {
  const tail = option.exact ? '数量整除' : `末箱空 ${option.emptySlots} 件`
  const weight = option.weightG != null ? `，单箱 ${weightLabel(option.weightG)}` : ''
  return `每箱 ${option.perCarton} 件${weight}，共 ${option.cartonCount} 箱，${tail}`
}

export function PackTool() {
  const [mode, setMode] = useState<Mode>('manual')
  const [lengthMm, setLengthMm] = useState(300)
  const [widthMm, setWidthMm] = useState(220)
  const [heightMm, setHeightMm] = useState(80)
  const [quantity, setQuantity] = useState(500)
  const [wallMm, setWallMm] = useState(5)
  const [kindsText, setKindsText] = useState('')
  const [minLengthText, setMinLengthText] = useState('')
  const [maxLengthText, setMaxLengthText] = useState('')
  const [minWidthText, setMinWidthText] = useState('')
  const [maxWidthText, setMaxWidthText] = useState('')
  const [minHeightText, setMinHeightText] = useState('')
  const [maxHeightText, setMaxHeightText] = useState('')
  const [unitWeightText, setUnitWeightText] = useState('')
  const [minWeightText, setMinWeightText] = useState('')
  const [maxWeightText, setMaxWeightText] = useState('')
  const [minPerText, setMinPerText] = useState('')
  const [maxPerText, setMaxPerText] = useState('')

  const [keyword, setKeyword] = useState('')
  const [hits, setHits] = useState<PackOrderHit[]>([])
  const [orderError, setOrderError] = useState('')
  const [searching, setSearching] = useState(false)
  const [boxes, setBoxes] = useState<OrderBox[]>([])
  const [orderCode, setOrderCode] = useState('')
  const [source, setSource] = useState('')

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [presetId, setPresetId] = useState<string>('uk')
  const [customL, setCustomL] = useState(1200)
  const [customW, setCustomW] = useState(1000)
  const [heightId, setHeightId] = useState('2100')
  const [customH, setCustomH] = useState(2100)
  const [thickness, setThickness] = useState(150)
  const [minCargoText, setMinCargoText] = useState('')
  const [minPalletBoxesText, setMinPalletBoxesText] = useState('')
  const [maxPalletBoxesText, setMaxPalletBoxesText] = useState('')

  const kinds = kindsText.trim() === '' ? null : Math.floor(Number(kindsText))
  const kindsInvalid = kindsText.trim() !== '' && !(typeof kinds === 'number' && kinds >= 1)
  const minLengthMm = optionalNumber(minLengthText)
  const maxLengthMm = optionalNumber(maxLengthText)
  const minWidthMm = optionalNumber(minWidthText)
  const maxWidthMm = optionalNumber(maxWidthText)
  const minHeightMm = optionalNumber(minHeightText)
  const maxHeightMm = optionalNumber(maxHeightText)
  const unitWeightG = optionalNumber(unitWeightText)
  const minCartonWeightG = optionalNumber(minWeightText)
  const maxCartonWeightG = optionalNumber(maxWeightText)
  const minPerCarton = optionalNumber(minPerText)
  const maxPerCarton = optionalNumber(maxPerText)
  const cartonLimitError =
    pairError(minLengthMm, maxLengthMm, '外箱长度') ||
    pairError(minWidthMm, maxWidthMm, '外箱宽度') ||
    pairError(minHeightMm, maxHeightMm, '外箱高度') ||
    pairError(minCartonWeightG, maxCartonWeightG, '单箱重量') ||
    pairError(minPerCarton, maxPerCarton, '每箱件数') ||
    (unitWeightText.trim() && Number.isNaN(unitWeightG) ? '单件重量请填大于 0 的数，或留空' : '') ||
    ((minWeightText.trim() || maxWeightText.trim()) && !unitWeightText.trim()
      ? '要限制单箱重量，请先填写单件重量'
      : '')
  const inputReady =
    lengthMm > 0 && widthMm > 0 && heightMm > 0 && quantity >= 1 && wallMm >= 0 && !kindsInvalid && !cartonLimitError

  const options = useMemo(() => {
    if (!inputReady) return []
    return suggestCartons({
      lengthMm,
      widthMm,
      heightMm,
      quantity: Math.floor(quantity),
      wallMm,
      maxKinds: kinds,
      minLengthMm,
      maxLengthMm,
      minWidthMm,
      maxWidthMm,
      minHeightMm,
      maxHeightMm,
      unitWeightG,
      minCartonWeightG,
      maxCartonWeightG,
      minPerCarton,
      maxPerCarton,
    })
  }, [
    inputReady,
    lengthMm,
    widthMm,
    heightMm,
    quantity,
    wallMm,
    kinds,
    minLengthMm,
    maxLengthMm,
    minWidthMm,
    maxWidthMm,
    minHeightMm,
    maxHeightMm,
    unitWeightG,
    minCartonWeightG,
    maxCartonWeightG,
    minPerCarton,
    maxPerCarton,
  ])

  const selected = options.find((option) => option.id === selectedId) ?? options[0] ?? null

  const preset = PALLET_PRESETS.find((item) => item.id === presetId)
  const palletL = preset ? preset.lengthMm : customL
  const palletW = preset ? preset.widthMm : customW
  const cargoHeight = heightId === 'custom' ? customH : Number(heightId)
  const minCargoHeight = optionalNumber(minCargoText)
  const minCartonsPerPallet = optionalNumber(minPalletBoxesText)
  const maxCartonsPerPallet = optionalNumber(maxPalletBoxesText)
  const palletLimitError =
    pairError(minCargoHeight, cargoHeight > 0 ? cargoHeight : null, '货物高度') ||
    pairError(minCartonsPerPallet, maxCartonsPerPallet, '每托箱数')

  const palletReady =
    Boolean(selected) && palletL > 0 && palletW > 0 && cargoHeight > 0 && thickness >= 0 && !palletLimitError
  const plan = useMemo(() => {
    if (!selected || !palletReady) return null
    return planPallet({
      palletL,
      palletW,
      palletThickness: thickness,
      maxCargoHeight: cargoHeight,
      minCargoHeight,
      cartonL: selected.outerL,
      cartonW: selected.outerW,
      cartonH: selected.outerH,
      cartonCount: selected.cartonCount,
      minCartonsPerPallet,
      maxCartonsPerPallet,
    })
  }, [
    selected,
    palletReady,
    palletL,
    palletW,
    thickness,
    cargoHeight,
    minCargoHeight,
    minCartonsPerPallet,
    maxCartonsPerPallet,
  ])

  async function onSearch() {
    setSearching(true)
    setOrderError('')
    const result = await searchPackOrders(keyword)
    setSearching(false)
    if (!result.ok) {
      setOrderError(result.message)
      setHits([])
      return
    }
    setHits(result.orders)
    if (result.orders.length === 0) setOrderError('没有匹配的订单')
  }

  async function onPickOrder(order: PackOrderHit) {
    setSearching(true)
    setOrderError('')
    const result = await loadPackOrderBoxes(order.id)
    setSearching(false)
    if (!result.ok) {
      setOrderError(result.message)
      setBoxes([])
      return
    }
    setBoxes(result.boxes)
    setOrderCode(order.code)
    setSource(order.code)
    if (result.boxes.length === 0) setOrderError('该订单没有可解析外尺寸的盒子')
  }

  function applyBox(box: OrderBox) {
    setLengthMm(box.lengthMm)
    setWidthMm(box.widthMm)
    setHeightMm(box.heightMm)
    setQuantity(box.quantity)
    setSource(`${orderCode || '订单'} · ${box.label}`)
    setSelectedId(null)
  }

  return (
    <div className="space-y-6">
      <div className="flex gap-2">
        {(
          [
            ['manual', '手动输入'],
            ['order', '从订单读取'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={`h-9 rounded-md border px-4 text-sm ${
              mode === id ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background'
            }`}
            onClick={() => setMode(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>产品</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {mode === 'order' && (
            <div className="space-y-3">
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  value={keyword}
                  placeholder="订单号、标题或客户"
                  onChange={(e) => setKeyword(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void onSearch()
                  }}
                />
                <Button type="button" variant="outline" disabled={searching} onClick={() => void onSearch()}>
                  {searching ? '读取中…' : '查找订单'}
                </Button>
              </div>
              {orderError && <p className="text-sm text-destructive">{orderError}</p>}
              {hits.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {hits.map((order) => (
                    <Button key={order.id} type="button" variant="outline" size="sm" onClick={() => void onPickOrder(order)}>
                      {order.code} · {order.title}
                    </Button>
                  ))}
                </div>
              )}
              {boxes.length > 0 && (
                <div className="space-y-2">
                  <p className="text-sm text-muted-foreground">选择盒子，带入外尺寸和数量</p>
                  <div className="flex flex-col gap-2">
                    {boxes.map((box) => (
                      <button
                        key={box.componentId}
                        type="button"
                        className="rounded-md border px-3 py-2 text-left text-sm hover:bg-accent"
                        onClick={() => applyBox(box)}
                      >
                        {box.label} · {mm(box.lengthMm)} × {mm(box.widthMm)} × {mm(box.heightMm)} · {box.quantity} 件
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <NumField label="长 (mm)" value={lengthMm} onChange={setLengthMm} min={1} />
            <NumField label="宽 (mm)" value={widthMm} onChange={setWidthMm} min={1} />
            <NumField label="高 (mm)" value={heightMm} onChange={setHeightMm} min={1} />
            <NumField label="数量" value={quantity} onChange={setQuantity} min={1} />
            <NumField label="外箱壁厚 (mm，每侧)" value={wallMm} onChange={setWallMm} min={0} step={0.5} />
            <div className="space-y-1.5">
              <Label className="text-sm">外箱种类上限</Label>
              <Input
                type="number"
                min={1}
                step={1}
                placeholder="留空则列出全部"
                value={kindsText}
                onChange={(e) => setKindsText(e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-3">
            <div>
              <p className="text-sm font-medium">外箱限制</p>
              <p className="text-xs text-muted-foreground">留空表示不限制。尺寸对应方案里的长、宽、高。未填最大边时，单边仍不超过 1200 mm。</p>
            </div>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <OptionalField label="最小长 (mm)" value={minLengthText} onChange={setMinLengthText} />
              <OptionalField label="最小宽 (mm)" value={minWidthText} onChange={setMinWidthText} />
              <OptionalField label="最小高 (mm)" value={minHeightText} onChange={setMinHeightText} />
              <OptionalField label="最大长 (mm)" value={maxLengthText} onChange={setMaxLengthText} />
              <OptionalField label="最大宽 (mm)" value={maxWidthText} onChange={setMaxWidthText} />
              <OptionalField label="最大高 (mm)" value={maxHeightText} onChange={setMaxHeightText} />
              <OptionalField label="单件重量 (g)" value={unitWeightText} onChange={setUnitWeightText} placeholder="用于计算单箱重量" />
              <OptionalField label="单箱最小重量 (g)" value={minWeightText} onChange={setMinWeightText} />
              <OptionalField label="单箱最大重量 (g)" value={maxWeightText} onChange={setMaxWeightText} />
              <OptionalField label="每箱最少件数" value={minPerText} onChange={setMinPerText} />
              <OptionalField label="每箱最多件数" value={maxPerText} onChange={setMaxPerText} />
            </div>
          </div>
          {source && mode === 'order' && <p className="text-sm text-muted-foreground">当前：{source}</p>}
          {kindsInvalid && <p className="text-sm text-destructive">种类上限请填大于 0 的整数，或留空</p>}
          {cartonLimitError && <p className="text-sm text-destructive">{cartonLimitError}</p>}
          {!inputReady && !kindsInvalid && !cartonLimitError && (
            <p className="text-sm text-muted-foreground">请填写大于 0 的尺寸和数量</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>外箱方案</CardTitle>
        </CardHeader>
        <CardContent>
          {options.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              没有合适的外箱方案。可以放宽尺寸、重量或每箱件数，或减小壁厚。
            </p>
          ) : (
            <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
              <div className="max-h-[520px] space-y-2 overflow-y-auto pr-1">
                {options.map((option, index) => {
                  const active = selected?.id === option.id
                  return (
                    <button
                      key={option.id}
                      type="button"
                      className={`w-full rounded-md border px-3 py-2 text-left text-sm ${
                        active ? 'border-primary bg-primary/5' : 'border-border hover:bg-accent'
                      }`}
                      onClick={() => setSelectedId(option.id)}
                    >
                      <div className="font-medium">
                        {index + 1}. {option.outerL} × {option.outerW} × {option.outerH} mm
                      </div>
                      <div className="mt-1 text-muted-foreground">{cartonText(option)}</div>
                      <div className="text-muted-foreground">体积利用率 {pct(option.utilization)}</div>
                    </button>
                  )
                })}
              </div>
              {selected && (
                <div className="space-y-3">
                  <CartonView
                    productL={selected.itemL}
                    productW={selected.itemW}
                    productH={selected.itemH}
                    nL={selected.nL}
                    nW={selected.nW}
                    nH={selected.nH}
                    outerL={selected.outerL}
                    outerW={selected.outerW}
                    outerH={selected.outerH}
                    wall={wallMm}
                  />
                  <p className="text-xs text-muted-foreground">拖动旋转，滚轮缩放。蓝色标注是单件产品，棕色标注是外箱。</p>
                  <div className="space-y-1 text-sm">
                    <p>
                      外箱 {selected.outerL} × {selected.outerW} × {selected.outerH} mm，壁厚每侧 {wallMm} mm。
                    </p>
                    <p>
                      产品按 {selected.itemL} × {selected.itemW} × {selected.itemH} mm 摆放，
                      {selected.nL} × {selected.nW} × {selected.nH}，共 {selected.nH} 层。
                    </p>
                    <p>
                      {cartonText(selected)}，体积利用率 {pct(selected.utilization)}。
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {selected && (
        <Card>
          <CardHeader>
            <CardTitle>装托</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="space-y-1.5">
                <Label className="text-sm">托板</Label>
                <Select
                  value={presetId}
                  onValueChange={(value) => {
                    setPresetId(value)
                    const next = PALLET_PRESETS.find((item) => item.id === value)
                    if (next) {
                      setCustomL(next.lengthMm)
                      setCustomW(next.widthMm)
                    }
                  }}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PALLET_PRESETS.map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.name} {item.lengthMm}×{item.widthMm}
                      </SelectItem>
                    ))}
                    <SelectItem value="custom">自定义</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {presetId === 'custom' && (
                <>
                  <NumField label="托板长 (mm)" value={customL} onChange={setCustomL} min={1} />
                  <NumField label="托板宽 (mm)" value={customW} onChange={setCustomW} min={1} />
                </>
              )}
              <div className="space-y-1.5">
                <Label className="text-sm">货物限高</Label>
                <Select value={heightId} onValueChange={setHeightId}>
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CARGO_HEIGHT_PRESETS.map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.label}
                      </SelectItem>
                    ))}
                    <SelectItem value="custom">自定义</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {heightId === 'custom' && <NumField label="限高 (mm)" value={customH} onChange={setCustomH} min={1} />}
              <OptionalField label="最低货物高度 (mm)" value={minCargoText} onChange={setMinCargoText} />
              <NumField label="托板厚度 (mm)" value={thickness} onChange={setThickness} min={0} />
              <OptionalField label="每托最少箱数" value={minPalletBoxesText} onChange={setMinPalletBoxesText} />
              <OptionalField label="每托最多箱数" value={maxPalletBoxesText} onChange={setMaxPalletBoxesText} />
            </div>

            {palletLimitError ? (
              <p className="text-sm text-destructive">{palletLimitError}</p>
            ) : !plan ? (
              <p className="text-sm text-muted-foreground">
                此外箱在当前托板和限制下放不下。可以放宽高度或每托箱数，或换更大的托板。
              </p>
            ) : (
              <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
                <div className="space-y-2">
                  <PalletView plan={plan} />
                  <p className="text-xs text-muted-foreground">
                    标注是托板的长、宽，以及含托板的总高。图示为一托的摆法。
                  </p>
                </div>
                <div className="space-y-1 text-sm">
                  <p>
                    托板 {plan.palletL} × {plan.palletW} mm，厚度 {plan.palletThickness} mm。
                  </p>
                  <p>
                    外箱{plan.upright ? '立放' : '侧放'}，垂直边 {plan.cartonH} mm。
                    {plan.mixed ? '层内有侧向补空。' : ''}
                  </p>
                  <p>
                    {plan.layers === 1
                      ? `1 层 ${plan.topCount} 箱，每托 ${plan.perPallet} 箱。`
                      : plan.topCount < plan.perLayer
                        ? `满层 ${plan.perLayer} 箱，顶层 ${plan.topCount} 箱，共 ${plan.layers} 层，每托 ${plan.perPallet} 箱。`
                        : `每层 ${plan.perLayer} 箱，${plan.layers} 层，每托 ${plan.perPallet} 箱。`}
                  </p>
                  <p>
                    共 {plan.palletCount} 托
                    {plan.palletCount > 1 ? `，末托 ${plan.lastPalletCartons} 箱` : ''}。
                  </p>
                  <p>托面利用率 {pct(plan.footprintUtil)}。</p>
                  <p>
                    货物高 {plan.cargoHeight} mm，含托总高 {plan.totalHeight} mm。
                  </p>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  )
}
