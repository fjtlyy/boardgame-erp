import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { assistantPermissionDenial, classifyIntent } from '@/lib/dashboard-assistant'
import {
  AI_ORDER_DRAFT_STORAGE_KEY,
  buildDraftCard,
  canConfirm,
  draftToOrderInput,
  MOBILE_DRAFT_EDIT_HREF,
  mobileChatChips,
  mobileChatHistoryKey,
  mobileChatMarker,
  nextConfirmState,
  parseChatHistory,
  trimChatHistory,
  assistantErrorMessage,
  shouldFallbackFromStream,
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

  it('聊天记录按用户隔离，非管理员隐藏财务/退税快捷词', () => {
    expect(mobileChatHistoryKey('u1')).not.toBe(mobileChatHistoryKey('u2'))
    expect(mobileChatHistoryKey('u1')).toContain('u1')
    const staffChips = mobileChatChips(false)
    expect(staffChips.length).toBeGreaterThan(0)
    expect(staffChips.some((c) => /应收|应付|利润|退税/.test(c))).toBe(false)
    const adminChips = mobileChatChips(true)
    expect(adminChips.some((c) => c.includes('应收'))).toBe(true)
    expect(adminChips.some((c) => c.includes('退税'))).toBe(true)
  })

  it('聊天页、行动执行、SSE、晨报与 0038 迁移结构核查', () => {
    const page = readFileSync(join(process.cwd(), 'src/app/m/page.tsx'), 'utf8')
    const chat = readFileSync(join(process.cwd(), 'src/app/m/MobileChat.tsx'), 'utf8')
    const server = readFileSync(join(process.cwd(), 'src/server/mobile-chat.ts'), 'utf8')
    const actionsServer = readFileSync(join(process.cwd(), 'src/server/mobile-actions.ts'), 'utf8')
    const route = readFileSync(join(process.cwd(), 'src/app/api/dashboard-assistant/route.ts'), 'utf8')
    const migration = readFileSync(join(process.cwd(), 'db/migrations/0038_ai_action_logs.sql'), 'utf8')
    expect(page).toContain('requireUser')
    expect(page).toContain('getMobileDailyBriefing')
    expect(page).toContain('userId={user.id}')
    expect(page).toContain('isAdmin={isAdmin}')
    expect(chat).toContain('授权确认')
    expect(chat).toContain('允许')
    expect(chat).toContain('拒绝')
    expect(chat).toContain('AI_ORDER_DRAFT_STORAGE_KEY')
    expect(chat).toContain('MOBILE_DRAFT_EDIT_HREF')
    expect(AI_ORDER_DRAFT_STORAGE_KEY).toBe('erp-ai-order-draft')
    expect(MOBILE_DRAFT_EDIT_HREF).toBe('/orders/new?aiDraft=1')
    expect(chat).toContain('mobileChatHistoryKey')
    expect(chat).toContain('showVoiceSettings')
    expect(chat).toContain('transcribing')
    expect(chat).toContain('executeMobileAction')
    expect(chat).toContain('listMyAiActionLogs')
    expect(chat).toContain('activeDraft')
    expect(chat).toContain('/api/dashboard-assistant/import')
    expect(chat).toContain('holdToTalk')
    expect(chat).toContain('customers')
    expect(chat).toContain('今日晨报')
    expect(chat).toContain('text/event-stream')
    expect(server).toContain('mobileChatMarker')
    expect(server).toContain('inFlightConfirmations')
    expect(server).toContain('createOrder')
    expect(actionsServer).toContain('requireAdmin')
    expect(actionsServer).toContain('ai_action_logs')
    expect(route).toContain('text/event-stream')
    expect(migration).toContain('CREATE TABLE IF NOT EXISTS erp.ai_action_logs')
  })
})

describe('手机端连接失败降级与报错', () => {
  it('401/400 不降级，网络/5xx 降级普通模式', () => {
    expect(shouldFallbackFromStream(401)).toBe(false)
    expect(shouldFallbackFromStream(400)).toBe(false)
    expect(shouldFallbackFromStream(null)).toBe(true)
    expect(shouldFallbackFromStream(500)).toBe(true)
  })
  it('错误文案明确区分', () => {
    expect(assistantErrorMessage(401)).toContain('登录已过期')
    expect(assistantErrorMessage(500, 'INTERNAL', 'abc')).toContain('abc')
    expect(assistantErrorMessage(null)).toContain('保留输入')
  })
})
