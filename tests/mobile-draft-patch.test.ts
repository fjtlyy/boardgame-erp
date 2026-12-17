import { describe, expect, it } from 'vitest'

import { applyDraftPatch, isDraftPatchIntent } from '@/lib/mobile-draft-patch'
import type { SmartParseResult } from '@/lib/smart-order-entry'

const TODAY = '2026-12-17'

const CUSTOMERS = [
  { id: 'c1', code: 'ABC', name: 'ABC Games' },
  { id: 'c2', code: 'STAR', name: '星辰桌游' },
]

function baseDraft(): SmartParseResult {
  const product = {
    name: '星际卡牌',
    sets: 500,
    components: [
      { type: 'card', alias: '卡牌', values: { sizeMm: '63x88', quantity: 54 } },
      { type: 'box', alias: '盒子', values: { outerSizeMm: '70x95x20', quantity: 1 } },
    ],
  }
  return {
    engine: 'rule',
    fields: {
      customerId: null,
      customerNameHint: null,
      title: '星际卡牌',
      productName: '星际卡牌',
      sets: 500,
      poNumber: null,
      currency: 'USD',
      totalAmount: null,
      expectedShipDate: null,
      card: {} as never,
      box: {} as never,
      manual: {} as never,
      products: [],
    },
    product,
    products: [product],
    sources: { sets: '原文' },
    warnings: [],
    historyOrderCode: null,
  }
}

describe('多轮增量改草稿：意图判定与字段 Patch', () => {
  it('有待确认草稿时识别补客户/改套数/改交期/改金额，无草稿或查询句不触发', () => {
    expect(isDraftPatchIntent('客户是 ABC Games', true)).toBe(true)
    expect(isDraftPatchIntent('改成 3000 套', true)).toBe(true)
    expect(isDraftPatchIntent('3000 套', true)).toBe(true)
    expect(isDraftPatchIntent('预计出货下月 20 号', true)).toBe(true)
    expect(isDraftPatchIntent('金额改成 USD 8500', true)).toBe(true)
    expect(isDraftPatchIntent('PO改成 PO-2026-88', true)).toBe(true)

    expect(isDraftPatchIntent('客户是 ABC Games', false)).toBe(false)
    expect(isDraftPatchIntent('查一下逾期订单', true)).toBe(false)
    expect(isDraftPatchIntent('打开进项发票', true)).toBe(false)
    expect(isDraftPatchIntent('把 BG-2026-001 改成生产中', true)).toBe(false)
  })

  it('增量补全客户/套数/交期/金额且保留既有 BOM 配件', () => {
    const step1 = applyDraftPatch(baseDraft(), '客户是 ABC Games，改成 3000 套', CUSTOMERS, TODAY)
    expect(step1.draft.fields.customerId).toBe('c1')
    expect(step1.draft.fields.customerNameHint).toBe('ABC Games')
    expect(step1.draft.fields.sets).toBe(3000)
    expect(step1.draft.products[0].sets).toBe(3000)
    expect(step1.draft.products[0].components).toHaveLength(2)
    expect(step1.changes).toEqual(['客户 → ABC Games', '套数 → 3,000 套'])

    const step2 = applyDraftPatch(
      step1.draft,
      '预计出货下月 20 号，总价 USD 12500',
      CUSTOMERS,
      TODAY,
    )
    expect(step2.draft.fields.expectedShipDate).toBe('2027-01-20')
    expect(step2.draft.fields.totalAmount).toBe(12500)
    expect(step2.draft.fields.currency).toBe('USD')
    expect(step2.draft.fields.customerId).toBe('c1')
  })

  it('客户未匹配时保留提示并生成 warning', () => {
    const r = applyDraftPatch(baseDraft(), '客户是 未知工作室', CUSTOMERS, TODAY)
    expect(r.draft.fields.customerId).toBeNull()
    expect(r.draft.fields.customerNameHint).toBe('未知工作室')
    expect(r.warnings[0]).toContain('未知工作室')
  })
})
