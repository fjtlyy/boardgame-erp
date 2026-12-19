import { z } from 'zod'

import { parseBulkComponentQuantity, type BulkQuantityKind } from './ai-bulk-component-quantity'

/**
 * AI 理解力升级：笼统话 → 结构化计划（纯逻辑，可单测）。
 *
 * 旧路由是「本地规则先拦截，模型只做意图分类」：句式没登记就报
 * 「没识别到要改的字段」，模型听懂了也没有手执行。
 * 新顺序：规则命中的照旧走确定性路径；规则没命中的，先让模型把
 * 笼统话解析成严格 JSON 计划，服务端校验（schema + 防编造）后
 * 映射到动作注册表已有动作，查命中清单、确认卡批准才写库。
 * 模型不可用时本地口语兜底解析；歧义生成澄清问题带选项，
 * 用户答复后凭上下文里的待续计划续接，不重新猜。
 */

export const AiPlanChangeSchema = z
  .object({
    kind: z.enum(['component_quantity', 'component_spec', 'order_field']),
    componentKind: z.enum(['card', 'box', 'manual']).nullable().default(null),
    /** component_spec: sizeMm|grammage|finish；order_field: totalSets|expectedShipDate|notes|title */
    field: z.string().max(40).nullable().default(null),
    oldValue: z.union([z.string().max(200), z.number()]).nullable().default(null),
    newValue: z.union([z.string().max(2000), z.number()]).nullable().default(null),
  })
  .strict()

export const AiPlanFilterSchema = z
  .object({
    field: z.enum(['cardsPerSet', 'sets', 'status', 'unshipped', 'overdue', 'keyword']),
    op: z.enum(['eq', 'gt', 'gte', 'lt', 'lte']).default('eq'),
    value: z.union([z.string().max(200), z.number(), z.boolean()]),
  })
  .strict()

export const AiPlanQuestionSchema = z
  .object({
    id: z.enum(['include_cancelled', 'include_shipped', 'per_set_or_total', 'customer', 'scope']),
    question: z.string().min(1).max(300),
    options: z.array(z.string().min(1).max(80)).min(2).max(4),
  })
  .strict()

export const AiPlanSchema = z
  .object({
    intent: z.enum([
      'bulk_update_component_quantity',
      'update_order',
      'query_orders',
      'generate_paper_order',
      'create_subcontract',
      'unsupported',
      'clarify',
    ]),
    scope: z
      .object({
        customerName: z.string().max(200).nullable().default(null),
        orderCode: z.string().max(64).nullable().default(null),
        includeCancelled: z.boolean().nullable().default(null),
        includeShipped: z.boolean().nullable().default(null),
      })
      .strict()
      .default({ customerName: null, orderCode: null, includeCancelled: null, includeShipped: null }),
    filters: z.array(AiPlanFilterSchema).max(8).default([]),
    changes: z.array(AiPlanChangeSchema).max(8).default([]),
    questions: z.array(AiPlanQuestionSchema).max(3).default([]),
    confidence: z.number().min(0).max(1).default(0.5),
    unsupportedReason: z.string().max(300).nullable().default(null),
    nearestEntry: z
      .object({ href: z.string().max(200), label: z.string().max(80) })
      .strict()
      .nullable()
      .default(null),
  })
  .strict()

export type AiPlan = z.infer<typeof AiPlanSchema>
export type AiPlanQuestion = z.infer<typeof AiPlanQuestionSchema>

export const AI_PLAN_CONFIDENCE_FLOOR = 0.6

function digitsOf(text: string): Set<string> {
  const out = new Set<string>()
  for (const m of text.normalize('NFKC').matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
    out.add(m[0].replace(/,/g, ''))
    out.add(String(Number(m[0].replace(/,/g, ''))))
  }
  return out
}

export type AiPlanValidation =
  | { ok: true; plan: AiPlan }
  | { ok: false; reason: string }

/**
 * 服务端校验模型计划：严格 schema + 防编造。
 * 客户名/订单号必须能在原文找到（脱敏代号先还原）；
 * 数值型旧值/新值/筛选值必须出现在原文数字里，日期新值除外
 * （「下周五」由服务端日期解析复核，不信模型算的日期）。
 */
