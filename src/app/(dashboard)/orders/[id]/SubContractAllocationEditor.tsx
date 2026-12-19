'use client'

import { useMemo, useState } from 'react'
import { AlertTriangle, ChevronDown, ChevronRight } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { ComponentAllocation } from '@/server/orders'
import {
  analyzeGameAllocation,
  applyGameSets,
  deriveGameSets,
  gameOrderSets,
  groupAllocationsByGame,
  maxAllocatableSets,
  maxGameAllocatableSets,
  parseSets,
  perSetQtyOf,
  validateAllocSets,
} from '@/lib/subcontract-allocation'

import type { ComponentRef } from './OrderActions'

/**
 * 子合同分配编辑器（新建/编辑共用）：以游戏名分配为主、配件分配为辅。
 * 每游戏一行总套数，填了自动带出全部配件；配件区默认折叠，
 * 展开可单独微调（如卡牌比盒子少 60 套），差异醒目标示待确认。
 * 落库仍逐配件存件数（套数 × 单套用量，卡牌即每套张数）。
 */
export function SubContractAllocationEditor({
  allocations,
  componentRefs,
  allocSets,
  setAllocSets,
  unitPriceByComponent,
  setUnitPriceByComponent,
  itemNotes,
  setItemNotes,
  ownExistingPieces = {},
}: {
  allocations: ComponentAllocation[]
  componentRefs: Record<string, ComponentRef>
  allocSets: Record<string, string>
  setAllocSets: (next: Record<string, string>) => void
  unitPriceByComponent: Record<string, string>
  setUnitPriceByComponent: (next: Record<string, string>) => void
  itemNotes: Record<string, string>
  setItemNotes: (next: Record<string, string>) => void
  /** 编辑时本子合同原有分配件数，加回可分配上限 */
  ownExistingPieces?: Record<string, number>
}) {
  const groups = useMemo(
    () => groupAllocationsByGame(allocations, componentRefs),
    [allocations, componentRefs],
  )
  // 游戏套数基准：旧数据回填推导（不一致取最大值，差异项标示）；新建为空待填
  const [gameSetsByKey, setGameSetsByKey] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {}
    for (const g of groupAllocationsByGame(allocations, componentRefs)) {
      if (g.isSolo) continue
      const derived = deriveGameSets(g, allocSets)
      init[g.key] = derived > 0 ? String(derived) : ''
    }
    return init
    // 仅初始化一次：allocSets 后续变化不重置游戏基准，差异才看得出来
  })
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => {
    // 已有配件差异的游戏默认展开，让待确认差异第一眼可见
    const init: Record<string, boolean> = {}
    for (const g of groupAllocationsByGame(allocations, componentRefs)) {
      if (g.isSolo) {
        init[g.key] = true
        continue
      }
      const derived = deriveGameSets(g, allocSets)
      init[g.key] =
        analyzeGameAllocation(g, componentRefs, allocSets, derived).differences.length > 0
    }
    return init
  })

  const errors = validateAllocSets(allocations, componentRefs, allocSets, ownExistingPieces)
  const errorByComponent = new Map(errors.map((e) => [e.componentId, e.message]))

  return (
    <div>
      <Label className="text-xs">
        分配套数（先按游戏填总套数，配件自动带出；展开配件可单独微调）
      </Label>
      <div className="mt-2 space-y-3">
        {groups.map((g) => {
          const gameSetsRaw = gameSetsByKey[g.key] ?? ''
          const gameSets = parseSets(gameSetsRaw)
          const gameSetsNum = Number.isFinite(gameSets) ? gameSets : 0
          const maxGameSets = maxGameAllocatableSets(g, componentRefs, ownExistingPieces)
          const orderSets = gameOrderSets(g, componentRefs)
          const { mode, differences } = g.isSolo
            ? { mode: 'component' as const, differences: [] }
            : analyzeGameAllocation(g, componentRefs, allocSets, gameSetsNum)
          const isExpanded = expanded[g.key] ?? g.isSolo
          const gameOverLimit = !g.isSolo && gameSetsNum > maxGameSets
          const cardItems = g.items.filter((a) => a.componentType === 'card')

          return (
            <div key={g.key} className="border rounded-md">
              {/* 游戏行（主） */}
              <div className="px-3 py-2 bg-muted/40 border-b space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`font-medium ${g.isSolo ? 'text-muted-foreground' : ''}`}>
                    {g.isSolo ? '散件' : (g.gameName ?? '未命名游戏')}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {g.items.length} 个配件
                    {!g.isSolo && orderSets !== null && <> · 订单 {orderSets.toLocaleString('zh-CN')} 套</>}
                    {!g.isSolo && <> · 整游戏最多可分配 {maxGameSets.toLocaleString('zh-CN')} 套</>}
                  </span>
                  {!g.isSolo && mode !== 'none' && (
                    <span
                      className={
                        mode === 'game'
                          ? 'text-[11px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'text-[11px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300'
                      }
                    >
                      {mode === 'game' ? '整游戏分配' : '部分配件分配'}
                    </span>
                  )}
                  {!g.isSolo && (
                    <span className="ml-auto flex items-center gap-1.5">
                      <Label className="text-[11px] text-muted-foreground" htmlFor={`game-sets-${g.key}`}>
                        游戏套数
                      </Label>
                      <Input
                        id={`game-sets-${g.key}`}
                        type="number"
                        min={0}
                        step={1}
                        value={gameSetsRaw}
                        placeholder={maxGameSets > 0 ? String(maxGameSets) : '0'}
                        aria-label={`${g.gameName ?? '游戏'}分配套数`}
                        aria-invalid={gameOverLimit}
                        className="w-24 h-8 text-right"
                        disabled={maxGameSets === 0 && gameSetsNum === 0}
                        onChange={(e) => {
                          const value = e.target.value
                          setGameSetsByKey((prev) => ({ ...prev, [g.key]: value }))
                          // 游戏套数为主：同步带出全部配件套数
                          setAllocSets(applyGameSets(g, value, allocSets))
                        }}
                      />
                      <span className="text-xs text-muted-foreground">套</span>
                    </span>
                  )}
                </div>

                {/* 卡牌数量主显示：每套张数 + 套数，总张数只作辅助 */}
                {!g.isSolo &&
                  cardItems.map((a) => {
                    const ref = componentRefs[a.componentId]
                    const per = perSetQtyOf(ref)
                    const sets = parseSets(allocSets[a.componentId])
                    const setsNum = Number.isFinite(sets) ? sets : 0
                    return (
                      <div key={a.componentId} className="text-xs text-muted-foreground">
                        {ref?.alias ?? a.alias ?? '卡牌'}：
                        {setsNum > 0 && (
                          <strong className="text-foreground">
                            {setsNum.toLocaleString('zh-CN')} 套 ·{' '}
                          </strong>
                        )}
                        <strong className="text-foreground">{per.toLocaleString('zh-CN')} 张/套</strong>
                        {ref?.cardBackLabel ? ` · ${ref.cardBackLabel}` : ''}
                      </div>
                    )
                  })}

                {gameOverLimit && (
                  <div className="flex items-start gap-1.5 text-xs text-destructive">
                    <AlertTriangle className="size-3.5 mt-0.5 shrink-0" />
                    <span>
                      {g.gameName ?? '该游戏'}整游戏最多可分配 {maxGameSets.toLocaleString('zh-CN')} 套
                      （受可分配最少的配件限制），当前填了 {gameSetsNum.toLocaleString('zh-CN')} 套，
                      请改小或展开配件单独分配。
                    </span>
                  </div>
                )}

                {differences.length > 0 && (
                  <div className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-300">
                    <AlertTriangle className="size-3.5 mt-0.5 shrink-0" />
                    <span>
                      配件套数与游戏套数 {gameSetsNum.toLocaleString('zh-CN')} 套不一致，待确认：
                      {differences
                        .map(
                          (d) =>
                            `${d.label} ${d.sets.toLocaleString('zh-CN')} 套（${d.delta > 0 ? '+' : ''}${d.delta.toLocaleString('zh-CN')}）`,
                        )
                        .join('、')}
                      。如属实可保留并在配件备注里说明原因。
                    </span>
                  </div>
                )}

                {!g.isSolo && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 px-1 text-xs text-muted-foreground"
                    onClick={() => setExpanded((prev) => ({ ...prev, [g.key]: !isExpanded }))}
                    aria-expanded={isExpanded}
                  >
                    {isExpanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                    {isExpanded ? '收起配件' : '展开配件单独微调 / 填单价'}
                  </Button>
                )}
              </div>

              {/* 配件区（辅，默认折叠） */}
              {isExpanded && (
                <ul className="divide-y">
                  {g.items.map((a) => {
                    const ref = componentRefs[a.componentId]
                    const per = perSetQtyOf(ref)
                    const maxSets = maxAllocatableSets(
                      a,
                      ref,
                      ownExistingPieces[a.componentId] ?? 0,
                    )
                    const value = allocSets[a.componentId] ?? ''
                    const sets = parseSets(value)
                    const setsNum = Number.isFinite(sets) ? sets : 0
                    const perSetLabel = `${per.toLocaleString('zh-CN')} ${a.componentType === 'card' ? '张' : '件'}/套`
                    const diff =
                      !g.isSolo && gameSetsNum > 0 && setsNum !== gameSetsNum
                        ? setsNum - gameSetsNum
                        : 0
                    const error = errorByComponent.get(a.componentId)
                    return (
                      <li key={a.componentId} className="px-3 py-2 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-3">
                          <div className="flex-1 min-w-40">
                            <div className="font-medium">
                              {ref?.alias ?? a.alias ?? '（未命名）'}
                              <span className="ml-2 text-xs font-normal text-muted-foreground">
                                {perSetLabel}
                              </span>
                              {diff !== 0 && (
                                <span className="ml-2 text-[11px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300">
                                  与游戏套数差 {diff > 0 ? '+' : ''}
                                  {diff.toLocaleString('zh-CN')} 套
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              最多可分配 {maxSets.toLocaleString('zh-CN')} 套
                            </div>
                          </div>
                          <div className="flex items-end gap-2 shrink-0">
                            <div className="space-y-1">
                              <Label className="text-[10px] text-muted-foreground">套数</Label>
                              <Input
                                type="number"
                                min={0}
                                step={1}
                                value={value}
                                placeholder="0"
                                aria-label={`${ref?.alias ?? a.alias ?? '配件'}分配套数`}
                                aria-invalid={Boolean(error)}
                                onChange={(e) =>
                                  setAllocSets({ ...allocSets, [a.componentId]: e.target.value })
                                }
                                className="w-20 text-right"
                                disabled={maxSets === 0 && setsNum === 0}
                              />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-[10px] text-muted-foreground">含税单价/套</Label>
                              <Input
                                type="number"
                                min={0}
                                step="0.0001"
                                value={unitPriceByComponent[a.componentId] ?? ''}
                                placeholder="选填"
                                onChange={(e) =>
                                  setUnitPriceByComponent({
                                    ...unitPriceByComponent,
                                    [a.componentId]: e.target.value,
                                  })
                                }
                                className="w-28 text-right"
                              />
                            </div>
                          </div>
                        </div>
                        {error && <div className="text-xs text-destructive">{error}</div>}
                        {diff !== 0 && (
                          <div className="flex items-center gap-2">
                            <Label className="text-[11px] text-muted-foreground shrink-0">
                              差异原因备注（可选）
                            </Label>
                            <Input
                              value={itemNotes[a.componentId] ?? ''}
                              placeholder="如：卡牌先做 8964 套，余下后补"
                              maxLength={500}
                              onChange={(e) =>
                                setItemNotes({ ...itemNotes, [a.componentId]: e.target.value })
                              }
                              className="h-8 text-xs"
                            />
                          </div>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
