'use server'

import { z } from 'zod'

import { query, withTransaction } from '@/lib/db'
import { containsLikePattern } from '@/lib/like-pattern'
import {
  paperLinkSpecWarnings,
  rankPaperLinkSuggestions,
  type PaperLinkPaperFacts,
  type PaperLinkSuggestion,
  type PaperLinkTargetComponent,
} from '@/lib/paper-order-manual-link'
import { logServerError, genericActionError } from '@/lib/server-errors'

import { getAdminUser } from './auth'
import { recordEntityAudit } from './entity-audit'

/**
 * 订纸工单手动关联订单（管理员）。
 *
 * 存量工单大量未关联订单。手动关联只补关联指针
 * （order/order_line/product/component/customer），不静默改数量/金额/纸规；
 * 规格不一致警告并标过期提示重新生成候选核对。建议只排序提示，
 * 必须人工逐条确认，不批量静默全关联。
 */

export type PaperLinkSearchResult =
  | { ok: true; suggestions: PaperLinkSuggestion[] }
  | { ok: false; error: string }

export type PaperLinkMutationResult =
  | { ok: true; warnings: string[] }
  | { ok: false; error: string; existingPaperOrderId?: string }

export type UnlinkedPaperSuggestion = {
  paperOrderId: string
  paperOrderCode: string
  plateName: string | null
  status: string
  customerName: string | null
  suggestion: PaperLinkSuggestion | null
}

type PaperFactsRow = {
  id: string
  code: string
  plate_name: string | null
  status: string
  source: string
  customer_id: string | null
  customer_name: string | null
  order_id: string | null
  order_line_id: string | null
  product_id: string | null
  product_name: string | null
  component_id: string | null
  cards_per_set: number | null
  order_sets: number | null
  cut_size: string | null
  card_snapshot: Record<string, unknown> | null
  generation_basis: Record<string, unknown> | null
}

const PAPER_FACTS_COLS = `
  po.id, po.code, po.plate_name, po.status, po.source, po.customer_id,
  c.name AS customer_name, po.order_id, po.order_line_id, po.product_id,
  pr.name AS product_name, po.component_id, po.cards_per_set, po.order_sets,
  po.cut_size, po.card_snapshot, po.generation_basis
`

function rowToFacts(row: PaperFactsRow): PaperLinkPaperFacts {
  return {
    plateName: row.plate_name,
    productName: row.product_name,
    customerId: row.customer_id,
    customerName: row.customer_name,
    cardsPerSet: row.cards_per_set,
    orderSets: row.order_sets,
    cutSize: row.cut_size,
    cardSnapshot: row.card_snapshot ?? {},
  }
}

type TargetRow = {
  order_id: string
  order_code: string
  order_status: string
  customer_id: string | null
  customer_name: string | null
  order_line_id: string
  product_id: string | null
  product_name: string | null
  component_id: string
  alias: string | null
  sets: number
  per_set_quantity: string
  values: Record<string, unknown> | null
  existing_paper_order_id: string | null
  existing_paper_order_code: string | null
}

function rowToTarget(row: TargetRow): PaperLinkTargetComponent {
  const values = row.values ?? {}
  return {
    orderId: row.order_id,
    orderCode: row.order_code,
    orderStatus: row.order_status,
    customerId: row.customer_id,
    customerName: row.customer_name,
    orderLineId: row.order_line_id,
    productId: row.product_id,
    productName: row.product_name,
    componentId: row.component_id,
    alias: row.alias,
    sets: row.sets,
    cardsPerSet: Number(row.per_set_quantity),
    sizeMm: typeof values.sizeMm === 'string' ? values.sizeMm : null,
    cardBackMode:
      typeof values.cardBackMode === 'string' ? values.cardBackMode : null,
    existingPaperOrderCode: row.existing_paper_order_code,
    existingPaperOrderId: row.existing_paper_order_id,
  }
}

