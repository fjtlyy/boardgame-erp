import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  analyzeGameAllocation,
  applyGameSets,
  componentQuantitySummary,
  deriveGameSets,
  formatComponentPieces,
  groupAllocationsByGame,
  maxGameAllocatableSets,
  piecesToSets,
  setsToPieces,
  validateAllocSets,
  validateAllocatedPieces,
  type AllocatableComponent,
  type AllocatableRef,
} from '@/lib/subcontract-allocation'

const ROOT = join(__dirname, '..')
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

// 合成样本：游戏甲 9024 套，主牌组 151 张/套，盒子/说明书各 1 件/套
const allocations: AllocatableComponent[] = [
  { componentId: 'box', componentType: 'box', alias: '抽屉盒', bomQuantity: 9024, allocatedQuantity: 0, unallocatedQuantity: 9024 },
  { componentId: 'card', componentType: 'card', alias: '主牌组', bomQuantity: 9024 * 151, allocatedQuantity: 0, unallocatedQuantity: 9024 * 151 },
  { componentId: 'manual', componentType: 'custom', alias: '说明书', bomQuantity: 9024, allocatedQuantity: 0, unallocatedQuantity: 9024 },
  { componentId: 'solo', componentType: 'custom', alias: '散件贴纸', bomQuantity: 100, allocatedQuantity: 0, unallocatedQuantity: 100 },
]
const refs: Record<string, AllocatableRef> = {
  box: { alias: '抽屉盒', type: 'box', perSetQty: 1, productGroup: 'g-a', productName: '游戏甲', productSets: 9024 },
  card: { alias: '主牌组', type: 'card', perSetQty: 151, productGroup: 'g-a', productName: '游戏甲', productSets: 9024 },
  manual: { alias: '说明书', type: 'custom', perSetQty: 1, productGroup: 'g-a', productName: '游戏甲', productSets: 9024 },
  solo: { alias: '散件贴纸', type: 'custom', perSetQty: 1, productGroup: null, productName: null },
}
const group = groupAllocationsByGame(allocations, refs)[0]

