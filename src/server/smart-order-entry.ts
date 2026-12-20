'use server'

import { query } from '@/lib/db'
import { logServerError } from '@/lib/server-errors'
import {
  buildProductsDraft,
  smartSpecsExplicit,
  desensitizeForLlm,
  mergeLlmOutput,
  parseOrderTextByRules,
  rankHistoryProducts,
  resolveProductHistoryContext,
  type SmartHistoryContext,
  resolveGameNameMatch,
  type AliasEntry,
  type CustomerRef,
  type GameNameMatch,
  type HistoryCandidate,
  type HistoryComponent,
  type HistoryProductCard,
  type SmartParseResult,
} from '@/lib/smart-order-entry'

import { normalizeProductName } from '@/lib/product-identity'

import { requireUser } from './auth'
import { findHistoryOrderIdsByProductNames } from './order-projection'
import { listCustomerProducts } from './products'

/**
 * 智能订单录入服务端编排：历史商品检索、别名学习、一句话录入解析。
 * 一句话录入：规则解析打底 → 配置了 LLM 时调模型补全（脱敏后发送）→
 * 防编造校验 → 历史同类商品补全缺失规格。只预填不保存。
 */

async function listAliases(): Promise<AliasEntry[]> {
  const r = await query<{
    kind: 'product' | 'customer'
    alias: string
    target: string
    customer_id: string | null
    usage_count: number
  }>(`SELECT kind, alias, target, customer_id, usage_count FROM erp.aliases`)
  return r.rows.map((row) => ({
    kind: row.kind,
    alias: row.alias,
    target: row.target,
    customerId: row.customer_id,
    usageCount: row.usage_count,
  }))
}

type OrderBomItem = {
  type?: string
  kindCode?: string | null
  alias?: string | null
  values?: Record<string, unknown>
  productGroup?: string | null
  productName?: string | null
  productSets?: number | null
}

/**
 * 商品库候选（erp.products，迁移 0046）：同客户商品身份整套部件，
 * AI 建单引用第一来源；未命中再走历史订单、参照产品。迁移未跑时
 * 表不存在则降级为空，不阻断建单（部署顺序：先迁移回填再上代码）。
 */
async function fetchProductCandidates(
  customerId: string,
  names: string[],
): Promise<HistoryCandidate[]> {
  const normalized = [...new Set(names.map(normalizeProductName).filter(Boolean))]
  if (normalized.length === 0) return []
  try {
    const products = await listCustomerProducts({ customerId, normalizedNames: normalized })
    return products.map((prod) => ({
      productName: prod.name,
      orderId: prod.sourceOrderId ?? `product:${prod.id}`,
      orderCode: prod.sourceSampleCode ? `${prod.sourceSampleCode}${prod.sourceSampleRevision?` 第${prod.sourceSampleRevision}版确认版`:''}` : prod.sourceOrderCode ?? '商品库',
      orderTitle: prod.name,
      orderDate: new Date(prod.lastUsedAt).toISOString().slice(0, 10),
      customerId: prod.customerId,
      customerName: prod.customerName,
      sameCustomer: true,
      sets: null,
      currency: '',
      totalAmount: null,
      components: prod.components.map((c) => ({
        type: c.accessoryCode,
        kindCode: c.kindCode,
        alias:
          c.alias ?? (typeof c.values?.alias === 'string' ? c.values.alias : null),
        values: c.values ?? {},
      })),
      source: (prod.sourceSampleCode ? 'sample' : 'product') as 'sample'|'product',
      productId: prod.id,
    }))
  } catch (e) {
    logServerError('fetchProductCandidates（商品库不可用，降级历史订单）', e)
    return []
  }
}

/** 把历史订单 BOM 按商品组拆成候选卡片（散件自成一组） */
function escapeLike(v: string): string {
  return v.replace(/[\\%_]/g, '\\$&')
}

/**
 * 历史候选定向查询（第 6 批）：不再固定拉最近数百单完整 BOM。
 * - 给商品名：按归一化 productName 精确/互含定向查（同客户限定），
 *   旧商品再老也能查到，不被 500 单截断静默漏掉；
 * - 给关键词：标题/订单号/客户/BOM 文本命中定向查；
 * - 无关键词有客户：只取该客户最近 100 单（复购卡片）；
 * - 都没有：不拉全库，返回空。
 * 商品库（erp.products）仍是第一来源，本函数只做历史兜底。
 */
