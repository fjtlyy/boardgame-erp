import 'server-only'

import {
  computeShipmentItemsForSets,
  formatMoneyCents,
  parseOrderReference,
  parsePaymentParams,
  parseQuoteEstimateParams,
  parseShipmentParams,
  parseTargetOrderStatus,
  type AiActionProposal,
  type OrderRefMatch,
} from '@/lib/ai-actions'
import {
  ASSISTANT_EXAMPLES,
  assistantPermissionDenial,
  classifyIntent,
  intentFromLlm,
  type AssistantContext,
  type IntentResult,
  type OrderQueryFilter,
} from '@/lib/dashboard-assistant'
import { query } from '@/lib/db'
import {
  allowedOrderTransitions,
  canTransitionOrderStatus,
  ORDER_STATUS_LABELS,
  ORDER_STATUSES_ALLOW_SHIPMENT,
  type OrderStatus,
} from '@/lib/order-status-workflow'
import { aggregateProfit } from '@/lib/quote-profit'
import { describeDieMatch, parseCardSizeInput } from '@/lib/die-match'
import { applyDraftPatch } from '@/lib/mobile-draft-patch'
import { logServerError } from '@/lib/server-errors'
import { desensitizeForLlm, type SmartParseResult } from '@/lib/smart-order-entry'

import { loadArAp, loadArApAlerts, todayShanghai } from './ar-ap'
import { getCurrentUser } from './auth'
import { getDashboardData } from './dashboard'
import { getOrder, listOrders } from './orders'
import { listPaperOrders } from './paper-orders'
import { wantsCancelledPaperOrders } from '@/lib/paper-order-list-filter'
import { PAPER_ORDER_STATUS_LABELS } from '@/lib/paper-order-card-link'
import { estimateQuoteForGame, listOrderProfits } from './quote-profit'
import { getUnshippedAllocations } from './shipments'
import { parseSmartOrderEntry } from './smart-order-entry'
import { loadTaxRebateAlerts } from './tax-rebate'
import { matchCardDies } from './card-dies'
import { buildBatch2Reply } from './ai-control-batch2'
import { parseBulkComponentQuantity } from '@/lib/ai-bulk-component-quantity'
import {
  applyClarificationAnswer,
  describePlan,
  parsePlanLocally,
  planClarification,
  planToBulkRequest,
  validateAiPlan,
  type AiPlan,
  type AiPlanQuestion,
} from '@/lib/ai-plan'
import { parseTargetDate, type OrderModification } from '@/lib/ai-control'
import {
  advanceDialogue, composeOrderSentence, dialogueFromKnown, dialogueProgressLines,
  finalChecklistLines, isDialogueComplete, nextMissingStep, OrderDialogueStateSchema,
  STEP_QUESTIONS, type OrderDialogueState,
} from '@/lib/ai-order-dialogue'
import { isSampleIntent, samplePrefillHref } from '@/lib/sample-order'
import { buildBulkQuantityPreview } from './ai-bulk-component-quantity'
import { selectionScopeLabel } from '@/lib/ai-selection'
import {
  AUDIT_ACTION_LABELS,
  AUDIT_ENTITY_LABELS,
  AUDIT_SOURCE_LABELS,
  isOrderAuditQuestion,
  summarizeAuditDiff,
} from '@/lib/entity-audit'
import { listOrderAuditHistory } from './entity-audit'
import { buildBatch3Reply } from './ai-control-batch3'
import {
  aiCoverage,
  extractGameHint,
  isCoverageQuestion,
  isDielineGenerateIntent,
  isOrderModificationIntent,
  matchOrderComponent,
  parseDielineRequest,
  parseOrderModification,
} from '@/lib/ai-control'
import { buildDielineDocument } from '@/lib/dieline/build-document'
import { DIELINE_CATALOG } from '@/lib/dieline/types'

/**
 * 控制台 AI 助手服务端执行层。
 * 规则意图优先；识别不了且配置了 LLM 时模型只做意图分类（脱敏+结构化校验）；
 * 未配置降级规则并明示。查询只读；所有写操作（建单/推状态/发货/收付款）
 * 只生成草稿或 ActionProposal 授权卡，绝不直接落库；
 * 利润/应收应付/退税/报价/收付款仅管理员，服务端复核权限不信任客户端。
 */

export type AssistantOrderCard = {
  id: string
  code: string
  title: string
  customerName: string
  /** 状态枚举（思维导图逾期判定/按状态分组用；旧缓存回复可能缺失，故可选） */
  status?: string
  statusLabel: string
  expectedShipDate: string | null
  totalSets: number
  shippedSets: number
  subContractCount?: number
  subContractsDelivered?: number
  components?: Array<{ id: string; productName: string | null; label: string }>
  href: string
}

export type AssistantReply = {
  intent: IntentResult['intent']
  /** 识别引擎：rule=规则，llm=AI 意图/解析 */
  engine: 'rule' | 'llm'
  /** 给用户看的摘要 */
  message: string
  /** 筛选条件说明（查询类） */
  filterLabels: string[]
  orders: AssistantOrderCard[]
  orderTotal: number
  /** 本轮订单筛选，客户端保存用于追问 */
  orderFilter: OrderQueryFilter | null
  /** 建单草稿：客户端确认或交接新建订单页 */
  draft: SmartParseResult | null
  /** 统一行动授权卡（推状态 / 分批发货 / 登记收付款），点允许才执行 */
  actionProposal: AiActionProposal | null
  /** 导航目标 */
  navHref: string | null
  navLabel: string | null
  /** 摘要卡片行（财务/退税/发票/交期/单单全貌） */
  summaryLines: string[]
  /** 入口链接 */
  links: Array<{ href: string; label: string }>
  examples: readonly string[]
  warnings: string[]
  /** 全局入口上下文标签（服务端复核后的真实对象名） */
  contextLabels: string[]
  /** 刀线生成预览（面板渲染成品/出血/安全区与参数表） */
  dieline: DielinePreview | null
  /** 歧义澄清：计划已解析但需用户选一项，答复后凭上下文续接 */
  clarification?: { plan: AiPlan; originalText: string; questions: AiPlanQuestion[] } | null
  /** 建订单逐项问答状态，客户端保存并回传续接 */
  orderDialogue?: OrderDialogueState | null
}

export type DielinePreview = {
  templateId: 'card' | 'tuck_end'
  templateLabel: string
  params: Record<string, number | string | boolean>
  finishedSizeLabel: string
  flatSizeLabel: string
  sheetCount: number
  defaultsUsed: string[]
  dieMatchLines: string[]
  /** 打开刀线工具微调（参数预填） */
  toolHref: string
  /** 保存到订单部件的确认卡（无订单上下文/匹配不唯一时为 null 并在 warnings 说明） */
  saveProposal: AiActionProposal | null
}

function emptyReply(partial: Partial<AssistantReply>): AssistantReply {
  return {
    intent: 'unknown',
    engine: 'rule',
    message: '',
    filterLabels: [],
    orders: [],
    orderTotal: 0,
    orderFilter: null,
    draft: null,
    actionProposal: null,
    navHref: null,
    navLabel: null,
    summaryLines: [],
    links: [],
    examples: [],
    warnings: [],
    contextLabels: [],
    dieline: null,
    clarification: null,
    orderDialogue: null,
    ...partial,
  }
}

async function llmClassifyIntent(text: string, today: string): Promise<IntentResult | null> {
  const baseUrl = process.env.LLM_API_BASE_URL?.trim()
  const model = process.env.LLM_MODEL?.trim()
  if (!baseUrl || !model) return null
  const apiKey = process.env.LLM_API_KEY?.trim() ?? ''
  // 脱敏：客户名换代号、邮箱电话遮蔽、金额默认遮蔽后再发模型
  const customers = (
    await query<{ id: string; code: string; name: string }>(
      `SELECT id, code, name FROM erp.customers WHERE active = true`,
    )
  ).rows
  const { text: safeText, replacements } = desensitizeForLlm(text, {
    customers,
    aliases: [],
    sendAmounts: process.env.LLM_SEND_AMOUNTS === '1',
  })
  const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content:
            '你是桌游印刷 ERP 控制台助手的意图分类器。只输出 JSON：{"intent":"create_order|query_orders|order_detail|paper_order_query|quote_estimate|finance_query|tax_rebate_query|invoice_query|delivery_query|advance_order_status|create_shipment|record_payment|navigate|unknown","keyword":string|null,"navLabel":string|null,"quantityKind":"sets|cardsPerSet|amount"|null,"minQuantity":number|null,"maxQuantity":number|null,"countOnly":boolean}。字段对齐：sets=订单总套数(orders total_sets)，cardsPerSet=单套卡牌张数(components 中 type=card 的 values.quantity)，amount=订单金额(total_amount)。超过20张 => quantityKind=cardsPerSet,minQuantity=21；不少于/以上含本数，少于/以下按语义换算整数区间。统计问法 countOnly=true。keyword 只抽原文出现的客户名/游戏名/订单号并去掉所有/全部/名下/客户/相关/有关等停用词，客户名可能已脱敏为「客户A」等代号原样返回即可，没有填 null，绝不编造数值。',
        },
        { role: 'user', content: safeText },
      ],
    }),
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) throw new Error(`LLM HTTP ${res.status}`)
  const j = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> }
  const content = (j.choices?.[0]?.message?.content ?? '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim()
  return intentFromLlm(JSON.parse(content), text, today, replacements)
}

async function resolveTargetOrderId(
  orderRef: OrderRefMatch | null | undefined,
): Promise<{ id: string; code: string } | null> {
  if (!orderRef) return null
  if (orderRef.kind === 'id') return { id: orderRef.orderId, code: orderRef.code }
  const r = await query<{ id: string; code: string }>(
    `SELECT id, code FROM erp.orders WHERE upper(code) = $1 LIMIT 1`,
    [orderRef.code.toUpperCase()],
  )
  return r.rows[0] ?? null
}


/** 全局入口上下文标签：订单对象服务端复核，客户端伪造 id 只会得到「未找到」 */
async function resolveContextLabels(
  pageContext: { label: string; orderId: string | null; filterLabels: string[] } | null | undefined,
): Promise<string[]> {
  if (!pageContext) return []
  if (pageContext.orderId) {
    const order = await getOrder(pageContext.orderId)
    if (order) {
      return [
        `当前订单 ${order.code}`,
        `客户 ${order.customerName}`,
        ORDER_STATUS_LABELS[order.status] ?? order.status,
      ]
    }
    return ['当前订单未找到']
  }
  return [pageContext.label, ...pageContext.filterLabels]
}

