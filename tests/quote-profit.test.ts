import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  aggregateProfit,
  buildProfitExcelXml,
  computeOrderProfit,
  estimateQuote,
  priceFromMargin,
  type HistoryCostRef,
  type ProfitReportRow,
} from '@/lib/quote-profit'

const ref = (unitCostCnyCents: number, orderCode = 'ORD-1'): HistoryCostRef => ({
  orderId: orderCode,
  orderCode,
  orderTitle: '合成游戏',
  customerName: '合成客户',
  orderDate: '2026-01-01',
  sets: 1000,
  productionCostCnyCents: unitCostCnyCents * 1000,
  unitCostCnyCents,
  basis: '子合同合计折人民币 ÷ 1000 套',
})

describe('订单利润口径', () => {
  it('多币种按汇率折算人民币，参考行不重复计', () => {
    const p = computeOrderProfit({
      revenueCurrency: 'USD',
      revenueCents: 100000, // $1000
      costs: [
        { category: '生产成本', label: '子合同', currency: 'CNY', amountCents: 300000, basis: '含税', counted: true },
        { category: '生产成本', label: '供应商发票', currency: 'CNY', amountCents: 300000, basis: '参考', counted: false },
        { category: '运费保费', label: '运费', currency: 'USD', amountCents: 10000, basis: '单证', counted: true },
      ],
      missingCategories: [],
      rates: [{ currency: 'USD', rateToCny: 7.2, rateDate: '2026-12-01' }],
    })
    expect(p.revenueCnyCents).toBe(720000)
    expect(p.costCnyCents).toBe(300000 + 72000)
    expect(p.grossProfitCnyCents).toBe(348000)
    expect(p.grossMargin).toBeCloseTo(348000 / 720000)
    expect(p.incomplete).toBe(false)
    expect(p.usedRates[0].rateDate).toBe('2026-12-01')
  })

  it('缺汇率时分币种列示，不强行合并毛利', () => {
    const p = computeOrderProfit({
      revenueCurrency: 'EUR',
      revenueCents: 50000,
      costs: [
        { category: '生产成本', label: '子合同', currency: 'CNY', amountCents: 200000, basis: '', counted: true },
      ],
      missingCategories: ['运费保费'],
      rates: [],
    })
    expect(p.grossProfitCnyCents).toBeNull()
    expect(p.costByCurrency).toEqual({ CNY: 200000 })
    expect(p.missingRateCurrencies).toContain('EUR')
    expect(p.incomplete).toBe(true)
    expect(p.warnings.join()).toContain('成本未录全')
  })

  it('收入缺失与负毛利警告', () => {
    const noRevenue = computeOrderProfit({
      revenueCurrency: 'USD', revenueCents: null, costs: [], missingCategories: [], rates: [],
    })
    expect(noRevenue.incomplete).toBe(true)
    const negative = computeOrderProfit({
      revenueCurrency: 'CNY', revenueCents: 10000,
      costs: [{ category: '手动成本', label: 'x', currency: 'CNY', amountCents: 15000, basis: '', counted: true }],
      missingCategories: [], rates: [],
    })
    expect(negative.grossMargin).toBe(-0.5)
    expect(negative.warnings.join()).toContain('负毛利')
  })
})

