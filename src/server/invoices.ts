'use server'

import 'server-only'

import { z } from 'zod'

import type { ComponentItem } from '@/config/accessory-types'
import {
  cardDecksForScope,
  cardQuantityForScope,
  NO_CARD_QUANTITY,
  type ContractCardQuantity,
} from '@/lib/contract-card-quantity'
import { EXPORT_SUPPLY_CONTRACT_DEMAND_SIDE_NAME } from '@/lib/export-supply-contract-boilerplate'
import { currencyCodeSchema } from '@/lib/db-audit-batch1'
import {
  invoiceLineCents,
  invoiceTotalAmount,
  normalizeContractJson,
  renderContractHtml,
} from '@/lib/invoice-contract'
import { optionalDateString } from '@/lib/date-input'
import { query, withTransaction } from '@/lib/db'
import { toCnUpperMoney } from '@/lib/money-cn'
import { redactActionError } from '@/lib/server-errors'
import { getCurrentUser, requireUser } from '@/server/auth'

const InvoiceLineSchema = z.object({
  itemName: z.string().trim().min(1).max(200),
  unit: z.string().trim().max(50).optional().nullable(),
  quantity: z.number().positive(),
  unitPrice: z.number().min(0),
  remark: z.string().trim().max(500).optional().nullable(),
})

const UpsertInvoiceSchema = z.object({
  shipmentId: z.string().uuid(),
  supplierId: z.string().uuid(),
  invoiceDate: optionalDateString,
  currency: currencyCodeSchema.optional().nullable(),
  orderNo: z.string().trim().max(100).optional().nullable(),
  memo: z.string().trim().max(2000).optional().nullable(),
  lines: z.array(InvoiceLineSchema).min(1),
  // 合同描述性字段（合同编号、签订时间、每行规格/品名、是否确认）可由客户端提供；
  // 金额、行数量/单价、供需方、confirmedAt 时间戳一律由服务端生成/重算，
  // 客户端传入的同名字段会被忽略。contractHtml 不再接受（旧客户端传了也会被剥离），
  // 合同 HTML 始终由服务端 renderContractHtml 生成。
  contractJson: z.record(z.string(), z.unknown()).optional().nullable(),
})

export type InvoiceLineInput = z.input<typeof InvoiceLineSchema>
export type UpsertInvoiceInput = z.input<typeof UpsertInvoiceSchema>

export type InvoiceModel = {
  id: string
  shipmentId: string
  supplierId: string
  supplierCode: string
  supplierName: string
  supplierTaxRegistrationNo: string | null
  buyerName: string
  invoiceDate: string
  currency: string
  orderNo: string | null
  memo: string | null
  totals: {
    amountIncTax: number
    amountIncTaxCnUpper: string
  }
  lines: Array<{
    lineNo: number
    itemName: string
    unit: string | null
    quantity: number
    unitPrice: number
    lineSubtotal: number
    remark: string | null
    cardsPerSet: number | null
    cardTotal: number | null
    cardDecks?: ReturnType<typeof cardDecksForScope>
  }>
  contract: { contentJson: Record<string, unknown>; contentHtml: string | null } | null
}


type QueryExecutor = {
  query: <T extends Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ) => Promise<{ rows: T[] }>
}

function normalizeMatchName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, '')
}

/**
 * 订单发票合同卡牌数量推导：范围 = 本发货批次发货部件 ∩ 本供应商拆单分配部件，
 * 按游戏分组汇总卡牌每套张数；发票行按品名匹配游戏（精确优先，包含匹配须唯一），
 * 匹配不上显示 —，不借其他游戏。客户端传入的卡牌数量一律不采用。
 */
async function loadCardQuantityResolver(
  exec: QueryExecutor,
  shipmentId: string,
  supplierId: string,
): Promise<
  (line: { itemName: string; unit: string | null; quantity: number }) => ContractCardQuantity & {
    cardDecks: ReturnType<typeof cardDecksForScope>
  }
