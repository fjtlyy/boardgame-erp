'use client'

import { useMemo, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { PRINT_TIER_HIGH, PRINT_TIER_LOW } from '@/config/card-cost-machine'
import { calcCardCost, type CardCostInput } from '@/lib/card-cost-calc'
import type { ImpositionRuleTag } from '@/lib/card-imposition.types'

import { ImpositionDiagram } from './imposition-diagram'

const RULE_TAG_LABEL: Record<ImpositionRuleTag, string> = {
  small_1outN: '小套 1出N',
  multi_even: '多版均分',
  multi_rule22: '大货拆版',
  manual: '手动指定',
}

const DEFAULTS: CardCostInput = {
  cardWidthMm: 60,
  cardHeightMm: 80,
  cardsPerSet: 100,
  paperGsm: 300,
  paperTonPrice: 6100,
  bleedPerSideMm: 1.5,
  orderSets: 1000,
  commonBack: false,
  printSetupFee: 450,
  printPriceMid: 0.08,
  printPriceHigh: 0.09,
  surfacePricePerSqm: 0.44,
  surfaceBothSides: false,
  slitPricePerSheet: 0.25,
  dieCost: 0,
  laborCost: 0,
  transportCost: 0,
  manualCols: 10,
  manualRows: 10,
}

const LAYOUT_RESET_KEYS = new Set<keyof CardCostInput>([
  'cardWidthMm',
  'cardHeightMm',
  'cardsPerSet',
  'bleedPerSideMm',
  'rotate90',
  'manualLayout',
  'manualCols',
  'manualRows',
  'orderSets',
  'commonBack',
])

const COMPARE_SETS = [500, 1000, 3000, 5000, 11000, 20000] as const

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

export function CardCostCalculator() {
  const [input, setInput] = useState<CardCostInput>(DEFAULTS)
  const [tick, setTick] = useState(0)

  const result = useMemo(() => {
    try {
      if (
        input.cardWidthMm <= 0 ||
        input.cardHeightMm <= 0 ||
        input.cardsPerSet <= 0 ||
        input.orderSets <= 0
      ) {
        return { error: '请填写有效的尺寸、张数与订单套数' as const }
      }
      return { data: calcCardCost(input), error: null }
    } catch (e) {
      return { error: e instanceof Error ? e.message : '计算失败', data: null }
    }
    // tick 用于「计算」按钮强制刷新
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input, tick])

  const set = <K extends keyof CardCostInput>(key: K, val: CardCostInput[K]) => {
    setInput((prev) => ({
      ...prev,
      [key]: val,
      ...(LAYOUT_RESET_KEYS.has(key) ? { schemeId: undefined } : {}),
    }))
  }

  const compareRows = useMemo(() => {
    if (result.error || !result.data) return []
    return COMPARE_SETS.map((sets) => {
      try {
        const r = calcCardCost({ ...input, schemeId: undefined, orderSets: sets })
        return { sets, costPerSet: r.costPerSet, total: r.totalCost, schemeLabel: r.scheme.label, ok: true }
      } catch {
        return { sets, costPerSet: 0, total: 0, schemeLabel: '—', ok: false }
      }
    })
  }, [input, result])

  const r = result.data
  const plan = r?.plan
  const scheme = r?.scheme
  const schemes = r?.schemes ?? []

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">参数</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-6 md:grid-cols-2">
          <div className="grid gap-4">
            <NumField label="卡牌宽度 (mm)" value={input.cardWidthMm} onChange={(n) => set('cardWidthMm', n)} min={1} />
            <NumField label="卡牌长度 (mm)" value={input.cardHeightMm} onChange={(n) => set('cardHeightMm', n)} min={1} />
            <NumField label="卡牌克重 (gsm)" value={input.paperGsm} onChange={(n) => set('paperGsm', n)} min={1} />
            <NumField label="今日纸张吨价 (元)" value={input.paperTonPrice} onChange={(n) => set('paperTonPrice', n)} min={0} />
            <NumField label="印刷上机费 (元/次)" value={input.printSetupFee} onChange={(n) => set('printSetupFee', n)} min={0} />
            <NumField
              label="表面处理 (元/㎡)"
              value={input.surfacePricePerSqm}
              onChange={(n) => set('surfacePricePerSqm', n)}
              step={0.01}
              min={0}
            />
            <div className="flex items-center gap-2 -mt-2">
              <Checkbox
                id="surfaceBothSides"
                checked={input.surfaceBothSides ?? false}
                onCheckedChange={(v) => set('surfaceBothSides', v === true)}
              />
              <Label htmlFor="surfaceBothSides" className="text-xs font-normal text-muted-foreground cursor-pointer">
                表面处理为单面单价（双面自动 ×2）
              </Label>
            </div>
            <NumField
              label="分切费 (元/张)"
              value={input.slitPricePerSheet}
              onChange={(n) => set('slitPricePerSheet', n)}
              step={0.01}
              min={0}
            />
            <NumField label="人工费 (元)" value={input.laborCost} onChange={(n) => set('laborCost', n)} min={0} />
            <NumField label="运输费 (元)" value={input.transportCost} onChange={(n) => set('transportCost', n)} min={0} />
          </div>
          <div className="grid gap-4">
            <NumField label="一套卡牌张数" value={input.cardsPerSet} onChange={(n) => set('cardsPerSet', n)} min={1} />
            <NumField
              label="出血 (mm，单边，默认 1.5)"
              value={input.bleedPerSideMm ?? 1.5}
              onChange={(n) => set('bleedPerSideMm', n)}
              step={0.5}
              min={0}
            />
            <NumField label="订单数量 (套)" value={input.orderSets} onChange={(n) => set('orderSets', n)} min={1} />
            <div className="flex flex-col gap-3 pt-2">
              <div className="flex items-center gap-2">
                <Checkbox
                  id="commonBack"
                  checked={input.commonBack ?? false}
                  onCheckedChange={(v) => set('commonBack', v === true)}
                />
                <Label htmlFor="commonBack" className="text-sm font-normal cursor-pointer">
                  通用牌背
                </Label>
              </div>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="rotate90"
                  checked={input.rotate90 ?? false}
                  onCheckedChange={(v) => set('rotate90', v === true)}
                />
                <Label htmlFor="rotate90" className="text-sm font-normal cursor-pointer">
                  卡牌旋转 90°
                </Label>
              </div>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="manualLayout"
                  checked={input.manualLayout ?? false}
                  onCheckedChange={(v) => set('manualLayout', v === true)}
                />
                <Label htmlFor="manualLayout" className="text-sm font-normal cursor-pointer">
                  仅按下方拼版要求
                </Label>
              </div>
            </div>
            <NumField
              label="列数（走纸向，≤11）"
              value={input.manualCols ?? 10}
              onChange={(n) => set('manualCols', n)}
              min={1}
            />
            <NumField
              label="行数（门幅向，≤10）"
              value={input.manualRows ?? 10}
              onChange={(n) => set('manualRows', n)}
              min={1}
            />
            <NumField
              label="3000–10000 印 单价 (元/印)"
              value={input.printPriceMid ?? 0.08}
              onChange={(n) => set('printPriceMid', n)}
              step={0.01}
              min={0}
            />
            <NumField
              label="10000 印以上 单价 (元/印)"
              value={input.printPriceHigh ?? 0.09}
              onChange={(n) => set('printPriceHigh', n)}
              step={0.01}
              min={0}
            />
            <NumField label="刀模成本 (元)" value={input.dieCost} onChange={(n) => set('dieCost', n)} min={0} />
          </div>
        </CardContent>
      </Card>

      {result.error && (
        <p className="text-sm text-destructive" role="alert">
          {result.error}
        </p>
      )}

      {r?.warnings.map((w) => (
        <p key={w} className="text-sm text-amber-600" role="alert">{w}</p>
      ))}

      {r && plan && scheme && (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">拼版方案</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid gap-2">
                {schemes.map((s, idx) => {
                  const colCardDim = s.rotate90 ? plan.cardWidthMm : plan.cardHeightMm
                  const rowCardDim = s.rotate90 ? plan.cardHeightMm : plan.cardWidthMm
                  return (
                    <label
                      key={s.id}
                      className={`flex cursor-pointer gap-3 rounded-lg border p-3 text-sm ${
                        input.schemeId === s.id || (!input.schemeId && s.id === plan.defaultSchemeId)
                          ? 'border-primary bg-primary/5'
                          : 'border-border'
                      }`}
                    >
                      <input
                        type="radio"
                        name="scheme"
                        className="mt-1"
                        checked={
                          input.schemeId === s.id ||
                          (!input.schemeId && s.id === plan.defaultSchemeId)
                        }
                        onChange={() => set('schemeId', s.id)}
                      />
                      <div className="min-w-0 flex-1 font-mono space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-sans font-medium">{s.label}</p>
                          {idx === 0 && schemes.length > 1 && (
                            <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-sans text-[11px] font-medium text-emerald-800">
                              最省钱
                            </span>
                          )}
                        </div>
                        <p className="text-muted-foreground text-xs">
                          {RULE_TAG_LABEL[s.ruleTag]} · 门幅 {s.reelWidthMm}×裁切长 {s.cutLengthMm}mm{s.rotate90 ? ' · 旋转90°' : ''}{s.tunedPreferred ? ' · 调优纸规' : ''} · 利用率{' '}
                          {(s.paperUtilization * 100).toFixed(1)}% · 白牌 {s.blankCardsPerImpression}/印{s.estimatedTotalCost !== undefined ? ` · 总成本 ¥${s.estimatedTotalCost.toFixed(2)}` : ''}
                        </p>
                        {s.steps.map((st) => (
                          <p key={st.plateIndex}>
                            版{st.plateIndex}：{colCardDim}×{st.cols} — {rowCardDim}×{st.rows}，实卡{' '}
                            {st.setsPerImpression > 1
                              ? `${st.cardsOnPlate * st.setsPerImpression}（${st.cardsOnPlate}×${st.setsPerImpression}）`
                              : st.cardsOnPlate}
                            {st.blankCards > 0 ? ` + 白${st.blankCards}` : ''}
                            {st.setsPerImpression > 1 ? `，1出${st.setsPerImpression}` : ''}，印 {st.impressions}
                          </p>
                        ))}
                      </div>
                    </label>
                  )
                })}
              </div>
              <ImpositionDiagram
                scheme={scheme}
                cardWidthMm={plan.cardWidthMm}
                cardHeightMm={plan.cardHeightMm}
                rotate90={scheme.rotate90}
              />
            </CardContent>
          </Card>

          <div className="grid gap-4 md:grid-cols-3">
            <Card className="border-2">
              <CardHeader className="pb-2">
                <CardTitle className="text-base">拼版</CardTitle>
              </CardHeader>
              <CardContent className="text-sm space-y-2 font-mono">
                <p>
                  卡牌 {plan.cardWidthMm} × {plan.cardHeightMm} mm，一套 {input.cardsPerSet} 张
                </p>
                {scheme.steps.map((st) => {
                  const colCardDim = scheme.rotate90 ? plan.cardWidthMm : plan.cardHeightMm
                  const rowCardDim = scheme.rotate90 ? plan.cardHeightMm : plan.cardWidthMm
                  return (
                    <p key={st.plateIndex}>
                      版{st.plateIndex}：{colCardDim}×{st.cols} — {rowCardDim}×{st.rows}，实卡{' '}
                      {st.setsPerImpression > 1
                        ? `${st.cardsOnPlate * st.setsPerImpression}（${st.cardsOnPlate}×${st.setsPerImpression}）`
                        : st.cardsOnPlate}
                      {st.blankCards > 0 ? `，白牌 ${st.blankCards}` : ''}
                      {st.setsPerImpression > 1 ? `，1出${st.setsPerImpression}` : ''}
                    </p>
                  )
                })}
                <p>
                  版数 {plan.numPlates}，上机 {plan.printRuns} 次，每套 {scheme.sheetsPerSet} 张纸
                </p>
                <p>
                  纸张 门幅 {plan.reelWidthMm} × 裁切长 {plan.cutLengthMm} mm（丝向沿裁切长）
                </p>
                <p>纸张利用率 {(scheme.paperUtilization * 100).toFixed(1)}%</p>
              </CardContent>
            </Card>

            <Card className="border-2">
              <CardHeader className="pb-2">
                <CardTitle className="text-base">用纸</CardTitle>
              </CardHeader>
              <CardContent className="text-sm space-y-1 font-mono">
                <p>
                  门幅 {plan.reelWidthMm} × 裁切长 {plan.cutLengthMm} mm
                </p>
                <p>成品用纸 {r.goodSheets} 张</p>
                <p>生产放数 {r.productionWasteSheets} 张</p>
                <p>调机纸 {r.debugSheets} 张</p>
                <p>总用纸 {r.totalSheets} 张</p>
              </CardContent>
            </Card>

            <Card className="border-2">
              <CardHeader className="pb-2">
                <CardTitle className="text-base">费用</CardTitle>
              </CardHeader>
              <CardContent className="text-sm space-y-1 font-mono">
                <p>纸张 {r.paperCost.toFixed(2)}</p>
                <p>
                  印刷 {r.printCost.toFixed(2)}
                  {r.printFaces.every((f) => f.impressions < PRINT_TIER_LOW)
                    ? '（小批量：按面起步）'
                    : r.printFaces.every((f) => f.impressions >= PRINT_TIER_HIGH)
                      ? '（大批量：按面求和）'
                      : '（分档：按面求和）'}
                </p>
                {r.printFaces.length > 0 && (
                  <div className="text-xs text-muted-foreground space-y-0.5 pl-2 border-l-2 border-muted">
                    {r.printFaces.map((f) => (
                      <p key={f.label}>
                        {f.label}：{f.impressions} 印{f.cost != null ? `（¥${f.cost.toFixed(2)}）` : ''}
                      </p>
                    ))}
                  </div>
                )}
                <p>
                  表面处理 {r.finishCost.toFixed(2)}
                  {input.surfaceBothSides ? '（双面×2）' : ''}
                </p>
                <p>分切 {r.slitCost.toFixed(2)}</p>
                <p>刀模 {r.dieCost.toFixed(2)}</p>
                <p>人工 {r.laborCost.toFixed(2)}</p>
                <p>运输 {r.transportCost.toFixed(2)}</p>
              </CardContent>
            </Card>
          </div>

          <div className="flex flex-wrap items-baseline gap-8">
            <p className="text-3xl font-semibold text-red-600">
              总费用 {r.totalCost.toFixed(2)}
            </p>
            <p className="text-3xl font-semibold text-red-600">
              每套成本 {r.costPerSet.toFixed(2)}
            </p>
          </div>

          <Button type="button" className="w-fit" onClick={() => setTick((t) => t + 1)}>
            计算
          </Button>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">批量对比（当前参数）</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-muted-foreground">
                      <th className="py-2 pr-4">订单套数</th>
                      <th className="py-2 pr-4">采用方案</th>
                      <th className="py-2 pr-4 text-right">总费用</th>
                      <th className="py-2 text-right">每套成本</th>
                    </tr>
                  </thead>
                  <tbody>
                    {compareRows.map((row) => (
                      <tr
                        key={row.sets}
                        className={
                          row.sets === input.orderSets ? 'bg-muted/60 font-medium' : 'border-b border-border/50'
                        }
                      >
                        <td className="py-2 pr-4">{row.sets}</td>
                        <td className="py-2 pr-4 text-xs text-muted-foreground">{row.schemeLabel}</td>
                        <td className="py-2 pr-4 text-right tabular-nums">
                          {row.ok ? row.total.toFixed(2) : '—'}
                        </td>
                        <td className="py-2 text-right tabular-nums">
                          {row.ok ? row.costPerSet.toFixed(2) : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  )
}