describe('报价测算', () => {
  it('按目标毛利率反推报价', () => {
    expect(priceFromMargin(700, 0.3)).toBe(1000)
    expect(() => priceFromMargin(700, 1)).toThrow()
  })

  it('历史单位成本取中位，区间为目标毛利±5pct', () => {
    const est = estimateQuote({
      sets: 2000, targetMargin: 0.3, quoteCurrency: 'CNY', quoteRateToCny: 1,
      references: [ref(600, 'A'), ref(700, 'B'), ref(900, 'C')],
    })
    expect(est.unitCostCnyCents).toBe(700)
    expect(est.totalCostCnyCents).toBe(1400000)
    expect(est.suggestedUnitPriceCents).toBe(1000)
    expect(est.suggestedUnitPriceRangeCents).toEqual([
      priceFromMargin(700, 0.25),
      priceFromMargin(700, 0.35),
    ])
    expect(est.suggestedTotalCents).toBe(2000000)
  })

  it('外币报价按汇率换算，缺汇率明确提示', () => {
    const ok = estimateQuote({
      sets: 1000, targetMargin: 0.3, quoteCurrency: 'USD', quoteRateToCny: 7,
      references: [ref(700)],
    })
    expect(ok.suggestedUnitPriceCents).toBe(Math.round(700 / 7 / 0.7))
    const missing = estimateQuote({
      sets: 1000, targetMargin: 0.3, quoteCurrency: 'EUR', quoteRateToCny: null,
      references: [ref(700)],
    })
    expect(missing.suggestedUnitPriceCents).toBeNull()
    expect(missing.warnings.join()).toContain('缺少 EUR 汇率')
  })

  it('历史不足时提示，可用手动单位成本', () => {
    const none = estimateQuote({
      sets: 100, targetMargin: 0.3, quoteCurrency: 'CNY', quoteRateToCny: 1, references: [],
    })
    expect(none.unitCostCnyCents).toBeNull()
    expect(none.warnings.join()).toContain('历史数据不足')
    const manual = estimateQuote({
      sets: 100, targetMargin: 0.5, quoteCurrency: 'CNY', quoteRateToCny: 1,
      references: [], manualUnitCostCnyCents: 500, extraUnitCostCnyCents: 100,
    })
    expect(manual.unitCostCnyCents).toBe(600)
    expect(manual.suggestedUnitPriceCents).toBe(1200)
  })
})

describe('利润报表汇总与导出', () => {
  const row = (over: Partial<ProfitReportRow>): ProfitReportRow => ({
    orderId: 'o1', orderCode: 'ORD-1', orderTitle: '合成', customerName: '客户甲',
    gameNames: ['游戏A'], month: '2026-11',
    profit: computeOrderProfit({
      revenueCurrency: 'CNY', revenueCents: 100000,
      costs: [{ category: '生产成本', label: 'x', currency: 'CNY', amountCents: 60000, basis: '', counted: true }],
      missingCategories: [], rates: [],
    }),
    ...over,
  })

  it('按月/客户/游戏汇总，未录全单数单独计', () => {
    const rows = [
      row({}),
      row({
        orderId: 'o2', month: '2026-12',
        profit: computeOrderProfit({
          revenueCurrency: 'CNY', revenueCents: 50000, costs: [],
          missingCategories: ['生产成本'], rates: [],
        }),
      }),
    ]
    const byMonth = aggregateProfit(rows, 'month')
    expect(byMonth.map((a) => a.key)).toEqual(['2026-12', '2026-11'])
    expect(byMonth[1].grossMargin).toBeCloseTo(0.4)
    expect(byMonth[0].incompleteCount).toBe(1)
    expect(aggregateProfit(rows, 'customer')[0].orderCount).toBe(2)
    expect(aggregateProfit(rows, 'game')[0].key).toBe('游戏A')
  })

  it('Excel 导出含明细与三张汇总表', () => {
    const xml = buildProfitExcelXml([row({})])
    expect(xml).toContain('订单利润明细')
    expect(xml).toContain('按月份汇总')
    expect(xml).toContain('按客户汇总')
    expect(xml).toContain('按游戏汇总')
    expect(xml).toContain('ORD-1')
  })
})

describe('权限隔离（静态核查）', () => {
  const root = join(__dirname, '..')
  const read = (p: string) => readFileSync(join(root, p), 'utf8')

  it('报价/利润 API 与页面全部仅管理员', () => {
    for (const p of [
      'src/app/api/quotes/route.ts',
      'src/app/api/quotes/estimate/route.ts',
      'src/app/api/quotes/rates/route.ts',
      'src/app/api/quotes/rates/sync/route.ts',
      'src/app/api/quotes/manual-costs/route.ts',
      'src/app/api/quotes/export/route.ts',
      'src/app/api/quotes/[id]/route.ts',
      'src/app/(dashboard)/quotes/page.tsx',
    ]) {
      expect(read(p), p).toContain('getAdminUser')
    }
    expect(read('src/components/layout/app-sidebar.tsx')).toContain('adminOnly')
  })
})