async function buildOrderUpdateReply(input: {
  text: string
  today: string
  contextOrderId: string | null
  lastOrders?: Array<{ id: string; code: string; title: string; customerName: string }>
  contextLabels: string[]
  warnings: string[]
  modOverride?: OrderModification | null
  orderCodeHint?: string | null
}): Promise<AssistantReply> {
  const mod = input.modOverride ?? parseOrderModification(input.text, input.today)
  if (!mod) {
    return emptyReply({
      intent: 'update_order',
      message: '没识别到要改的字段。可以说「把预计出货改到下周五」「套数改成 3500」「示例客户所有订单旗下，卡牌 150 张的全部改成 151 张」「标题改成…」「备注加上…」。',
      contextLabels: input.contextLabels,
      warnings: input.warnings,
    })
  }
  const ref = parseOrderReference(input.text, input.lastOrders ?? [])
  const hit = input.contextOrderId
    ? { id: input.contextOrderId, code: '' }
    : await resolveTargetOrderId(
        ref ?? (input.orderCodeHint ? { kind: 'code', code: input.orderCodeHint } : null),
      )
  if (!hit) {
    return emptyReply({
      intent: 'update_order',
      message: '请指明要改哪个订单：在订单详情页打开 AI 可省略订单号，或带上订单号说「把 BG-2026-001 预计出货改到下周五」。',
      contextLabels: input.contextLabels,
      warnings: input.warnings,
    })
  }
  const order = await getOrder(hit.id)
  if (!order) {
    return emptyReply({
      intent: 'update_order',
      message: '未找到对应订单，请核对订单号或刷新页面后重试。',
      contextLabels: input.contextLabels,
      warnings: input.warnings,
    })
  }
  const missing: string[] = []
  const diff: Array<{ label: string; before: string | null; after: string }> = [
    { label: '订单', before: null, after: `${order.code} · ${order.title}（${order.customerName}）` },
  ]
  const isDraft = order.status === 'draft'
  if (mod.expectedShipDate !== undefined) {
    diff.push({ label: '预计出货', before: order.expectedShipDate ?? '未填', after: mod.expectedShipDate ?? '清空' })
  }
  if (mod.title !== undefined) diff.push({ label: '标题', before: order.title, after: mod.title })
  if (mod.notes !== undefined) diff.push({ label: '备注', before: order.notes ?? '无', after: mod.notes })
  if (mod.poNumber !== undefined) diff.push({ label: 'PO 号', before: order.poNumber ?? '未填', after: mod.poNumber })
  if (mod.totalSets !== undefined) {
    diff.push({
      label: '套数',
      before: `${order.totalSets.toLocaleString()} 套`,
      after: `${mod.totalSets.toLocaleString()} 套`,
    })
    if (!isDraft) {
      missing.push(`订单已是「${ORDER_STATUS_LABELS[order.status]}」，套数涉及 BOM/拆单/金额，非草稿不能直接改；请走订单变更流程`)
    } else {
      const groups = new Map<string, number | null>()
      for (const it of order.components.items) {
        groups.set(it.productGroup ?? it.productName ?? it.id, it.productSets ?? null)
      }
      const distinct = new Set([...groups.values()].filter((v) => v !== null))
      if (groups.size > 1 && distinct.size > 1) {
        missing.push('订单有多个套数不同的游戏，请指明改哪个游戏的套数，或到编辑页修改')
      } else {
        diff.push({
          label: '连带影响',
          before: null,
          after: 'BOM 总量按新套数重算；订单金额不自动修改；已拆单分配量超过新上限时保存会被拒绝',
        })
      }
    }
  }
  if (mod.componentSpec) {
    const typeLabel = mod.componentSpec.componentType === 'card' ? '卡牌尺寸' : '盒子外尺寸'
    const items = order.components.items.filter((it) => it.type === mod.componentSpec!.componentType)
    const before =
      items.length === 1
        ? String(items[0].values[mod.componentSpec.componentType === 'card' ? 'sizeMm' : 'outerSizeMm'] ?? '未填')
        : `${items.length} 个部件`
    diff.push({ label: typeLabel, before, after: mod.componentSpec.sizeMm })
    if (!isDraft) {
      missing.push(`订单已是「${ORDER_STATUS_LABELS[order.status]}」，部件规格非草稿不能直接改；请走订单变更流程`)
    } else if (items.length !== 1) {
      missing.push(`订单里有 ${items.length} 个${mod.componentSpec.componentType === 'card' ? '卡牌' : '盒子'}部件，请到编辑页指明改哪个`)
    }
  }
  const proposal: AiActionProposal = {
    type: 'update_order',
    title: `修改订单 · ${order.code}`,
    summary: `修改订单 ${order.code}（${order.title}）`,
    diff,
    adminOnly: false,
    missing,
    payload:
      missing.length === 0
        ? {
            orderId: order.id,
            orderCode: order.code,
            orderTitle: order.title,
            originalText: input.text.slice(0, 2000),
            changes: mod,
            expectedBefore: {
              expectedShipDate: order.expectedShipDate,
              totalSets: order.totalSets,
              title: order.title,
              notes: order.notes,
              poNumber: order.poNumber,
              status: order.status,
            },
          }
        : null,
  }
  return emptyReply({
    intent: 'update_order',
    message:
      missing.length === 0
        ? `已准备修改订单 ${order.code}，请核对差异确认卡，点「允许」才保存。`
        : `暂时不能这样改订单 ${order.code}，原因在确认卡里：`,
    actionProposal: proposal,
    links: [{ href: `/orders/${order.id}`, label: `查看 ${order.code}` }],
    contextLabels: input.contextLabels,
    warnings: input.warnings,
  })
}

async function buildDielineReply(input: {
  text: string
  contextOrderId: string | null
  contextLabels: string[]
  warnings: string[]
}): Promise<AssistantReply> {
  const req = parseDielineRequest(input.text)
  if (!req) {
    return emptyReply({
      intent: 'generate_dieline',
      message: '没识别到刀线参数。例如「生成一个 63×88 的刀线」。',
      contextLabels: input.contextLabels,
      warnings: input.warnings,
    })
  }
  if (req.kind === 'clarify') {
    return emptyReply({
      intent: 'generate_dieline',
      message: req.question,
      contextLabels: input.contextLabels,
      warnings: input.warnings,
    })
  }
  let doc
  try {
    doc = buildDielineDocument(req.templateId, req.params)
  } catch (e) {
    return emptyReply({
      intent: 'generate_dieline',
      message: `刀线生成失败：${e instanceof Error ? e.message : '参数不合法'}。请核对尺寸。`,
      contextLabels: input.contextLabels,
      warnings: input.warnings,
    })
  }
  const catalog = DIELINE_CATALOG.find((c) => c.id === req.templateId)
  const dieMatchLines: string[] = []
  if (req.kind === 'card') {
    try {
      const { result } = await matchCardDies({ widthMm: req.params.widthMm, heightMm: req.params.heightMm })
      dieMatchLines.push(...describeDieMatch(result))
    } catch {
      // 刀模库不可用不阻断生成
    }
  }
  const toolParams = new URLSearchParams({ template: req.templateId })
  for (const [k, v] of Object.entries(req.params)) toolParams.set(k, String(v))
  const warnings = [...input.warnings]
  let saveProposal: AiActionProposal | null = null
  if (input.contextOrderId) {
    const order = await getOrder(input.contextOrderId)
    if (order) {
      const match = matchOrderComponent(order.components.items, req.templateId, extractGameHint(input.text))
      if (match.ok) {
        const productName = match.item.productName ?? null
        const componentLabel = `${productName ?? order.title}·${match.item.alias ?? (req.kind === 'card' ? '卡牌' : '盒子')}`
        saveProposal = {
          type: 'save_dieline_to_order',
          title: `保存刀线到订单部件 · ${order.code}`,
          summary: `把生成的${catalog?.nameZh ?? '刀线'}存入 ${order.code} 的「${componentLabel}」刀模类别`,
          diff: [
            { label: '订单部件', before: null, after: `${order.code} · ${componentLabel}` },
            { label: '刀线', before: null, after: `${doc.finishedSizeLabel}，展开 ${doc.flatSizeLabel}` },
            { label: '文件', before: null, after: '标注 PDF、生产 PDF、SVG、DXF、component.json（同名走版本链）' },
          ],
          adminOnly: false,
          missing: [],
          payload: {
            orderId: order.id,
            orderCode: order.code,
            componentId: match.item.id,
            componentLabel,
            productName,
            templateId: req.templateId,
            params: req.params,
            originalText: input.text.slice(0, 2000),
          },
        }
      } else {
        warnings.push(`${match.reason}；刀线已生成，可下载或打开工具微调。`)
      }
    }
  }
  return emptyReply({
    intent: 'generate_dieline',
    message: `已生成${catalog?.nameZh ?? '刀线'}：成品 ${doc.finishedSizeLabel}，展开 ${doc.flatSizeLabel}。`,
    dieline: {
      templateId: req.templateId,
      templateLabel: catalog?.nameZh ?? req.templateId,
      params: req.params,
      finishedSizeLabel: doc.finishedSizeLabel,
      flatSizeLabel: doc.flatSizeLabel,
      sheetCount: doc.sheets.length,
      defaultsUsed: req.defaultsUsed,
      dieMatchLines,
      toolHref: `/tools/box-3d?${toolParams.toString()}`,
      saveProposal,
    },
    links: [{ href: `/tools/box-3d?${toolParams.toString()}`, label: '打开刀线工具微调' }],
    contextLabels: input.contextLabels,
    warnings,
  })
}

/**
 * AI 理解力升级：模型把笼统话解析成严格 JSON 计划（脱敏后发送），
 * 服务端校验防编造，再映射到已有动作的命中清单/确认卡。
 * 模型不可用或校验不过时本地口语兜底；都接不住才明说做不到。
 */