async function fetchHistoryCandidates(
  customerId?: string | null,
  opts: { names?: string[]; keyword?: string } = {},
): Promise<HistoryCandidate[]> {
  const names = [...new Set((opts.names ?? []).map(normalizeProductName).filter(Boolean))].slice(0, 20)
  const keyword = (opts.keyword ?? '').trim()
  const params: unknown[] = []
  const P = (v: unknown) => { params.push(v); return `$${params.length}` }
  const where: string[] = []
  let limit = 100
  if (names.length > 0) {
    // 第 7 批：优先按订单行投影 product_id/归一化名定向查单（改名后
    // 旧名经别名落 product_id 仍可认领）；投影未迁移才回退 JSON 扫描。
    const projectionIds = await findHistoryOrderIdsByProductNames(customerId, names, 200)
    if (projectionIds !== null) {
      if (projectionIds.length === 0) return []
      where.push(`o.id = ANY(${P(projectionIds)}::uuid[])`)
      limit = 200
    } else {
    if (customerId) where.push(`o.customer_id = ${P(customerId)}`)
    const conds = names.map((n) => {
      const exact = P(n)
      const like = P(`%${escapeLike(n)}%`)
      return `(erp.normalize_product_name(it->>'productName') = ${exact}
        OR erp.normalize_product_name(it->>'productName') LIKE ${like} ESCAPE '\\'
        OR ${exact} LIKE '%' || erp.normalize_product_name(it->>'productName') || '%')`
    })
    where.push(`EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(o.components->'items','[]'::jsonb)) it
      WHERE erp.normalize_product_name(it->>'productName') <> '' AND (${conds.join(' OR ')}))`)
    limit = 200
    }
  } else if (keyword) {
    const tokens = keyword.split(/[\s,，、;；]+/).map((t) => t.trim()).filter(Boolean).slice(0, 6)
    for (const token of tokens) {
      const like = P(`%${escapeLike(token)}%`)
      where.push(`(o.code ILIKE ${like} ESCAPE '\\' OR o.title ILIKE ${like} ESCAPE '\\'
        OR c.name ILIKE ${like} ESCAPE '\\' OR o.components::text ILIKE ${like} ESCAPE '\\')`)
    }
    limit = 200
  } else if (customerId) {
    where.push(`o.customer_id = ${P(customerId)}`)
    limit = 100
  } else {
    return []
  }
  const r = await query<{
    id: string
    code: string
    title: string
    customer_id: string
    customer_name: string
    currency: string
    total_amount: string | null
    created_at: string
    components: { items?: OrderBomItem[] } | null
  }>(
    `SELECT o.id, o.code, o.title, o.customer_id, c.name AS customer_name,
            o.currency, o.total_amount, o.created_at, o.components
     FROM erp.orders o
     JOIN erp.customers c ON c.id = o.customer_id
     WHERE ${where.join(' AND ')}
     ORDER BY (o.customer_id = ${P(customerId ?? null)}) DESC, o.created_at DESC, o.id DESC
     LIMIT ${limit}`,
    params,
  )

  const candidates: HistoryCandidate[] = []
  for (const row of r.rows) {
    const items = Array.isArray(row.components?.items) ? row.components.items : []
    const groups = new Map<string, OrderBomItem[]>()
    items.forEach((it, i) => {
      const key = it.productGroup || `__solo__:${i}`
      const arr = groups.get(key) ?? []
      arr.push(it)
      groups.set(key, arr)
    })
    for (const groupItems of groups.values()) {
      const first = groupItems[0]
      const components: HistoryComponent[] = groupItems.map((it) => ({
        type: it.type ?? 'custom',
        kindCode: it.kindCode ?? undefined,
        alias: it.alias ?? (typeof it.values?.alias === 'string' ? it.values.alias : null),
        values: it.values ?? {},
      }))
      candidates.push({
        productName: first.productName ?? null,
        orderId: row.id,
        orderCode: row.code,
        orderTitle: row.title,
        orderDate: new Date(row.created_at).toISOString().slice(0, 10),
        customerId: row.customer_id,
        customerName: row.customer_name,
        sameCustomer: !!customerId && row.customer_id === customerId,
        sets: typeof first.productSets === 'number' ? first.productSets : null,
        currency: row.currency,
        totalAmount: row.total_amount === null ? null : Number(row.total_amount),
        components,
      })
    }
  }
  return candidates
}