> {
  const fallback = () => ({ ...NO_CARD_QUANTITY, cardDecks: [] })
  try {
    const head = await exec.query<{ components: { items?: ComponentItem[] }; order_id: string }>(
      `SELECT o.id AS order_id, o.components
       FROM erp.shipments s JOIN erp.orders o ON o.id = s.order_id
       WHERE s.id = $1`,
      [shipmentId],
    )
    const row = head.rows[0]
    if (!row) return fallback
    const [shipped, allocated] = await Promise.all([
      exec.query<{ component_id: string }>(
        'SELECT component_id FROM erp.shipment_items WHERE shipment_id = $1',
        [shipmentId],
      ),
      exec.query<{ component_id: string }>(
        `SELECT DISTINCT sci.component_id
         FROM erp.sub_contract_items sci
         JOIN erp.sub_contracts sc ON sc.id = sci.sub_contract_id
         WHERE sci.order_id = $1 AND sc.supplier_id = $2`,
        [row.order_id, supplierId],
      ),
    ])
    const shippedIds = new Set(shipped.rows.map((r) => r.component_id))
    const allocatedIds = new Set(allocated.rows.map((r) => r.component_id))
    const items = Array.isArray(row.components?.items) ? row.components.items : []
    const scope = items.filter((it) => shippedIds.has(it.id) && allocatedIds.has(it.id))

    type Group = { names: Set<string>; components: ComponentItem[] }
    const groups = new Map<string, Group>()
    for (const it of scope) {
      const key = it.productGroup?.trim() || `solo:${it.id}`
      const group = groups.get(key) ?? { names: new Set<string>(), components: [] }
      group.components.push(it)
      if (it.productName?.trim()) group.names.add(normalizeMatchName(it.productName))
      if (it.alias?.trim()) group.names.add(normalizeMatchName(it.alias))
      const valueAlias = (it.values as Record<string, unknown> | undefined)?.alias
      if (typeof valueAlias === 'string' && valueAlias.trim()) {
        group.names.add(normalizeMatchName(valueAlias))
      }
      groups.set(key, group)
    }
    const groupList = [...groups.values()]
      .map((g) => ({
        names: [...g.names],
        cardsPerSet: cardQuantityForScope(g.components, 1).cardsPerSet,
        cardDecks: cardDecksForScope(g.components),
      }))
      .filter((g) => g.cardsPerSet !== null && g.names.length > 0)

    return (line) => {
      const name = normalizeMatchName(line.itemName)
      if (!name) return { ...NO_CARD_QUANTITY, cardDecks: [] }
      const exact = groupList.filter((g) => g.names.includes(name))
      const matched =
        exact.length === 1
          ? exact[0]
          : exact.length === 0
            ? (() => {
                const contains = groupList.filter((g) =>
                  g.names.some((n) => n.includes(name) || name.includes(n)),
                )
                return contains.length === 1 ? contains[0] : null
              })()
            : null
      if (!matched || matched.cardsPerSet === null) return { ...NO_CARD_QUANTITY, cardDecks: [] }
      const unit = (line.unit ?? '').trim()
      return {
        cardsPerSet: matched.cardsPerSet,
        cardTotal: unit === '张' ? line.quantity : line.quantity * matched.cardsPerSet,
        cardDecks: matched.cardDecks,
      }
    }
  } catch {
    return fallback
  }
}

function computeTotals(lines: InvoiceLineInput[]) {
  // 整数分精确运算：各行先四舍五入到分，总计 = 行小计之和，不差几分钱
  const amountIncTax = invoiceTotalAmount(lines)
  return {
    amountIncTax,
    amountIncTaxCnUpper: toCnUpperMoney(amountIncTax),
  }
}

/**
 * 读取已存合同时的规范化：不信任库里的 content_html（旧数据可能含客户端
 * 注入的脚本），始终由规范化后的 JSON 重新生成 HTML；金额/行数据同样重算。
 * confirmedAt 保留旧值——无法区分历史合法确认与伪造，上线前需人工核对存量合同。
 */
