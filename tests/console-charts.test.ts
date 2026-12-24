import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { BusinessChart } from '@/components/console/business-chart'
import {
  RecentActivityCard,
  RecentOrdersCard,
} from '@/components/console/recent-activity'
import {
  buildConsoleChartMonths,
  chartCurrencies,
  countsInConsoleCharts,
  describeAuditActivity,
  parseCreatedMonth,
  recentMonthKeys,
  shanghaiMonthKey,
  type ConsoleChartMonth,
} from '@/lib/console-charts'

describe('parseCreatedMonth 严格校验', () => {
  it('合法月份给出上海月界日期区间', () => {
    expect(parseCreatedMonth('2026-12')).toEqual({
      month: '2026-12',
      from: '2026-12-01',
      to: '2026-12-31',
    })
    expect(parseCreatedMonth('2026-02')?.to).toBe('2026-02-28')
    expect(parseCreatedMonth('2024-02')?.to).toBe('2024-02-29')
  })

  it('不合法一律 null，绝不拼进 SQL', () => {
    for (const bad of [
      '',
      '2026-13',
      '2026-00',
      '2026-1',
      '26-12',
      '2026/12',
      '2026-12-01',
      "2026-12' OR '1'='1",
      '1999-12',
      '2101-01',
      null,
      undefined,
    ]) {
      expect(parseCreatedMonth(bad as string | null)).toBeNull()
    }
  })
})

describe('上海时区月界', () => {
  it('UTC 月末下午已是上海下月', () => {
    // 2026-12-31T16:30Z = 上海 2027-01-01 00:30
    expect(shanghaiMonthKey(new Date('2026-12-31T16:30:00Z'))).toBe('2027-01')
    // 2026-12-31T15:59Z = 上海 2026-12-31 23:59
    expect(shanghaiMonthKey(new Date('2026-12-31T15:59:00Z'))).toBe('2026-12')
  })

  it('recentMonthKeys 跨年升序含当月', () => {
    expect(recentMonthKeys(6, new Date('2026-12-24T04:00:00Z'))).toEqual([
      '2026-07',
      '2026-08',
      '2026-09',
      '2026-10',
      '2026-11',
      '2026-12',
    ])
    expect(recentMonthKeys(3, new Date('2027-01-15T04:00:00Z'))).toEqual([
      '2026-11',
      '2026-12',
      '2027-01',
    ])
  })
})

describe('聚合口径与补零', () => {
  const monthKeys = ['2026-10', '2026-11', '2026-12']
  const rows = [
    { month: '2026-10', orderCount: 2, totalSets: 3000, shippedSets: 1500 },
    { month: '2026-12', orderCount: 1, totalSets: 500, shippedSets: 0 },
  ]

  it('无数据月份补零，顺序完整', () => {
    const months = buildConsoleChartMonths({ monthKeys, rows, isAdmin: false })
    expect(months).toEqual([
      { month: '2026-10', orderCount: 2, totalSets: 3000, shippedSets: 1500 },
      { month: '2026-11', orderCount: 0, totalSets: 0, shippedSets: 0 },
      { month: '2026-12', orderCount: 1, totalSets: 500, shippedSets: 0 },
    ])
  })

  it('staff 结果不带任何金额字段，即使传入金额行', () => {
    const months = buildConsoleChartMonths({
      monthKeys,
      rows,
      amountRows: [
        { month: '2026-10', currency: 'USD', amount: 1234.5, missingAmountCount: 1 },
      ],
      isAdmin: false,
    })
    for (const m of months) {
      expect(m).not.toHaveProperty('amountsByCurrency')
      expect(m).not.toHaveProperty('missingAmountCount')
    }
    expect(JSON.stringify(months)).not.toContain('1234')
    expect(chartCurrencies(months)).toEqual([])
  })

  it('管理员金额按币种分开，空金额计数单独保留', () => {
    const months = buildConsoleChartMonths({
      monthKeys,
      rows,
      amountRows: [
        { month: '2026-10', currency: 'USD', amount: 1000, missingAmountCount: 0 },
        { month: '2026-10', currency: 'EUR', amount: 500, missingAmountCount: 1 },
        { month: '2026-12', currency: 'USD', amount: 250.5, missingAmountCount: 0 },
      ],
      isAdmin: true,
    })
    expect(months[0].amountsByCurrency).toEqual({ USD: 1000, EUR: 500 })
    expect(months[0].missingAmountCount).toBe(1)
    expect(months[1].amountsByCurrency).toEqual({})
    expect(chartCurrencies(months)).toEqual(['USD', 'EUR'])
  })

  it('已取消/已合并排除，与列表默认口径一致', () => {
    expect(countsInConsoleCharts('cancelled')).toBe(false)
    expect(countsInConsoleCharts('merged')).toBe(false)
    expect(countsInConsoleCharts('draft')).toBe(true)
    expect(countsInConsoleCharts('confirmed')).toBe(true)
    expect(countsInConsoleCharts('shipped')).toBe(true)
  })
})