export async function searchHistoryProducts(input: {
  customerId?: string | null
  keyword?: string
  limit?: number
}): Promise<HistoryProductCard[]> {
  await requireUser()
  const keyword = (input.keyword ?? '').trim()
  const [candidates, aliases, usageRows] = await Promise.all([
    fetchHistoryCandidates(input.customerId, { keyword }),
    listAliases(),
    query<{ name: string; usage_count: number }>(
      `SELECT name, MAX(usage_count) AS usage_count FROM erp.products WHERE active GROUP BY name`,
    ),
  ])
  const usageByProductName = new Map(usageRows.rows.map((r) => [r.name, r.usage_count]))

  // 无关键词：只展示所选客户最近商品（复购零输入）；未选客户则不展示
  const pool =
    !keyword && input.customerId
      ? candidates.filter((c) => c.customerId === input.customerId)
      : candidates
  return rankHistoryProducts(pool, {
    customerId: input.customerId,
    keyword,
    aliases,
    usageByProductName,
    limit: input.limit ?? (keyword ? 10 : 5),
  })
}

/**
 * 游戏名自动加载查询：只填名称即可，不要求先选客户。
 * 商品库（选客户时）与历史订单商品为来源；product_templates 已退役
 * （第 4 批），不再有通用模板兜底串客户。选了客户则该客户优先。
 */
export async function lookupGameName(input: {
  name: string
  customerId?: string | null
}): Promise<GameNameMatch> {
  await requireUser()
  const name = input.name.trim()
  if (!name) return { kind: 'none', autoLoad: null, candidates: [] }

  const aliasesForLookup = await listAliases()
  const aliasTargetNames = aliasesForLookup
    .filter(
      (a) =>
        a.kind === 'product' &&
        (a.customerId === null || a.customerId === input.customerId) &&
        normalizeProductName(a.alias) === normalizeProductName(name),
    )
    .map((a) => a.target)
  const [productCandidates, history, aliases] = await Promise.all([
    input.customerId
      ? fetchProductCandidates(input.customerId, [name, ...aliasTargetNames])
      : Promise.resolve([] as HistoryCandidate[]),
    fetchHistoryCandidates(input.customerId, { names: [name, ...aliasTargetNames] }),
    Promise.resolve(aliasesForLookup),
  ])

  return resolveGameNameMatch([...productCandidates, ...history], {
    name,
    customerId: input.customerId,
    aliases,
  })
}

/** 记住叫法：把用户输入的词记为产品别名，指向带入的商品名 */
export async function rememberProductAlias(input: {
  alias: string
  target: string
  customerId?: string | null
}): Promise<{ ok: boolean }> {
  const user = await requireUser()
  const alias = input.alias.trim()
  const target = input.target.trim()
  if (!alias || !target || alias.toLowerCase() === target.toLowerCase()) return { ok: false }
  if (input.customerId) {
    await query(
      `INSERT INTO erp.aliases (kind, alias, target, customer_id, created_by)
       VALUES ('product', $1, $2, $3, $4)
       ON CONFLICT (customer_id, kind, alias) WHERE customer_id IS NOT NULL
       DO UPDATE SET target = EXCLUDED.target, usage_count = erp.aliases.usage_count + 1`,
      [alias, target, input.customerId, user.id],
    )
  } else {
    await query(
      `INSERT INTO erp.aliases (kind, alias, target, created_by)
       VALUES ('product', $1, $2, $3)
       ON CONFLICT (kind, alias) WHERE customer_id IS NULL
       DO UPDATE SET target = EXCLUDED.target, usage_count = erp.aliases.usage_count + 1`,
      [alias, target, user.id],
    )
  }
  return { ok: true }
}

// ─── 一句话录入 ───────────────────────────────────────────────────────────────

type LlmConfig = { baseUrl: string; apiKey: string; model: string; sendAmounts: boolean }