function toContractModel(
  row: { content_json: unknown; content_html: string | null } | undefined,
  ctx: {
    buyerName: string
    supplierName: string
    supplierCode: string
    invoiceDate: string
    lines: Array<{
      itemName: string
      unit: string | null
      quantity: number
      unitPrice: number
      cardsPerSet?: number | null
      cardTotal?: number | null
      cardDecks?: ReturnType<typeof cardDecksForScope>
    }>
    total: number
  },
): InvoiceModel['contract'] {
  if (!row) return null
  const raw =
    row.content_json && typeof row.content_json === 'object'
      ? (row.content_json as Record<string, unknown>)
      : {}
  const contentJson = normalizeContractJson({
    client: raw,
    buyerName: ctx.buyerName,
    supplierName: ctx.supplierName,
    supplierCode: ctx.supplierCode,
    signedAtFallback: ctx.invoiceDate,
    lines: ctx.lines,
    total: ctx.total,
    confirmedAt: typeof raw.confirmedAt === 'string' && raw.confirmedAt ? raw.confirmedAt : null,
    confirmedBy: typeof raw.confirmedBy === 'string' && raw.confirmedBy ? raw.confirmedBy : null,
    defaultClauses: false,
  })
  return { contentJson, contentHtml: renderContractHtml(contentJson) }
}

export type InvoiceResult =
  | { ok: true; invoice: InvoiceModel }
  | { ok: false; errors: Array<{ path: string[]; message: string }> }

export async function getInvoiceByShipmentSupplier(input: {
  shipmentId: string
  supplierId: string
}): Promise<InvoiceModel | null> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const head = await query<{
    id: string
    shipment_id: string
    supplier_id: string
    sup_code: string
    sup_name: string
    sup_tax_registration_no: string | null
    buyer_name: string
    invoice_date: string
    currency: string
    order_no: string | null
    memo: string | null
    totals: unknown
  }>(
    `SELECT inv.id,
            inv.shipment_id,
            inv.supplier_id,
            sup.code::text AS sup_code,
            sup.name AS sup_name,
            sup.tax_registration_no AS sup_tax_registration_no,
            inv.buyer_name,
            inv.invoice_date::text,
            inv.currency,
            inv.order_no,
            inv.memo,
            inv.totals
     FROM erp.invoices inv
     JOIN erp.suppliers sup ON sup.id = inv.supplier_id
     WHERE shipment_id = $1 AND supplier_id = $2
     LIMIT 1`,
    [input.shipmentId, input.supplierId],
  )
  if (!head.rows.length) return null
  const h = head.rows[0]

  const lines = await query<{
    line_no: number
    item_name: string
    unit: string | null
    quantity: string
    unit_price: string
    line_subtotal: string | null
    remark: string | null
  }>(
    `SELECT line_no, item_name, unit, quantity::text, unit_price::text, line_subtotal::text, remark
     FROM erp.invoice_lines
     WHERE invoice_id = $1
     ORDER BY line_no`,
    [h.id],
  )

  const contract = await query<{ content_json: unknown; content_html: string | null }>(
    `SELECT content_json, content_html
     FROM erp.invoice_contracts
     WHERE invoice_id = $1
     LIMIT 1`,
    [h.id],
  )

  // 行小计与总计一律按整数分口径由数量/单价重算，不信任库里存的
  // totals / line_subtotal（旧数据可能是浮点口径，行合计与总计会差几分）
  const resolveCardQty = await loadCardQuantityResolver(
    { query: (text, params) => query(text, params as never[]) },
    h.shipment_id,
    h.supplier_id,
  )
  const modelLines = lines.rows.map((r) => {
    const quantity = Number(r.quantity)
    const unitPrice = Number(r.unit_price)
    const cardQty = resolveCardQty({ itemName: r.item_name, unit: r.unit, quantity })
    return {
      lineNo: r.line_no,
      itemName: r.item_name,
      unit: r.unit,
      quantity,
      unitPrice,
      lineSubtotal: invoiceLineCents(quantity, unitPrice) / 100,
      remark: r.remark,
      cardsPerSet: cardQty.cardsPerSet,
      cardTotal: cardQty.cardTotal,
      cardDecks: cardQty.cardDecks,
    }
  })
  const amountIncTax = invoiceTotalAmount(modelLines)
  const totals = {
    amountIncTax,
    amountIncTaxCnUpper: toCnUpperMoney(amountIncTax),
  }

  return {
    id: h.id,
    shipmentId: h.shipment_id,
    supplierId: h.supplier_id,
    supplierCode: h.sup_code,
    supplierName: h.sup_name,
    supplierTaxRegistrationNo: h.sup_tax_registration_no,
    buyerName: h.buyer_name,
    invoiceDate: h.invoice_date,
    currency: h.currency,
    orderNo: h.order_no,
    memo: h.memo,
    totals,
    lines: modelLines,
    contract: toContractModel(contract.rows[0], {
      buyerName: h.buyer_name,
      supplierName: h.sup_name,
      supplierCode: h.sup_code,
      invoiceDate: h.invoice_date,
      lines: modelLines,
      total: totals.amountIncTax,
    }),
  }
}

