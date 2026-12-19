import { describe, expect, it } from 'vitest'

import {
  applyClarificationAnswer,
  describePlan,
  parsePlanLocally,
  planClarification,
  planToBulkRequest,
  validateAiPlan,
  type AiPlan,
} from '@/lib/ai-plan'

/**
 * AI 理解力升级评测集：30 条笼统口语说法（合成客户名）。
 * 本地兜底解析逐条断言意图与关键字段；模型计划用 mock JSON
 * 测严格 schema + 防编造校验。真实模型效果需部署后用句单验收。
 */
const LOCAL_CASES: Array<{
  text: string
  intent: AiPlan['intent']
  check?: (plan: AiPlan) => void
}> = [
  { text: '示例客户所有订单旗下，卡牌 150 张的全部改成 151 张', intent: 'bulk_update_component_quantity' },
  { text: '示例客户家单子卡牌150的都换151', intent: 'bulk_update_component_quantity' },
  { text: '把示例客户订单里150张的卡牌改成151张', intent: 'bulk_update_component_quantity' },
  { text: '卡牌150张全部改151', intent: 'bulk_update_component_quantity' },
  { text: '说明书1本全部改成2本', intent: 'bulk_update_component_quantity' },
  { text: '盒子1个统一改为2个', intent: 'bulk_update_component_quantity' },
  { text: '示例客户的单子，54张的卡都调到55', intent: 'bulk_update_component_quantity' },
  { text: '150张的卡统一加到151', intent: 'bulk_update_component_quantity' },
  { text: '给这个订单生成订纸工单', intent: 'generate_paper_order' },
  { text: '帮我补一下订纸', intent: 'generate_paper_order' },
  { text: '订纸工单生成一下', intent: 'generate_paper_order' },
  { text: '这单拆单外发', intent: 'create_subcontract' },
  { text: '帮我建个子订单', intent: 'create_subcontract' },
  { text: '示例客户有多少单未发货的订单', intent: 'query_orders' },
  { text: '卡牌超过20张的订单有哪些', intent: 'query_orders' },
  { text: '超过5000套的订单有几单', intent: 'query_orders' },
  { text: '逾期订单有哪些', intent: 'query_orders' },
  { text: '查一下示例客户的订单', intent: 'query_orders' },
  { text: '看看还没发的单子', intent: 'query_orders' },
  { text: '套数改成3500套', intent: 'update_order' },
  { text: '数量调到2000套', intent: 'update_order' },
  { text: '备注加上加急', intent: 'update_order' },
  { text: '备注写上客户要样盒', intent: 'update_order' },
  { text: '交期改到下周五', intent: 'update_order' },
  { text: '出货推迟一周', intent: 'update_order' },
  {
    text: '示例客户所有订单旗下，卡牌 150 张的全部改成 151 张',
    intent: 'bulk_update_component_quantity',
    check: (plan) => {
      expect(plan.scope.customerName).toBe('示例客户')
      expect(planToBulkRequest(plan)).toMatchObject({ oldQuantity: 150, newQuantity: 151 })
    },
  },
  {
    text: '卡牌超过20张的订单有哪些',
    intent: 'query_orders',
    check: (plan) => expect(plan.filters).toContainEqual({ field: 'cardsPerSet', op: 'gt', value: 20 }),
  },
  {
    text: '套数改成3500套',
    intent: 'update_order',
    check: (plan) => expect(plan.changes[0]).toMatchObject({ field: 'totalSets', newValue: 3500 }),
  },
  {
    text: '备注加上加急',
    intent: 'update_order',
    check: (plan) => expect(plan.changes[0]).toMatchObject({ field: 'notes', newValue: '加急' }),
  },
  { text: '帮我把这单的订纸做出来', intent: 'generate_paper_order' },
]

describe('本地口语兜底评测集（30 条）', () => {
  it.each(LOCAL_CASES)('$text → $intent', ({ text, intent, check }) => {
    const plan = parsePlanLocally(text)
    expect(plan, text).not.toBeNull()
    expect(plan!.intent).toBe(intent)
    check?.(plan!)
  })

  it('解析不出不猜', () => {
    expect(parsePlanLocally('今天天气怎么样')).toBeNull()
    expect(parsePlanLocally('卡牌150张全部改150')).toBeNull()
  })
})

describe('模型计划校验（mock JSON）', () => {
  const text = '示例客户所有订单旗下，卡牌 150 张的全部改成 151 张'
  const goodPlan = {
    intent: 'bulk_update_component_quantity',
    scope: { customerName: '客户A', orderCode: null, includeCancelled: null, includeShipped: null },
    filters: [],
    changes: [
      { kind: 'component_quantity', componentKind: 'card', field: 'quantity', oldValue: 150, newValue: 151 },
    ],
    questions: [],
    confidence: 0.92,
    unsupportedReason: null,
    nearestEntry: null,
  }

  it('脱敏代号还原后通过', () => {
    const r = validateAiPlan(goodPlan, text, [{ placeholder: '客户A', original: '示例客户' }])
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.plan.scope.customerName).toBe('示例客户')
  })

  it('编造数值拒绝', () => {
    const bad = JSON.parse(JSON.stringify(goodPlan))
    bad.changes[0].newValue = 999
    const r = validateAiPlan(bad, text, [{ placeholder: '客户A', original: '示例客户' }])
    expect(r.ok).toBe(false)
  })

  it('编造客户拒绝', () => {
    const bad = JSON.parse(JSON.stringify(goodPlan))
    bad.scope.customerName = '不存在的客户'
    expect(validateAiPlan(bad, text).ok).toBe(false)
  })

  it('多余字段严格拒绝', () => {
    const bad = { ...goodPlan, executeImmediately: true }
    expect(validateAiPlan(bad, text).ok).toBe(false)
  })

  it('不支持的操作明说并给入口', () => {
    const r = validateAiPlan(
      {
        intent: 'unsupported',
        scope: { customerName: null, orderCode: null, includeCancelled: null, includeShipped: null },
        filters: [],
        changes: [],
        questions: [],
        confidence: 0.9,
        unsupportedReason: '删除全部订单不能经 AI 执行。',
        nearestEntry: { href: '/orders', label: '订单列表' },
      },
      '把全部订单都删掉',
    )
    expect(r.ok).toBe(true)
    if (r.ok) expect(describePlan(r.plan)).toContain('不能经 AI 执行')
  })
})

describe('歧义澄清与续接', () => {
  it('批量说「所有」未表态已发货时先问', () => {
    const plan = parsePlanLocally('示例客户所有订单旗下，卡牌 150 张的全部改成 151 张')!
    const qs = planClarification(plan, '示例客户所有订单旗下，卡牌 150 张的全部改成 151 张')
    expect(qs).toHaveLength(1)
    expect(qs[0].id).toBe('include_shipped')
    const resumed = applyClarificationAnswer({ ...plan, questions: qs }, '只改未发货的')
    expect(resumed.scope.includeShipped).toBe(false)
    expect(resumed.questions).toHaveLength(0)
  })

  it('低置信先澄清不执行', () => {
    const plan = parsePlanLocally('卡牌150张全部改151')!
    plan.confidence = 0.3
    expect(planClarification(plan, '卡牌150张全部改151')[0].id).toBe('scope')
  })
})
