import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { AI_ACTION_REGISTRY } from '@/lib/ai-control'
import {
  buildPaperCandidates,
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
    // 历史只带备纸/裁切尺寸：680×737 上按当前 63×88 重排 8×10=80 张/印，
    // 54 张/套只需 1 版（不沿用历史 2 版/54 容量）
    expect(c.imposition).toBe(80) // 开数=备纸680×737/裁切63×88 网格比
    expect(c.frontPlates).toBe(1)
    // 印刷数量2000，黑芯难度×1.2：变动率(1.2+0.8+1.0)%×1.2=3.6%→变动72
    // 生产放数=后道固定70+变动72=142；调机只含上机=2面×150=300，订纸总数量2442
    expect(c.goodSheets).toBe(2000)
    expect(c.productionWasteSheets).toBe(142)
    expect(c.debugSheets).toBe(300)
    expect(c.printSheets).toBe(2000)
    expect(c.wasteSheets).toBe(442)
    expect(c.totalSheets).toBe(2442)
    expect(c.paperTotal).toBe(2442)
    expect(c.paperWeightKg).toBe(367.15)
    expect(c.paperReams).toBe(4.88)
    expect(c.orderQuantitySheets).toBe(2500)
    expect(c.estimatedCostCents).toBe(411451)
    expect(c.sheetSize).toBe('680×737')
    expect(c.cutSize).toBe('63×88')
    expect(c.supplierId).toBeNull()
    expect(c.basis).toContain('20260101-1')
  })

  it('数量尺寸一致跨客户可共用，克重不同降级警告并按当前克重重算', () => {
    const cross = matchHistoryPaperOrders(spec(), 'cust-1', [
      history({ customerId: 'cust-2', productId: 'prod-9', plateName: 'GAME-B-主牌组' }),
    ])
    expect(cross).toHaveLength(1)
    expect(cross[0].matchTier).toBe(2)
    const c = historyCandidate(spec(), cross[0])
    expect(c.label).toContain('相同尺寸数量共用历史工单')
    expect(c.matchPriority).toBe(2)
    expect(c.matchPriorityLabel).toBe('第二优先·相同尺寸及数量')
    expect(c.warnings.join('')).toContain('不同游戏共用（相同尺寸及数量），供应商与价格待确认')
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

  it('不同游戏数量或尺寸有一项不同不共用；同游戏尺寸不同仍第一优先并重算拼版', () => {
    const sizeDiff = matchHistoryPaperOrders(spec(), 'cust-1', [
      history({ cardSnapshot: { sets: 1000, cardsPerSet: 54, cardWidthMm: 70, cardHeightMm: 100 } }),
    ])
    expect(sizeDiff).toHaveLength(1)
    expect(sizeDiff[0].matchTier).toBe(1)
    const rc = historyCandidate(spec(), sizeDiff[0])
    expect(rc.referenceOnly).toBe(false)
    expect(rc.matchPriorityLabel).toBe('第一优先·同一游戏名')
    // 历史纸规 680×737 上按当前 63×88 重排：8×10=80 张/印，不套历史 54
    expect(rc.imposition).toBe(80)
    expect(rc.impositionCols).toBe(8)
    expect(rc.impositionRows).toBe(10)
    expect(rc.basis).toContain('只带入备纸尺寸')
    expect(rc.basis).toContain('重算')
    expect(rc.matchDifferences?.join('')).toContain('卡牌尺寸不同')

    const qtyDiffCross = matchHistoryPaperOrders(spec(), 'cust-1', [
      history({ customerId: 'cust-2', productId: 'prod-9', plateName: 'GAME-B-主牌组',
        cardSnapshot: { sets: 1000, cardsPerSet: 60, cardWidthMm: 63, cardHeightMm: 88 } }),
    ])
    expect(qtyDiffCross).toHaveLength(0)
    const sizeDiffCross = matchHistoryPaperOrders(spec(), 'cust-1', [
      history({ customerId: 'cust-2', productId: 'prod-9', plateName: 'GAME-B-主牌组',
        cardSnapshot: { sets: 1000, cardsPerSet: 54, cardWidthMm: 70, cardHeightMm: 100 } }),
    ])
    expect(sizeDiffCross).toHaveLength(0)
  })

  it('排序同一游戏名（含数量变化）优先于相同尺寸数量共用；快照缺失用关联部件补齐', () => {
    const matched = matchHistoryPaperOrders(spec(), 'cust-1', [
      history({ id: 'qty-diff', code: 'R1',
        cardSnapshot: { cardsPerSet: 60, cardWidthMm: 63, cardHeightMm: 88 } }),
      history({ id: 'cross', code: 'X1', customerId: 'cust-2', productId: 'prod-9',
        plateName: 'GAME-B-主牌组',
        orderDate: '2026-02-01', createdAt: '2026-02-01T00:00:00Z' }),
      history({ id: 'same', code: 'S1', cardSnapshot: null,
        cardsPerSet: 54, componentValues: { sizeMm: '63x88' } }),
    ])
    // 同游戏一致最前，同游戏数量变化其次，不同游戏尺寸数量一致最后
    expect(matched.map((h) => h.id)).toEqual(['same', 'qty-diff', 'cross'])
    expect(matched.map((h) => h.matchTier)).toEqual([1, 1, 2])
    // 补不齐不猜：无快照无关联部件的不同游戏工单不进共用
    expect(matchHistoryPaperOrders(spec(), 'cust-1', [
      history({ customerId: 'cust-2', productId: 'prod-9', plateName: 'GAME-B-主牌组', cardSnapshot: null, cutSize: '680×737' }),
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
  it('成本候选拆分印刷数量/生产放数/调机数量/订纸总数量并补公斤令数', () => {
    const { candidates } = costCalcCandidates(spec({ sets: 1000 }))
    const c = candidates[0]
    // 黑芯×1.2：变动率(1.5+1.0+1.5)%×1.2=4.8%→变动48；生产放数=后道70+48=118，调机只含上机2面×150=300
    expect(c.goodSheets).toBe(1000)
    expect(c.productionWasteSheets).toBe(118)
    expect(c.debugSheets).toBe(300)
    expect(c.totalSheets).toBe(1418)
    expect(c.paperTotal).toBe(1418)
    expect(c.paperWeightKg).toBeGreaterThan(0)
    expect(c.paperReams).toBe(2.84)
    expect(c.orderQuantitySheets).toBe(1500)
    expect(c.impositionCols).toBeGreaterThan(0)
    expect(c.actualCardsPerImpression).toBe(54)
    expect(c.blankCardsPerImpression).toBe((c.impositionCols ?? 0) * (c.impositionRows ?? 0) - 54)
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

describe('订纸匹配优先级：同一游戏名 > 相同尺寸及数量 > 成本计算推荐', () => {
  it('同游戏数量不同仍第一优先并默认选中，版数/上机纸/跑纸按当前数量重算且警告', () => {
    const s = spec({ perSetQuantity: 120 })
    const built = buildPaperCandidates(s, 'cust-1', [
      // 不同游戏但尺寸+数量与当前一致（第二优先）
      history({ id: 'shared', code: 'SH1', customerId: 'cust-2', productId: 'prod-9',
        plateName: 'GAME-B-主牌组',
        cardSnapshot: { cardsPerSet: 120, cardWidthMm: 63, cardHeightMm: 88 } }),
      // 同一游戏，历史 54 张/套，当前 120 张/套
      history({ id: 'same-game', code: 'SG1' }),
    ])
    expect(built.candidates.map((c) => c.matchPriority)).toEqual(
      [1, 2, ...built.candidates.slice(2).map(() => 3)],
    )
    expect(built.selected?.id).toBe('history:same-game')
    expect(built.selected?.matchPriorityLabel).toBe('第一优先·同一游戏名')
    // 历史纸规 680×737 按当前尺寸重排容量 80，120 张/套重算为 2 版
    expect(built.selected?.imposition).toBe(80)
    expect(built.selected?.frontPlates).toBe(2)
    expect(built.selected?.goodSheets).toBe(4000)
    expect(built.selected?.debugSheets).toBeGreaterThan(0)
    expect(built.selected?.warnings.join('')).toContain('卡牌数量不同（历史 54 张/套，当前 120 张/套）')
    expect(built.selected?.basis).toContain('正面 2 版')
    expect(built.selected?.matchDifferences?.join('')).toContain('卡牌数量不同')
    expect(built.selected?.basis).toContain('第一优先·同一游戏名')
    // 第二优先标来源、供应商价格待确认
    const shared = built.candidates[1]
    expect(shared.matchPriorityLabel).toBe('第二优先·相同尺寸及数量')
    expect(shared.warnings.join('')).toContain('供应商与价格待确认')
    expect(shared.params.pricePendingConfirmation).toBe(true)
    expect(shared.basis).toContain('来源工单 SH1')
  })

  it('同游戏跨客户排同客户之后并标注跨客户，价格待确认', () => {
    const matched = matchHistoryPaperOrders(spec(), 'cust-1', [
      history({ id: 'cross-game', code: 'CG1', customerId: 'cust-2', productId: 'prod-7',
        productName: 'GAME-A', plateName: 'GAME-A-主牌组',
        orderDate: '2026-03-01', createdAt: '2026-03-01T00:00:00Z' }),
      history({ id: 'own-diff', code: 'OD1',
        cardSnapshot: { cardsPerSet: 60, cardWidthMm: 63, cardHeightMm: 88 } }),
    ])
    expect(matched.map((h) => h.id)).toEqual(['own-diff', 'cross-game'])
    expect(matched.map((h) => h.matchTier)).toEqual([1, 1])
    const cross = historyCandidate(spec(), matched[1])
    expect(cross.label).toContain('跨客户')
    expect(cross.matchBasis?.join('')).toContain('跨客户')
    expect(cross.warnings.join('')).toContain('跨客户同一游戏名，供应商与价格待确认')
    expect(cross.params.pricePendingConfirmation).toBe(true)
  })

  it('同游戏数量尺寸都一致排同层最前（即使日期更旧）', () => {
    const matched = matchHistoryPaperOrders(spec(), 'cust-1', [
      history({ id: 'newer-diff', code: 'ND1',
        orderDate: '2026-04-01', createdAt: '2026-04-01T00:00:00Z',
        cardSnapshot: { cardsPerSet: 60, cardWidthMm: 70, cardHeightMm: 100 } }),
      history({ id: 'older-exact', code: 'OE1' }),
    ])
    expect(matched.map((h) => h.id)).toEqual(['older-exact', 'newer-diff'])
    expect(matched[0].matchDifferences).toEqual([])
  })

  it('只有相同尺寸数量共用时排成本之前，成本层内按总成本升序', () => {
    const built = buildPaperCandidates(spec(), 'cust-1', [
      history({ id: 'shared', code: 'SH1', customerId: 'cust-2', productId: 'prod-9',
        plateName: 'GAME-B-主牌组' }),
    ])
    expect(built.selected?.id).toBe('history:shared')
    const cost = built.candidates.filter((c) => c.matchPriority === 3)
    expect(cost.length).toBeGreaterThan(1)
    expect(built.candidates[built.candidates.length - 1].matchPriority).toBe(3)
    const costs = cost.map((c) => c.estimatedCostCents ?? Infinity)
    expect([...costs].sort((a, b) => a - b)).toEqual(costs)
    for (const c of cost) {
      expect(c.matchPriorityLabel).toBe('第三优先·成本计算推荐')
      expect(c.basis).toContain('第三优先·成本计算推荐')
    }
  })

  it('无历史直接成本计算推荐默认选中', () => {
    const built = buildPaperCandidates(spec(), 'cust-1', [
      history({ id: 'unrelated', code: 'U1', customerId: 'cust-2', productId: 'prod-9',
        plateName: 'GAME-B-主牌组',
        cardSnapshot: { cardsPerSet: 60, cardWidthMm: 70, cardHeightMm: 100 } }),
    ])
    expect(built.sameGameCount).toBe(0)
    expect(built.sharedSizeQuantityCount).toBe(0)
    expect(built.selected?.source).toBe('cost_calc')
    expect(built.selected?.matchPriority).toBe(3)
    expect(built.candidates.every((c) => c.matchPriority === 3)).toBe(true)
  })

  it('游戏名归一、别名、product_id（含合并）与版名认定同一游戏', () => {
    // 归一：全角/大小写/多空格
    const byName = matchHistoryPaperOrders(
      spec({ productName: 'Game  A', productId: null }),
      'cust-1',
      [history({ productId: null, productName: 'ＧＡＭＥ Ａ', plateName: 'x',
        cardSnapshot: { cardsPerSet: 60, cardWidthMm: 63, cardHeightMm: 88 } })],
    )
    expect(byName).toHaveLength(1)
    expect(byName[0].matchTier).toBe(1)
    expect(byName[0].gameMatchBasis).toContain('游戏名归一一致')

    // 别名：历史用别名、当前用正式名；反之亦然
    const aliases = [{ alias: '游戏甲', target: 'GAME-A' }]
    const byAlias = matchHistoryPaperOrders(spec({ productId: null }), 'cust-1', [
      history({ productId: null, productName: '游戏甲', plateName: 'x',
        cardSnapshot: { cardsPerSet: 60, cardWidthMm: 63, cardHeightMm: 88 } }),
    ], aliases)
    expect(byAlias[0]?.matchTier).toBe(1)
    expect(byAlias[0]?.gameMatchBasis).toContain('别名一致')
    const byAliasReverse = matchHistoryPaperOrders(
      spec({ productName: '游戏甲', productId: null }),
      'cust-1',
      [history({ productId: null, productName: 'GAME-A', plateName: 'x',
        cardSnapshot: { cardsPerSet: 60, cardWidthMm: 63, cardHeightMm: 88 } })],
      aliases,
    )
    expect(byAliasReverse[0]?.matchTier).toBe(1)

    // product_id：改名后仍同一游戏；合并指向当前产品也算
    const byId = matchHistoryPaperOrders(
      spec({ productName: 'NEW-NAME' }),
      'cust-1',
      [history({ productName: 'OLD-NAME', plateName: 'x',
        cardSnapshot: { cardsPerSet: 60, cardWidthMm: 63, cardHeightMm: 88 } })],
    )
    expect(byId[0]?.gameMatchBasis).toContain('product_id 一致')
    const byMerged = matchHistoryPaperOrders(spec(), 'cust-1', [
      history({ productId: 'prod-old', productMergedIntoId: 'prod-1',
        productName: 'OLD-NAME', plateName: 'x',
        cardSnapshot: { cardsPerSet: 60, cardWidthMm: 63, cardHeightMm: 88 } }),
    ])
    expect(byMerged[0]?.matchTier).toBe(1)

    // 存量版名以游戏名开头认同一游戏；仅前缀相同（GAME-AB）不认
    const byPlate = matchHistoryPaperOrders(spec({ productId: null }), 'cust-1', [
      history({ productId: null, productName: null,
        cardSnapshot: { cardsPerSet: 60, cardWidthMm: 63, cardHeightMm: 88 } }),
    ])
    expect(byPlate[0]?.gameMatchBasis).toContain('版名含游戏名')
    const notPlate = matchHistoryPaperOrders(spec({ productId: null }), 'cust-1', [
      history({ productId: null, productName: null, plateName: 'GAME-AB-主牌组',
        cardSnapshot: { cardsPerSet: 60, cardWidthMm: 63, cardHeightMm: 88 } }),
    ])
    expect(notPlate).toHaveLength(0)
  })

  it('同游戏历史数量尺寸未知仍第一优先，差异未知醒目警告不静默', () => {
    const built = buildPaperCandidates(spec(), 'cust-1', [
      history({ id: 'unknown', code: 'UK1', productName: 'GAME-A',
        cardSnapshot: null, cutSize: '680×737' }),
    ])
    expect(built.selected?.id).toBe('history:unknown')
    expect(built.selected?.matchDifferences?.join('')).toContain('未知')
    expect(built.selected?.warnings.join('')).toContain('无法核对')
    expect(built.selected?.label).toContain('有差异')
  })

  it('克重/背面/专色差异警告保留并按当前口径重算', () => {
    const s = spec({
      values: {
        sizeMm: '63 x 88', paperType: '300g黑芯纸', paperWeight: 300,
        colorMode: '4c-4c', finish: '哑膜', shape: 'rect',
        cardBackMode: 'same', spotColorCountFront: 1, spotColorCountBack: 0,
      },
    })
    const matched = matchHistoryPaperOrders(s, 'cust-1', [
      history({ paperWeightGsm: 350,
        cardSnapshot: { cardsPerSet: 54, cardWidthMm: 63, cardHeightMm: 88,
          cardBackMode: 'different', spotColorCountFront: 0, spotColorCountBack: 0 } }),
    ])
    const c = historyCandidate(s, matched[0])
    expect(c.paperWeightGsm).toBe(300)
    expect(c.backPlates).toBe(1)
    const w = c.warnings.join('')
    expect(w).toContain('克重不同')
    expect(w).toContain('背面模式不同')
    expect(w).toContain('专色数量与历史不同')
    expect(c.matchDifferences?.join('')).toContain('克重不同')
    expect(c.matchDifferences?.join('')).toContain('背面模式不同')
  })
})

describe('历史只带尺寸、其余按当前订单重算（2026-12-19）', () => {
  it('11008 套 × 151 张同背面：版数容量量级，不带历史 151 版', () => {
    const s = spec({
      sets: 11008,
      perSetQuantity: 151,
      values: {
        sizeMm: '63 x 88', paperType: '300g铜版纸', paperWeight: 300,
        colorMode: '4c-4c', finish: '卡牌专用油', shape: 'rect',
        cardBackMode: 'same',
      },
    })
    const matched = matchHistoryPaperOrders(s, 'cust-1', [
      history({
        frontPlates: 151, backPlates: 151, imposition: 1,
        printQuantity: '999999', paperTotal: 999999,
        cardSnapshot: { cardsPerSet: 151, cardWidthMm: 63, cardHeightMm: 88 },
      }),
    ])
    const c = historyCandidate(s, matched[0])
    // 680×737 重排 8×10=80 张/印，151 张/套 → 正面 2 版、背面 1 版
    expect(c.imposition).toBe(80) // 开数=备纸680×737/裁切63×88 网格比
    expect(c.frontPlates).toBe(2)
    expect(c.backPlates).toBe(1)
    expect(c.goodSheets).toBe(22016)
    // 生产放数：后道固定60 + 变动率(0.5+0.4+0.5)%=1.4%×22016→309，合计369
    expect(c.productionWasteSheets).toBe(369)
    // 调机数量只含上机：正面2面+背面1面=150×3 = 450
    expect(c.debugSheets).toBe(450)
    expect(c.totalSheets).toBe(22835)
    expect(c.estimatedCostCents).toBeLessThan(10000000)
    // 依据汇总不逐版枚举
    expect(c.basis).toContain('正面 2 版×每版 11008 印')
    expect(c.basis).toContain('印刷数量 22,016 + 生产放数 369')
    expect(c.basis).toContain('订纸总数量 22,835')
    expect(c.basis).not.toContain('版151')
    expect(c.basis.length).toBeLessThan(600)
  })

  it('克重/纸名/表面处理当前订单优先，缺失才历史补齐并标来源', () => {
    const withCurrent = historyCandidate(spec(), matchHistoryPaperOrders(spec(), 'cust-1', [
      history({ paperName: '历史纸', paperWeightGsm: 350, surfaceTreatment: '历史膜' }),
    ])[0])
    expect(withCurrent.paperName).toBe('300g黑芯纸')
    expect(withCurrent.paperWeightGsm).toBe(300)
    expect(withCurrent.surfaceTreatment).toBe('哑膜')
    expect((withCurrent.params.sources as Record<string, string>).paperName).toBe('当前订单')

    const bare = spec({
      values: { sizeMm: '63 x 88', colorMode: '4c-4c', shape: 'rect' },
    })
    const filled = historyCandidate(bare, matchHistoryPaperOrders(bare, 'cust-1', [
      history({ paperName: '历史纸', paperWeightGsm: 350, surfaceTreatment: '历史膜' }),
    ])[0])
    expect(filled.paperName).toBe('历史纸')
    expect(filled.paperWeightGsm).toBe(350)
    expect(filled.surfaceTreatment).toBe('历史膜')
    expect(filled.warnings.join('')).toContain('由历史工单补齐')
    expect(filled.basis).toContain('历史补齐')
  })
})