const TARGET_SQL = `
  SELECT o.id AS order_id, o.code AS order_code, o.status::text AS order_status,
         o.customer_id, cu.name AS customer_name,
         l.id AS order_line_id, l.product_id, l.product_name, l.sets,
         c.component_id, c.alias, c.per_set_quantity::text AS per_set_quantity,
         c.values,
         existing.id AS existing_paper_order_id,
         existing.code AS existing_paper_order_code
  FROM erp.orders o
  JOIN erp.order_lines l ON l.order_id = o.id
  JOIN erp.order_components c ON c.order_line_id = l.id AND c.kind_code = 'card'
  LEFT JOIN erp.customers cu ON cu.id = o.customer_id
  LEFT JOIN LATERAL (
    SELECT po.id, po.code FROM erp.paper_orders po
    WHERE po.status <> 'cancelled' AND po.id <> $1 AND (
      (po.order_id = o.id AND po.component_id = c.component_id)
      OR EXISTS (SELECT 1 FROM erp.paper_order_card_links lk
                 WHERE lk.paper_order_id = po.id
                   AND lk.order_id = o.id AND lk.component_id = c.component_id)
    )
    LIMIT 1
  ) existing ON true
`

async function loadPaperFacts(
  paperOrderId: string,
): Promise<PaperFactsRow | null> {
  const r = await query<PaperFactsRow>(
    `SELECT ${PAPER_FACTS_COLS}
     FROM erp.paper_orders po
     LEFT JOIN erp.customers c ON c.id = po.customer_id
     LEFT JOIN erp.products pr ON pr.id = po.product_id
     WHERE po.id = $1`,
    [paperOrderId],
  )
  return r.rows[0] ?? null
}

/** 未关联订单工单计数（列表醒目提示；管理员口径与入口一致）。 */
export async function countUnlinkedPaperOrders(): Promise<number> {
  const admin = await getAdminUser()
  if (!admin) return 0
  const r = await query<{ n: string }>(
    `SELECT count(*)::text AS n FROM erp.paper_orders po
     WHERE po.order_id IS NULL AND po.status <> 'cancelled'
       AND NOT EXISTS (SELECT 1 FROM erp.paper_order_card_links l
                       WHERE l.paper_order_id = po.id)`,
  )
  return Number(r.rows[0]?.n ?? 0)
}

/**
 * 关联选择器搜索：订单号/客户/游戏名；空关键词按建议排序给候选。
 * 多游戏订单逐个部件列出，人工选具体卡牌部件。
 */
export async function searchPaperLinkTargets(input: {
  paperOrderId: string
  q?: string
}): Promise<PaperLinkSearchResult> {
  const admin = await getAdminUser()
  if (!admin) return { ok: false, error: '手动关联订单仅管理员可执行' }
  const parsed = z
    .object({
      paperOrderId: z.string().uuid(),
      q: z.string().trim().max(100).optional(),
    })
    .safeParse(input)
  if (!parsed.success) return { ok: false, error: '参数不合法' }
  try {
    const paper = await loadPaperFacts(parsed.data.paperOrderId)
    if (!paper) return { ok: false, error: '工单不存在' }
    const q = parsed.data.q?.trim()
    const params: unknown[] = [parsed.data.paperOrderId]
    let where = `WHERE o.status::text NOT IN ('cancelled', 'archived')`
    if (q) {
      params.push(containsLikePattern(q))
      where += ` AND (o.code ILIKE $2 ESCAPE '\\'
        OR cu.name ILIKE $2 ESCAPE '\\'
        OR l.product_name ILIKE $2 ESCAPE '\\'
        OR c.alias ILIKE $2 ESCAPE '\\')`
    }
    const r = await query<TargetRow>(
      `${TARGET_SQL} ${where}
       ORDER BY o.created_at DESC, l.sort_order, c.sort_order
       LIMIT 300`,
      params,
    )
    const ranked = rankPaperLinkSuggestions(
      rowToFacts(paper),
      r.rows.map(rowToTarget),
    )
    return { ok: true, suggestions: ranked.slice(0, 60) }
  } catch (e) {
    const requestId = logServerError('searchPaperLinkTargets', e)
    return { ok: false, error: genericActionError(requestId) }
  }
}