describe('柱子与列表对账一致性（同一谓词的合成样本）', () => {
  // 合成订单：含已取消/已合并/跨月界，模拟列表默认筛选与图表聚合共用谓词
  const orders = [
    { status: 'confirmed', createdMonth: '2026-12', totalSets: 1000, shippedSets: 400 },
    { status: 'draft', createdMonth: '2026-12', totalSets: 500, shippedSets: 0 },
    { status: 'cancelled', createdMonth: '2026-12', totalSets: 9999, shippedSets: 9999 },
    { status: 'merged', createdMonth: '2026-12', totalSets: 8888, shippedSets: 8888 },
    { status: 'shipped', createdMonth: '2026-11', totalSets: 2000, shippedSets: 2000 },
  ]

  it('图表 12 月数字 = 列表 month=2026-12 条数与套数合计', () => {
    const listed = orders.filter(
      (o) => o.createdMonth === '2026-12' && countsInConsoleCharts(o.status),
    )
    const months = buildConsoleChartMonths({
      monthKeys: ['2026-11', '2026-12'],
      rows: [
        {
          month: '2026-12',
          orderCount: listed.length,
          totalSets: listed.reduce((s, o) => s + o.totalSets, 0),
          shippedSets: listed.reduce((s, o) => s + o.shippedSets, 0),
        },
      ],
      isAdmin: false,
    })
    const dec = months.find((m) => m.month === '2026-12')!
    expect(dec.orderCount).toBe(2)
    expect(dec.totalSets).toBe(1500)
    expect(dec.shippedSets).toBe(400)
  })
})

describe('BusinessChart 渲染', () => {
  const months: ConsoleChartMonth[] = recentMonthKeys(
    12,
    new Date('2026-12-24T04:00:00Z'),
  ).map((month, i) => ({
    month,
    orderCount: i,
    totalSets: i * 100,
    shippedSets: i * 40,
  }))

  it('staff 不渲染金额指标，柱子带月份跳转', () => {
    const html = renderToStaticMarkup(
      createElement(BusinessChart, { months, isAdmin: false }),
    )
    expect(html).not.toContain('金额')
    expect(html).toContain('href="/orders?month=2026-12"')
    expect(html).toContain('近 6 月')
    expect(html).toContain('近 12 月')
    expect(html).toContain('发货套数')
  })

  it('管理员有金额指标；全零显示空状态文案', () => {
    const zero = months.map((m) => ({
      ...m,
      orderCount: 0,
      amountsByCurrency: {},
      missingAmountCount: 0,
    }))
    const html = renderToStaticMarkup(
      createElement(BusinessChart, { months: zero, isAdmin: true }),
    )
    expect(html).toContain('金额（仅管理员）')
    expect(html).toContain('暂无数据')
  })
})

describe('业务动态描述与权限占位', () => {
  it('中文描述只含实体/动作/操作人/来源', () => {
    expect(
      describeAuditActivity({
        entityType: 'order',
        entityLabel: 'ORD-TEST-001 示例游戏',
        action: 'create',
        actorName: 'tester',
        source: 'ai',
      }),
    ).toBe('tester · 新建订单「ORD-TEST-001 示例游戏」（AI）')
    expect(
      describeAuditActivity({
        entityType: 'shipment',
        entityLabel: null,
        action: 'status',
        actorName: null,
        source: 'system',
      }),
    ).toBe('系统 · 状态变更发货批次（系统自动）')
  })

  it('staff 动态卡显示无权限，不渲染任何动态条目', () => {
    const html = renderToStaticMarkup(
      createElement(RecentActivityCard, {
        activity: { status: 'no-permission', items: [] },
      }),
    )
    expect(html).toContain('业务动态仅管理员可见')
    expect(html).not.toContain('/audit')
  })

  it('最近订单空状态与错误态有明确文案', () => {
    const empty = renderToStaticMarkup(
      createElement(RecentOrdersCard, { orders: [] }),
    )
    expect(empty).toContain('还没有订单')
    const error = renderToStaticMarkup(
      createElement(RecentOrdersCard, { orders: null }),
    )
    expect(error).toContain('暂时加载不出来')
  })
})