async function llmPlanIntent(text: string): Promise<AiPlan | null> {
  const baseUrl = process.env.LLM_API_BASE_URL?.trim()
  const model = process.env.LLM_MODEL?.trim()
  if (!baseUrl || !model) return null
  const apiKey = process.env.LLM_API_KEY?.trim() ?? ''
  const customers = (
    await query<{ id: string; code: string; name: string }>(
      `SELECT id, code, name FROM erp.customers WHERE active = true`,
    )
  ).rows
  const { text: safeText, replacements } = desensitizeForLlm(text, {
    customers,
    aliases: [],
    sendAmounts: process.env.LLM_SEND_AMOUNTS === '1',
  })
  const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content:
            '你是桌游印刷 ERP 助手的计划解析器。把用户笼统话解析成严格 JSON 计划，只输出 JSON，不要解释。结构：{"intent":"bulk_update_component_quantity|update_order|query_orders|generate_paper_order|create_subcontract|unsupported|clarify","scope":{"customerName":string|null,"orderCode":string|null,"includeCancelled":boolean|null,"includeShipped":boolean|null},"filters":[{"field":"cardsPerSet|sets|status|unshipped|overdue|keyword","op":"eq|gt|gte|lt|lte","value":string|number|boolean}],"changes":[{"kind":"component_quantity|component_spec|order_field","componentKind":"card|box|manual"|null,"field":string|null,"oldValue":string|number|null,"newValue":string|number|null}],"questions":[{"id":"include_cancelled|include_shipped|per_set_or_total|customer|scope","question":string,"options":[string,string]}],"confidence":0到1,"unsupportedReason":string|null,"nearestEntry":{"href":string,"label":string}|null}。规则：客户名可能已脱敏为「客户A」原样返回；数值只能抄原文，绝不编造；批量改每套数量用 bulk_update_component_quantity，changes[0] 给 componentKind/oldValue/newValue；改单订单套数交期备注用 update_order，field 用 totalSets/expectedShipDate/notes/title；查询统计用 query_orders；生成订纸草稿 generate_paper_order；拆子订单 create_subcontract；做不到的操作 intent=unsupported 并写 unsupportedReason 和最接近页面 nearestEntry；范围或每套/总数有歧义时 intent=clarify 并在 questions 里带选项提问，不要猜。',
        },
        { role: 'user', content: safeText },
      ],
    }),
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) throw new Error(`LLM HTTP ${res.status}`)
  const j = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> }
  const content = (j.choices?.[0]?.message?.content ?? '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim()
  const validated = validateAiPlan(JSON.parse(content), text, replacements)
  if (!validated.ok) {
    logServerError('llmPlanIntent validation', new Error(validated.reason))
    return null
  }
  return validated.plan
}

type PlanReplyInput = {
  plan: AiPlan
  text: string
  today: string
  isAdmin: boolean
  engine: 'rule' | 'llm'
  contextOrderId: string | null
  lastOrders?: Array<{ id: string; code: string; title: string; customerName: string }>
  contextLabels: string[]
  warnings: string[]
}

/** 计划 → 命中清单/确认卡/查询结果；写操作一律确认卡，确认前不落库 */
async function buildPlanReply(input: PlanReplyInput): Promise<AssistantReply> {
  const { plan, text } = input
  const questions = planClarification(plan, text)
  if (questions.length > 0 || plan.intent === 'clarify') {
    const qs = questions.length > 0 ? questions : plan.questions
    return emptyReply({
      intent: 'update_order',
      engine: input.engine,
      message: `${describePlan(plan)}先确认一下：${qs.map((q) => q.question).join(' ')}点下面选项或直接回复即可。`,
      summaryLines: qs.flatMap((q) => q.options.map((o) => `选项：${o}`)),
      clarification: { plan, originalText: text, questions: qs },
      contextLabels: input.contextLabels,
      warnings: input.warnings,
    })
  }
  if (plan.intent === 'unsupported') {
    return emptyReply({
      intent: 'unknown',
      engine: input.engine,
      message: `${describePlan(plan)}${plan.nearestEntry ? `最接近的入口是「${plan.nearestEntry.label}」，可以在页面里操作。` : '可以换个说法，或告诉我想改/查哪张订单。'}`,
      links: plan.nearestEntry ? [plan.nearestEntry] : [],
      contextLabels: input.contextLabels,
      warnings: input.warnings,
    })
  }
  if (plan.intent === 'bulk_update_component_quantity') {
    const req = planToBulkRequest(plan)
    if (!req) {
      return emptyReply({
        intent: 'update_order',
        engine: input.engine,
        message: '批量改数量还缺部件类型或旧值→新值，请补一句，例如「卡牌 150 张的全部改成 151 张」。',
        contextLabels: input.contextLabels,
        warnings: input.warnings,
      })
    }
    const preview = await buildBulkQuantityPreview({
      req,
      text,
      isAdmin: input.isAdmin,
      contextOrderId: input.contextOrderId,
    })
    return emptyReply({
      intent: 'update_order',
      engine: input.engine,
      message: `${describePlan(plan)}${preview.message}`,
      summaryLines: preview.lines,
      actionProposal: preview.kind === 'proposal' ? preview.proposal : null,
      contextLabels: input.contextLabels,
      warnings: input.warnings,
    })
  }
  if (plan.intent === 'update_order') {
    const mod: OrderModification = {}
    for (const c of plan.changes) {
      if (c.field === 'totalSets' && typeof c.newValue === 'number') mod.totalSets = c.newValue
      if (c.field === 'notes' && typeof c.newValue === 'string') mod.notes = c.newValue
      if (c.field === 'title' && typeof c.newValue === 'string') mod.title = c.newValue
      if (c.field === 'expectedShipDate') {
        // 日期不信模型/口语解析，服务端按原话复核
        const date = parseTargetDate(text, input.today)
        if (date) mod.expectedShipDate = date
      }
      if (c.kind === 'component_spec' && c.componentKind && typeof c.newValue === 'string') {
        mod.componentSpec = {
          componentType: c.componentKind === 'box' ? 'box' : 'card',
          sizeMm: c.newValue,
        }
      }
    }
    if (Object.keys(mod).length === 0) {
      return emptyReply({
        intent: 'update_order',
        engine: input.engine,
        message: '没识别到要改的字段。可以说「把预计出货改到下周五」「套数改成 3500」「示例客户所有订单旗下，卡牌 150 张的全部改成 151 张」。',
        contextLabels: input.contextLabels,
        warnings: input.warnings,
      })
    }
    const reply = await buildOrderUpdateReply({
      text,
      today: input.today,
      contextOrderId: input.contextOrderId,
      lastOrders: input.lastOrders,
      contextLabels: input.contextLabels,
      warnings: input.warnings,
      modOverride: mod,
      orderCodeHint: plan.scope.orderCode,
    })
    return { ...reply, engine: input.engine, message: `${describePlan(plan)}${reply.message}` }
  }
  if (plan.intent === 'query_orders') {
    const cards = plan.filters.find((f) => f.field === 'cardsPerSet')
    const sets = plan.filters.find((f) => f.field === 'sets')
    const orders = await listOrders({
      keyword: plan.scope.customerName || plan.scope.orderCode || undefined,
      unshipped: plan.filters.some((f) => f.field === 'unshipped' && f.value === true) || undefined,
      deliveryOverdue: plan.filters.some((f) => f.field === 'overdue' && f.value === true) || undefined,
      minCardsPerSet:
        cards && typeof cards.value === 'number'
          ? cards.op === 'gt'
            ? cards.value + 1
            : cards.value
          : undefined,
      maxCardsPerSet:
        cards && typeof cards.value === 'number' && (cards.op === 'lt' || cards.op === 'lte')
          ? cards.op === 'lt'
            ? cards.value - 1
            : cards.value
          : undefined,
      minSets:
        sets && typeof sets.value === 'number' ? (sets.op === 'gt' ? sets.value + 1 : sets.value) : undefined,
      maxSets:
        sets && typeof sets.value === 'number' && (sets.op === 'lt' || sets.op === 'lte')
          ? sets.op === 'lt'
            ? sets.value - 1
            : sets.value
          : undefined,
    })
    const active = orders.filter((o) => o.status !== 'cancelled' && o.status !== 'merged')
    return emptyReply({
      intent: 'query_orders',
      engine: input.engine,
      message: `${describePlan(plan)}共 ${active.length} 单（不含已取消）。`,
      filterLabels: plan.filters.map((f) => `${f.field} ${f.op} ${String(f.value)}`),
      orders: active.slice(0, 20).map((o) => ({
        id: o.id,
        code: o.code,
        title: o.title,
        customerName: o.customerName,
        status: o.status,
        statusLabel: ORDER_STATUS_LABELS[o.status] ?? o.status,
        expectedShipDate: o.expectedShipDate,
        totalSets: o.totalSets,
        shippedSets: o.shippedSets,
        href: `/orders/${o.id}`,
      })),
      orderTotal: active.length,
      contextLabels: input.contextLabels,
      warnings: input.warnings,
    })
  }
  // generate_paper_order / create_subcontract：映射到已有确认卡生成器
  const targetOrderId =
    input.contextOrderId ??
    (plan.scope.orderCode
      ? (await resolveTargetOrderId({ kind: 'code', code: plan.scope.orderCode }))?.id ?? null
      : null)
  const ctx = {
    text:
      plan.intent === 'generate_paper_order'
        ? '给这个订单生成订纸工单'
        : '给这个订单拆单',
    today: input.today,
    isAdmin: input.isAdmin,
    contextOrderId: targetOrderId,
    lastOrders: input.lastOrders,
    contextLabels: input.contextLabels,
  }
  const reply =
    plan.intent === 'generate_paper_order' ? await buildBatch3Reply(ctx) : await buildBatch2Reply(ctx)
  if (reply) return { ...reply, engine: input.engine, message: `${describePlan(plan)}${reply.message}` }
  return emptyReply({
    intent: 'unknown',
    engine: input.engine,
    message: `${describePlan(plan)}但没找到要操作的订单，请打开订单详情再说，或带上订单号。`,
    contextLabels: input.contextLabels,
    warnings: input.warnings,
  })
}

/** 规则没接住时走计划层：模型计划优先，本地口语兜底，都没有返回 null */
async function tryPlanReply(
  input: Omit<PlanReplyInput, 'plan' | 'engine'>,
): Promise<AssistantReply | null> {
  let plan: AiPlan | null = null
  let engine: 'rule' | 'llm' = 'rule'
  try {
    plan = await llmPlanIntent(input.text)
    if (plan) engine = 'llm'
  } catch (e) {
    logServerError('tryPlanReply LLM plan', e)
  }
  if (!plan) plan = parsePlanLocally(input.text)
  if (!plan) return null
  const warnings = [...input.warnings]
  if (engine === 'rule' && (!process.env.LLM_API_BASE_URL || !process.env.LLM_MODEL)) {
    warnings.push('未配置大模型（LLM_API_BASE_URL/LLM_MODEL），当前为本地口语规则兜底')
  }
  return buildPlanReply({ ...input, plan, engine, warnings })
}


