import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import {
  convertMergeAmount,
  detectArtworkConflicts,
  diffGameSpec,
  planOrderMerge,
  type ExchangeRateInfo,
  type MergeDownstream,
  type MergeFileSnapshot,
  type MergeItem,
  type MergeOrderSnapshot,
} from '@/lib/order-merge'

const none: MergeDownstream = {
  shipments: 0,
  invoices: 0,
  paymentAllocations: 0,
  subContracts: 0,
  paperOrders: 0,
  files: 0,
}

const rates: ExchangeRateInfo[] = [
  { currency: 'EUR', rateToCny: 7.2, rateDate: '2026-12-23', note: '测试汇率' },
  { currency: 'USD', rateToCny: 7.0, rateDate: '2026-12-23', note: '测试汇率' },
  { currency: 'GBP', rateToCny: 9.0, rateDate: '2026-12-23', note: '测试汇率' },
]

function item(partial: Partial<MergeItem>): MergeItem {
  return {
    id: 'c1',
    type: 'card',
    alias: '主牌组',
    values: { quantity: 54, sizeMm: '63x88', paperWeight: 300, cardBackMode: 'same' },
    productGroup: 'g1',
    productName: '示例游戏',
    productSets: 1000,
    ...partial,
  }
}

function order(partial: Partial<MergeOrderSnapshot>): MergeOrderSnapshot {
  return {
    id: 'o1',
    code: 'ORD-2026-0001',
    customerId: 'cust-1',
    status: 'confirmed',
    currency: 'EUR',
    totalAmount: 1000,
    expectedShipDate: '2027-02-01',
    poNumber: 'PO-A',
    createdAt: '2026-12-01T00:00:00Z',
    items: [item({})],
    ...partial,
  }
}

const later = (partial: Partial<MergeOrderSnapshot> = {}) =>
  order({
    id: 'o2',
    code: 'ORD-2026-0002',
    currency: 'USD',
    totalAmount: 700,
    expectedShipDate: '2027-01-15',
    poNumber: 'PO-B',
    createdAt: '2026-12-05T00:00:00Z',
    items: [item({ id: 'c2', productGroup: 'g2', productSets: 500 })],
    ...partial,
  })

function file(partial: Partial<MergeFileSnapshot>): MergeFileSnapshot {
  return {
    id: 'f1',
    category: 'artwork',
    productName: '示例游戏',
    componentId: 'c1',
    componentLabel: '主牌组',
    componentType: 'card',
    fileName: 'game-cards_v3.pdf',
    version: 3,
    isCurrent: true,
    versionStatus: 'confirmed',
    sha256: 'aaa',
    sizeBytes: 1024,
    createdAt: '2026-12-20T00:00:00Z',
    versionGroupId: 'vg1',
    ...partial,
  }
}

