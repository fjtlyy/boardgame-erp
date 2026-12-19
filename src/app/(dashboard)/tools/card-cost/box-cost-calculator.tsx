'use client'

import { useMemo, useState, useSyncExternalStore } from 'react'

import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { calcBoxCost, type BoxCostInput, type BoxCostResult, type BoxKind } from '@/lib/box-cost-calc'
import { generateClientId } from '@/lib/client-id'

const DEFAULTS: BoxCostInput = {
  kind: 'lid-base',
  lengthCm: 20,
  widthCm: 15,
  heightCm: 8,
  quantity: 1000,
  foil: false,
  uv: false,
}

const HISTORY_KEY = 'box-cost-history'
const KIND_LABEL: Record<BoxKind, string> = {
  'lid-base': '天地盒',
  'white-card': '白卡盒',
}

type BoxCostRecord = {
  id: string
  at: string
  kind: BoxKind
  lengthCm: number
  widthCm: number
  heightCm: number
  quantity: number
  foil: boolean
  uv: boolean
  totalCost: number
  costPerBox: number
}

const EMPTY_HISTORY: BoxCostRecord[] = []
let historySnapshot: BoxCostRecord[] = EMPTY_HISTORY
let historyLoaded = false
const historyListeners = new Set<() => void>()

function loadHistory(): BoxCostRecord[] {
  try {
    const raw = sessionStorage.getItem(HISTORY_KEY)
    if (!raw) return EMPTY_HISTORY
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? (parsed as BoxCostRecord[]) : EMPTY_HISTORY
  } catch {
    return EMPTY_HISTORY
  }
}

function readHistory() {
  if (!historyLoaded) {
    historySnapshot = loadHistory()
    historyLoaded = true
  }
  return historySnapshot
}

function writeHistory(next: BoxCostRecord[]) {
  historySnapshot = next
  historyLoaded = true
  if (next.length === 0) sessionStorage.removeItem(HISTORY_KEY)
  else sessionStorage.setItem(HISTORY_KEY, JSON.stringify(next))
  historyListeners.forEach((listener) => listener())
}

function subscribeHistory(listener: () => void) {
  historyListeners.add(listener)
  return () => historyListeners.delete(listener)
}

function finishLabel(foil: boolean, uv: boolean) {
  if (foil && uv) return '烫金、UV'
  if (foil) return '烫金'
  if (uv) return 'UV'
  return '无'
}

function recordFrom(input: BoxCostInput, result: BoxCostResult): BoxCostRecord {
  return {
    id: generateClientId(),
    at: new Date().toLocaleString('zh-CN', { hour12: false }),
    kind: input.kind,
    lengthCm: input.lengthCm,
    widthCm: input.widthCm,
    heightCm: input.heightCm,
    quantity: input.quantity,
    foil: input.foil,
    uv: input.uv,
    totalCost: result.totalCost,
    costPerBox: result.costPerBox,
  }
}

function NumField({
  label,
  value,
  onChange,
  step = 1,
  min,
}: {
  label: string
  value: number
  onChange: (n: number) => void
  step?: number
  min?: number
}) {
  return (
    <div className="space-y-1.5">
      <Label className="text-sm">{label}</Label>
      <Input
        type="number"
        step={step}
        min={min}
        value={Number.isFinite(value) ? value : ''}
        onChange={(e) => onChange(parseFloat(e.target.value) || 0)}
      />
    </div>
  )
}

