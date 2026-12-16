import 'server-only'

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
import { ORDER_STATUS_LABELS } from '@/lib/order-status-workflow'
import { logServerError } from '@/lib/server-errors'
import { desensitizeForLlm, type SmartParseResult } from '@/lib/smart-order-entry'

import { loadArApAlerts, todayShanghai } from './ar-ap'
import { getCurrentUser } from './auth'
import { getDashboardData } from './dashboard'
import { listOrders } from './orders'
import { parseSmartOrderEntry } from './smart-order-entry'
import { loadTaxRebateAlerts } from './tax-rebate'

/**
 * 控制台 AI 助手服务端执行层。
 * 规则意图优先；识别不了且配置了 LLM 时模型只做意图分类（脱敏+结构化校验）；
 * 未配置降级规则并明示。查询只读；建单只生成草稿预填，绝不直接保存；
 * 利润/应收应付/退税仅管理员，服务端复核权限不信任客户端。
 */

export type AssistantOrderCard = {
  id: string
  code: string
  title: string
  customerName: string
  statusLabel: string
  expectedShipDate: string | null
  totalSets: number
  shippedSets: number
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
  /** 建单草稿：客户端存 sessionStorage 后跳新建订单确认，服务端不落库 */
  draft: SmartParseResult | null
  /** 导航目标 */
  navHref: string | null
  navLabel: string | null
  /** 摘要卡片行（财务/退税/发票/交期） */
  summaryLines: string[]
  /** 入口链接 */
  links: Array<{ href: string; label: string }>
  examples: readonly string[]
  warnings: string[]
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
    navHref: null,
    navLabel: null,
    summaryLines: [],
    links: [],
    examples: [],
    warnings: [],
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
  const { text: safeText } = desensitizeForLlm(text, {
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
            '你是桌游印刷 ERP 控制台助手的意图分类器。只输出 JSON：{"intent":"create_order|query_orders|finance_query|tax_rebate_query|invoice_query|delivery_query|navigate|unknown","keyword":string|null,"navLabel":string|null,"quantityKind":"sets|cardsPerSet|amount"|null,"minQuantity":number|null,"maxQuantity":number|null,"countOnly":boolean}。字段对齐：sets=订单总套数(orders total_sets)，cardsPerSet=单套卡牌张数(components 中 type=card 的 values.quantity)，amount=订单金额(total_amount)。超过20张 => quantityKind=cardsPerSet,minQuantity=21；不少于/以上含本数，少于/以下按语义换算整数区间。统计问法 countOnly=true。keyword 只抽原文出现的客户名/游戏名/订单号并去掉所有/全部/名下/客户/相关/有关等停用词，没有填 null，绝不编造数值。',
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
  return intentFromLlm(JSON.parse(content), text, today)
}

export async function runDashboardAssistant(input: {
  text: string
  context?: AssistantContext | null
}): Promise<AssistantReply> {
  const user = await getCurrentUser()
  if (!user) throw new Error('UNAUTHORIZED')
  const isAdmin = user.role === 'admin'
  const text = input.text.trim().slice(0, 20_000)
  const today = todayShanghai()

  let result = classifyIntent(text, today, input.context ?? { lastOrderFilter: null })
  let engine: 'rule' | 'llm' = 'rule'
  const warnings: string[] = []

  if (result.intent === 'unknown' || result.needsLlm) {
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

  const denial = assistantPermissionDenial(result.intent, result.financeKind, isAdmin)
  if (denial) {
    return emptyReply({ intent: result.intent, engine, message: denial, warnings })
  }

  switch (result.intent) {
    case 'create_order': {
      // 复用智能录入解析（规则打底+LLM+历史补全），只生成草稿不保存
      const draft = await parseSmartOrderEntry({ text })
      const f = draft.fields
      const productSummary = (draft.products?.length ? draft.products : draft.product ? [draft.product] : [])
        .map((prod) => {
          const comps = prod.components
            .map((c) => {
              const v = c.values
              const bits = [
                c.alias ?? c.type,
                typeof v.sizeMm === 'string' ? v.sizeMm : null,
                typeof v.outerSizeMm === 'string' ? v.outerSizeMm : null,
                typeof v.quantity === 'number' ? `×${v.quantity}` : null,
              ].filter(Boolean)
              return bits.join(' ')
            })
            .join(' + ')
          return `${prod.name ?? '未命名商品'} ${prod.sets.toLocaleString()} 套${comps ? `（${comps}）` : ''}`
        })
        .join('；')
      const parts = [
        f.customerNameHint ? `客户 ${f.customerNameHint}` : '客户未识别',
        productSummary || null,
        f.expectedShipDate ? `预计出货 ${f.expectedShipDate}` : null,
        draft.historyOrderCode ? `缺失规格参考历史订单 ${draft.historyOrderCode}` : null,
      ].filter(Boolean)
      return emptyReply({
        intent: result.intent,
        engine: draft.engine === 'llm' ? 'llm' : engine,
        message: `已生成订单草稿（${parts.join('，')}）。草稿尚未保存，点「去确认」核对字段后手动保存。`,
        draft,
        links: [{ href: '/orders/new', label: '去新建订单确认' }],
        warnings: [...warnings, ...draft.warnings],
      })
    }
    case 'query_orders': {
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
        minSets: filter.quantityKind==='sets' ? filter.minQuantity ?? undefined : undefined,
        maxSets: filter.quantityKind==='sets' ? filter.maxQuantity ?? undefined : undefined,
        minCardsPerSet: filter.quantityKind==='cardsPerSet' ? filter.minQuantity ?? undefined : undefined,
        maxCardsPerSet: filter.quantityKind==='cardsPerSet' ? filter.maxQuantity ?? undefined : undefined,
        minAmount: filter.quantityKind==='amount' ? filter.minQuantity ?? undefined : undefined,
        maxAmount: filter.quantityKind==='amount' ? filter.maxQuantity ?? undefined : undefined,
      })
      const inRange = orders.filter((o) => {
        const created = o.createdAt.slice(0, 10)
        if (filter.createdFrom && created < filter.createdFrom) return false
        if (filter.createdTo && created > filter.createdTo) return false
        return true
      })
      const cards = inRange.slice(0, 10).map((o) => ({
        id: o.id,
        code: o.code,
        title: o.title,
        customerName: o.customerName,
        statusLabel: ORDER_STATUS_LABELS[o.status] ?? o.status,
        expectedShipDate: o.expectedShipDate,
        totalSets: o.totalSets,
        shippedSets: o.shippedSets,
        href: `/orders/${o.id}`,
      }))
      return emptyReply({
        intent: result.intent,
        engine,
        message:
          inRange.length === 0
            ? '没有符合条件的订单。可以换个说法，或去掉部分条件再查。'
            : filter.countOnly
              ? `符合条件的订单共 ${inRange.length} 个${inRange.length > cards.length ? `，先列最靠前的 ${cards.length} 个` : ''}。`
              : `找到 ${inRange.length} 个订单${inRange.length > cards.length ? `，先列最靠前的 ${cards.length} 个` : ''}。可以追问「其中未发货的」。`,
        filterLabels: filter.labels,
        orders: cards,
        orderTotal: inRange.length,
        orderFilter: filter,
        links: [{ href: '/orders', label: '去订单列表' }],
        warnings,
      })
    }
    case 'delivery_query': {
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
        return emptyReply({
          intent: result.intent,
          engine,
          message: '利润按订单在报价与利润页汇总（收入减子合同/发票/运费成本，防重复计），点入口查看明细与报表。',
          links: [{ href: '/quotes', label: '去报价与利润' }],
          warnings,
        })
      }
      try {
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
        message: '我没理解这句。可以试试下面的说法，或换个更具体的问法（带客户名、游戏名、时间或状态）。',
        examples: ASSISTANT_EXAMPLES,
        warnings,
      })
  }
}