describe('合并币种/金额问题处理', () => {
  it('汇率换算：经人民币交叉换算，CNY 恒为 1，缺汇率返回 null', () => {
    const map = new Map(rates.map((r) => [r.currency, r]))
    expect(convertMergeAmount(700, 'USD', 'EUR', map)).toBe(680.56)
    expect(convertMergeAmount(100, 'EUR', 'CNY', map)).toBe(720)
    expect(convertMergeAmount(100, 'JPY', 'EUR', map)).toBeNull()
  })

  it('币种不同三选一：以保留单币种合并，系统重算金额', () => {
    const plan = planOrderMerge(order({}), later(), {
      combineSameGame: true,
      downstream: none,
      exchangeRates: rates,
      resolutions: { currencyChoice: 'target', shipDateChoice: 'earlier', poChoice: 'both' },
    })
    expect(plan.ok).toBe(true)
    expect(plan.currency).toBe('EUR')
    // 700 USD × 7.0 / 7.2 = 680.56 EUR
    expect(plan.totalAmount).toBe(1680.56)
    expect(plan.amountCalc?.lines.join()).toContain('汇率 1 USD = 7 CNY')
    expect(plan.resolutionSummary.join()).toContain('以 EUR 合并')
  })

  it('以后单币种合并 / 指定其他币种合并', () => {
    const usd = planOrderMerge(order({}), later(), {
      combineSameGame: true,
      downstream: none,
      exchangeRates: rates,
      resolutions: { currencyChoice: 'source' },
    })
    expect(usd.currency).toBe('USD')
    // 1000 EUR × 7.2 / 7.0 = 1028.57 USD
    expect(usd.totalAmount).toBe(1728.57)
    const cny = planOrderMerge(order({}), later(), {
      combineSameGame: true,
      downstream: none,
      exchangeRates: rates,
      resolutions: { currencyChoice: 'custom', customCurrency: 'CNY' },
    })
    expect(cny.currency).toBe('CNY')
    expect(cny.totalAmount).toBe(7200 + 4900)
    const gbp = planOrderMerge(order({}), later(), {
      combineSameGame: true,
      downstream: none,
      exchangeRates: rates,
      resolutions: { currencyChoice: 'custom', customCurrency: 'GBP' },
    })
    expect(gbp.totalAmount).toBe(800 + 544.44)
  })

  it('指定无汇率币种要求手填汇率；手填后可算', () => {
    const missing = planOrderMerge(order({}), later(), {
      combineSameGame: true,
      downstream: none,
      exchangeRates: rates,
      resolutions: { currencyChoice: 'custom', customCurrency: 'JPY' },
    })
    expect(missing.ok).toBe(false)
    expect(missing.problems.some((p) => p.id === 'currency-rate-missing')).toBe(true)
    const manual = planOrderMerge(order({}), later(), {
      combineSameGame: true,
      downstream: none,
      exchangeRates: rates,
      resolutions: { currencyChoice: 'custom', customCurrency: 'JPY', manualRateToCny: 0.045 },
    })
    expect(manual.ok).toBe(true)
    expect(manual.currency).toBe('JPY')
    expect(manual.amountCalc?.ratesUsed.some((r) => r.currency === 'JPY')).toBe(true)
  })

  it('金额为空补填（按原币种）或确认 0；手改最终金额标明手改', () => {
    const filled = planOrderMerge(order({}), later({ totalAmount: null }), {
      combineSameGame: true,
      downstream: none,
      exchangeRates: rates,
      resolutions: { currencyChoice: 'target', sourceAmountFill: 700 },
    })
    expect(filled.ok).toBe(true)
    expect(filled.totalAmount).toBe(1680.56)
    expect(filled.resolutionSummary.join()).toContain('金额补填 700 USD')
    const overridden = planOrderMerge(order({}), later(), {
      combineSameGame: true,
      downstream: none,
      exchangeRates: rates,
      resolutions: { currencyChoice: 'target', finalAmountOverride: 1600 },
    })
    expect(overridden.totalAmount).toBe(1600)
    expect(overridden.amountCalc?.manualOverride).toBe(true)
    expect(overridden.amountCalc?.systemTotal).toBe(1680.56)
    expect(overridden.resolutionSummary.join()).toContain('用户手改')
  })
})