function llmConfigFromEnv(): LlmConfig | null {
  const baseUrl = process.env.LLM_API_BASE_URL?.trim()
  const model = process.env.LLM_MODEL?.trim()
  if (!baseUrl || !model) return null
  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    // 本地 Ollama 等可不设 key；云 API 必须设
    apiKey: process.env.LLM_API_KEY?.trim() ?? '',
    model,
    sendAmounts: process.env.LLM_SEND_AMOUNTS === '1',
  }
}

const LLM_SYSTEM_PROMPT = `你是桌游/卡牌印刷 ERP 的订单信息抽取助手。从用户文本（一句话、合同或邮件片段）中抽取订单字段，只输出 JSON，不要解释。
结构：{"customerName":string|null,"title":string|null,"referenceProductName":string|null,"poNumber":string|null,"currency":string|null,"totalAmount":number|null,"expectedShipDate":"YYYY-MM-DD"|null,"products":[{"name":string,"sets":number|null,"card":{"quantity":number|null,"sizeMm":string|null,"paperType":string|null,"paperWeight":number|null,"colorMode":"4c-4c"|"4c-1c"|"4c-0c"|"1c-1c"|null,"finish":string|null,"roundedCorner":boolean|null,"cardBackMode":"same"|"different"|null},"box":{"boxType":string|null,"outerSizeMm":string|null,"finish":string|null,"outerPaper":string|null,"paperWeight":number|null,"remark":string|null},"manual":{"quantity":number|null,"sizeMm":string|null,"paperType":string|null,"paperWeight":number|null,"colorMode":string|null,"finish":string|null,"fold":string|null,"remark":string|null}}]}
多商品示例：原文说两个产品各1000套、共享盒子与卡牌尺寸、卡牌张数不同、都有说明书时，products 必须输出两个元素，共享规格复制到每个商品，差异张数分别填写，说明书填 manual，不要合并成一个商品。产品数量列表（如 OG 9,024 units Expansion: 7,080 units）逐个输出 products 及各自 sets。原文说「规格和 POP 一样」时把 POP 填 referenceProductName，规格字段填 null 不要猜，服务端会按该客户历史引用盒子/卡片/说明书完整规格。
商品 name 只填名称本身，不要带「游戏名称：」「分别叫」等标签或标点。盒子/卡牌/说明书规格按各自段落归属，不要把盒子尺寸填给卡牌。规则：只抽取原文明确出现的信息，原文没有的一律填 null，绝不猜测金额、数量、日期；客户名可能已被替换为「客户A」等代号，原样返回代号即可。`

async function callLlm(cfg: LlmConfig, desensitizedText: string): Promise<unknown> {
  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: cfg.model,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: LLM_SYSTEM_PROMPT },
        { role: 'user', content: desensitizedText },
      ],
    }),
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) throw new Error(`LLM HTTP ${res.status}`)
  const j = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>
  }
  const content = j.choices?.[0]?.message?.content ?? ''
  const jsonText = content.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  return JSON.parse(jsonText)
}