export function validateAiPlan(
  raw: unknown,
  originalText: string,
  replacements: Array<{ placeholder: string; original: string }> = [],
): AiPlanValidation {
  const parsed = AiPlanSchema.safeParse(raw)
  if (!parsed.success) {
    return { ok: false, reason: `计划结构不合法：${parsed.error.issues[0]?.message ?? 'schema'}` }
  }
  const plan = parsed.data
  const text = originalText.normalize('NFKC')
  if (plan.scope.customerName) {
    let name = plan.scope.customerName
    for (const r of replacements) {
      if (name.includes(r.placeholder)) name = name.split(r.placeholder).join(r.original)
    }
    plan.scope.customerName = name
    if (!text.includes(name.normalize('NFKC'))) {
      return { ok: false, reason: `计划里的客户「${name}」不在原话中，已拒绝（防编造）` }
    }
  }
  if (plan.scope.orderCode && !text.toUpperCase().includes(plan.scope.orderCode.toUpperCase())) {
    return { ok: false, reason: `计划里的订单号「${plan.scope.orderCode}」不在原话中，已拒绝（防编造）` }
  }
  const digits = digitsOf(text)
  const numericValues: number[] = []
  for (const c of plan.changes) {
    if (typeof c.oldValue === 'number') numericValues.push(c.oldValue)
    if (typeof c.newValue === 'number') numericValues.push(c.newValue)
  }
  for (const f of plan.filters) {
    if (typeof f.value === 'number') numericValues.push(f.value)
  }
  for (const n of numericValues) {
    if (!digits.has(String(n))) {
      return { ok: false, reason: `计划里的数值 ${n} 不在原话中，已拒绝（防编造）` }
    }
  }
  if (plan.intent === 'bulk_update_component_quantity') {
    const change = plan.changes.find((c) => c.kind === 'component_quantity')
    if (
      !change ||
      typeof change.oldValue !== 'number' ||
      typeof change.newValue !== 'number' ||
      change.oldValue === change.newValue ||
      !change.componentKind
    ) {
      return { ok: false, reason: '批量改数量计划缺部件类型或旧值→新值，已拒绝' }
    }
  }
  if (plan.intent === 'update_order' && plan.changes.length === 0) {
    return { ok: false, reason: '改订单计划没有任何改动字段，已拒绝' }
  }
  return { ok: true, plan }
}

/** 计划是否需要先澄清：模型提问、低置信，或批量范围含已发货未表态且原话说「所有」 */
export function planClarification(plan: AiPlan, originalText: string): AiPlanQuestion[] {
  if (plan.questions.length > 0) return plan.questions
  if (plan.confidence < AI_PLAN_CONFIDENCE_FLOOR && plan.intent !== 'unsupported') {
    return [
      {
        id: 'scope',
        question: '我对这句的理解把握不大。你是想改订单、查订单，还是生成草稿？',
        options: ['改订单', '查订单', '生成草稿'],
      },
    ]
  }
  if (
    plan.intent === 'bulk_update_component_quantity' &&
    plan.scope.includeShipped === null &&
    /所有|全部|旗下|名下/.test(originalText) &&
    !/未发货|没发货|已发货|发完/.test(originalText)
  ) {
    return [
      {
        id: 'include_shipped',
        question: '已发货的订单要不要一起改？（已取消的默认不改）',
        options: ['只改未发货的', '已发货的也改'],
      },
    ]
  }
  return []
}

/** 用户答复澄清选项后，把答案落进计划并清掉对应问题，续接执行 */
export function applyClarificationAnswer(plan: AiPlan, answer: string): AiPlan {
  const next: AiPlan = JSON.parse(JSON.stringify(plan)) as AiPlan
  const a = answer.trim()
  if (/只改未发货|未发货/.test(a) && !/也改/.test(a)) next.scope.includeShipped = false
  if (/已发货.*也改|都改|全部改/.test(a)) next.scope.includeShipped = true
  if (/不包括已取消|已取消不改/.test(a)) next.scope.includeCancelled = false
  if (/包括已取消|已取消也改/.test(a)) next.scope.includeCancelled = true
  if (/每套/.test(a)) next.questions = next.questions.filter((q) => q.id !== 'per_set_or_total')
  next.questions = next.questions.filter((q) => {
    if (q.id === 'include_shipped') return next.scope.includeShipped === null
    if (q.id === 'include_cancelled') return next.scope.includeCancelled === null
    return true
  })
  if (next.intent === 'clarify' && next.questions.length === 0) next.intent = 'unsupported'
  next.confidence = Math.max(next.confidence, AI_PLAN_CONFIDENCE_FLOOR)
  return next
}