/** 批量建议清单：未关联工单逐条最可能订单，逐条人工确认，不静默全关联。 */
export async function listUnlinkedPaperSuggestions(): Promise<
  | { ok: true; items: UnlinkedPaperSuggestion[] }
  | { ok: false; error: string }
> {
  const admin = await getAdminUser()
  if (!admin) return { ok: false, error: '手动关联订单仅管理员可执行' }
  try {
    const papers = await query<PaperFactsRow>(
      `SELECT ${PAPER_FACTS_COLS}
       FROM erp.paper_orders po
       LEFT JOIN erp.customers c ON c.id = po.customer_id
       LEFT JOIN erp.products pr ON pr.id = po.product_id
       WHERE po.order_id IS NULL AND po.status <> 'cancelled'
         AND NOT EXISTS (SELECT 1 FROM erp.paper_order_card_links l
                         WHERE l.paper_order_id = po.id)
       ORDER BY po.created_at DESC LIMIT 50`,
    )
    if (papers.rows.length === 0) return { ok: true, items: [] }
    const targets = await query<TargetRow>(
      `${TARGET_SQL.replace('existing.id <> $1', 'true')}
       WHERE o.status::text NOT IN ('cancelled', 'archived')
       ORDER BY o.created_at DESC, l.sort_order, c.sort_order
       LIMIT 500`,
      ['00000000-0000-0000-0000-000000000000'],
    )
    const targetList = targets.rows.map(rowToTarget)
    const items = papers.rows.map((paper) => {
      const ranked = rankPaperLinkSuggestions(rowToFacts(paper), targetList)
      const best = ranked.find((s) => !s.existingPaperOrderCode && s.score > 0)
      return {
        paperOrderId: paper.id,
        paperOrderCode: paper.code,
        plateName: paper.plate_name,
        status: paper.status,
        customerName: paper.customer_name,
        suggestion: best ?? null,
      }
    })
    return { ok: true, items }
  } catch (e) {
    const requestId = logServerError('listUnlinkedPaperSuggestions', e)
    return { ok: false, error: genericActionError(requestId) }
  }
}

const LinkSchema = z.object({
  paperOrderId: z.string().uuid(),
  orderId: z.string().uuid(),
  componentId: z.string().trim().min(1).max(200),
  /** 已下单工单关联需二次确认 */
  confirmOrdered: z.boolean().optional(),
})

function appendLinkHistory(
  basis: Record<string, unknown> | null,
  entry: Record<string, unknown>,
): Record<string, unknown> {
  const prev = basis ?? {}
  const history = Array.isArray(prev.manualLinkHistory)
    ? (prev.manualLinkHistory as unknown[])
    : []
  return { ...prev, manualLinkHistory: [...history, entry] }
}