describe('子合同分配：游戏为主、配件为辅', () => {
  it('整游戏一键分配：游戏套数展开到全部配件，模式为整游戏', () => {
    const allocSets = applyGameSets(group, '9024', {})
    expect(allocSets).toEqual({ box: '9024', card: '9024', manual: '9024' })
    const { mode, differences } = analyzeGameAllocation(group, refs, allocSets, 9024)
    expect(mode).toBe('game')
    expect(differences).toEqual([])
    expect(maxGameAllocatableSets(group, refs)).toBe(9024)
  })

  it('配件微调：卡牌 8964 而盒子 9024，差异 -60 醒目标示', () => {
    const allocSets = { box: '9024', card: '8964', manual: '9024' }
    const { mode, differences } = analyzeGameAllocation(group, refs, allocSets, 9024)
    expect(mode).toBe('component')
    expect(differences).toEqual([
      { componentId: 'card', label: '主牌组', sets: 8964, gameSets: 9024, delta: -60 },
    ])
  })

  it('旧数据编辑回填：不一致时游戏基准取最大值 9024', () => {
    expect(deriveGameSets(group, { box: '9024', card: '8964', manual: '9024' })).toBe(9024)
    expect(deriveGameSets(group, { box: '100', card: '100', manual: '100' })).toBe(100)
    expect(deriveGameSets(group, {})).toBe(0)
    // 已有件数回填套数：卡牌 1353564 张 ÷ 151 = 8964 套
    expect(piecesToSets(8964 * 151, 151)).toBe(8964)
  })

  it('卡牌 151 张/套换算：8964 套 = 1353564 张，主显示每套张数', () => {
    expect(setsToPieces(8964, 151)).toBe(1_353_564)
    const summary = componentQuantitySummary({ componentType: 'card', perSetQty: 151, sets: 8964 })
    expect(summary.perSetLabel).toBe('151 张/套')
    expect(summary.totalLabel).toBe('8,964 套 · 151 张/套')
    expect(summary.totalLabel).not.toContain('1,353,564')
    expect(summary.totalPieces).toBe(1_353_564)
  })

  it('超限校验逐项说明游戏与配件；编辑加回本单原有分配', () => {
    const errors = validateAllocSets(allocations, refs, { card: '9025' })
    expect(errors).toHaveLength(1)
    expect(errors[0].message).toContain('游戏甲·主牌组')
    expect(errors[0].message).toContain('最多可分配 9,024 套')
    // 编辑：未分配 0 + 本单原有 8964 套件数时，填 8964 不超限、9025 超限
    const allocatedAll = allocations.map((a) =>
      a.componentId === 'card' ? { ...a, unallocatedQuantity: 0 } : a,
    )
    const own = { card: 8964 * 151 }
    expect(validateAllocSets(allocatedAll, refs, { card: '8964' }, own)).toEqual([])
    expect(validateAllocSets(allocatedAll, refs, { card: '9025' }, own)[0].message).toContain(
      '最多可分配 8,964 套',
    )
  })

  it('服务端件数校验：超限拒绝并说明游戏配件与最多套数', () => {
    const errors = validateAllocatedPieces(
      [{ componentId: 'card', allocatedQuantity: 9025 * 151 }],
      allocations,
      refs,
    )
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('游戏甲·主牌组')
    expect(errors[0]).toContain('最多 9,024 套 · 151 张/套')
    expect(errors[0]).not.toContain('1,362,775')
    expect(
      validateAllocatedPieces([{ componentId: 'card', allocatedQuantity: 8964 * 151 }], allocations, refs),
    ).toEqual([])
    expect(
      validateAllocatedPieces([{ componentId: 'nope', allocatedQuantity: 1 }], allocations, refs)[0],
    ).toContain('不属于本订单')
  })

  it('新建与编辑共用游戏为主编辑器，服务端落库前校验', () => {
    const editor = read('src/app/(dashboard)/orders/[id]/SubContractAllocationEditor.tsx')
    expect(editor).toContain('游戏套数')
    expect(editor).toContain('整游戏分配')
    expect(editor).toContain('部分配件分配')
    expect(editor).toContain('展开配件单独微调')
    expect(editor).toContain('与游戏套数')
    expect(editor).toContain('差异原因备注')
    // 不再把 BOM 总件数与套数混排
    expect(editor).not.toContain('BOM {')
    // 界面不展示卡牌总张数/总件数，只显示套数与每套张数
    expect(editor).not.toContain('totalLabel')
    expect(editor).toContain('张/套')
    const split = read('src/app/(dashboard)/orders/[id]/SplitDialog.tsx')
    const edit = read('src/app/(dashboard)/orders/[id]/SubContractEditDialog.tsx')
    expect(split).toContain('SubContractAllocationEditor')
    expect(edit).toContain('SubContractAllocationEditor')
    expect(edit).toContain('ownExistingPieces')
    const server = read('src/server/subcontracts.ts')
    expect(server).toContain('assertAllocationWithinLimit')
    expect(server).toContain('validateAllocatedPieces')
  })
})

describe('商品明细统一数量显示', () => {
  it('卡牌只显示套数+每套张数：25000张/25张每套=1000套，30000/30=1000套', () => {
    expect(formatComponentPieces('card', 25000, 25)).toBe('1,000 套 · 25 张/套')
    expect(formatComponentPieces('card', 30000, 30)).toBe('1,000 套 · 30 张/套')
    expect(formatComponentPieces('card', 25010, 25)).toContain('余 10 张')
  })
  it('盒子说明书保持件数', () => {
    expect(formatComponentPieces('box', 1000, 1)).toBe('1,000 件')
    expect(formatComponentPieces('custom', 1000, 1)).toBe('1,000 件')
  })
  it('订单详情子合同清单与分配表走统一格式化，不再裸显示总张数', () => {
    const page = read('src/app/(dashboard)/orders/[id]/page.tsx')
    expect(page).toContain('formatComponentPieces')
    expect(page).not.toContain('×{it.allocatedQuantity}')
    expect(page).not.toContain('{a.bomQuantity.toLocaleString()}')
  })
})