const KIND_WORDS: Array<{ kind: BulkQuantityKind; re: RegExp }> = [
  { kind: 'card', re: /卡牌|卡片|牌组|卡组/ },
  { kind: 'manual', re: /说明书|规则书|手册/ },
  { kind: 'box', re: /盒子|外盒|彩盒/ },
]

function emptyPlan(intent: AiPlan['intent']): AiPlan {
  return {
    intent,
    scope: { customerName: null, orderCode: null, includeCancelled: null, includeShipped: null },
    filters: [],
    changes: [],
    questions: [],
    confidence: 0.8,
    unsupportedReason: null,
    nearestEntry: null,
  }
}

/**
 * 本地口语兜底解析（模型不可用时）：覆盖笼统说法族，
 * 解析不出返回 null，绝不猜。规则命中的精确句式仍走原路径，
 * 这里只接规则没接住的口语变体。
 */
export function parsePlanLocally(text: string): AiPlan | null {
  const t = text.normalize('NFKC').trim()
  if (!t) return null

  // 批量改部件数量的口语变体（精确句式已由 parseBulkComponentQuantity 接住）
  const bulk = parseBulkComponentQuantity(t)
  if (bulk) {
    const plan = emptyPlan('bulk_update_component_quantity')
    plan.scope.customerName = bulk.customerHint
    plan.scope.orderCode = bulk.orderCodeHint
    plan.changes = [
      {
        kind: 'component_quantity',
        componentKind: bulk.componentKind,
        field: 'quantity',
        oldValue: bulk.oldQuantity,
        newValue: bulk.newQuantity,
      },
    ]
    return plan
  }
  // 「X家单子卡牌150的都换151」「把150张的卡统一加到151」式省略说法
  const loose = t.match(
    /(\d+)\s*(?:张|个|本)?\s*(?:的)?\s*(卡牌|卡片|卡|说明书|盒子)?[^，。；;]{0,6}?(?:都|全部|统一|一律)?\s*(?:改成|改为|换成|换|调到|加到|改到|改)\s*(\d+)/,
  )
  if (loose && /改|换|调|加到/.test(t)) {
    const kind = KIND_WORDS.find((k) => k.re.test(t))?.kind ?? 'card'
    const plan = emptyPlan('bulk_update_component_quantity')
    const cust = t.match(/^(.+?)(?:家|的)?\s*(?:单子|订单|单)/)
    if (cust && !/改|卡|盒|说明书|\d/.test(cust[1])) {
      plan.scope.customerName = cust[1].replace(/^(?:请|帮我|麻烦|把|将)/, '').trim() || null
    }
    plan.changes = [
      {
        kind: 'component_quantity',
        componentKind: kind,
        field: 'quantity',
        oldValue: Number(loose[1]),
        newValue: Number(loose[3]),
      },
    ]
    if (plan.changes[0].oldValue === plan.changes[0].newValue) return null
    return plan
  }

  // 生成订纸草稿口语
  if (/订纸/.test(t) && /生成|补|做|出|来/.test(t)) {
    const plan = emptyPlan('generate_paper_order')
    const code = t.match(/[A-Za-z]{2,}-?\d{4}-?\d+/i)
    if (code) plan.scope.orderCode = code[0]
    return plan
  }
  // 拆子订单口语
  if (/拆单|子订单|外发/.test(t) && /拆|生成|做|建/.test(t)) {
    const plan = emptyPlan('create_subcontract')
    const code = t.match(/[A-Za-z]{2,}-?\d{4}-?\d+/i)
    if (code) plan.scope.orderCode = code[0]
    return plan
  }
  // 查询统计口语：多少单/几单/有哪些 + 条件
  if (/(多少|几)\s*(单|个订单|张订单)|有哪些|列一下|查一下|看看/.test(t) && /订单|单子/.test(t)) {
    const plan = emptyPlan('query_orders')
    const cards = t.match(/卡牌?\s*(?:超过|大于|多于)\s*(\d+)\s*张/)
    if (cards) plan.filters.push({ field: 'cardsPerSet', op: 'gt', value: Number(cards[1]) })
    const sets = t.match(/(?:超过|大于|多于)\s*(\d[\d,]*)\s*套/)
    if (sets) plan.filters.push({ field: 'sets', op: 'gt', value: Number(sets[1].replace(/,/g, '')) })
    if (/未发货|没发货|还没发/.test(t)) plan.filters.push({ field: 'unshipped', op: 'eq', value: true })
    if (/逾期|超期|晚了/.test(t)) plan.filters.push({ field: 'overdue', op: 'eq', value: true })
    const cust = t.match(/^(.+?)(?:家|的)?\s*(?:订单|单子)/)
    if (cust && !/查|看|列|多少|几|逾期|未发货|\d/.test(cust[1])) {
      plan.scope.customerName = cust[1].replace(/^(?:请|帮我|麻烦)/, '').trim() || null
    }
    return plan
  }
  // 改套数/交期/备注口语（单订单，靠页面上下文或订单号）
  if (/改|调|换|加|写上|添上|推迟|提前/.test(t)) {
    const plan = emptyPlan('update_order')
    const code = t.match(/[A-Za-z]{2,}-?\d{4}-?\d+/i)
    if (code) plan.scope.orderCode = code[0]
    const sets = t.match(/(?:套数|数量)?\s*(?:改成|改为|调到|换成|改到)\s*(\d[\d,]*)\s*套/)
    if (sets) {
      plan.changes.push({
        kind: 'order_field',
        componentKind: null,
        field: 'totalSets',
        oldValue: null,
        newValue: Number(sets[1].replace(/,/g, '')),
      })
    }
    const note = t.match(/备注\s*(?:加上|加|添上|写上)\s*[：:]?\s*(.+)$/)
    if (note) {
      plan.changes.push({
        kind: 'order_field',
        componentKind: null,
        field: 'notes',
        oldValue: null,
        newValue: note[1].trim().slice(0, 2000),
      })
    }
    if (/交期|出货|交货/.test(t) && /改|调|推|提前/.test(t)) {
      plan.changes.push({
        kind: 'order_field',
        componentKind: null,
        field: 'expectedShipDate',
        oldValue: null,
        newValue: null, // 日期由服务端 parseTargetDate 复核，不信口语解析
      })
    }
    if (plan.changes.length > 0) return plan
  }
  return null
}