export async function getInvoiceById(id: string): Promise<InvoiceModel | null> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const head = await query<{
    id: string
    shipment_id: string
    supplier_id: string
    sup_code: string
    sup_name: string
    sup_tax_registration_no: string | null
    buyer_name: string
    invoice_date: string
    currency: string
    order_no: string | null
    memo: string | null
    totals: unknown
  }>(
    `SELECT inv.id,
            inv.shipment_id,
            inv.supplier_id,
            sup.code::text AS sup_code,
            sup.name AS sup_name,
            sup.tax_registration_no AS sup_tax_registration_no,
            inv.buyer_name,
            inv.invoice_date::text,
            inv.currency,
            inv.order_no,
            inv.memo,
            inv.totals
     FROM erp.invoices inv
     JOIN erp.suppliers sup ON sup.id = inv.supplier_id
     WHERE inv.id = $1
     LIMIT 1`,
    [id],
  )
  if (!head.rows.length) return null
  const h = head.rows[0]

  const lines = await query<{
    line_no: number
    item_name: string
    unit: string | null
    quantity: string
    unit_price: string
    line_subtotal: string | null
    remark: string | null
  }>(
    `SELECT line_no, item_name, unit, quantity::text, unit_price::text, line_subtotal::text, remark
     FROM erp.invoice_lines
     WHERE invoice_id = $1
     ORDER BY line_no`,
    [h.id],
  )

  const contract = await query<{ content_json: unknown; content_html: string | null }>(
    `SELECT content_json, content_html
     FROM erp.invoice_contracts
     WHERE invoice_id = $1
     LIMIT 1`,
    [h.id],
  )

  // 行小计与总计一律按整数分口径由数量/单价重算，不信任库里存的
  // totals / line_subtotal（旧数据可能是浮点口径，行合计与总计会差几分）
  const resolveCardQty = await loadCardQuantityResolver(
    { query: (text, params) => query(text, params as never[]) },
    h.shipment_id,
    h.supplier_id,
  )
  const modelLines = lines.rows.map((r) => {
    const quantity = Number(r.quantity)
    const unitPrice = Number(r.unit_price)
    const cardQty = resolveCardQty({ itemName: r.item_name, unit: r.unit, quantity })
    return {
      lineNo: r.line_no,
      itemName: r.item_name,
      unit: r.unit,
      quantity,
      unitPrice,
      lineSubtotal: invoiceLineCents(quantity, unitPrice) / 100,
      remark: r.remark,
      cardsPerSet: cardQty.cardsPerSet,
      cardTotal: cardQty.cardTotal,
      cardDecks: cardQty.cardDecks,
    }
  })
  const amountIncTax = invoiceTotalAmount(modelLines)
  const totals = {
    amountIncTax,
    amountIncTaxCnUpper: toCnUpperMoney(amountIncTax),
  }

  return {
    id: h.id,
    shipmentId: h.shipment_id,
    supplierId: h.supplier_id,
    supplierCode: h.sup_code,
    supplierName: h.sup_name,
    supplierTaxRegistrationNo: h.sup_tax_registration_no,
    buyerName: h.buyer_name,
    invoiceDate: h.invoice_date,
    currency: h.currency,
    orderNo: h.order_no,
    memo: h.memo,
    totals,
    lines: modelLines,
    contract: toContractModel(contract.rows[0], {
      buyerName: h.buyer_name,
      supplierName: h.sup_name,
      supplierCode: h.sup_code,
      invoiceDate: h.invoice_date,
      lines: modelLines,
      total: totals.amountIncTax,
    }),
  }
}