/** 手动关联/改关联：只补指针，不改数量金额纸规；防重复占用。 */
export async function linkPaperOrderToOrder(
  input: z.input<typeof LinkSchema>,
): Promise<PaperLinkMutationResult> {
  const admin = await getAdminUser()
  if (!admin) return { ok: false, error: '手动关联订单仅管理员可执行' }
  const parsed = LinkSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: '参数不合法' }
  const data = parsed.data
  try {
    return await withTransaction(async (client) => {
      const paperR = await client.query<PaperFactsRow>(
        `SELECT ${PAPER_FACTS_COLS}
         FROM erp.paper_orders po
         LEFT JOIN erp.customers c ON c.id = po.customer_id
         LEFT JOIN erp.products pr ON pr.id = po.product_id
         WHERE po.id = $1 FOR UPDATE OF po`,
        [data.paperOrderId],
      )
      const paper = paperR.rows[0]
      if (!paper) return { ok: false as const, error: '工单不存在' }
      if (paper.status === 'cancelled') {
        return { ok: false as const, error: '已取消工单不能关联订单' }
      }
      if (paper.status === 'ordered' && !data.confirmOrdered) {
        return {
          ok: false as const,
          error: '工单已下单，关联前请二次确认（关联只补指针，不改已下单数量金额）',
        }
      }
      const targetR = await client.query<TargetRow>(
        `${TARGET_SQL} WHERE o.id = $2 AND c.component_id = $3`,
        [data.paperOrderId, data.orderId, data.componentId],
      )
      const targetRow = targetR.rows[0]
      if (!targetRow) {
        return { ok: false as const, error: '目标订单卡牌部件不存在，请重新搜索选择' }
      }
      const target = rowToTarget(targetRow)
      if (target.existingPaperOrderCode) {
        return {
          ok: false as const,
          error: `该订单卡牌部件已有未取消订纸工单 ${target.existingPaperOrderCode}，不能重复关联`,
          existingPaperOrderId: target.existingPaperOrderId ?? undefined,
        }
      }
      const warnings = paperLinkSpecWarnings(rowToFacts(paper), target)
      const specMismatch = warnings.some((w) => w.includes('不一致'))
      const basis = appendLinkHistory(paper.generation_basis, {
        action: paper.order_id ? 'relink' : 'link',
        at: new Date().toISOString(),
        by: admin.id,
        previous: {
          orderId: paper.order_id,
          orderLineId: paper.order_line_id,
          productId: paper.product_id,
          componentId: paper.component_id,
          customerId: paper.customer_id,
          source: paper.source,
        },
        target: {
          orderId: target.orderId,
          orderCode: target.orderCode,
          orderLineId: target.orderLineId,
          productId: target.productId,
          productName: target.productName,
          componentId: target.componentId,
          customerId: target.customerId,
        },
        warnings,
      })
      await client.query(
        `UPDATE erp.paper_orders SET
           order_id = $2, order_line_id = $3, product_id = $4,
           component_id = $5, customer_id = $6,
           customer_match_rule = 'manual_link', source = 'manual_link',
           generation_basis = $7::jsonb,
           is_stale = CASE WHEN $8 THEN true ELSE is_stale END,
           stale_reason = CASE WHEN $8
             THEN '手动关联订单规格与工单不一致，请核对后重新生成候选'
             ELSE stale_reason END
         WHERE id = $1`,
        [
          data.paperOrderId,
          target.orderId,
          target.orderLineId,
          target.productId,
          target.componentId,
          target.customerId,
          JSON.stringify(basis),
          specMismatch,
        ],
      )
      await recordEntityAudit(client, {
        entityType: 'paper_order',
        entityId: paper.id,
        entityLabel: `${paper.code} ${paper.plate_name ?? ''}`,
        action: 'update',
        actorId: admin.id,
        orderId: target.orderId,
        customerId: target.customerId,
        before: {
          orderId: paper.order_id,
          componentId: paper.component_id,
          source: paper.source,
        },
        after: {
          orderId: target.orderId,
          orderCode: target.orderCode,
          componentId: target.componentId,
          productName: target.productName,
          source: 'manual_link',
          warnings,
        },
      })
      return { ok: true as const, warnings }
    })
  } catch (e) {
    const msg = (e as { message?: string }).message ?? ''
    if (msg.includes('uq_paper_orders_order_component_active')) {
      return {
        ok: false,
        error: '该订单卡牌部件已有未取消订纸工单，不能重复关联',
      }
    }
    const requestId = logServerError('linkPaperOrderToOrder', e)
    return { ok: false, error: genericActionError(requestId) }
  }
}

