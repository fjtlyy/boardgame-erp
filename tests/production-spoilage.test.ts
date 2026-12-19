import { describe, expect, it } from 'vitest'

import {
  calcProductionSpoilage,
  detectSpoilageDifficulty,
  detectSpoilageProcesses,
  formatProductionDetail,
  productionDetailFromSnapshot,
  summarizeProductionSpoilage,
} from '@/lib/production-spoilage'

describe('生产放数新公式', () => {
  it('算例一：N=1000 双面、正面1专色、过油+模切理牌', () => {
    // 调机只含印刷机上机：正面 150+100 专色，背面 150 → 400
    // 生产放数 = 后道固定（过油30+模切理牌30）+ 变动 40 = 100
    // 变动率 = 胶印1.5%+过油1.0%+模切理牌1.5% = 4.0%
    const r = calcProductionSpoilage({
      netSheets: 1000,
      faces: [
        { label: '版1正面', spotColorCount: 1 },
        { label: '版1背面', spotColorCount: 0 },
      ],
      processes: ['varnish', 'die_cut_sorting'],
    })
    expect(r.offsetFixed).toBe(400)
    expect(r.postFixed).toBe(60)
    expect(r.fixedSpoilage).toBe(400)
    expect(r.productionSpoilage).toBe(100)
    expect(r.finalVarRate).toBeCloseTo(0.04)
    expect(r.varSpoilage).toBe(40)
    expect(r.totalSheets).toBe(1500)
    expect(r.overallSpoilageRate).toBe(0.5)
    expect(summarizeProductionSpoilage(r)).toContain(
      '印刷数量 1,000 + 生产放数 100',
    )
    expect(summarizeProductionSpoilage(r)).toContain('订纸总数量 1,500 张')
    // 逐工序明细：过油 后道30+变动10=40，模切理牌 30+15=45，胶印变动15
    expect(r.productionDetail.map((d) => [d.label, d.totalSheets])).toEqual([
      ['过油', 40],
      ['模切理牌', 45],
      ['胶印变动', 15],
    ])
    expect(r.productionDetail.reduce((a, d) => a + d.totalSheets, 0)).toBe(
      r.productionSpoilage,
    )
    expect(formatProductionDetail(r.productionDetail)).toBe(
      '过油 40张 · 模切理牌 45张 · 胶印变动 15张',
    )
  })

  it('专色逐面计：双面各1专色时调机胶印为 (150+100)×2', () => {
    const r = calcProductionSpoilage({
      netSheets: 1000,
      faces: [
        { label: '版1正面', spotColorCount: 1 },
        { label: '版1背面', spotColorCount: 1 },
      ],
      processes: ['varnish', 'die_cut_sorting'],
    })
    expect(r.offsetFixed).toBe(500)
    expect(r.fixedSpoilage).toBe(500)
    expect(r.productionSpoilage).toBe(100)
    expect(r.totalSheets).toBe(1600)
  })

  it('算例二：N=22016 正面2版+背面1版、过油+模切理牌', () => {
    // 调机数量只含上机调机 = 150×3 = 450（不重复乘面数，后道固定入生产放数）
    // 变动率 = 0.5+0.4+0.5 = 1.4% → ceil(22016×1.4%) = 309
    const r = calcProductionSpoilage({
      netSheets: 22016,
      faces: [
        { label: '版1正面', spotColorCount: 0 },
        { label: '版2正面', spotColorCount: 0 },
        { label: '背面', spotColorCount: 0 },
      ],
      processes: ['varnish', 'die_cut_sorting'],
    })
    expect(r.fixedSpoilage).toBe(450)
    expect(r.varSpoilage).toBe(309)
    expect(r.productionSpoilage).toBe(369)
    // 逐工序：过油 30+88=118，模切理牌 30+110=140，胶印变动 111（最大余数补1）
    expect(r.productionDetail.map((d) => [d.label, d.totalSheets])).toEqual([
      ['过油', 118],
      ['模切理牌', 140],
      ['胶印变动', 111],
    ])
    expect(
      productionDetailFromSnapshot(JSON.parse(JSON.stringify(r)), 369),
    ).toHaveLength(3)
    // 旧快照合计对不上当前生产放数时不展示错位明细
    expect(productionDetailFromSnapshot(r, 309)).toBeNull()
    expect(productionDetailFromSnapshot(null, 369)).toBeNull()
    expect(r.totalSheets).toBe(22835)
  })

  it('难度修正：附加率与乘数，final = base×mult + add', () => {
    const r = calcProductionSpoilage({
      netSheets: 2000,
      faces: [{ label: '版1正面', spotColorCount: 0 }],
      processes: ['lamination', 'die_cut_sorting'],
      difficultyFlags: ['thick_or_blackcore', 'heavy_ink', 'borderless'],
    })
    // base = 1.2+0.8+1.0 = 3.0%；×1.2 + 1.0% + 0.5% = 5.1%
    expect(r.baseVarRate).toBeCloseTo(0.03)
    expect(r.factorMult).toBeCloseTo(1.2)
    expect(r.factorAdd).toBeCloseTo(0.015)
    expect(r.finalVarRate).toBeCloseTo(0.051)
    expect(r.varSpoilage).toBe(102)
  })

  it('烫金等每道单独计固定与变动，模切理牌合并一道不叠加理牌档', () => {
    const r = calcProductionSpoilage({
      netSheets: 500,
      faces: [{ label: '版1正面', spotColorCount: 0 }],
      processes: ['foil', 'spot_uv', 'die_cut_sorting'],
    })
    expect(r.postFixed).toBe(60 + 60 + 30)
    // 变动率 = 胶印1.5 + 烫金2.0 + 局UV2.0 + 模切理牌1.5 = 7.0%
    expect(r.finalVarRate).toBeCloseTo(0.07)
    expect(r.varSpoilage).toBe(35)
  })

  it('小批量保底：N<300 生产放数至少10张，可关', () => {
    const on = calcProductionSpoilage({
      netSheets: 100,
      faces: [{ label: '版1正面', spotColorCount: 0 }],
      processes: ['die_cut_sorting'],
    })
    expect(on.varSpoilage).toBe(10)
    const off = calcProductionSpoilage({
      netSheets: 100,
      faces: [{ label: '版1正面', spotColorCount: 0 }],
      processes: ['die_cut_sorting'],
      minVarSpoilageEnabled: false,
    })
    expect(off.varSpoilage).toBe(3)
  })

  it('工序识别：表面处理文字 + 模切理牌默认；难度黑芯/高克重/特种纸', () => {
    expect(detectSpoilageProcesses({ finish: '卡牌专用油' })).toEqual([
      'varnish',
      'die_cut_sorting',
    ])
    expect(detectSpoilageProcesses({ finish: '哑膜 烫金' })).toEqual([
      'lamination',
      'foil',
      'die_cut_sorting',
    ])
    expect(detectSpoilageProcesses({ finish: '无' })).toEqual(['die_cut_sorting'])
    expect(
      detectSpoilageDifficulty({ paperName: '300g黑芯纸', paperWeightGsm: 300 }),
    ).toEqual(['thick_or_blackcore'])
    expect(
      detectSpoilageDifficulty({ paperName: '珠光纸', paperWeightGsm: 350 }),
    ).toEqual(['thick_or_blackcore', 'specialty_paper'])
    expect(
      detectSpoilageDifficulty({
        values: { difficultyFlags: ['strict_quantity'] },
      }),
    ).toEqual(['strict_quantity'])
  })
})