export async function parseSmartOrderEntry(input: {
  text: string
  customerId?: string | null
}): Promise<SmartParseResult> {
  await requireUser()
  const text = input.text.trim().slice(0, 20_000)
  const [customerRows, aliases] = await Promise.all([
    query<CustomerRef>(`SELECT id, code, name FROM erp.customers WHERE active = true`),
    listAliases(),
  ])
  const customers = customerRows.rows

  // 1) 规则解析打底（金额/数量/日期等关键字段本地提取）
  let { fields, sources, warnings } = parseOrderTextByRules(text, { customers, aliases })
  let engine: SmartParseResult['engine'] = 'rule'

  // 已选客户优先于文本匹配
  if (input.customerId) {
    const chosen = customers.find((c) => c.id === input.customerId)
    if (chosen) {
      fields.customerId = chosen.id
      fields.customerNameHint = chosen.name
      sources.customerId = '已选客户'
    }
  }

  // 2) 配置了模型则脱敏后调用，失败降级回规则结果
  const cfg = llmConfigFromEnv()
  if (cfg) {
    try {
      const { text: safeText } = desensitizeForLlm(text, {
        customers,
        aliases,
        sendAmounts: cfg.sendAmounts,
      })
      const llmRaw = await callLlm(cfg, safeText)
      const merged = mergeLlmOutput({ fields, sources, warnings }, llmRaw, text, customers, aliases)
      fields = merged.fields
      sources = merged.sources
      warnings = merged.warnings
      engine = 'llm'
    } catch (e) {
      logServerError('parseSmartOrderEntry LLM', e)
      warnings.push('AI 解析调用失败，已降级为规则解析')
    }
  } else {
    warnings.push('未配置大模型（LLM_API_BASE_URL/LLM_MODEL），当前为规则解析')
  }

  // 3) 历史引用：每产品先查自身历史（同客户精确同名整套部件），
  // 查不到才用参照产品（「规格和 POP 一样」）；明示规格优先、默认值最后。
  // 旧单商品无自身/参照命中时保留原同类补缺路径（含跨客户警告）。
  let context: SmartHistoryContext | null = null
  let legacy: HistoryProductCard | null = null
  const productNames = fields.products.map((p) => p.name ?? '').filter(Boolean)
  if (fields.customerId && (productNames.length > 0 || fields.referenceProductName)) {
    // 引用顺序：商品库（erp.products）→ 自身历史订单 → 参照产品（同样先查商品库）
    const [productCandidates, historyCandidates] = await Promise.all([
      fetchProductCandidates(fields.customerId, [
        ...productNames,
        ...(fields.referenceProductName ? [fields.referenceProductName] : []),
      ]),
      fetchHistoryCandidates(fields.customerId, {
        names: [
          ...productNames,
          ...(fields.referenceProductName ? [fields.referenceProductName] : []),
          ...aliases
            .filter((a) => a.kind === 'product' && (a.customerId === null || a.customerId === fields.customerId))
            .filter((a) =>
              [...productNames, fields.referenceProductName ?? ''].some(
                (n) => n && normalizeProductName(a.alias) === normalizeProductName(n),
              ),
            )
            .map((a) => a.target),
        ],
      }),
    ])
    const candidates = [...productCandidates, ...historyCandidates]
    const resolved = resolveProductHistoryContext(candidates, {
      customerId: fields.customerId,
      productNames,
      referenceName: fields.referenceProductName,
      aliases,
    })
    context = resolved.context
    warnings.push(...resolved.warnings)
  } else if (fields.referenceProductName) {
    warnings.push(
      `已识别参照产品「${fields.referenceProductName}」，但未识别到客户，无法引用该客户历史规格，请先选择客户`,
    )
  }

  const hasResolvedHistory =
    !!context?.reference ||
    Object.values(context?.ownByProductName ?? {}).some(Boolean)
  const keyword = fields.productName ?? ''
  const genericName = !keyword || ['卡牌', '桌游'].includes(keyword)
  if (!hasResolvedHistory && !smartSpecsExplicit(fields) && fields.products.length <= 1 && (keyword || fields.customerId)) {
    const cards = await searchHistoryProducts({
      customerId: fields.customerId,
      keyword,
      limit: 5,
    })
    legacy =
      cards.find((c) => c.sameCustomer) ?? (!genericName ? (cards[0] ?? null) : null)
    if (legacy) context = { ...(context ?? {}), legacy }
  }

  const { products, sources: finalSources, usedHistory, historySources, warnings: buildWarnings } =
    buildProductsDraft(fields, sources, context)
  warnings.push(...buildWarnings)
  if (legacy && usedHistory && !legacy.sameCustomer) {
    warnings.push(`缺失规格参考了其他客户的历史订单 ${legacy.orderCode}，请核对是否适用`)
  }
  const staleCodes = [...new Set(historySources.filter((h) => h.stale).map((h) => h.orderCode))]
  for (const code of staleCodes) {
    warnings.push(`历史订单 ${code} 超过 6 个月，规格/价格可能已变动，金额未带入请确认`)
  }
  if (legacy && usedHistory && legacy.stale && !staleCodes.includes(legacy.orderCode)) {
    warnings.push(`历史订单 ${legacy.orderCode} 超过 6 个月，价格可能已变动`)
  }
  if (!fields.customerId && !warnings.some((w) => w.includes('客户'))) {
    warnings.push('未识别到客户，请手动选择')
  }

  return {
    engine,
    fields,
    product: products[0] ?? null,
    products,
    sources: finalSources,
    warnings,
    historyOrderCode: usedHistory ? (historySources[0]?.orderCode ?? legacy?.orderCode ?? null) : null,
    historySources,
  }
}