/** 解除关联：清指针，历史保留在 generation_basis 与审计。 */
export async function unlinkPaperOrder(input: {
  paperOrderId: string
  confirmOrdered?: boolean
}): Promise<PaperLinkMutationResult> {
  const admin = await getAdminUser()
  if (!admin) return { ok: false, error: '手动关联订单仅管理员可执行' }
  const parsed = z
    .object({
      paperOrderId: z.string().uuid(),
      confirmOrdered: z.boolean().optional(),
    })
    .safeParse(input)
  if (!parsed.success) return { ok: false, error: '参数不合法' }
  try {
    return await withTransaction(async (client) => {
      const paperR = await client.query<PaperFactsRow>(
        `SELECT ${PAPER_FACTS_COLS}
         FROM erp.paper_orders po
         LEFT JOIN erp.customers c ON c.id = po.customer_id
         LEFT JOIN erp.products pr ON pr.id = po.product_id
         WHERE po.id = $1 FOR UPDATE OF po`,
        [parsed.data.paperOrderId],
      )
      const paper = paperR.rows[0]
      if (!paper) return { ok: false as const, error: '工单不存在' }
      if (!paper.order_id) return { ok: false as const, error: '工单尚未关联订单' }
      if (paper.status === 'ordered' && !parsed.data.confirmOrdered) {
        return {
          ok: false as const,
          error: '工单已下单，解除关联前请二次确认（不改已下单数量金额）',
        }
      }
      const history = Array.isArray(paper.generation_basis?.manualLinkHistory)
        ? (paper.generation_basis.manualLinkHistory as Array<Record<string, unknown>>)
        : []
      const lastLink = [...history]
        .reverse()
        .find((h) => h.action === 'link' || h.action === 'relink')
      const previousSource =
        (lastLink?.previous as Record<string, unknown> | undefined)?.source
      const restoredSource =
        paper.source === 'manual_link'
          ? typeof previousSource === 'string' && previousSource !== 'manual_link'
            ? previousSource
            : 'legacy'
          : paper.source
      const basis = appendLinkHistory(paper.generation_basis, {
        action: 'unlink',
        at: new Date().toISOString(),
        by: admin.id,
        previous: {
          orderId: paper.order_id,
          orderLineId: paper.order_line_id,
          productId: paper.product_id,
          componentId: paper.component_id,
          source: paper.source,
        },
      })
      await client.query(
        `DELETE FROM erp.paper_order_card_links WHERE paper_order_id = $1`,
        [paper.id],
      )
      await client.query(
        `UPDATE erp.paper_orders SET
           order_id = NULL, order_line_id = NULL, product_id = NULL,
           component_id = NULL, source = $2, generation_basis = $3::jsonb
         WHERE id = $1`,
        [paper.id, restoredSource, JSON.stringify(basis)],
      )
      await recordEntityAudit(client, {
        entityType: 'paper_order',
        entityId: paper.id,
        entityLabel: `${paper.code} ${paper.plate_name ?? ''}`,
        action: 'update',
        actorId: admin.id,
        orderId: paper.order_id,
        customerId: paper.customer_id,
        before: {
          orderId: paper.order_id,
          componentId: paper.component_id,
          source: paper.source,
        },
        after: { orderId: null, componentId: null, source: restoredSource },
      })
      return { ok: true as const, warnings: [] }
    })
  } catch (e) {
    const requestId = logServerError('unlinkPaperOrder', e)
    return { ok: false, error: genericActionError(requestId) }
  }
}

const MultiLinkSchema = z.object({
  paperOrderId: z.string().uuid(),
  targets: z
    .array(
      z.object({
        orderId: z.string().uuid(),
        componentId: z.string().trim().min(1).max(200),
      }),
    )
    .min(1)
    .max(50),
  confirmOrdered: z.boolean().optional(),
})

export type PaperCardLinkDetail = {
  orderId: string
  orderCode: string
  productName: string | null
  componentId: string
  alias: string | null
  sets: number
  cardsPerSet: number
  sizeMm: string | null
  cardBackMode: string | null
  isPrimary: boolean
}