async function dialogueReply(state: OrderDialogueState, contextLabels: string[]): Promise<AssistantReply> {
  const next = nextMissingStep(state)
  if (next) {
    state.step = next
    return emptyReply({
      intent: 'create_order',
      message: STEP_QUESTIONS[next],
      summaryLines: dialogueProgressLines(state),
      orderDialogue: state,
      contextLabels,
    })
  }
  if (state.kind === 'sample') {
    return emptyReply({
      intent: 'create_order',
      message: '打样单信息收集完成，这是最终清单。点下方去确认创建，确认前不会保存。',
      summaryLines: dialogueProgressLines(state),
      links: [{ href: samplePrefillHref({customerName:state.customerName,gameName:state.games[0]?.name??state.gameName,quantity:state.games[0]?.sets??state.sets,remark:[state.componentsText,state.deliveryText?`交期 ${state.deliveryText}`:null,state.amountText?`费用 ${state.amountText}`:null,state.remark].filter(Boolean).join('；')}), label: '去确认创建打样单' }],
      contextLabels,
    })
  }
  // 全部收集完成：合成一句话走现有智能建单（历史规格/默认/来源标注），列清单确认才创建
  const draft = await parseSmartOrderEntry({ text: composeOrderSentence(state) })
  const notes = [...state.sourceNotes]
  if (draft.historySources?.length) {
    notes.push(...draft.historySources.map((h) => `${h.productName ?? ''}规格←${h.kind === 'own' ? '自身历史' : `参照 ${h.referenceName ?? ''}`} ${h.orderCode}`))
  } else if (draft.historyOrderCode) notes.push(`规格参考历史订单 ${draft.historyOrderCode}`)
  const finalState = { ...state, sourceNotes: notes }
  return emptyReply({
    intent: 'create_order',
    engine: draft.engine === 'llm' ? 'llm' : 'rule',
    message: '信息收集完成，这是最终清单。草稿尚未保存，确认无误后再确认创建。',
    summaryLines: finalChecklistLines(finalState),
    draft,
    links: [{ href: '/orders/new', label: '去新建订单确认' }],
    warnings: draft.warnings,
    contextLabels,
  })
}

async function handleDialogueAnswer(state: OrderDialogueState, text: string, contextLabels: string[]): Promise<AssistantReply> {
  // 客户歧义澄清：同名/包含多客户时先让用户选
  const adv = advanceDialogue(state, text)
  if (adv.kind === 'cancelled') {
    return emptyReply({ intent: 'create_order', message: '已取消建单，没有创建任何订单。', contextLabels })
  }
  if (adv.kind === 'invalid') {
    return emptyReply({
      intent: 'create_order', message: adv.message,
      summaryLines: dialogueProgressLines(adv.state), orderDialogue: adv.state, contextLabels,
    })
  }
  if (adv.state.customerName && adv.state.step !== 'customer') {
    const rows = (await query<{ id: string; name: string }>(
      `SELECT id, name FROM erp.customers WHERE active = true AND name ILIKE $1 ORDER BY name LIMIT 6`,
      [`%${adv.state.customerName}%`],
    )).rows
    const exact = rows.filter((r) => r.name === adv.state.customerName)
    if (exact.length === 0 && rows.length > 1) {
      const s = { ...adv.state, customerName: null, step: 'customer' as const }
      return emptyReply({
        intent: 'create_order',
        message: `找到多个相近客户，请回复准确名称：${rows.map((r) => r.name).join('、')}`,
        summaryLines: dialogueProgressLines(s), orderDialogue: s, contextLabels,
      })
    }
    if (exact.length === 1 && !adv.state.sourceNotes.some((n) => n.includes('客户已匹配'))) {
      adv.state.sourceNotes.push(`客户已匹配现有客户「${exact[0].name}」`)
    } else if (rows.length === 0 && !adv.state.sourceNotes.some((n) => n.includes('新客户'))) {
      adv.state.sourceNotes.push('客户未在系统找到，按新客户名记录，确认清单时请选/建客户')
    }
  }
  return dialogueReply(adv.state, contextLabels)
}