/** 计划 → 批量改数量请求（复用已推送的命中清单/确认卡/整批事务） */
export function planToBulkRequest(plan: AiPlan): {
  customerHint: string | null
  orderCodeHint: string | null
  componentKind: BulkQuantityKind
  oldQuantity: number
  newQuantity: number
} | null {
  const change = plan.changes.find((c) => c.kind === 'component_quantity')
  if (
    !change ||
    !change.componentKind ||
    typeof change.oldValue !== 'number' ||
    typeof change.newValue !== 'number'
  ) {
    return null
  }
  return {
    customerHint: plan.scope.customerName,
    orderCodeHint: plan.scope.orderCode,
    componentKind: change.componentKind,
    oldQuantity: change.oldValue,
    newQuantity: change.newValue,
  }
}

/** 给用户看的计划摘要（命中清单确认前先说明我理解成了什么） */
export function describePlan(plan: AiPlan): string {
  const scope = plan.scope.customerName
    ? `${plan.scope.customerName}的订单`
    : plan.scope.orderCode
      ? `订单 ${plan.scope.orderCode}`
      : '当前订单'
  switch (plan.intent) {
    case 'bulk_update_component_quantity': {
      const c = plan.changes[0]
      return `我理解为：${scope}里${c?.componentKind === 'card' ? '卡牌' : c?.componentKind === 'box' ? '盒子' : '说明书'}每套 ${c?.oldValue} 的全部改成 ${c?.newValue}。`
    }
    case 'update_order':
      return `我理解为：修改${scope}的${plan.changes.map((c) => c.field).join('、')}。`
    case 'query_orders':
      return `我理解为：查询${scope}${plan.filters.length ? `（${plan.filters.map((f) => `${f.field}${f.op}${f.value}`).join('，')}）` : ''}。`
    case 'generate_paper_order':
      return `我理解为：给${scope}生成订纸工单草稿。`
    case 'create_subcontract':
      return `我理解为：给${scope}拆子订单草稿。`
    case 'unsupported':
      return plan.unsupportedReason ?? '这个操作暂时不能经 AI 执行。'
    default:
      return '需要你补充确认一下。'
  }
}
