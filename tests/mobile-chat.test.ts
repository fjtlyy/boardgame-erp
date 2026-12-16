import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { assistantPermissionDenial, classifyIntent } from '@/lib/dashboard-assistant'
import {
  buildDraftCard,
  canConfirm,
  draftToOrderInput,
  mobileChatMarker,
  nextConfirmState,
  parseChatHistory,
  trimChatHistory,
} from '@/lib/mobile-chat'
import type { SmartParseResult } from '@/lib/smart-order-entry'

const KEY = '123e4567-e89b-42d3-a456-426614174000'
const CUSTOMER_ID = '123e4567-e89b-42d3-a456-426614174001'

function syntheticDraft(over: Partial<SmartParseResult['fields']> = {}): SmartParseResult {
  const product = {
    name: '示例卡牌',
    sets: 500,
    components: [
      { type: 'card', alias: '卡牌', values: { sizeMm: '63x88', quantity: 54 } },
      { type: 'box', alias: '盒子', values: { outerSizeMm: '70x95x20', quantity: 1 } },
    ],
  }
  return {
    engine: 'rule',
    fields: {
      customerId: CUSTOMER_ID,
      customerNameHint: '示例美国客户',
      title: '示例卡牌',
      productName: '示例卡牌',
      sets: 500,
      poNumber: null,
      currency: 'USD',
      totalAmount: 6388,
      expectedShipDate: null,
      card: {} as never,
      box: {} as never,
      manual: {} as never,
      products: [],
      ...over,
    },
    product,
    products: [product],
    sources: { sets: '原文', totalAmount: '原文' },
    warnings: [],
    historyOrderCode: null,
  }
}

describe('手机一问一答：草稿卡与授权确认', () => {
  it('建单草稿卡展示客户/商品/套数/规格/金额', () => {
    const card = buildDraftCard(syntheticDraft())
    expect(card.customerLabel).toBe('示例美国客户')
    expect(card.totalSets).toBe(500)
    expect(card.amountLabel).toContain('6,388')
    expect(card.products[0].components.join(' ')).toContain('63x88')
    expect(card.missing).toEqual([])
  })

  it('客户未匹配时确认禁用并说明缺失', () => {
    const card = buildDraftCard(syntheticDraft({ customerId: null }))
    expect(card.missing.join(' ')).toContain('未匹配')
    expect(draftToOrderInput(syntheticDraft({ customerId: null }), KEY).ok).toBe(false)
  })

  it('允许后转建单入参：扁平配件带商品套数与幂等标记', () => {
    const r = draftToOrderInput(syntheticDraft(), KEY)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.input.customerId).toBe(CUSTOMER_ID)
      expect(r.input.totalAmount).toBe(6388)
      expect(r.input.components).toHaveLength(2)
      expect(r.input.components[0].productSets).toBe(500)
      expect(r.input.notes).toContain(mobileChatMarker(KEY))
    }
  })

  it('确认状态机防重复：saving/saved/rejected 不可再次确认', () => {
    expect(nextConfirmState('pending', 'allow')).toBe('saving')
    expect(nextConfirmState('saving', 'allow')).toBe('saving')
    expect(canConfirm('saving')).toBe(false)
    expect(nextConfirmState('saving', 'saved')).toBe('saved')
    expect(canConfirm('saved')).toBe(false)
    expect(nextConfirmState('pending', 'reject')).toBe('rejected')
    expect(nextConfirmState('rejected', 'allow')).toBe('rejected')
    expect(nextConfirmState('saving', 'failed')).toBe('failed')
    expect(canConfirm('failed')).toBe(true)
  })

  it('非法幂等键与负金额拒绝', () => {
    expect(draftToOrderInput(syntheticDraft(), 'bad').ok).toBe(false)
    expect(draftToOrderInput(syntheticDraft({ totalAmount: -1 }), KEY).ok).toBe(false)
  })
})

describe('手机一问一答：查询与权限复用助手', () => {
  it('查询句式与财务权限不变', () => {
    expect(classifyIntent('查一下上个月未发货的订单', '2026-12-16').intent).toBe('query_orders')
    expect(assistantPermissionDenial('finance_query', 'profit', false)).toContain('仅管理员')
    expect(assistantPermissionDenial('finance_query', 'profit', true)).toBeNull()
  })

  it('历史会话本机保存截断与损坏降级', () => {
    expect(trimChatHistory([1, 2, 3], 2)).toEqual([2, 3])
    expect(parseChatHistory('not-json')).toEqual([])
    expect(parseChatHistory('[1,2]')).toEqual([1, 2])
  })

  it('聊天页与确认服务结构核查：独立路由、授权卡、防重标记', () => {
    const page = readFileSync(join(process.cwd(), 'src/app/m/page.tsx'), 'utf8')
    const chat = readFileSync(join(process.cwd(), 'src/app/m/MobileChat.tsx'), 'utf8')
    const server = readFileSync(join(process.cwd(), 'src/server/mobile-chat.ts'), 'utf8')
    expect(page).toContain('requireUser')
    expect(chat).toContain('授权确认')
    expect(chat).toContain('允许')
    expect(chat).toContain('拒绝')
    expect(server).toContain('mobileChatMarker')
    expect(server).toContain('createOrder')
  })
})