/** 工单全部关联卡牌（详情列表显示）。 */
export async function listPaperOrderCardLinks(
  paperOrderId: string,
): Promise<{ ok: true; links: PaperCardLinkDetail[] } | { ok: false; error: string }> {
  const admin = await getAdminUser()
  if (!admin) return { ok: false, error: '查看关联卡牌仅管理员可执行' }
  try {
    const r = await query<Record<string, unknown>>(
      `SELECT l.order_id, o.code AS order_code, ol.product_name, l.component_id,
              oc.alias, ol.sets, oc.per_set_quantity::text AS per_set_quantity,
              oc.values, l.is_primary
       FROM erp.paper_order_card_links l
       JOIN erp.orders o ON o.id = l.order_id
       JOIN erp.order_lines ol ON ol.id = l.order_line_id
       JOIN erp.order_components oc
         ON oc.order_id = l.order_id AND oc.component_id = l.component_id
       WHERE l.paper_order_id = $1
       ORDER BY l.is_primary DESC, l.created_at`,
      [paperOrderId],
    )
    return {
      ok: true,
      links: r.rows.map((row) => {
        const values = (row.values as Record<string, unknown>) ?? {}
        return {
          orderId: String(row.order_id),
          orderCode: String(row.order_code),
          productName: (row.product_name as string) ?? null,
          componentId: String(row.component_id),
          alias: (row.alias as string) ?? null,
          sets: Number(row.sets),
          cardsPerSet: Number(row.per_set_quantity),
          sizeMm: typeof values.sizeMm === 'string' ? values.sizeMm : null,
          cardBackMode:
            typeof values.cardBackMode === 'string' ? values.cardBackMode : null,
          isPrimary: row.is_primary === true,
        }
      }),
    }
  } catch (e) {
    const requestId = logServerError('listPaperOrderCardLinks', e)
    return { ok: false, error: genericActionError(requestId) }
  }
}

/**
 * 多卡关联：一张工单关联多张卡牌（可跨订单/多游戏）。
 * 逐个部件防重校验，审计逐条；主关联兼容列指向第一条。
 * 只补关联，不改数量金额纸规；规格不一致警告并标过期。
 */
