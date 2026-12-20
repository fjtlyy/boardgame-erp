'use server'

import { query } from '@/lib/db'
import {
  validateOrderDraft,
  type OrderValidationInput,
  type OrderValidationResult,
  type ValidationIssue,
} from '@/lib/order-validation'
import { normalizeProductName } from '@/lib/product-identity'

import { requireUser } from './auth'
import { listCardDies } from './card-dies'
import { listCustomerProducts } from './products'

export type ValidateOrderRequest = {
  customerId: string
  orderId?: string | null
  currency?: string | null
  totalAmount?: number | null
  expectedShipDate?: string | null
  components: OrderValidationInput['components']
  selectedComponentIds?: string[]
  /** 是否调用模型补充提示（默认开；未配置自动降级规则+历史） */
  useModel?: boolean
}

async function historyUnitPrices(req: ValidateOrderRequest): Promise<number[]> {
  const r = await query<{ total_amount: string; components: unknown }>(
    `SELECT total_amount::text AS total_amount, components FROM erp.orders
     WHERE customer_id = $1 AND currency = $2 AND total_amount > 0
       AND status <> 'cancelled' AND ($3::uuid IS NULL OR id <> $3)
     ORDER BY created_at DESC LIMIT 50`,
    [req.customerId, req.currency ?? 'USD', req.orderId ?? null],
  ).catch(() => ({ rows: [] as Array<{ total_amount: string; components: unknown }> }))
  const prices: number[] = []
  for (const row of r.rows) {
    const items = (row.components as { items?: Array<Record<string, unknown>> })?.items ?? []
    const groups = new Map<string, number>()
    for (const it of items) {
      const sets = Number(it.productSets)
      if (sets > 0) groups.set(String(it.productGroup ?? it.productName ?? ''), sets)
    }
    const totalSets = [...groups.values()].reduce((a, b) => a + b, 0)
    if (totalSets > 0) prices.push(Number(row.total_amount) / totalSets)
  }
  return prices
}

/** 模型补充提示：只发规格摘要（无客户名/标题），结果一律黄级 AI推测，不阻断。 */
async function modelIssues(req: ValidateOrderRequest, base: OrderValidationResult): Promise<ValidationIssue[]> {
  const baseUrl = process.env.LLM_API_BASE_URL?.trim()
  const model = process.env.LLM_MODEL?.trim()
  if (!baseUrl || !model) return []
  const summary = req.components.map((c) => ({
    game: c.productName, type: c.type, alias: c.alias, sets: c.productSets,
    size: c.values.sizeMm ?? c.values.outerSizeMm, quantity: c.values.quantity,
    paper: c.values.paperType, back: c.values.cardBackMode,
  }))
  try {
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(process.env.LLM_API_KEY ? { Authorization: `Bearer ${process.env.LLM_API_KEY}` } : {}),
      },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        model, temperature: 0,
        messages: [
          { role: 'system', content: '你是桌游印刷订单校验员。只输出JSON数组，每项{"scope":string,"message":string,"basis":string,"suggestion":string}。只报规格/数量明显异常（如尺寸与张数不匹配、规格自相矛盾），已报问题不要重复，无异常输出[]。不要编造历史数据。' },
          { role: 'user', content: JSON.stringify({ components: summary, knownIssues: base.issues.map((i) => i.message) }) },
        ],
      }),
    })
    if (!res.ok) return []
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> }
    const text = data.choices?.[0]?.message?.content ?? '[]'
    const parsed = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1)) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.slice(0, 5).flatMap((x, i) => {
      const o = x as Record<string, unknown>
      if (typeof o.message !== 'string' || !o.message.trim()) return []
      return [{
        level: 'yellow' as const, code: `ai-${i}`, scope: String(o.scope ?? 'AI校验'),
        message: o.message, basis: String(o.basis ?? '模型根据规格摘要判断'),
        suggestion: typeof o.suggestion === 'string' ? o.suggestion : undefined,
        source: 'AI推测' as const,
      }]
    })
  } catch {
    return []
  }
}

export async function validateOrderDraftAction(
  req: ValidateOrderRequest,
): Promise<OrderValidationResult & { modelUsed: boolean }> {
  const user = await requireUser()
  const names = [...new Set(req.components.map((c) => c.productName).filter(Boolean) as string[])]
  const [products, dies, unitPrices] = await Promise.all([
    names.length
      ? listCustomerProducts({ customerId: req.customerId, normalizedNames: names.map(normalizeProductName) }).catch(() => [])
      : Promise.resolve([]),
    listCardDies().then((r) => r.dies).catch(() => []),
    user.role === 'admin' ? historyUnitPrices(req) : Promise.resolve([]),
  ])
  const result = validateOrderDraft({
    currency: req.currency, totalAmount: req.totalAmount, expectedShipDate: req.expectedShipDate,
    components: req.components, selectedComponentIds: req.selectedComponentIds,
    dies, historyUnitPrices: unitPrices,
    historyProducts: products.map((p) => ({
      name: p.name,
      sourceLabel: p.sourceSampleCode ? `打样单 ${p.sourceSampleCode}` : p.sourceOrderCode ? `历史订单 ${p.sourceOrderCode}` : null,
      components: p.components.map((c) => ({ type: c.accessoryCode, alias: c.alias, values: c.values })),
    })),
  })
  const extra = req.useModel === false ? [] : await modelIssues(req, result)
  const issues = [...result.issues, ...extra]
  const level = issues.some((i) => i.level === 'red') ? 'red' : issues.length ? 'yellow' : 'green'
  return {
    ...result, issues, level, modelUsed: extra.length > 0,
    summary: level === 'green' ? result.summary
      : level === 'red' ? `有 ${issues.filter((i) => i.level === 'red').length} 项必须修正后才能保存`
      : `有 ${issues.length} 项异常提醒，确认无误后可保存`,
  }
}