describe('同一产品规格不一致', () => {
  const specSource = () =>
    later({
      currency: 'EUR',
      items: [
        item({
          id: 'c2',
          productGroup: 'g2',
          productSets: 500,
          values: { quantity: 60, sizeMm: '63x88', paperWeight: 350, cardBackMode: 'different' },
        }),
      ],
    })

  it('逐字段差异带中文标签', () => {
    const diffs = diffGameSpec(order({}).items, specSource().items)
    expect(diffs.map((d) => d.label)).toEqual(
      expect.arrayContaining(['每套数量', '克重 (gsm)', '卡牌背面']),
    )
    expect(diffs.find((d) => d.field === 'cardBackMode')?.targetValue).toContain('同一背面')
  })

  it('未选择时不能确认；以保留单规格为准套数相加', () => {
    const unresolved = planOrderMerge(order({}), specSource(), {
      combineSameGame: true,
      downstream: none,
    })
    expect(unresolved.ok).toBe(false)
    const key = unresolved.problems.find((p) => p.kind === 'spec')!.gameKey!
    const plan = planOrderMerge(order({}), specSource(), {
      combineSameGame: true,
      downstream: none,
      resolutions: { specChoices: { [key]: 'target' } },
    })
    expect(plan.ok).toBe(true)
    expect(plan.games[0].mode).toBe('combined')
    expect(plan.mergedItems).toHaveLength(1)
    expect(plan.mergedItems[0].productSets).toBe(1500)
    expect((plan.mergedItems[0].values as { quantity: number }).quantity).toBe(54)
    expect(plan.componentIdMap['c2']).toBe('c1')
  })

  it('以后单规格为准：部件 id 保留、规格覆盖；保留两行不相加', () => {
    const key = planOrderMerge(order({}), specSource(), {
      combineSameGame: true,
      downstream: none,
    }).problems.find((p) => p.kind === 'spec')!.gameKey!
    const sourceSpec = planOrderMerge(order({}), specSource(), {
      combineSameGame: true,
      downstream: none,
      resolutions: { specChoices: { [key]: 'source' } },
    })
    expect(sourceSpec.mergedItems).toHaveLength(1)
    expect(sourceSpec.mergedItems[0].id).toBe('c1')
    expect((sourceSpec.mergedItems[0].values as { quantity: number }).quantity).toBe(60)
    expect(sourceSpec.mergedItems[0].productSets).toBe(1500)
    const separate = planOrderMerge(order({}), specSource(), {
      combineSameGame: true,
      downstream: none,
      resolutions: { specChoices: { [key]: 'separate' } },
    })
    expect(separate.ok).toBe(true)
    expect(separate.mergedItems).toHaveLength(2)
  })

  it('规格选择失效（数据已变化）报具体原因', () => {
    const plan = planOrderMerge(order({}), later({ currency: 'EUR' }), {
      combineSameGame: true,
      downstream: none,
      resolutions: { specChoices: { '不存在的游戏': 'target' } },
    })
    expect(plan.ok).toBe(false)
    expect(plan.blockers.join()).toContain('规格选择已失效')
  })
})

describe('同一产品图稿不一样', () => {
  const targetFiles = [file({})]
  const sourceFiles = [
    file({
      id: 'f2',
      componentId: 'c2',
      fileName: 'game-cards_v2.pdf',
      version: 2,
      versionStatus: 'draft',
      sha256: 'bbb',
      versionGroupId: 'vg2',
    }),
  ]

  it('当前版哈希不同检出冲突；哈希相同不冲突', () => {
    const conflicts = detectArtworkConflicts(
      targetFiles,
      sourceFiles,
      new Set(['示例游戏']),
    )
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0].categoryLabel).toBe('印刷稿件')
    const same = detectArtworkConflicts(
      targetFiles,
      [file({ id: 'f2', componentId: 'c2', sha256: 'aaa' })],
      new Set(['示例游戏']),
    )
    expect(same).toHaveLength(0)
  })

  it('未选择图稿不能确认；三选一生成执行动作', () => {
    const base = {
      combineSameGame: true,
      downstream: none,
      targetFiles,
      sourceFiles,
    }
    const unresolved = planOrderMerge(order({}), later({ currency: 'EUR' }), base)
    expect(unresolved.ok).toBe(false)
    const conflict = unresolved.problems.find((p) => p.kind === 'artwork')!
    expect(conflict.suggestion).toContain('客户已确认生产版')
    for (const choice of ['target', 'source', 'both'] as const) {
      const plan = planOrderMerge(order({}), later({ currency: 'EUR' }), {
        ...base,
        resolutions: { artworkChoices: { [conflict.id]: choice } },
      })
      expect(plan.ok).toBe(true)
      expect(plan.artworkActions[0].choice).toBe(choice)
      if (choice === 'both') {
        // 两版都保留 → 产品分两行，套数不相加
        expect(plan.games[0].mode).toBe('separate')
        expect(plan.mergedItems).toHaveLength(2)
      } else {
        expect(plan.games[0].mode).toBe('combined')
      }
      if (choice === 'source')
        expect(plan.artworkActions[0].note).toContain('需客户确认后才能锁为生产版')
    }
  })

  it('图稿选择失效报具体原因', () => {
    const plan = planOrderMerge(order({}), later({ currency: 'EUR' }), {
      combineSameGame: true,
      downstream: none,
      targetFiles,
      sourceFiles: [],
      resolutions: { artworkChoices: { 'artwork:旧冲突': 'target' } },
    })
    expect(plan.ok).toBe(false)
    expect(plan.blockers.join()).toContain('图稿选择已失效')
  })
})

