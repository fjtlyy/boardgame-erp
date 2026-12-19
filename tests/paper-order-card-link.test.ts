import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { AI_ACTION_REGISTRY } from '@/lib/ai-control'
import {
  canTransitionPaperOrder,
  cardSpecFingerprint,
  cardSpecFromComponent,
  costCalcCandidates,
  historyCandidate,
  matchHistoryPaperOrders,
  parsePaperQuantityToSheets,
  type HistoryPaperOrderLike,
} from '@/lib/paper-order-card-link'

const spec = (over: Partial<Parameters<typeof cardSpecFromComponent>[0]> = {}) =>
  cardSpecFromComponent({
    componentId: 'c1',
    alias: '主牌组',
    productName: 'GAME-A',
    productId: 'prod-1',
    sets: 2000,
    perSetQuantity: 54,
    supplierId: null,
    values: {
      sizeMm: '63 x 88',
      paperType: '300g黑芯纸',
      paperWeight: 300,
      colorMode: '4c-4c',
      finish: '哑膜',
      shape: 'rect',
    },
    ...over,
  })

const history = (over: Partial<HistoryPaperOrderLike> = {}): HistoryPaperOrderLike => ({
  id: 'h1', code: '20260101-1', customerId: 'cust-1', productId: 'prod-1',
  plateName: 'GAME-A-主牌组', frontPlates: 2, backPlates: 2,
  paperName: '黑芯纸', paperWeightGsm: 300, sheetSize: '680×737',
  cutSize: '63×88', imposition: 54, printQuantity: '2000',
  wasteQuantity: '150', colorCount: 4, surfaceTreatment: '哑膜',
  paperTotal: 2150, supplierId: 'sup-1',
  cardSnapshot: { sets: 1000, cardsPerSet: 54, cardWidthMm: 63, cardHeightMm: 88 },
  estimatedCostCents: 500000, orderDate: '2026-01-01',
  createdAt: '2026-01-01T00:00:00Z',
  ...over,
})

describe('卡牌规格解析', () => {
  it('解析尺寸/纸名克重，指纹随套数变化', () => {
    const s = spec()
    expect(s.cardWidthMm).toBe(63)
    expect(s.cardHeightMm).toBe(88)
    expect(s.paperWeightGsm).toBe(300)
    expect(cardSpecFingerprint(s)).not.toBe(
      cardSpecFingerprint(spec({ sets: 3000 })),
    )
  })
})