async function runDashboardAssistantInner(input: {
  text: string
  context?: AssistantContext | null
  activeDraft?: SmartParseResult | null
  onStage?: (stage: { step: string; label: string }) => void
}): Promise<AssistantReply> {
  const user = await getCurrentUser()
  if (!user) throw new Error('UNAUTHORIZED')
  const isAdmin = user.role === 'admin'
  const text = input.text.trim().slice(0, 20_000)
  const today = todayShanghai()
  const emit = (step: string, label: string) => {
    input.onStage?.({ step, label })
  }

  emit('intent', '正在理解你的需求…')
  const pageContext = input.context?.pageContext ?? null
  const selectedOrders = input.context?.selectedOrders ?? []
  const selectedComponents = input.context?.selectedComponents ?? []
  const effectiveContextOrderId = pageContext?.orderId ?? selectedOrders[0]?.id ?? null
  const scopeLabel = selectionScopeLabel(selectedOrders, selectedComponents)
  const contextLabels = [...(scopeLabel ? [scopeLabel] : []), ...(await resolveContextLabels(pageContext))]
  // 建订单逐项问答续接：状态服务端校验，答复只推进收集，不直接建单
  if (input.context?.orderDialogue) {
    const parsedDialogue = OrderDialogueStateSchema.safeParse(input.context.orderDialogue)
    if (parsedDialogue.success) return handleDialogueAnswer(parsedDialogue.data, text, contextLabels)
  }
  // 歧义澄清续接：上一轮计划 + 本轮选项答复，服务端重新校验计划防客户端篡改
  if (input.context?.pendingPlan && input.context.pendingPlanText) {
    const validated = validateAiPlan(input.context.pendingPlan, input.context.pendingPlanText)
    if (validated.ok) {
      const resumed = applyClarificationAnswer(validated.plan, text)
      return buildPlanReply({
        plan: resumed,
        text: input.context.pendingPlanText,
        today,
        isAdmin,
        engine: 'rule',
        contextOrderId: effectiveContextOrderId,
        lastOrders: input.context?.lastOrders,
        contextLabels,
        warnings: [],
      })
    }
  }
  if (isSampleIntent(text)) {
    const st = dialogueFromKnown({})
    st.kind = 'sample'
    return dialogueReply(st, contextLabels)
  }
  // 全覆盖总控第一批：覆盖清单 / 刀线生成 / 订单修改走确定性规则，不依赖模型
  if (isCoverageQuestion(text)) {
    const lines = aiCoverage().map(
      (g) =>
        `${g.module}：已接通 ${g.connected.map((a) => a.label).join('、') || '无'}` +
        (g.pending.length
          ? `；不经 AI 执行 ${g.pending.map((a) => `${a.label}（${a.pendingReason ?? '需在页面操作'}）`).join('、')}`
          : ''),
    )
    return emptyReply({
      intent: 'coverage',
      message: '自然语言总控覆盖清单（已接通可直接说；不经 AI 执行的会说明原因并给页面入口）：',
      summaryLines: lines,
      contextLabels,
    })
  }
  if (isDielineGenerateIntent(text)) {
    emit('dieline', '正在按刀线引擎生成…')
    return buildDielineReply({
      text,
      contextOrderId: effectiveContextOrderId,
      contextLabels,
      warnings: [],
    })
  }
  // 批量改部件每套数量：客户全部订单按旧值命中，管理员确认卡，确认前不写库
  const bulkReq = parseBulkComponentQuantity(text)
  if (bulkReq) {
    emit('plan_update', '正在查命中订单并生成批量确认清单…')
    const preview = await buildBulkQuantityPreview({
      req: bulkReq,
      text,
      isAdmin,
      contextOrderId: effectiveContextOrderId,
      selectedOrderIds: selectedOrders.map((o) => o.id),
      selectedComponentKeys: selectedComponents.map((c) => `${c.orderId}:${c.componentId}`),
    })
    return emptyReply({
      intent: 'update_order',
      message: preview.message,
      summaryLines: preview.lines,
      actionProposal: preview.kind === 'proposal' ? preview.proposal : null,
      contextLabels,
    })
  }
  // 通用审计查询（仅管理员）：「这个订单最近谁改了什么」
  if (isOrderAuditQuestion(text)) {
    if (!isAdmin) {
      return emptyReply({
        intent: 'audit_query',
        message: '订单变更历史含金额等敏感变更，仅管理员可查，我不能为你查询。',
        contextLabels,
      })
    }
    const ref = parseOrderReference(text, input.context?.lastOrders ?? [])
    const target = pageContext?.orderId
      ? { id: pageContext.orderId, code: '' }
      : await resolveTargetOrderId(ref)
    if (!target) {
      return emptyReply({
        intent: 'audit_query',
        message:
          '请指明要查哪张订单的变更历史（例如带上订单号，或先打开订单详情再问「这个订单最近谁改了什么」）。也可以去审计记录页按订单号筛选。',
        links: [{ href: '/audit', label: '打开审计记录' }],
        contextLabels,
      })
    }
    const history = await listOrderAuditHistory(target.id, 20)
    if (history.length === 0) {
      return emptyReply({
        intent: 'audit_query',
        message:
          '这张订单暂无审计记录。审计从迁移 0049 部署后开始记录，之前的变更不会补录；部署后的人工/AI/导入变更都会出现在这里。',
        links: [{ href: '/audit', label: '打开审计记录' }],
        contextLabels,
      })
    }
    const lines = history.map((row) => {
      const when = row.createdAt.slice(0, 16).replace('T', ' ')
      const who = row.actorName ?? '未知操作人'
      const diff = summarizeAuditDiff(row.before, row.after, row.changedFields, 3).join('；')
      return `${when} ${who}（${AUDIT_SOURCE_LABELS[row.source]}）${AUDIT_ACTION_LABELS[row.action]}${AUDIT_ENTITY_LABELS[row.entityType]}${row.entityLabel ? `「${row.entityLabel}」` : ''}：${diff}`
    })
    return emptyReply({
      intent: 'audit_query',
      message: `这张订单最近 ${history.length} 条变更（新→旧）：`,
      summaryLines: lines,
      links: [{ href: '/audit', label: '打开审计记录看全部' }],
      contextLabels,
    })
  }
  // 全覆盖总控第三批：客户供应商/字典/文件单证/订纸/报表导出，确定性规则不依赖模型
  const batch3 = await buildBatch3Reply({
    text,
    today,
    isAdmin,
    contextOrderId: effectiveContextOrderId,
    lastOrders: input.context?.lastOrders,
    contextLabels,
  })
  if (batch3) return batch3
  // 全覆盖总控第二批：拆单/发货批次/发票财务/复制订单，确定性规则不依赖模型
  const batch2 = await buildBatch2Reply({
    text,
    today,
    isAdmin,
    contextOrderId: effectiveContextOrderId,
    lastOrders: input.context?.lastOrders,
    contextLabels,
  })
  if (batch2) return batch2
  if (
    isOrderModificationIntent(text) &&
    !(input.activeDraft && !pageContext?.orderId && !parseOrderReference(text, input.context?.lastOrders ?? []))
  ) {
    emit('plan_update', '正在核对订单现状并生成差异确认卡…')
    if (!parseOrderModification(text, today)) {
      const planned = await tryPlanReply({
        text,
        today,
        isAdmin,
        contextOrderId: effectiveContextOrderId,
        lastOrders: input.context?.lastOrders,
        contextLabels,
        warnings: [],
      })
      if (planned) return planned
    }
    return buildOrderUpdateReply({
      text,
      today,
      contextOrderId: effectiveContextOrderId,
      lastOrders: input.context?.lastOrders,
      contextLabels,
      warnings: [],
    })
  }
  let result = classifyIntent(text, today, {
    lastOrderFilter: input.context?.lastOrderFilter ?? null,
    lastOrders: input.context?.lastOrders,
    hasActiveDraft: Boolean(input.activeDraft),
  })
  let engine: 'rule' | 'llm' = 'rule'
  const warnings: string[] = []

  if (result.intent === 'unknown' || result.needsLlm) {
    emit('llm', '正在调用 AI 深度识别意图…')
    try {
      const llmResult = await llmClassifyIntent(text, today)
      if (llmResult && llmResult.intent !== 'unknown') {
        result = llmResult
        engine = 'llm'
      } else if (!process.env.LLM_API_BASE_URL || !process.env.LLM_MODEL) {
        warnings.push(result.needsLlm ? '未配置大模型，复杂数量条件已用规则解析降级，请核对筛选标签' : '未配置大模型（LLM_API_BASE_URL/LLM_MODEL），当前为规则识别')
      }
    } catch (e) {
      logServerError('runDashboardAssistant LLM intent', e)
      warnings.push(result.needsLlm ? 'AI 解析调用失败，复杂数量条件已用规则解析降级，请核对筛选标签' : 'AI 意图识别调用失败，已降级为规则识别')
    }
  }

  if (result.intent === 'unknown') {
    emit('llm', '正在把这句话解析成操作计划…')
    const planned = await tryPlanReply({
      text,
      today,
      isAdmin,
      contextOrderId: effectiveContextOrderId,
      lastOrders: input.context?.lastOrders,
      contextLabels,
      warnings,
    })
    if (planned) return planned
  }

  const denial = assistantPermissionDenial(result.intent, result.financeKind, isAdmin)
  if (denial) {
    return emptyReply({ intent: result.intent, engine, message: denial, warnings })
  }

  switch (result.intent) {
    case 'patch_order_draft': {
      if (!input.activeDraft) {
        return emptyReply({
          intent: result.intent,
          engine,
          message: '当前没有待修改的订单草稿，请先描述要创建的订单（例如：「给示例客户做 500 套卡牌」）。',
          warnings,
        })
      }
      emit('patch_draft', '正在基于当前草稿增量更新字段…')
      const customers = (
        await query<{ id: string; code: string; name: string }>(
          `SELECT id, code, name FROM erp.customers WHERE active = true`,
        )
      ).rows
      const patched = applyDraftPatch(input.activeDraft, text, customers, today)
      return emptyReply({
        intent: result.intent,
        engine,
        message:
          patched.changes.length > 0
            ? `已更新草稿：${patched.changes.join('，')}。请核对下方订单信息卡后点「允许」保存。`
            : '已核对当前草稿，未识别到可修改的字段，你可以直接在草稿卡内点「行内补齐/修改」。',
        draft: patched.draft,
        links: [{ href: '/orders/new', label: '去新建订单确认' }],
        warnings: [...warnings, ...patched.warnings],
      })
    }

    case 'create_order': {
      emit('parse_order', '正在抽取订单规格并匹配历史同类商品…')
      const draft = await parseSmartOrderEntry({ text })
      // 信息不全时逐项追问；整句给全直接清单确认
      {
        const f0 = draft.fields
        const prod0 = draft.products?.[0] ?? draft.product
        const hasSpec = /盒|卡|说明书|规格|一样|同上/.test(text)
        const known = dialogueFromKnown({
          customerName: f0.customerNameHint,
          gameName: prod0?.name ?? f0.productName,
          sets: prod0 && prod0.sets > 0 ? prod0.sets : f0.sets,
          games: (draft.products?.length ? draft.products : prod0 ? [prod0] : [])
            .filter((prod) => prod.name)
            .map((prod) => ({ name: prod.name!, sets: prod.sets > 0 ? prod.sets : null })),
          componentsText: hasSpec ? text : null,
          deliveryText: f0.expectedShipDate,
          amountText: f0.totalAmount ? `${f0.currency ?? ''} ${f0.totalAmount}`.trim() : null,
          remark: /备注/.test(text) ? text.split(/备注[:：]?/)[1]?.trim() || null : null,
        })
        if (!isDialogueComplete(known)) {
          // 备注为最后一项可选：其余齐全时直接清单，不为备注多问一轮
          if (nextMissingStep(known) === 'remark') known.skipped.push('remark')
          else return dialogueReply(known, contextLabels)
        }
      }
      const f = draft.fields
      const productSummary = (draft.products?.length ? draft.products : draft.product ? [draft.product] : [])
        .map((prod, prodIndex) => {
          const comps = prod.components
            .map((c) => {
              const v = c.values
              const bits = [
                c.alias ?? c.type,
                typeof v.sizeMm === 'string' ? v.sizeMm : null,
                typeof v.outerSizeMm === 'string' ? v.outerSizeMm : null,
                typeof v.quantity === 'number' ? (c.type === 'card' ? `${v.quantity}张/套` : `${v.quantity}件/套`) : null,
                typeof v.finish === 'string' ? v.finish : null,
              ].filter(Boolean)
              return bits.join(' ')
            })
            .join(' + ')
          const historyLabel = draft.sources[`products[${prodIndex}].history`]
          return `${prod.name ?? '未命名商品'} ${prod.sets > 0 ? `${prod.sets.toLocaleString()} 套` : '套数待填写'}${comps ? `（${comps}）` : ''}${historyLabel ? `〔${historyLabel}〕` : ''}`
        })
        .join('；')
      const parts = [
        f.customerNameHint ? `客户 ${f.customerNameHint}` : '客户未识别',
        productSummary || null,
        f.expectedShipDate ? `预计出货 ${f.expectedShipDate}` : null,
        draft.historySources?.length
          ? `规格来源：${draft.historySources.map((h) => `${h.productName ?? ''}←${h.kind === 'own' ? '自身历史' : `参照 ${h.referenceName ?? ''}`} ${h.orderCode}`).join('；')}`
          : draft.historyOrderCode
            ? `缺失规格参考历史订单 ${draft.historyOrderCode}`
            : null,
      ].filter(Boolean)
      return emptyReply({
        intent: result.intent,
        engine: draft.engine === 'llm' ? 'llm' : engine,
        message: `已生成订单草稿（${parts.join('，')}）。草稿尚未保存，请核对确认后保存。`,
        draft,
        links: [{ href: '/orders/new', label: '去新建订单确认' }],
        warnings: [...warnings, ...draft.warnings],
      })
    }

    case 'query_orders': {
      emit('query_orders', '正在检索订单台账…')
      const filter = result.orderFilter!
      if (filter.quantityKind === 'amount' && !isAdmin) {
        return emptyReply({ intent: result.intent, engine, message: '按金额筛选仅管理员可用。', warnings })
      }
      const orders = await listOrders({
        keyword: filter.keyword || undefined,
        statuses: filter.statuses.length ? filter.statuses : undefined,
        unshipped: filter.unshipped || undefined,
        deliveryOverdue: filter.deliveryOverdue || undefined,
        deliveryDueSoon: filter.deliveryDueSoon || undefined,
        partialUnfinished: filter.partialUnfinished || undefined,
        createdFrom: filter.createdFrom ?? undefined,
        createdTo: filter.createdTo ?? undefined,
        minSets: filter.quantityKind === 'sets' ? filter.minQuantity ?? undefined : undefined,
        maxSets: filter.quantityKind === 'sets' ? filter.maxQuantity ?? undefined : undefined,
        minCardsPerSet: filter.quantityKind === 'cardsPerSet' ? filter.minQuantity ?? undefined : undefined,
        maxCardsPerSet: filter.quantityKind === 'cardsPerSet' ? filter.maxQuantity ?? undefined : undefined,
        minAmount: filter.quantityKind === 'amount' ? filter.minQuantity ?? undefined : undefined,
        maxAmount: filter.quantityKind === 'amount' ? filter.maxQuantity ?? undefined : undefined,
      })
      const includeCancelled = filter.statuses.includes('cancelled')
      const scopedOrders = selectedOrders.length
        ? orders.filter((o) => selectedOrders.some((x) => x.id === o.id))
        : orders
      const inRange =
        filter.countOnly && !includeCancelled
        ? scopedOrders.filter((o) => o.status !== 'cancelled' && o.status !== 'merged')
          : scopedOrders

      const totalSetsAll = inRange.reduce((s, o) => s + o.totalSets, 0)
      const shippedSetsAll = inRange.reduce((s, o) => s + o.shippedSets, 0)
      const byCustomer = new Map<
        string,
        { name: string; count: number; sets: number; shipped: number; amountByCur: Record<string, number> }
      >()
      for (const o of inRange) {
        const cur = byCustomer.get(o.customerId) ?? {
          name: o.customerName,
          count: 0,
          sets: 0,
          shipped: 0,
          amountByCur: {},
        }
        cur.count += 1
        cur.sets += o.totalSets
        cur.shipped += o.shippedSets
        if (isAdmin && o.totalAmount !== null) {
          const c = o.currency || 'USD'
          cur.amountByCur[c] = (cur.amountByCur[c] ?? 0) + o.totalAmount
        }
        byCustomer.set(o.customerId, cur)
      }
      const customerSummaryLines = [...byCustomer.values()]
        .sort((a, b) => b.sets - a.sets || b.count - a.count)
        .slice(0, 8)
        .map((c) => {
          const amt = Object.entries(c.amountByCur)
            .map(([cur, v]) => `${cur} ${v.toLocaleString()}`)
            .join(' + ')
          return `${c.name}：${c.count} 单 · ${c.sets.toLocaleString()} 套（已发 ${c.shipped.toLocaleString()} 套）${amt ? ` · ${amt}` : ''}`
        })

      const cardOrders = inRange.slice(0, 10)
      const compRows = cardOrders.length
        ? (await query<{ id: string; components: { items?: Array<Record<string, unknown>> } }>(
            `SELECT id, components FROM erp.orders WHERE id = ANY($1::uuid[])`,
            [cardOrders.map((o) => o.id)],
          )).rows
        : []
      const compByOrder = new Map(compRows.map((r) => [r.id, (r.components?.items ?? []).map((it) => ({
        id: String(it.id ?? ''),
        productName: typeof it.productName === 'string' ? it.productName : null,
        label: String(it.alias ?? it.type ?? '配件'),
      })).filter((c) => c.id)]))
      const cards = cardOrders.map((o) => ({
        id: o.id,
        code: o.code,
        title: o.title,
        customerName: o.customerName,
        status: o.status,
        statusLabel: ORDER_STATUS_LABELS[o.status] ?? o.status,
        expectedShipDate: o.expectedShipDate,
        totalSets: o.totalSets,
        shippedSets: o.shippedSets,
        subContractCount: o.subContractCount,
        subContractsDelivered: o.subContractsDelivered,
        components: compByOrder.get(o.id) ?? [],
        href: `/orders/${o.id}`,
      }))
      const ordersParams = new URLSearchParams()
      if (filter.keyword) ordersParams.set('q', filter.keyword)
      if (filter.createdFrom) ordersParams.set('from', filter.createdFrom)
      if (filter.createdTo) ordersParams.set('to', filter.createdTo)
      const ordersHref = ordersParams.toString() ? `/orders?${ordersParams.toString()}` : '/orders'

      return emptyReply({
        intent: result.intent,
        engine,
        message:
          inRange.length === 0
            ? '没有符合条件的订单。可以换个说法，或去掉部分条件再查。'
            : filter.countOnly
              ? `符合条件的订单共 ${inRange.length} 单，累计 ${totalSetsAll.toLocaleString()} 套（已发 ${shippedSetsAll.toLocaleString()} 套）${inRange.length > cards.length ? `，先列最靠前的 ${cards.length} 个` : ''}。`
              : `找到 ${inRange.length} 个订单（共 ${totalSetsAll.toLocaleString()} 套）${inRange.length > cards.length ? `，先列最靠前的 ${cards.length} 个` : ''}。可以追问「其中未发货的」或「第一单详情」。`,
        summaryLines: filter.countOnly && customerSummaryLines.length > 0 ? customerSummaryLines : [],
        filterLabels: filter.labels,
        orders: cards,
        orderTotal: inRange.length,
        orderFilter: filter,
        links: [
          { href: ordersHref, label: '在订单列表查看' },
          { href: '/products', label: '去游戏商品库' },
        ],
        warnings,
      })
    }

    case 'order_detail': {
      emit('order_detail', '正在读取订单进度、拆单、发货与文件全貌…')
      const ref = result.orderRef ?? parseOrderReference(text, input.context?.lastOrders ?? [])
      const hit = (await resolveTargetOrderId(ref)) ?? (selectedOrders[0] ? { id: selectedOrders[0].id, code: selectedOrders[0].code } : null)
      if (hit && selectedOrders.length && !selectedOrders.some((x) => x.id === hit.id)) {
        return emptyReply({
          intent: result.intent, engine,
          message: `已锁定${scopeLabel}，${hit.code || '该订单'}不在选中范围内，没有查询。如需查它请先取消选中恢复全局，或点选它。`,
          warnings,
        })
      }
      if (!hit) {
        return emptyReply({
          intent: result.intent,
          engine,
          message: '没有找到对应订单。请带上订单号（如 BG-2026-001），或先查出订单列表后再说「第一单详情」。',
          links: [{ href: '/orders', label: '去订单列表' }],
          warnings,
        })
      }
      const order = await getOrder(hit.id)
      if (!order) {
        return emptyReply({
          intent: result.intent,
          engine,
          message: `未读取到订单 ${hit.code} 的详情。`,
          warnings,
        })
      }
      let fileCount = 0
      try {
        const fr = await query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM erp.order_files WHERE order_id = $1 AND deleted_at IS NULL AND is_current = true`,
          [order.id],
        )
        fileCount = fr.rows[0]?.cnt ?? 0
      } catch {
        // 兼容未执行 0032 迁移的环境
      }
      const unallocated = order.allocations.filter((a) => a.unallocatedQuantity > 0).length
      const nextTransitions = allowedOrderTransitions(order.status).filter((s) => s !== 'cancelled')
      const examples: string[] = []
      if (nextTransitions[0]) {
        examples.push(`把 ${order.code} 推进到${ORDER_STATUS_LABELS[nextTransitions[0]].split('/')[0].trim()}`)
      }
      if (ORDER_STATUSES_ALLOW_SHIPMENT.has(order.status) && order.shippedSets < order.totalSets) {
        examples.push(`给 ${order.code} 发 ${Math.max(1, order.totalSets - order.shippedSets)} 套`)
      }
      const summaryLines = [
        `客户：${order.customerName}（${order.customerCode}）`,
        `状态：${ORDER_STATUS_LABELS[order.status] ?? order.status}`,
        `套数与发货：已发 ${order.shippedSets.toLocaleString()} / ${order.totalSets.toLocaleString()} 套（${order.shipmentCount} 批）`,
        `预计出货日：${order.expectedShipDate ?? '未填写'}`,
        `子合同拆单：${order.subContractCount} 个（已交付 ${order.subContractsDelivered} 个${unallocated > 0 ? `，仍有 ${unallocated} 项配件未分配` : ''}）`,
        `BOM 配件 ${order.itemCount} 项 · 当前有效附件 ${fileCount} 个`,
      ]
      return emptyReply({
        intent: result.intent,
        engine,
        message: `订单 ${order.code}「${order.title}」全貌如下：`,
        summaryLines,
        orders: [
          {
            id: order.id,
            code: order.code,
            title: order.title,
            customerName: order.customerName,
            status: order.status,
            statusLabel: ORDER_STATUS_LABELS[order.status] ?? order.status,
            expectedShipDate: order.expectedShipDate,
            totalSets: order.totalSets,
            shippedSets: order.shippedSets,
            subContractCount: order.subContractCount,
            subContractsDelivered: order.subContractsDelivered,
            href: `/orders/${order.id}`,
          },
        ],
        orderTotal: 1,
        examples,
        links: [{ href: `/orders/${order.id}`, label: `打开 ${order.code} 详情页` }],
        warnings,
      })
    }

    case 'paper_order_query': {
      emit('paper_order_query', '正在查询订纸工单…')
      // 默认排除已取消；明确问「已取消的订纸工单」才返回已取消
      const wantsCancelled = wantsCancelledPaperOrders(text)
      const kw = text
        .replace(/已取消|取消的|已作废|作废的|查一下|查看|查询|查|看看|最近|的|订纸工单|订纸单|订纸|纸单|有哪些|有多少/g, ' ')
        .trim()
      const list = await listPaperOrders({
        ...(kw ? { q: kw } : {}),
        ...(wantsCancelled ? { status: 'cancelled' } : {}),
      })
      const top = list.slice(0, 8)
      return emptyReply({
        intent: result.intent,
        engine,
        message:
          list.length === 0
            ? '没有查到匹配的订纸工单。'
            : `共找到 ${list.length} 条订纸工单${list.length > top.length ? `，先列最近 ${top.length} 条` : ''}：`,
        summaryLines: top.map(
          (p) =>
            `${p.code} · ${p.plateName ?? '未填版名'}（${p.customerName ?? '未关联客户'}）· ${PAPER_ORDER_STATUS_LABELS[p.status]} · ${p.paperName ?? ''}${p.paperWeightGsm ? ` ${p.paperWeightGsm}g` : ''}${p.deliveryDate ? ` · 交期 ${p.deliveryDate}` : ''}`,
        ),
        links: [{ href: '/paper-orders', label: '去订纸工单列表' }],
        warnings,
      })
    }

    case 'quote_estimate': {
      emit('quote_estimate', '正在检索历史同类订单成本并测算建议报价…')
      const q = parseQuoteEstimateParams(text)
      if (!q.gameName) {
        return emptyReply({
          intent: result.intent,
          engine,
          message: '请带上游戏/商品名以便匹配历史成本，例如：「暗黑地牢 2000 套美金估价，毛利 30%」。',
          links: [{ href: '/quotes', label: '去报价与利润页' }],
          warnings,
        })
      }
      const est = await estimateQuoteForGame({
        gameName: q.gameName,
        sets: q.sets,
        targetMargin: q.targetMargin,
        quoteCurrency: q.quoteCurrency,
      })
      const lines: string[] = [
        `测算对象：「${q.gameName}」${q.sets.toLocaleString()} 套 · 目标毛利率 ${Math.round(q.targetMargin * 100)}% · 报价币种 ${q.quoteCurrency}`,
        `匹配到历史参考订单：${est.references.length} 单`,
      ]
      if (est.unitCostCnyCents !== null) {
        lines.push(`参考单位成本：CNY ${(est.unitCostCnyCents / 100).toFixed(2)} / 套`)
      }
      if (est.suggestedUnitPriceCents !== null && est.suggestedTotalCents !== null) {
        lines.push(
          `建议报价单价：${formatMoneyCents(est.suggestedUnitPriceCents, q.quoteCurrency)} / 套（总价 ${formatMoneyCents(est.suggestedTotalCents, q.quoteCurrency)}）`,
        )
      }
      if (est.suggestedUnitPriceRangeCents) {
        lines.push(
          `±5% 毛利区间：${formatMoneyCents(est.suggestedUnitPriceRangeCents[0], q.quoteCurrency)} ~ ${formatMoneyCents(est.suggestedUnitPriceRangeCents[1], q.quoteCurrency)}`,
        )
      }
      return emptyReply({
        intent: result.intent,
        engine,
        message:
          est.suggestedUnitPriceCents !== null
            ? `「${q.gameName}」报价测算结果如下：`
            : `已检索「${q.gameName}」历史成本，但数据不足以直接给出建议价：`,
        summaryLines: lines,
        links: [{ href: '/quotes', label: '去报价与利润页细算' }],
        warnings: [...warnings, ...est.warnings],
      })
    }

    case 'delivery_query': {
      emit('delivery_query', '正在汇总交期看板指标…')
      const data = await getDashboardData()
      const c = data.board.counts
      return emptyReply({
        intent: result.intent,
        engine,
        message: '交期情况如下，逾期已在看板标红。',
        summaryLines: [
          `出货逾期未发完 ${c.overdueOrders} 单`,
          `临近出货 ${c.dueSoonOrders} 单`,
          `子合同逾期 ${c.overdueSubcontracts} 个`,
          `批次未发完 ${c.partialUnfinished} 单（停滞 ${c.partialStale} 单）`,
          c.missingShipDateOrders > 0
            ? `${c.missingShipDateOrders} 个待发货订单未填预计出货日`
            : '待发货订单预计出货日已填全',
        ],
        links: [
          { href: '/orders?deliveryOverdue=1', label: '看逾期订单' },
          { href: '/orders?deliveryDueSoon=1', label: '看临近出货' },
        ],
        warnings,
      })
    }

    case 'finance_query': {
      // 权限已在上方复核（仅管理员）
      if (result.financeKind === 'profit') {
        emit('finance_profit', '正在汇总订单真实成本与毛利…')
        try {
          const month = result.orderFilter?.createdFrom
            ? result.orderFilter.createdFrom.slice(0, 7)
            : undefined
          const kw = result.orderFilter?.keyword || undefined
          const rows = await listOrderProfits({ month, keyword: kw })
          if (rows.length === 0) {
            return emptyReply({
              intent: result.intent,
              engine,
              message: '未查到符合条件的订单利润数据。',
              links: [{ href: '/quotes', label: '去报价与利润' }],
              warnings,
            })
          }
          const agg = aggregateProfit(rows, month ? 'month' : 'customer')
          const totalRev = agg.reduce((s, r) => s + r.revenueCnyCents, 0)
          const totalCost = agg.reduce((s, r) => s + r.costCnyCents, 0)
          const totalGp = agg.reduce((s, r) => s + r.grossProfitCnyCents, 0)
          const margin = totalRev > 0 ? `${((totalGp / totalRev) * 100).toFixed(1)}%` : '汇率或收入不全'
          const incompleteCount = rows.filter((r) => r.profit.incomplete).length
          const topLines = rows.slice(0, 5).map((r) => {
            const gp =
              r.profit.grossProfitCnyCents !== null
                ? `毛利 CNY ${(r.profit.grossProfitCnyCents / 100).toFixed(2)}${r.profit.grossMargin !== null ? `（${(r.profit.grossMargin * 100).toFixed(1)}%）` : ''}`
                : '收入或汇率不全'
            return `${r.orderCode} · ${r.customerName} · ${gp}`
          })
          return emptyReply({
            intent: result.intent,
            engine,
            message: `共统计 ${rows.length} 单：人民币口径收入 ¥${(totalRev / 100).toLocaleString()}，成本 ¥${(totalCost / 100).toLocaleString()}，毛利 ¥${(totalGp / 100).toLocaleString()}（综合毛利率 ${margin}）。`,
            summaryLines: [
              ...topLines,
              ...(incompleteCount > 0 ? [`其中 ${incompleteCount} 单成本/收入尚不完整，仅供参考`] : []),
            ],
            links: [{ href: '/quotes', label: '去报价与利润看完整报表' }],
            warnings,
          })
        } catch {
          return emptyReply({
            intent: result.intent,
            engine,
            message: '利润按订单在报价与利润页汇总（收入减子合同/发票/运费成本，防重复计），点入口查看明细与报表。',
            links: [{ href: '/quotes', label: '去报价与利润' }],
            warnings,
          })
        }
      }

      emit('finance_arap', '正在核算应收应付账款…')
      try {
        if (result.financePartyHint) {
          const data = await loadArAp()
          const hintLower = result.financePartyHint.toLowerCase()
          const pool =
            result.financeKind === 'payable' ? data.payableSummary : data.receivableSummary
          const hits = pool.filter((p) => p.partyName.toLowerCase().includes(hintLower))
          if (hits.length > 0) {
            const lines = hits.slice(0, 6).map(
              (h) =>
                `${h.partyName}（${h.currency}）：未结 ${(h.balanceCents / 100).toFixed(2)}，其中逾期 ${(h.overdueCents / 100).toFixed(2)}（${h.openCount} 笔未结）`,
            )
            return emptyReply({
              intent: result.intent,
              engine,
              message: `「${result.financePartyHint}」${result.financeKind === 'payable' ? '应付' : '应收'}对账明细：`,
              summaryLines: lines,
              links: [{ href: '/finance', label: '去应收应付对账' }],
              warnings,
            })
          }
        }
        const alerts = await loadArApAlerts()
        const fmt = (m: Record<string, number>) =>
          Object.entries(m)
            .map(([cur, cents]) => `${cur} ${(cents / 100).toFixed(2)}`)
            .join('；') || '无'
        const lines =
          result.financeKind === 'payable'
            ? [
                `7 天内到期应付 ${alerts.dueSoonPayableCount} 单（其中逾期 ${alerts.overduePayableCount} 单）`,
                `金额 ${fmt(alerts.dueSoonPayableByCurrency)}`,
              ]
            : [
                `逾期应收 ${alerts.overdueReceivableCount} 单`,
                `金额 ${fmt(alerts.overdueReceivableByCurrency)}`,
              ]
        return emptyReply({
          intent: result.intent,
          engine,
          message: result.financeKind === 'payable' ? '应付到期情况：' : '逾期应收情况：',
          summaryLines: lines,
          links: [{ href: '/finance', label: '去应收应付对账' }],
          warnings,
        })
      } catch {
        return emptyReply({
          intent: result.intent,
          engine,
          message: '应收应付数据暂时读不到（可能迁移 0031 未跑），请到应收应付页确认。',
          links: [{ href: '/finance', label: '去应收应付对账' }],
          warnings,
        })
      }
    }

    case 'tax_rebate_query': {
      emit('tax_rebate', '正在检查退税待申报台账…')
      try {
        const alerts = await loadTaxRebateAlerts()
        return emptyReply({
          intent: result.intent,
          engine,
          message: '退税待处理情况：',
          summaryLines: [
            `超过 ${alerts.overdueDays} 天未申报 ${alerts.overdueCount} 条`,
            `超过 ${alerts.warnDays} 天待申报 ${alerts.warnCount} 条`,
            `异常待处理 ${alerts.exceptionCount} 条`,
            alerts.urgentEstimatedCents > 0
              ? `涉及应退估算 ¥${(alerts.urgentEstimatedCents / 100).toFixed(2)}`
              : '暂无紧急应退估算金额',
          ],
          links: [{ href: '/tax-rebates', label: '去退税跟踪' }],
          warnings,
        })
      } catch {
        return emptyReply({
          intent: result.intent,
          engine,
          message: '退税数据暂时读不到（可能迁移 0033 未跑），请到退税跟踪页确认。',
          links: [{ href: '/tax-rebates', label: '去退税跟踪' }],
          warnings,
        })
      }
    }

    case 'invoice_query': {
      emit('invoice_query', '正在统计待确认进项发票…')
      let pending = 0
      let pendingExpense = 0
      try {
        const r = await query<{ total: number; expense: number }>(
          `SELECT COUNT(*)::int AS total,
                  COUNT(*) FILTER (WHERE type = 'expense')::int AS expense
           FROM erp.incoming_invoices
           WHERE status = 'pending' AND deleted_at IS NULL`,
        )
        pending = r.rows[0]?.total ?? 0
        pendingExpense = r.rows[0]?.expense ?? 0
      } catch {
        return emptyReply({
          intent: result.intent,
          engine,
          message: '进项发票数据暂时读不到（可能迁移未跑），请到进项发票页确认。',
          links: [{ href: '/incoming-invoices', label: '去进项发票' }],
          warnings,
        })
      }
      return emptyReply({
        intent: result.intent,
        engine,
        message:
          pending === 0
            ? '没有待确认的进项发票。'
            : `待确认进项发票 ${pending} 张（其中费用发票 ${pendingExpense} 张）。确认是写操作，请到台账核对后点确认，我不会直接替你确认。`,
        links: [{ href: '/incoming-invoices', label: '去进项发票核对' }],
        warnings,
      })
    }

    case 'advance_order_status': {
      emit('plan_advance', '正在校验订单状态机并生成变更确认卡…')
      const ref = result.orderRef ?? parseOrderReference(text, input.context?.lastOrders ?? [])
      const hit = await resolveTargetOrderId(ref)
      if (!hit) {
        return emptyReply({
          intent: result.intent,
          engine,
          message: '请明确要推进哪个订单，例如「把 BG-2026-001 推进到生产中」或先查订单后说「把第一单改成生产中」。',
          warnings,
        })
      }
      const order = await getOrder(hit.id)
      if (!order) {
        return emptyReply({ intent: result.intent, engine, message: `未找到订单 ${hit.code}。`, warnings })
      }
      let nextStatus: OrderStatus | null = parseTargetOrderStatus(text)
      if (!nextStatus && /下一步/.test(text)) {
        const candidates = allowedOrderTransitions(order.status).filter((s) => s !== 'cancelled')
        if (candidates.length === 1) nextStatus = candidates[0]
      }
      const missing: string[] = []
      const fromLabel = ORDER_STATUS_LABELS[order.status] ?? order.status
      let nextLabel = '未识别目标状态'
      if (!nextStatus) {
        const legal = allowedOrderTransitions(order.status)
          .filter((s) => s !== 'cancelled')
          .map((s) => ORDER_STATUS_LABELS[s])
          .join(' / ')
        missing.push(legal ? `未识别目标状态，当前可推进至：${legal}` : '当前订单已处于终态，无法继续推进')
      } else {
        nextLabel = ORDER_STATUS_LABELS[nextStatus] ?? nextStatus
        if (!canTransitionOrderStatus(order.status, nextStatus)) {
          missing.push(`状态机不允许从「${fromLabel}」变更为「${nextLabel}」`)
        } else if (order.status === 'draft' && nextStatus === 'confirmed') {
          if (order.subContractCount <= 0) {
            missing.push('草稿订单须先拆单（至少 1 个子合同）才能确认/待排产')
          } else if (order.allocations.some((a) => a.unallocatedQuantity > 0)) {
            missing.push('订单仍有未分配配件，需先完成拆单分配')
          }
        }
      }
      const proposal: AiActionProposal = {
        type: 'advance_order_status',
        title: `推进订单状态 · ${order.code}`,
        summary: `将订单 ${order.code}（${order.title}）状态变更为「${nextLabel}」`,
        diff: [
          { label: '订单', before: null, after: `${order.code} · ${order.title}` },
          { label: '客户', before: null, after: order.customerName },
          { label: '订单状态', before: fromLabel, after: nextLabel },
        ],
        adminOnly: false,
        missing,
        payload:
          missing.length === 0 && nextStatus
            ? {
                orderId: order.id,
                orderCode: order.code,
                orderTitle: order.title,
                fromStatus: order.status,
                nextStatus,
              }
            : null,
      }
      return emptyReply({
        intent: result.intent,
        engine,
        message:
          missing.length === 0
            ? `已准备推进订单 ${order.code} 状态，请核对下方确认卡并点「允许」执行。`
            : `暂时无法推进 ${order.code}，原因已列在下方确认卡中：`,
        actionProposal: proposal,
        links: [{ href: `/orders/${order.id}`, label: `查看 ${order.code}` }],
        warnings,
      })
    }

    case 'create_shipment': {
      emit('plan_shipment', '正在核对未发余量与 BOM 配件装箱比例…')
      const ref = result.orderRef ?? parseOrderReference(text, input.context?.lastOrders ?? [])
      const hit = await resolveTargetOrderId(ref)
      if (!hit) {
        return emptyReply({
          intent: result.intent,
          engine,
          message: '请指定要发货的订单号（如「给 BG-2026-001 发 500 套，海运」），或先查列表后说「给第一单发 500 套」。',
          warnings,
        })
      }
      const order = await getOrder(hit.id)
      if (!order) {
        return emptyReply({ intent: result.intent, engine, message: `未找到订单 ${hit.code}。`, warnings })
      }
      const params = parseShipmentParams(text, today)
      const remainingSets = Math.max(0, order.totalSets - order.shippedSets)
      const shipSets = params.sets ?? (remainingSets > 0 ? remainingSets : order.totalSets)
      const missing: string[] = []
      if (!ORDER_STATUSES_ALLOW_SHIPMENT.has(order.status)) {
        missing.push(
          `当前状态为「${ORDER_STATUS_LABELS[order.status]}」，须先推进至「已入库/部分入库待发货」才允许发货`,
        )
      }
      const allocations = await getUnshippedAllocations(order.id)
      const items = computeShipmentItemsForSets(allocations, order.totalSets, shipSets)
      if (items.length === 0 && missing.length === 0) {
        missing.push('该订单已无未发货配件余量')
      }
      const afterShipped = Math.min(order.totalSets, order.shippedSets + shipSets)
      const proposal: AiActionProposal = {
        type: 'create_shipment',
        title: `登记分批发货 · ${order.code}`,
        summary: `为 ${order.code}（${order.title}）登记发货 ${shipSets.toLocaleString()} 套${params.carrier ? `（${params.carrier}）` : ''}`,
        diff: [
          { label: '订单', before: null, after: `${order.code} · ${order.customerName}` },
          {
            label: '已发套数',
            before: `${order.shippedSets.toLocaleString()} / ${order.totalSets.toLocaleString()} 套`,
            after: `${afterShipped.toLocaleString()} / ${order.totalSets.toLocaleString()} 套（本次 +${shipSets.toLocaleString()}）`,
          },
          {
            label: '物流与日期',
            before: null,
            after: [params.carrier ?? '未填承运商', params.trackingNo ? `单号 ${params.trackingNo}` : null, params.shipDate]
              .filter(Boolean)
              .join(' · '),
          },
          {
            label: '装箱配件',
            before: null,
            after: items.length > 0 ? items.map((i) => i.alias).join('，') : '无可发配件',
          },
        ],
        adminOnly: false,
        missing,
        payload:
          missing.length === 0
            ? {
                orderId: order.id,
                orderCode: order.code,
                orderTitle: order.title,
                sets: shipSets,
                carrier: params.carrier,
                trackingNo: params.trackingNo,
                shipDate: params.shipDate,
                notes: '手机/AI助手授权登记发货',
                items,
              }
            : null,
      }
      return emptyReply({
        intent: result.intent,
        engine,
        message:
          missing.length === 0
            ? `已核算出 ${order.code} 的分批发货清单，请核对后点「允许」登记。`
            : `暂无法登记 ${order.code} 发货：`,
        actionProposal: proposal,
        links: [{ href: `/orders/${order.id}`, label: `查看 ${order.code}` }],
        warnings,
      })
    }

    case 'record_payment': {
      emit('plan_payment', '正在匹配往来单位并校验收付款要素…')
      const params = parsePaymentParams(text, today)
      const missing: string[] = []
      if (!params.direction) missing.push('未明确是收款还是付款')
      if (!params.amountCents || params.amountCents <= 0) missing.push('未识别到有效金额')

      let partyId: string | null = null
      let partyName = params.partyHint || '未识别'
      if (params.direction && params.partyHint) {
        const hint = params.partyHint.toLowerCase()
        if (params.direction === 'in') {
          const rows = (
            await query<{ id: string; name: string }>(
              `SELECT id, name FROM erp.customers WHERE active = true`,
            )
          ).rows
          const hit = rows.find((r) => r.name.toLowerCase().includes(hint) || hint.includes(r.name.toLowerCase()))
          if (hit) {
            partyId = hit.id
            partyName = hit.name
          }
        } else {
          const rows = (
            await query<{ id: string; name: string }>(
              `SELECT id, name FROM erp.suppliers WHERE active = true`,
            )
          ).rows
          const hit = rows.find((r) => r.name.toLowerCase().includes(hint) || hint.includes(r.name.toLowerCase()))
          if (hit) {
            partyId = hit.id
            partyName = hit.name
          }
        }
      }
      if (!partyId) {
        missing.push(
          params.direction === 'out' ? '未匹配到已有供应商' : '未匹配到已有客户',
        )
      }

      const ref = result.orderRef ?? parseOrderReference(text, input.context?.lastOrders ?? [])
      const orderHit = params.direction === 'in' ? await resolveTargetOrderId(ref) : null
      const dirLabel = params.direction === 'out' ? '付款（支出）' : '收款（入账）'
      const amtLabel = params.amountCents ? formatMoneyCents(params.amountCents, params.currency) : '未填金额'

      const proposal: AiActionProposal = {
        type: 'record_payment',
        title: `登记${dirLabel}`,
        summary: `${dirLabel} · ${partyName} · ${amtLabel}`,
        diff: [
          { label: '类型', before: null, after: dirLabel },
          { label: params.direction === 'out' ? '供应商' : '客户', before: null, after: partyName },
          { label: '金额', before: null, after: amtLabel },
          { label: '日期与方式', before: null, after: `${params.paidOn} · ${params.method}` },
          ...(orderHit ? [{ label: '关联核销订单', before: null, after: orderHit.code }] : []),
        ],
        adminOnly: true,
        missing,
        payload:
          missing.length === 0 && params.direction && params.amountCents && partyId
            ? {
                direction: params.direction,
                customerId: params.direction === 'in' ? partyId : null,
                supplierId: params.direction === 'out' ? partyId : null,
                partyName,
                amountCents: params.amountCents,
                currency: params.currency,
                paidOn: params.paidOn,
                method: params.method,
                note: '手机/AI助手授权登记',
                allocateOrderId: orderHit?.id ?? null,
                allocateOrderCode: orderHit?.code ?? null,
              }
            : null,
      }
      return emptyReply({
        intent: result.intent,
        engine,
        message:
          missing.length === 0
            ? `已生成${dirLabel}确认卡（${partyName} ${amtLabel}），请核对后点「允许」入账。`
            : `收付款要素尚不完整：`,
        actionProposal: proposal,
        links: [{ href: '/finance', label: '去应收应付对账' }],
        warnings,
      })
    }

    case 'die_query': {
      emit('die_query', '正在查已有刀模…')
      const size = parseCardSizeInput(text)
      if (!size) {
        return emptyReply({
          intent: result.intent,
          engine,
          message: '请带上卡牌尺寸问我，例如「63x88有刀模吗」（单位 mm）。',
          links: [{ href: '/card-dies', label: '打开已有刀模' }],
          warnings,
        })
      }
      const { result: match, migrated } = await matchCardDies(size)
      const lines = describeDieMatch(match)
      return emptyReply({
        intent: result.intent,
        engine,
        message: lines[0] ?? '',
        summaryLines: lines.slice(1),
        links: [{ href: '/card-dies', label: '打开已有刀模' }],
        warnings: migrated ? warnings : [...warnings, '刀模表还没迁移（0039），当前按种子清单查询'],
      })
    }

    case 'navigate': {
      return emptyReply({
        intent: result.intent,
        engine,
        message: `为你打开「${result.navLabel}」。`,
        navHref: result.navHref,
        navLabel: result.navLabel,
        links: result.navHref ? [{ href: result.navHref, label: `打开${result.navLabel}` }] : [],
        warnings,
      })
    }

    default:
      return emptyReply({
        intent: 'unknown',
        engine,
        message: '我没理解这句。可以试试下面的说法，或换个更具体的问法（带客户名、订单号、时间或状态）。',
        examples: ASSISTANT_EXAMPLES,
        warnings,
      })
  }
}


/** 全局入口包装：所有回复带服务端复核后的上下文标签 */
export async function runDashboardAssistant(
  input: Parameters<typeof runDashboardAssistantInner>[0],
): Promise<AssistantReply> {
  const reply = await runDashboardAssistantInner(input)
  if (reply.contextLabels.length === 0 && input.context?.pageContext) {
    reply.contextLabels = await resolveContextLabels(input.context.pageContext)
  }
  return reply
}
