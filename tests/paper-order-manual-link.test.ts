import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  paperLinkSpecWarnings,
  rankPaperLinkSuggestions,
  type PaperLinkPaperFacts,
  type PaperLinkTargetComponent,
} from '@/lib/paper-order-manual-link'

const paper: PaperLinkPaperFacts = {
  plateName: '示例游戏 pack',
  productName: null,
  customerId: 'cust-1',
  customerName: '示例客户',
  cardsPerSet: 54,
  orderSets: 1000,
  cutSize: '680×737',
  cardSnapshot: { sizeMm: '63×88', cardBackMode: 'same' },
}

function target(
  overrides: Partial<PaperLinkTargetComponent>,
): PaperLinkTargetComponent {
  return {
    orderId: 'order-1',
    orderCode: 'ORD-TEST-0001',
    orderStatus: 'draft',
    customerId: 'cust-1',
    customerName: '示例客户',
    orderLineId: 'line-1',
    productId: 'prod-1',
    productName: '示例游戏',
    componentId: 'comp-1',
    alias: '主牌组',
    sets: 1000,
    cardsPerSet: 54,
    sizeMm: '63×88',
    cardBackMode: 'same',
    existingPaperOrderCode: null,
    existingPaperOrderId: null,
    ...overrides,
  }
}

describe('订纸工单手动关联建议排序', () => {
  it('同一游戏名优先于尺寸数量一致的其他游戏', () => {
    const ranked = rankPaperLinkSuggestions(paper, [
      target({
        orderId: 'order-2',
        orderCode: 'ORD-TEST-0002',
        productName: '其他游戏',
        componentId: 'comp-2',
      }),
      target({ cardsPerSet: 60, sizeMm: '70×100' }),
    ])
    expect(ranked[0].orderCode).toBe('ORD-TEST-0001')
    expect(ranked[0].reasons).toContain('版名含游戏名')
    expect(ranked[1].reasons).toContain('尺寸及数量一致')
  })

  it('多游戏订单逐部件列出，已占用部件降权并提示已有工单', () => {
    const ranked = rankPaperLinkSuggestions(paper, [
      target({ existingPaperOrderCode: '20261219-9', existingPaperOrderId: 'po-9' }),
      target({
        productName: '扩展包',
        componentId: 'comp-2',
        orderLineId: 'line-2',
      }),
    ])
    expect(ranked[0].componentId).toBe('comp-2')
    expect(ranked[1].existingPaperOrderCode).toBe('20261219-9')
  })

  it('规格不一致警告且说明不自动改数', () => {
    const warnings = paperLinkSpecWarnings(
      paper,
      target({ cardsPerSet: 55, sizeMm: '63×89', sets: 900, cardBackMode: 'different' }),
    )
    expect(warnings.join('；')).toContain('每套张数不一致')
    expect(warnings.join('；')).toContain('卡牌尺寸不一致')
    expect(warnings.join('；')).toContain('套数不一致')
    expect(warnings.join('；')).toContain('背面模式不一致')
    expect(warnings.join('；')).toContain('不会自动改数量/金额/纸规')
  })

  it('大尺寸 cut_size 不冒充卡牌尺寸，快照尺寸参与匹配', () => {
    const ranked = rankPaperLinkSuggestions(paper, [target({})])
    expect(ranked[0].reasons).toContain('尺寸及数量一致')
    expect(ranked[0].warnings).toEqual([])
  })
})

describe('手动关联服务端护栏（源码口径）', () => {
  const server = readFileSync(
    join(process.cwd(), 'src/server/paper-order-manual-link.ts'),
    'utf8',
  )

  it('仅管理员，staff 拒绝', () => {
    expect(server).toContain('getAdminUser')
    expect(server).toContain('手动关联订单仅管理员可执行')
  })

  it('防重复占用并返回已有工单，已下单需二次确认', () => {
    expect(server).toContain('existingPaperOrderCode')
    expect(server).toContain('不能重复关联')
    expect(server).toContain('confirmOrdered')
    expect(server).toContain('二次确认')
  })

  it('关联只补指针记 manual_link 与审计，解除保留历史', () => {
    expect(server).toContain("source = 'manual_link'")
    expect(server).toContain('manualLinkHistory')
    expect(server).toContain('recordEntityAudit')
    expect(server).not.toContain('estimated_cost_cents =')
  })

  it('迁移 0060 增加 manual_link 来源且幂等', () => {
    const sql = readFileSync(
      join(process.cwd(), 'db/migrations/0060_paper_order_manual_link.sql'),
      'utf8',
    )
    expect(sql).toContain("'manual_link'")
    expect(sql).toContain('DROP CONSTRAINT IF EXISTS')
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_paper_orders_unlinked')
  })
})