describe('其他不一致与不可解决 blocker', () => {
  it('交期/PO 不同进问题清单，可选择，默认较早/备注留痕', () => {
    const plan = planOrderMerge(order({}), later({ currency: 'EUR' }), {
      combineSameGame: true,
      downstream: none,
    })
    expect(plan.problems.some((p) => p.kind === 'shipDate')).toBe(true)
    expect(plan.problems.some((p) => p.kind === 'po')).toBe(true)
    expect(plan.expectedShipDate).toBe('2027-01-15')
    expect(plan.poNumber).toBe('PO-A')
    expect(plan.notes).toContain('PO PO-B')
    const chosen = planOrderMerge(order({}), later({ currency: 'EUR' }), {
      combineSameGame: true,
      downstream: none,
      resolutions: { shipDateChoice: 'target', poChoice: 'source' },
    })
    expect(chosen.expectedShipDate).toBe('2027-02-01')
    expect(chosen.poNumber).toBe('PO-B')
    expect(chosen.notes).toContain('原保留单 PO PO-A')
  })

  it('不同客户/已发货等不可解决：问题清单写明建议且不可确认', () => {
    const plan = planOrderMerge(order({}), later({ customerId: 'cust-2' }), {
      combineSameGame: true,
      downstream: { ...none, shipments: 1, invoices: 1 },
    })
    expect(plan.ok).toBe(false)
    const hard = plan.problems.filter((p) => p.kind === 'hard')
    expect(hard.length).toBeGreaterThanOrEqual(3)
    expect(hard.every((p) => !p.resolvable && p.suggestion.length > 0)).toBe(true)
  })

  it('无冲突正常合并零问题、流程不增加步骤', () => {
    const plan = planOrderMerge(
      order({ poNumber: null }),
      later({ currency: 'EUR', expectedShipDate: '2027-02-01', poNumber: null }),
      { combineSameGame: true, downstream: none },
    )
    expect(plan.ok).toBe(true)
    expect(plan.problems).toEqual([])
    expect(plan.totalAmount).toBe(1700)
  })
})

describe('服务端/弹窗接线', () => {
  const server = readFileSync('src/server/order-merge.ts', 'utf8')
  const dialog = readFileSync(
    'src/app/(dashboard)/orders/[id]/MergeOrderDialog.tsx',
    'utf8',
  )

  it('服务端加载汇率与当前版文件，执行复核选择并审计', () => {
    expect(server).toContain('loadExchangeRates')
    expect(server).toContain('loadCurrentFiles')
    expect(server).toContain('buildMergePlan')
    expect(server).toContain('resolutions')
    expect(server).toContain('resolutionSummary')
    expect(server).toContain('artworkActions')
    expect(server).toContain('两单未做任何改动')
  })

  it('图稿选择落库：未选中降历史版不删，不冒充客户确认', () => {
    expect(server).toContain('is_current = false')
    expect(server).toContain('不冒充客户确认生产版')
    expect(server).not.toContain('DELETE FROM erp.order_files')
  })

  it('弹窗问题清单逐项选择，未选完禁用确认，失败留弹窗显示', () => {
    expect(dialog).toContain('发现以下问题，请逐项选择处理方式')
    expect(dialog).toContain('还剩')
    expect(dialog).toContain('以保留单币种')
    expect(dialog).toContain('指定其他币种合并')
    expect(dialog).toContain('金额重新计算（请核实，可修改）')
    expect(dialog).toContain('恢复系统计算')
    expect(dialog).toContain('errorMsg')
    expect(dialog).toContain('合并中…')
  })
})