describe('历史优先带入', () => {
  it('同客户同产品带参数按当前套数重跑放数与成本（不比例缩放固定费）', () => {
    const matched = matchHistoryPaperOrders(spec(), 'cust-1', [history()])
    expect(matched).toHaveLength(1)
    const c = historyCandidate(spec(), matched[0])
    expect(c.source).toBe('history')
    expect(c.goodSheets).toBe(4000)
    expect(c.productionWasteSheets).toBe(200)
    expect(c.debugSheets).toBe(600)
    expect(c.printSheets).toBe(4000)
    expect(c.wasteSheets).toBe(800)
    expect(c.totalSheets).toBe(4800)
    expect(c.paperTotal).toBe(4800)
    expect(c.paperWeightKg).toBe(721.67)
    expect(c.paperReams).toBe(9.6)
    expect(c.orderQuantitySheets).toBe(5000)
    expect(c.estimatedCostCents).toBe(817833)
    expect(c.basis).toContain('20260101-1')
  })

  it('数量尺寸一致跨客户可共用，克重不同降级警告并按当前克重重算', () => {
    const cross = matchHistoryPaperOrders(spec(), 'cust-1', [
      history({ customerId: 'cust-2', productId: 'prod-9', plateName: 'GAME-B-主牌组' }),
    ])
    expect(cross).toHaveLength(1)
    expect(cross[0].matchTier).toBe(2)
    const c = historyCandidate(spec(), cross[0])
    expect(c.label).toContain('共用历史工单')
    expect(c.warnings.join('')).toContain('跨产品共用，供应商与价格待确认')
    expect(c.basis).toContain('卡牌数量一致（54 张/套）')
    expect(c.basis).toContain('尺寸一致（63×88mm）')
    expect(c.params.pricePendingConfirmation).toBe(true)

    const gsm = matchHistoryPaperOrders(spec(), 'cust-1', [
      history({ paperWeightGsm: 350 }),
    ])
    expect(gsm[0].matchTier).toBe(1)
    const gc = historyCandidate(spec(), gsm[0])
    expect(gc.paperWeightGsm).toBe(300)
    expect(gc.warnings.join('')).toContain('克重不同')
  })

  it('数量同尺寸不同、尺寸同数量不同都不共用；同产品仅参考', () => {
    const sizeDiff = matchHistoryPaperOrders(spec(), 'cust-1', [
      history({ cardSnapshot: { sets: 1000, cardsPerSet: 54, cardWidthMm: 70, cardHeightMm: 100 } }),
    ])
    expect(sizeDiff).toHaveLength(1)
    expect(sizeDiff[0].matchTier).toBe(3)
    const rc = historyCandidate(spec(), sizeDiff[0])
    expect(rc.referenceOnly).toBe(true)
    expect(rc.warnings.join('')).toContain('仅作参考不直接套用')

    const qtyDiffCross = matchHistoryPaperOrders(spec(), 'cust-1', [
      history({ customerId: 'cust-2', productId: 'prod-9',
        cardSnapshot: { sets: 1000, cardsPerSet: 60, cardWidthMm: 63, cardHeightMm: 88 } }),
    ])
    expect(qtyDiffCross).toHaveLength(0)
    const sizeDiffCross = matchHistoryPaperOrders(spec(), 'cust-1', [
      history({ customerId: 'cust-2', productId: 'prod-9',
        cardSnapshot: { sets: 1000, cardsPerSet: 54, cardWidthMm: 70, cardHeightMm: 100 } }),
    ])
    expect(sizeDiffCross).toHaveLength(0)
  })

  it('排序同客户同产品优先于跨产品共用，参考垫底；快照缺失用关联部件补齐', () => {
    const matched = matchHistoryPaperOrders(spec(), 'cust-1', [
      history({ id: 'ref', code: 'R1',
        cardSnapshot: { cardsPerSet: 60, cardWidthMm: 63, cardHeightMm: 88 } }),
      history({ id: 'cross', code: 'X1', customerId: 'cust-2', productId: 'prod-9',
        orderDate: '2026-02-01', createdAt: '2026-02-01T00:00:00Z' }),
      history({ id: 'same', code: 'S1', cardSnapshot: null,
        cardsPerSet: 54, componentValues: { sizeMm: '63x88' } }),
    ])
    expect(matched.map((h) => h.id)).toEqual(['same', 'cross', 'ref'])
    expect(matched.map((h) => h.matchTier)).toEqual([1, 2, 3])
    // 补不齐不猜：无快照无关联部件的跨客户工单不进共用
    expect(matchHistoryPaperOrders(spec(), 'cust-1', [
      history({ customerId: 'cust-2', productId: 'prod-9', cardSnapshot: null, cutSize: '680×737' }),
    ])).toHaveLength(0)
  })
})

describe('无历史成本计算候选', () => {
  it('生成多条候选并按总成本排序，参数快照标注默认值', () => {
    const { candidates, missing } = costCalcCandidates(spec())
    expect(missing).toEqual([])
    expect(candidates.length).toBeGreaterThan(1)
    const costs = candidates.map((c) => c.estimatedCostCents ?? Infinity)
    expect([...costs].sort((a, b) => a - b)).toEqual(costs)
    for (const c of candidates) {
      expect(c.source).toBe('cost_calc')
      expect(c.paperTotal).toBeGreaterThan(0)
      expect(c.warnings.join('')).toContain('默认值')
      expect(c.params.defaultsUsed).toBeTruthy()
    }
  })

  it('缺尺寸/张数时不编造候选，报缺项待手工', () => {
    const s = spec({ perSetQuantity: 0, values: { paperType: '铜版纸' } })
    const { candidates, missing } = costCalcCandidates(s)
    expect(candidates).toEqual([])
    expect(missing).toContain('卡牌尺寸')
    expect(missing).toContain('每套卡牌张数')
  })
})