export async function upsertInvoice(input: UpsertInvoiceInput): Promise<InvoiceResult> {
  const user = await getCurrentUser()
  if (!user) return { ok: false, errors: [{ path: [], message: '未登录' }] }
  // 发票/合同的创建与修改仅管理员（合同确认也在这里发生，确认者即管理员）
  if (user.role !== 'admin') return { ok: false, errors: [{ path: [], message: '需要管理员权限' }] }

  const parsed = UpsertInvoiceSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => ({ path: i.path.map(String), message: i.message })),
    }
  }
  const data = parsed.data
  const totals = computeTotals(data.lines)

  try {
    const invoiceId = await withTransaction(async (client) => {
      // 供应商必须与该发货批次有关联（与开票页可选供应商同一口径：
      // 发货明细配件经拆单分配归属到该供应商），防止给无关供应商开票。
      const assoc = await client.query<{ ok: boolean }>(
        `SELECT EXISTS (
           SELECT 1
           FROM erp.shipments s
           JOIN erp.shipment_items si ON si.shipment_id = s.id
           JOIN erp.sub_contract_items sci
             ON sci.order_id = s.order_id
            AND sci.component_id = si.component_id
           JOIN erp.sub_contracts sc ON sc.id = sci.sub_contract_id
           WHERE s.id = $1 AND sc.supplier_id = $2
         ) AS ok`,
        [data.shipmentId, data.supplierId],
      )
      if (!assoc.rows[0]?.ok) {
        throw new Error('该供应商与此发货批次无关联，无法开票（请确认发货批次与拆单分配）')
      }

      const up = await client.query<{ id: string }>(
        `INSERT INTO erp.invoices
           (shipment_id, supplier_id, buyer_name, invoice_date, currency, order_no, memo, totals, created_by)
         VALUES ($1, $2, $3, COALESCE($4::date, current_date), COALESCE($5, 'CNY'), NULLIF($6,''), NULLIF($7,''), $8::jsonb, $9)
         ON CONFLICT (shipment_id, supplier_id) DO UPDATE
           SET buyer_name   = EXCLUDED.buyer_name,
               invoice_date = EXCLUDED.invoice_date,
               currency     = EXCLUDED.currency,
               order_no     = EXCLUDED.order_no,
               memo         = EXCLUDED.memo,
               totals       = EXCLUDED.totals,
               created_by   = COALESCE(erp.invoices.created_by, EXCLUDED.created_by)
         RETURNING id`,
        [
          data.shipmentId,
          data.supplierId,
          EXPORT_SUPPLY_CONTRACT_DEMAND_SIDE_NAME,
          data.invoiceDate ?? null,
          (data.currency ?? null) || null,
          data.orderNo ?? null,
          data.memo ?? null,
          JSON.stringify(totals),
          user.id,
        ],
      )
      const id = up.rows[0].id

      await client.query(`DELETE FROM erp.invoice_lines WHERE invoice_id = $1`, [id])
      for (let i = 0; i < data.lines.length; i++) {
        const ln = data.lines[i]
        const lineSubtotal = invoiceLineCents(ln.quantity, ln.unitPrice) / 100
        await client.query(
          `INSERT INTO erp.invoice_lines
             (invoice_id, line_no, item_name, unit, quantity, unit_price, line_subtotal, remark)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            id,
            i + 1,
            ln.itemName.trim(),
            ln.unit?.trim() || null,
            ln.quantity,
            ln.unitPrice,
            lineSubtotal,
            ln.remark?.trim() || null,
          ],
        )
      }

      // 合同 JSON 一律服务端规范化：客户端只能提供合同编号/签订时间/规格品名/
      // 是否确认，金额与供需方以发票和供应商数据为准；confirmedAt 用服务端
      // 时间戳并记录确认者（能走到这里的一定是 admin，见函数入口校验）。
      // 合同 HTML 只由服务端生成，不接受客户端传入。
      const isEmptyContract = !data.contractJson || Object.keys(data.contractJson).length === 0
      const supRow = (
        await client.query<{ name: string; code: string }>(
          `SELECT name, code::text AS code FROM erp.suppliers WHERE id = $1`,
          [data.supplierId],
        )
      ).rows[0]
      const clientConfirmed = !!data.contractJson?.confirmedAt
      const resolveCardQty = await loadCardQuantityResolver(
        client as unknown as QueryExecutor,
        data.shipmentId,
        data.supplierId,
      )
      const contractJson = normalizeContractJson({
        client: data.contractJson,
        buyerName: EXPORT_SUPPLY_CONTRACT_DEMAND_SIDE_NAME,
        supplierName: supRow?.name ?? '',
        supplierCode: supRow?.code ?? '',
        signedAtFallback: data.invoiceDate ?? new Date().toISOString().slice(0, 10),
        lines: data.lines.map((ln) => {
          const cardQty = resolveCardQty({
            itemName: ln.itemName.trim(),
            unit: ln.unit ?? null,
            quantity: ln.quantity,
          })
          return {
            itemName: ln.itemName.trim(),
            unit: ln.unit ?? null,
            quantity: ln.quantity,
            unitPrice: ln.unitPrice,
            cardsPerSet: cardQty.cardsPerSet,
            cardTotal: cardQty.cardTotal,
            cardDecks: cardQty.cardDecks,
          }
        }),
        total: totals.amountIncTax,
        confirmedAt: clientConfirmed ? new Date().toISOString() : null,
        confirmedBy: clientConfirmed ? user.username : null,
        defaultClauses: isEmptyContract,
      })
      const contractHtml = renderContractHtml(contractJson)
      await client.query(
        `INSERT INTO erp.invoice_contracts (invoice_id, content_json, content_html)
         VALUES ($1, $2::jsonb, $3)
         ON CONFLICT (invoice_id) DO UPDATE
           SET content_json = EXCLUDED.content_json,
               content_html = EXCLUDED.content_html`,
        [id, JSON.stringify(contractJson), contractHtml],
      )

      // self-learning: item name → default unit
      for (const ln of data.lines) {
        await client.query(
          `INSERT INTO erp.invoice_item_catalog (name, default_unit, usage_count, last_used_at)
           VALUES ($1, $2, 1, now())
           ON CONFLICT (name) DO UPDATE
             SET default_unit = COALESCE(NULLIF(EXCLUDED.default_unit, ''), erp.invoice_item_catalog.default_unit),
                 usage_count  = erp.invoice_item_catalog.usage_count + 1,
                 last_used_at = now()`,
          [ln.itemName.trim(), ln.unit?.trim() || null],
        )
      }

      return id
    })

    const invoice = await getInvoiceByShipmentSupplier({ shipmentId: data.shipmentId, supplierId: data.supplierId })
    if (!invoice || invoice.id !== invoiceId) {
      // 理论不应该发生；保险起见给出可读错误
      return { ok: false, errors: [{ path: [], message: '保存成功但读取失败' }] }
    }
    return { ok: true, invoice }
  } catch (e) {
    return { ok: false, errors: [redactActionError('upsertInvoice', e)] }
  }
}