export async function linkPaperOrderToCards(
  input: z.input<typeof MultiLinkSchema>,
): Promise<PaperLinkMutationResult & { linked?: number }> {
  const admin = await getAdminUser()
  if (!admin) return { ok: false, error: '手动关联订单仅管理员可执行' }
  const parsed = MultiLinkSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: '参数不合法' }
  const data = parsed.data
  try {
    return await withTransaction(async (client) => {
      const paperR = await client.query<PaperFactsRow>(
        `SELECT ${PAPER_FACTS_COLS}
         FROM erp.paper_orders po
         LEFT JOIN erp.customers c ON c.id = po.customer_id
         LEFT JOIN erp.products pr ON pr.id = po.product_id
         WHERE po.id = $1 FOR UPDATE OF po`,
        [data.paperOrderId],
      )
      const paper = paperR.rows[0]
      if (!paper) return { ok: false as const, error: '工单不存在' }
      if (paper.status === 'cancelled') {
        return { ok: false as const, error: '已取消工单不能关联订单' }
      }
      if (paper.status === 'ordered' && !data.confirmOrdered) {
        return {
          ok: false as const,
          error: '工单已下单，关联前请二次确认（关联只补指针，不改已下单数量金额）',
        }
      }
      const existingLinks = await client.query<{
        order_id: string
        component_id: string
        is_primary: boolean
      }>(
        `SELECT order_id, component_id, is_primary
         FROM erp.paper_order_card_links WHERE paper_order_id = $1`,
        [paper.id],
      )
      const already = new Set(
        existingLinks.rows.map((r) => `${r.order_id}:${r.component_id}`),
      )
      let hasPrimary = existingLinks.rows.some((r) => r.is_primary)
      const warnings: string[] = []
      let basis = paper.generation_basis
      let linked = 0
      let firstTarget: ReturnType<typeof rowToTarget> | null = null
      for (const t of data.targets) {
        if (already.has(`${t.orderId}:${t.componentId}`)) continue
        const targetR = await client.query<TargetRow>(
          `${TARGET_SQL} WHERE o.id = $2 AND c.component_id = $3`,
          [data.paperOrderId, t.orderId, t.componentId],
        )
        const targetRow = targetR.rows[0]
        if (!targetRow) {
          return { ok: false as const, error: '目标订单卡牌部件不存在，请重新搜索选择' }
        }
        const target = rowToTarget(targetRow)
        if (target.existingPaperOrderCode) {
          return {
            ok: false as const,
            error: `${target.orderCode} ${target.productName ?? ''} 已有未取消订纸工单 ${target.existingPaperOrderCode}，不能重复关联`,
            existingPaperOrderId: target.existingPaperOrderId ?? undefined,
          }
        }
        const w = paperLinkSpecWarnings(rowToFacts(paper), target)
        warnings.push(...w.map((x) => `${target.orderCode} ${target.productName ?? ''}：${x}`))
        const isPrimary = !hasPrimary
        await client.query(
          `INSERT INTO erp.paper_order_card_links
             (paper_order_id, order_id, order_line_id, product_id, component_id,
              customer_id, is_primary, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [
            paper.id, target.orderId, target.orderLineId, target.productId,
            target.componentId, target.customerId, isPrimary, admin.id,
          ],
        )
        if (isPrimary) {
          hasPrimary = true
          firstTarget = target
        }
        basis = appendLinkHistory(basis, {
          action: 'link',
          at: new Date().toISOString(),
          by: admin.id,
          target: {
            orderId: target.orderId, orderCode: target.orderCode,
            orderLineId: target.orderLineId, productId: target.productId,
            productName: target.productName, componentId: target.componentId,
            customerId: target.customerId, isPrimary,
          },
          warnings: w,
        })
        await recordEntityAudit(client, {
          entityType: 'paper_order',
          entityId: paper.id,
          entityLabel: `${paper.code} ${paper.plate_name ?? ''}`,
          action: 'update',
          actorId: admin.id,
          orderId: target.orderId,
          customerId: target.customerId,
          before: { linkedComponent: null },
          after: {
            linkedComponent: {
              orderCode: target.orderCode,
              productName: target.productName,
              componentId: target.componentId,
              isPrimary,
            },
            source: 'manual_link',
            warnings: w,
          },
        })
        linked++
      }
      if (linked === 0) {
        return { ok: false as const, error: '所选卡牌已全部关联到这张工单' }
      }
      const specMismatch = warnings.some((w) => w.includes('不一致'))
      await client.query(
        `UPDATE erp.paper_orders SET
           order_id = COALESCE(order_id, $2),
           order_line_id = COALESCE(order_line_id, $3),
           product_id = COALESCE(product_id, $4),
           component_id = COALESCE(component_id, $5),
           customer_id = COALESCE(customer_id, $6),
           customer_match_rule = 'manual_link', source = 'manual_link',
           generation_basis = $7::jsonb,
           is_stale = CASE WHEN $8 THEN true ELSE is_stale END,
           stale_reason = CASE WHEN $8
             THEN '手动关联订单规格与工单不一致，请核对后重新生成候选'
             ELSE stale_reason END
         WHERE id = $1`,
        [
          paper.id,
          firstTarget?.orderId ?? null,
          firstTarget?.orderLineId ?? null,
          firstTarget?.productId ?? null,
          firstTarget?.componentId ?? null,
          firstTarget?.customerId ?? null,
          JSON.stringify(basis),
          specMismatch,
        ],
      )
      return { ok: true as const, warnings, linked }
    })
  } catch (e) {
    const msg = (e as { message?: string }).message ?? ''
    if (
      msg.includes('uq_paper_order_card_links_component') ||
      msg.includes('uq_paper_orders_order_component_active')
    ) {
      return { ok: false, error: '所选卡牌部件已有未取消订纸工单，不能重复关联' }
    }
    const requestId = logServerError('linkPaperOrderToCards', e)
    return { ok: false, error: genericActionError(requestId) }
  }
}

/** 解除单个关联；解除主关联时下一条自动成为主关联，无关联时清主指针。 */
export async function unlinkPaperOrderCard(input: {
  paperOrderId: string
  orderId: string
  componentId: string
  confirmOrdered?: boolean
}): Promise<PaperLinkMutationResult> {
  const admin = await getAdminUser()
  if (!admin) return { ok: false, error: '手动关联订单仅管理员可执行' }
  const parsed = z
    .object({
      paperOrderId: z.string().uuid(),
      orderId: z.string().uuid(),
      componentId: z.string().trim().min(1).max(200),
      confirmOrdered: z.boolean().optional(),
    })
    .safeParse(input)
  if (!parsed.success) return { ok: false, error: '参数不合法' }
  const data = parsed.data
  try {
    return await withTransaction(async (client) => {
      const paperR = await client.query<PaperFactsRow>(
        `SELECT ${PAPER_FACTS_COLS}
         FROM erp.paper_orders po
         LEFT JOIN erp.customers c ON c.id = po.customer_id
         LEFT JOIN erp.products pr ON pr.id = po.product_id
         WHERE po.id = $1 FOR UPDATE OF po`,
        [data.paperOrderId],
      )
      const paper = paperR.rows[0]
      if (!paper) return { ok: false as const, error: '工单不存在' }
      if (paper.status === 'ordered' && !data.confirmOrdered) {
        return {
          ok: false as const,
          error: '工单已下单，解除关联前请二次确认（不改已下单数量金额）',
        }
      }
      const del = await client.query<{ is_primary: boolean }>(
        `DELETE FROM erp.paper_order_card_links
         WHERE paper_order_id = $1 AND order_id = $2 AND component_id = $3
         RETURNING is_primary`,
        [data.paperOrderId, data.orderId, data.componentId],
      )
      if (del.rows.length === 0) {
        return { ok: false as const, error: '该关联不存在，可能已被解除' }
      }
      const remaining = await client.query<{
        order_id: string
        order_line_id: string
        product_id: string | null
        component_id: string
        customer_id: string | null
        is_primary: boolean
      }>(
        `SELECT order_id, order_line_id, product_id, component_id, customer_id, is_primary
         FROM erp.paper_order_card_links
         WHERE paper_order_id = $1 ORDER BY is_primary DESC, created_at`,
        [data.paperOrderId],
      )
      const basis = appendLinkHistory(paper.generation_basis, {
        action: 'unlink_one',
        at: new Date().toISOString(),
        by: admin.id,
        previous: { orderId: data.orderId, componentId: data.componentId },
        remaining: remaining.rows.length,
      })
      if (remaining.rows.length === 0) {
        await client.query(
          `UPDATE erp.paper_orders SET
             order_id = NULL, order_line_id = NULL, product_id = NULL,
             component_id = NULL, generation_basis = $2::jsonb
           WHERE id = $1`,
          [paper.id, JSON.stringify(basis)],
        )
      } else {
        const next = remaining.rows[0]
        await client.query(
          `UPDATE erp.paper_order_card_links SET is_primary = (id = (
             SELECT id FROM erp.paper_order_card_links
             WHERE paper_order_id = $1 ORDER BY is_primary DESC, created_at LIMIT 1))
           WHERE paper_order_id = $1`,
          [paper.id],
        )
        await client.query(
          `UPDATE erp.paper_orders SET
             order_id = $2, order_line_id = $3, product_id = $4,
             component_id = $5, customer_id = COALESCE($6, customer_id),
             generation_basis = $7::jsonb
           WHERE id = $1`,
          [
            paper.id, next.order_id, next.order_line_id, next.product_id,
            next.component_id, next.customer_id, JSON.stringify(basis),
          ],
        )
      }
      await recordEntityAudit(client, {
        entityType: 'paper_order',
        entityId: paper.id,
        entityLabel: `${paper.code} ${paper.plate_name ?? ''}`,
        action: 'update',
        actorId: admin.id,
        orderId: data.orderId,
        customerId: paper.customer_id,
        before: { linkedComponent: { orderId: data.orderId, componentId: data.componentId } },
        after: { linkedComponent: null, remainingLinks: remaining.rows.length },
      })
      return { ok: true as const, warnings: [] }
    })
  } catch (e) {
    const requestId = logServerError('unlinkPaperOrderCard', e)
    return { ok: false, error: genericActionError(requestId) }
  }
}