describe('状态机', () => {
  it('草稿确认下单， 已下单不可改', () => {
    expect(canTransitionPaperOrder('draft', 'confirmed')).toBe(true)
    expect(canTransitionPaperOrder('confirmed', 'ordered')).toBe(true)
    expect(canTransitionPaperOrder('ordered', 'cancelled')).toBe(false)
    expect(canTransitionPaperOrder('ordered', 'draft')).toBe(false)
    expect(canTransitionPaperOrder('cancelled', 'draft')).toBe(false)
  })
})

describe('迁移 0055 与 AI 注册表', () => {
  const sql = readFileSync(
    join(process.cwd(), 'db/migrations/0055_paper_order_card_link.sql'),
    'utf8',
  )
  it('关联列/幂等唯一/存量 legacy/审计与 AI 类型齐全', () => {
    for (const needle of [
      'order_id', 'order_line_id', 'product_id', 'component_id',
      'supplier_id', 'candidate_options', 'spec_fingerprint',
      'uq_paper_orders_order_component_active',
      "status <> 'cancelled'", "'legacy'", "'paper_order'",
      "'generate_paper_orders'", "'confirm_paper_order'",
    ]) {
      expect(sql).toContain(needle)
    }
    expect(sql).not.toContain('0034')
  })

  it('AI 注册表登记生成/确认且取消已接通', () => {
    const byId = new Map(AI_ACTION_REGISTRY.map((a) => [a.id, a]))
    expect(byId.get('paper_order.generate')?.connected).toBe(true)
    expect(byId.get('paper_order.confirm')?.permission).toBe('admin')
    expect(byId.get('paper_order.cancel')?.connected).toBe(true)
  })
})


describe('订纸候选字段与旧数量单位解析', () => {
  it('成本候选拆分成品/生产放数/调机并补公斤令数行列实卡白牌', () => {
    const { candidates } = costCalcCandidates(spec({ sets: 1000 }))
    const c = candidates[0]
    expect(c.goodSheets).toBe(1000)
    expect(c.productionWasteSheets).toBe(100)
    expect(c.debugSheets).toBe(300)
    expect(c.totalSheets).toBe(1400)
    expect(c.paperTotal).toBe(1400)
    expect(c.paperWeightKg).toBeGreaterThan(0)
    expect(c.paperReams).toBe(2.8)
    expect(c.orderQuantitySheets).toBe(1500)
    expect(c.impositionCols).toBeGreaterThan(0)
    expect(c.actualCardsPerImpression).toBe(54)
    expect(c.blankCardsPerImpression).toBe((c.imposition ?? 0) - 54)
    expect(c.reelWidthMm).toBeGreaterThan(0)
    expect(c.grainDirection).toBe('along_cut_length')
    expect(c.estimatedCostCents).toBeLessThan(232500)
  })

  it('旧数量按单位解析，不取第一个整数冒充', () => {
    expect(parsePaperQuantityToSheets('2令').sheets).toBe(1000)
    expect(parsePaperQuantityToSheets('1100+100').sheets).toBe(1200)
    expect(parsePaperQuantityToSheets('abc').sheets).toBeNull()
    expect(parsePaperQuantityToSheets('210公斤').sheets).toBeNull()
    expect(
      parsePaperQuantityToSheets('210.5公斤', {
        reelWidthMm: 680, cutLengthMm: 737, paperWeightGsm: 300,
      }).sheets,
    ).toBeGreaterThan(1300)
  })
})