export function BoxCostCalculator() {
  const [input, setInput] = useState<BoxCostInput>(DEFAULTS)
  const history = useSyncExternalStore(subscribeHistory, readHistory, () => EMPTY_HISTORY)

  const result = useMemo(() => {
    try {
      return { data: calcBoxCost(input), error: null }
    } catch (e) {
      return { error: e instanceof Error ? e.message : '计算失败', data: null }
    }
  }, [input])

  const set = <K extends keyof BoxCostInput>(key: K, val: BoxCostInput[K]) => {
    setInput((prev) => ({ ...prev, [key]: val }))
  }

  const saveRecord = () => {
    if (!result.data) return
    writeHistory([recordFrom(input, result.data), ...history])
  }

  const clearHistory = () => {
    writeHistory(EMPTY_HISTORY)
  }

  const r = result.data

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">盒子参数</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-6 md:grid-cols-2">
          <div className="grid gap-4">
            <div className="space-y-1.5">
              <Label className="text-sm">盒型</Label>
              <div className="flex gap-2">
                {(
                  [
                    ['lid-base', '天地盒'],
                    ['white-card', '白卡盒'],
                  ] as const
                ).map(([kind, label]) => (
                  <button
                    key={kind}
                    type="button"
                    className={`h-9 rounded-md border px-3 text-sm ${
                      input.kind === kind
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border bg-background'
                    }`}
                    onClick={() => set('kind', kind as BoxKind)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <NumField
              label="长 (cm)"
              value={input.lengthCm}
              onChange={(n) => set('lengthCm', n)}
              step={0.1}
              min={0}
            />
            <NumField
              label="宽 (cm)"
              value={input.widthCm}
              onChange={(n) => set('widthCm', n)}
              step={0.1}
              min={0}
            />
            <NumField
              label="高 (cm)"
              value={input.heightCm}
              onChange={(n) => set('heightCm', n)}
              step={0.1}
              min={0}
            />
          </div>
          <div className="grid gap-4 content-start">
            <NumField label="数量 (只)" value={input.quantity} onChange={(n) => set('quantity', n)} min={1} />
            <div className="flex flex-col gap-3 pt-2">
              <div className="flex items-center gap-2">
                <Checkbox
                  id="box-foil"
                  checked={input.foil}
                  onCheckedChange={(v) => set('foil', v === true)}
                />
                <Label htmlFor="box-foil" className="text-sm font-normal cursor-pointer">
                  烫金（1.5 元/㎡）
                </Label>
              </div>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="box-uv"
                  checked={input.uv}
                  onCheckedChange={(v) => set('uv', v === true)}
                />
                <Label htmlFor="box-uv" className="text-sm font-normal cursor-pointer">
                  UV（1.3 元/㎡）
                </Label>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {result.error && (
        <p className="text-sm text-destructive" role="alert">
          {result.error}
        </p>
      )}

      {r && (
        <>
          <div className="grid gap-4 md:grid-cols-2">
            <Card className="border-2">
              <CardHeader className="pb-2">
                <CardTitle className="text-base">展开</CardTitle>
              </CardHeader>
              <CardContent className="text-sm space-y-1 font-mono">
                <p>
                  展开 {r.unfoldLengthCm} × {r.unfoldWidthCm} cm
                </p>
                <p>单片面积 {r.areaSqm.toFixed(4)} ㎡</p>
                <p>
                  工艺面积 {r.processAreaSqm.toFixed(4)} ㎡
                  {r.pieces === 2 ? '（盖+底）' : ''}
                </p>
                <p>单价 {r.unitPrice} 元/㎡</p>
              </CardContent>
            </Card>
            <Card className="border-2">
              <CardHeader className="pb-2">
                <CardTitle className="text-base">费用</CardTitle>
              </CardHeader>
              <CardContent className="text-sm space-y-1 font-mono">
                <p>材料 {r.materialCost.toFixed(2)}</p>
                {input.kind === 'lid-base' && <p>上机费 {r.setupFee.toFixed(2)}</p>}
                <p>烫金 {r.foilCost.toFixed(2)}</p>
                <p>UV {r.uvCost.toFixed(2)}</p>
              </CardContent>
            </Card>
          </div>
          <div className="flex flex-wrap items-center gap-8">
            <p className="text-3xl font-semibold text-red-600">总费用 {r.totalCost.toFixed(2)}</p>
            <p className="text-3xl font-semibold text-red-600">每只成本 {r.costPerBox.toFixed(2)}</p>
            <Button type="button" onClick={saveRecord}>
              记入本次
            </Button>
          </div>
        </>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">计算记录</CardTitle>
          {history.length > 0 && (
            <CardAction>
              <Button type="button" variant="outline" size="sm" onClick={clearHistory}>
                清空
              </Button>
            </CardAction>
          )}
        </CardHeader>
        <CardContent>
          {history.length === 0 ? (
            <p className="text-sm text-muted-foreground">点「记入本次」后，记录会留在这里。</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-2 pr-4">时间</th>
                    <th className="py-2 pr-4">盒型</th>
                    <th className="py-2 pr-4">尺寸 (cm)</th>
                    <th className="py-2 pr-4 text-right">数量</th>
                    <th className="py-2 pr-4">工艺</th>
                    <th className="py-2 pr-4 text-right">总费用</th>
                    <th className="py-2 text-right">每只</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((row) => (
                    <tr key={row.id} className="border-b border-border/50">
                      <td className="py-2 pr-4 whitespace-nowrap">{row.at}</td>
                      <td className="py-2 pr-4">{KIND_LABEL[row.kind]}</td>
                      <td className="py-2 pr-4 tabular-nums">
                        {row.lengthCm}×{row.widthCm}×{row.heightCm}
                      </td>
                      <td className="py-2 pr-4 text-right tabular-nums">{row.quantity}</td>
                      <td className="py-2 pr-4">{finishLabel(row.foil, row.uv)}</td>
                      <td className="py-2 pr-4 text-right tabular-nums">{row.totalCost.toFixed(2)}</td>
                      <td className="py-2 text-right tabular-nums">{row.costPerBox.toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
