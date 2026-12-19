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
import {
  SPOILAGE_DIFFICULTY_LABELS,
  SPOILAGE_PROCESS_LABELS,
  type SpoilageDifficultyKey,
  type SpoilageProcessKey,
} from '@/lib/production-spoilage'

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
  cardBackMode: 'different',
  spotColorCount: 0,
  printSetupFee: 450,
  printPriceMid: 0.08,
  printPriceHigh: 0.09,
  surfacePricePerSqm: 0.44,
  surfaceBothSides: false,
  slitPricePerSheet: 0.25,
  dieCost: 0,
  laborCost: 0,
  transportCost: 0,
  processes: ['varnish', 'die_cut_sorting'],
  difficultyFlags: [],
}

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
    setInput((prev) => ({ ...prev, [key]: val }))
  }

  const compareRows = useMemo(() => {
    if (result.error || !result.data) return []
    return COMPARE_SETS.map((sets) => {
      try {
        const r = calcCardCost({ ...input, orderSets: sets })
        return { sets, costPerSet: r.costPerSet, total: r.totalCost, ok: true }
      } catch {
        return { sets, costPerSet: 0, total: 0, ok: false }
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
            <NumField
              label="专色数（每面，CMYK 之外）"
              value={input.spotColorCount ?? 0}
              onChange={(n) => set('spotColorCount', Math.max(0, Math.floor(n)))}
              min={0}
            />
            <div className="flex flex-col gap-3 pt-2">
              <div className="space-y-1.5">
                <Label htmlFor="cardBackMode" className="text-sm">
                  卡牌背面（必选）
                </Label>
                <select
                  id="cardBackMode"
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
                  value={input.cardBackMode ?? 'different'}
                  onChange={(e) =>
                    set('cardBackMode', e.target.value === 'same' ? 'same' : 'different')
                  }
                >
                  <option value="same">同一背面（通用牌背，只出一个背面版）</option>
                  <option value="different">不同背面（每版对应各自背面）</option>
                </select>
              </div>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="surfaceBothSides"
                  checked={input.surfaceBothSides ?? false}
                  onCheckedChange={(v) => set('surfaceBothSides', v === true)}
                />
                <Label htmlFor="surfaceBothSides" className="text-sm font-normal cursor-pointer">
                  表面处理双面（单面价×2）
                </Label>
              </div>
              <div className="space-y-1.5">
                <Label className="text-sm">后道工序（计入生产放数）</Label>
                <div className="flex flex-wrap gap-x-4 gap-y-2">
                  {(Object.keys(SPOILAGE_PROCESS_LABELS) as SpoilageProcessKey[]).map((key) => (
                    <div key={key} className="flex items-center gap-2">
                      <Checkbox
                        id={`process-${key}`}
                        checked={(input.processes ?? []).includes(key)}
                        disabled={key === 'die_cut_sorting'}
                        onCheckedChange={(v) =>
                          set(
                            'processes',
                            v === true
                              ? [...new Set([...(input.processes ?? []), key])]
                              : (input.processes ?? []).filter((k) => k !== key),
                          )
                        }
                      />
                      <Label htmlFor={`process-${key}`} className="text-sm font-normal cursor-pointer">
                        {SPOILAGE_PROCESS_LABELS[key]}
                      </Label>
                    </div>
                  ))}
                </div>
              </div>
              <div className="space-y-1.5">
                <Label className="text-sm">难度标签</Label>
                <div className="flex flex-wrap gap-x-4 gap-y-2">
                  {(Object.keys(SPOILAGE_DIFFICULTY_LABELS) as SpoilageDifficultyKey[]).map((key) => (
                    <div key={key} className="flex items-center gap-2">
                      <Checkbox
                        id={`difficulty-${key}`}
                        checked={(input.difficultyFlags ?? []).includes(key)}
                        onCheckedChange={(v) =>
                          set(
                            'difficultyFlags',
                            v === true
                              ? [...new Set([...(input.difficultyFlags ?? []), key])]
                              : (input.difficultyFlags ?? []).filter((k) => k !== key),
                          )
                        }
                      />
                      <Label htmlFor={`difficulty-${key}`} className="text-sm font-normal cursor-pointer">
                        {SPOILAGE_DIFFICULTY_LABELS[key]}
                      </Label>
                    </div>
                  ))}
                </div>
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
              label="3000–10000 印续印单价 (元/印)"
              value={input.printPriceMid ?? 0.08}
              onChange={(n) => set('printPriceMid', n)}
              step={0.01}
              min={0}
            />
            <NumField
              label="10000 印以上续印单价 (元/印)"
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
                {schemes.map((s) => (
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
                      <p className="font-sans font-medium">{s.label}</p>
                      <p className="text-muted-foreground text-xs">
                        {RULE_TAG_LABEL[s.ruleTag]} · 门幅 {s.reelWidthMm}×裁切长 {s.cutLengthMm}mm{s.rotate90 ? ' · 旋转90°' : ''}{s.tunedPreferred ? ' · 调优纸规' : ''} · 利用率{' '}
                        {(s.paperUtilization * 100).toFixed(1)}% · 白牌 {s.blankCardsPerImpression}/印{s.estimatedTotalCost !== undefined ? ` · 总成本 ¥${s.estimatedTotalCost.toFixed(2)}` : ''}
                      </p>
                      {s.steps.map((st) => (
                        <p key={st.plateIndex}>
                          版{st.plateIndex}：{plan.cardHeightMm}×{st.cols} — {plan.cardWidthMm}×{st.rows}，实卡{' '}
                          {st.cardsOnPlate}
                          {st.blankCards > 0 ? ` + 白${st.blankCards}` : ''}
                          {st.setsPerImpression > 1 ? `，1出${st.setsPerImpression}` : ''}，印 {st.impressions}
                        </p>
                      ))}
                    </div>
                  </label>
                ))}
              </div>
              <ImpositionDiagram
                scheme={scheme}
                cardWidthMm={plan.cardWidthMm}
                cardHeightMm={plan.cardHeightMm}
                rotate90={input.rotate90}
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
                {scheme.steps.map((st) => (
                  <p key={st.plateIndex}>
                    版{st.plateIndex}：{plan.cardHeightMm}×{st.cols} — {plan.cardWidthMm}×{st.rows}，实卡{' '}
                    {st.cardsOnPlate}
                    {st.blankCards > 0 ? `，白牌 ${st.blankCards}` : ''}
                    {st.setsPerImpression > 1 ? `，1出${st.setsPerImpression}` : ''}
                  </p>
                ))}
                <p>
                  正面 {r.frontPlates} 版，背面 {r.backPlates} 版（{r.cardBackMode === 'same' ? '同一背面' : '不同背面'}，背面印数 {r.backImpressions}，纸规 {r.backSheetSize} 与正面一致），上机 {plan.printRuns} 次，每套 {scheme.sheetsPerSet} 张纸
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
                <p>印刷数量 {r.goodSheets} 张</p>
                <p>生产放数 {r.productionWasteSheets} 张</p>
                {r.spoilage && (
                  <p className="text-xs text-muted-foreground">
                    {r.spoilage.productionDetail
                      .map((d) => `${d.label} ${d.totalSheets}张`)
                      .join(' · ')}
                  </p>
                )}
                <p>调机数量 {r.debugSheets} 张</p>
                {r.makereadyFaces.map((f) => (
                  <p key={f.label} className="text-xs text-muted-foreground">
                    {f.label}：{f.impressions} 印{f.spotColorCount ? ` + ${f.spotColorCount} 专色` : ''} = 调机 {f.sheets} 张
                  </p>
                ))}
                {r.spoilage && (
                  <p className="text-xs text-muted-foreground">
                    变动率 {(r.spoilage.finalVarRate * 100).toFixed(2)}%（{r.spoilage.varRateDetail.map((d) => `${d.label}${(d.rate * 100).toFixed(1)}%`).join('+')}），生产放数构成：后道固定 {r.spoilage.postFixed} + 变动 {r.spoilage.varSpoilage}；调机仅印刷机上机 {r.spoilage.offsetFixed}
                  </p>
                )}
                <p>订纸总数量 {r.totalSheets} 张</p>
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
                  {r.printImpressions < PRINT_TIER_LOW
                    ? '（小批量：按面起步）'
                    : r.printImpressions < PRINT_TIER_HIGH
                      ? '（中批量：按面求和）'
                      : '（大批量：按面求和）'}
                </p>
                {r.printFaces.length > 0 && (
                  <div className="text-xs text-muted-foreground space-y-0.5 pl-2 border-l-2 border-muted">
                    {r.printFaces.map((f) => (
                      <p key={f.label}>
                        {f.label}：{f.impressions} 印
                        {f.cost !== undefined ? ` · ¥${f.cost.toFixed(2)}` : ''}
                      </p>
                    ))}
                  </div>
                )}
                <p>表面处理 {r.finishCost.toFixed(2)}</p>
                <p>分切 {r.slitCost.toFixed(2)}</p>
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
