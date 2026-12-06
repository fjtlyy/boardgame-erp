'use server'

import 'server-only'

import { z } from 'zod'

import { EXPORT_SUPPLY_CONTRACT_DEMAND_SIDE_NAME } from '@/lib/export-supply-contract-boilerplate'
import { query, withTransaction } from '@/lib/db'
import { toCnUpperMoney } from '@/lib/money-cn'
import { redactActionError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'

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
  invoiceDate: z.string().optional().nullable(),
  currency: z.string().trim().length(3).optional().nullable(),
  orderNo: z.string().trim().max(100).optional().nullable(),
  memo: z.string().trim().max(2000).optional().nullable(),
  lines: z.array(InvoiceLineSchema).min(1),
  // 合同内容：若缺省则由后端按发票自动生成
  contractJson: z.record(z.string(), z.unknown()).optional().nullable(),
  contractHtml: z.string().optional().nullable(),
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
  }>
  contract: { contentJson: Record<string, unknown>; contentHtml: string | null } | null
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function computeTotals(lines: InvoiceLineInput[]) {
  let amountIncTax = 0
  for (const ln of lines) {
    const lineSubtotal = ln.quantity * ln.unitPrice
    amountIncTax += lineSubtotal
  }
  amountIncTax = round2(amountIncTax)
  return {
    amountIncTax,
    amountIncTaxCnUpper: toCnUpperMoney(amountIncTax),
  }
}

type ContractLine = {
  spec: string
  productName: string
  quantity: number
  unit: string
  unitPriceIncTax: number
  lineTotal: number
}

function defaultContractJson(input: {
  buyerName: string
  supplierName: string
  supplierCode: string
  signedAt: string
  lines: ContractLine[]
  total: number
}) {
  return {
    version: 1,
    title: '出口产品供需合同',
    demandSide: { name: input.buyerName },
    supplySide: { name: input.supplierName, code: input.supplierCode },
    contractNo: '',
    signedAt: input.signedAt,
    lines: input.lines,
    totalAmount: input.total,
    clauses: [
      '二、商品质量标准：供方按出口产品标准进行制造。',
      '三、商品定价条款：商品定价，供需双方商定按以上单价确定价格。如因原料、材料、生产条件发生变化，需要动产品要求，应经供需双方协商，否则，造成损失由违约方承担经济责任。',
      '四、包装方式及标准：按需方提供的尺码，由供方无偿提供出口包装物（料）',
      '五、交货方式：工厂装箱',
      '1.交货时间：20天，货工厂装箱。',
      '2.运输方式：需方安排运输车辆，供方安排装车贴标',
      '六、验收标准，方法及提出异议期限：大货完成后通知安排验货，验货通过后方可发货。',
      '七、付款日期及结算方式：发票后30天内付清全款。',
      '八、其他约定事项：',
    ],
    confirmedAt: null,
  }
}

function renderContractHtml(contract: Record<string, unknown>): string {
  // 简单 HTML（打印页用）；复杂排版由前端预览承担
  const title = String(contract.title ?? '出口产品供需合同')
  const demand = (contract.demandSide ?? {}) as Record<string, unknown>
  const supply = (contract.supplySide ?? {}) as Record<string, unknown>
  const contractNo = String(contract.contractNo ?? '')
  const signedAt = String(contract.signedAt ?? '')
  const lines = Array.isArray(contract.lines) ? (contract.lines as Record<string, unknown>[]) : []
  const total = Number(contract.totalAmount ?? 0) || 0
  const clauses = Array.isArray(contract.clauses) ? (contract.clauses as unknown[]) : []

  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

  const rows = lines
    .map((ln) => {
      const spec = esc(String(ln.spec ?? ''))
      const productName = esc(String(ln.productName ?? ''))
      const qty = esc(String(ln.quantity ?? ''))
      const unit = esc(String(ln.unit ?? ''))
      const up = esc(String(ln.unitPriceIncTax ?? ''))
      const lt = esc(String(ln.lineTotal ?? ''))
      return `<tr>
  <td>${spec}</td><td></td><td>${productName}</td>
  <td style="text-align:right">${qty}</td>
  <td>${unit}</td>
  <td style="text-align:right">${up}</td>
  <td style="text-align:right">${lt}</td>
</tr>`
    })
    .join('')

  const clauseHtml = clauses
    .map((c) => `<div style="margin-top:6px">${esc(String(c))}</div>`)
    .join('')

  return `
<div style="font-family: ui-sans-serif, system-ui; color:#111">
  <div style="text-align:center;font-size:20px;font-weight:700;margin-bottom:12px">${esc(title)}</div>
  <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:10px">
    <div>需方：${esc(String(demand.name ?? ''))}</div>
    <div>合同编号：${esc(contractNo)}</div>
  </div>
  <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:10px">
    <div>供方：${esc(String(supply.name ?? ''))}</div>
    <div>签订时间：${esc(signedAt)}</div>
  </div>
  <div style="font-size:12px;margin:10px 0">供需双方本着平等互利、协商一致的原则，签订本合同，以资双方信守执行。</div>
  <div style="border:1px solid #333">
    <table style="width:100%;border-collapse:collapse;font-size:12px">
      <thead>
        <tr>
          <th style="border-bottom:1px solid #333;border-right:1px solid #333;padding:6px;text-align:left">产品名称、种类、规格</th>
          <th style="border-bottom:1px solid #333;border-right:1px solid #333;padding:6px">图片</th>
          <th style="border-bottom:1px solid #333;border-right:1px solid #333;padding:6px;text-align:left">产品名称</th>
          <th style="border-bottom:1px solid #333;border-right:1px solid #333;padding:6px;text-align:right">数量</th>
          <th style="border-bottom:1px solid #333;border-right:1px solid #333;padding:6px">单位</th>
          <th style="border-bottom:1px solid #333;border-right:1px solid #333;padding:6px;text-align:right">单价（含税）</th>
          <th style="border-bottom:1px solid #333;padding:6px;text-align:right">总金额</th>
        </tr>
      </thead>
      <tbody>
        ${rows}
        <tr>
          <td colspan="6" style="border-top:1px solid #333;border-right:1px solid #333;padding:6px;text-align:center">总计：</td>
          <td style="border-top:1px solid #333;padding:6px;text-align:right">${esc(total.toFixed(2))}</td>
        </tr>
      </tbody>
    </table>
  </div>
  <div style="margin-top:10px;font-size:12px">${clauseHtml}</div>
</div>
  `.trim()
}

export type InvoiceResult =
  | { ok: true; invoice: InvoiceModel }
  | { ok: false; errors: Array<{ path: string[]; message: string }> }

export async function getInvoiceByShipmentSupplier(input: {
  shipmentId: string
  supplierId: string
}): Promise<InvoiceModel | null> {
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

  const totalsObj = (h.totals && typeof h.totals === 'object' ? h.totals : {}) as Record<string, unknown>
  const totals = {
    amountIncTax: Number(totalsObj.amountIncTax ?? 0) || 0,
    amountIncTaxCnUpper: String(totalsObj.amountIncTaxCnUpper ?? ''),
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
    lines: lines.rows.map((r) => ({
      lineNo: r.line_no,
      itemName: r.item_name,
      unit: r.unit,
      quantity: Number(r.quantity),
      unitPrice: Number(r.unit_price),
      lineSubtotal: r.line_subtotal === null ? Number(r.quantity) * Number(r.unit_price) : Number(r.line_subtotal),
      remark: r.remark,
    })),
    contract: contract.rows.length
      ? {
          contentJson:
            (contract.rows[0].content_json && typeof contract.rows[0].content_json === 'object'
              ? (contract.rows[0].content_json as Record<string, unknown>)
              : {}) ?? {},
          contentHtml: contract.rows[0].content_html,
        }
      : null,
  }
}

export async function getInvoiceById(id: string): Promise<InvoiceModel | null> {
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

  const totalsObj = (h.totals && typeof h.totals === 'object' ? h.totals : {}) as Record<string, unknown>
  const totals = {
    amountIncTax: Number(totalsObj.amountIncTax ?? 0) || 0,
    amountIncTaxCnUpper: String(totalsObj.amountIncTaxCnUpper ?? ''),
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
    lines: lines.rows.map((r) => ({
      lineNo: r.line_no,
      itemName: r.item_name,
      unit: r.unit,
      quantity: Number(r.quantity),
      unitPrice: Number(r.unit_price),
      lineSubtotal: r.line_subtotal === null ? Number(r.quantity) * Number(r.unit_price) : Number(r.line_subtotal),
      remark: r.remark,
    })),
    contract: contract.rows.length
      ? {
          contentJson:
            (contract.rows[0].content_json && typeof contract.rows[0].content_json === 'object'
              ? (contract.rows[0].content_json as Record<string, unknown>)
              : {}) ?? {},
          contentHtml: contract.rows[0].content_html,
        }
      : null,
  }
}

export async function upsertInvoice(input: UpsertInvoiceInput): Promise<InvoiceResult> {
  const user = await getCurrentUser()
  if (!user) return { ok: false, errors: [{ path: [], message: '未登录' }] }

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
        const lineSubtotal = ln.quantity * ln.unitPrice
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

      // auto contract model if missing/empty
      const isEmptyContract = !data.contractJson || Object.keys(data.contractJson).length === 0
      const contractLines: ContractLine[] = data.lines.map((ln) => {
        const qty = ln.quantity
        const unitPriceIncTax = ln.unitPrice
        const lineTotal = Math.round(qty * unitPriceIncTax * 100) / 100
        return {
          spec: ln.itemName.trim(),
          productName: ln.itemName.trim(),
          quantity: qty,
          unit: (ln.unit ?? '').trim() || '件',
          unitPriceIncTax,
          lineTotal,
        }
      })
      const supRow = (
        await client.query<{ name: string; code: string }>(
          `SELECT name, code::text AS code FROM erp.suppliers WHERE id = $1`,
          [data.supplierId],
        )
      ).rows[0]
      const contractJson = isEmptyContract
        ? (defaultContractJson({
            buyerName: EXPORT_SUPPLY_CONTRACT_DEMAND_SIDE_NAME,
            supplierName: supRow?.name ?? '',
            supplierCode: supRow?.code ?? '',
            signedAt: data.invoiceDate ?? new Date().toISOString().slice(0, 10),
            lines: contractLines,
            total: totals.amountIncTax,
          }) as Record<string, unknown>)
        : (data.contractJson as Record<string, unknown>)

      const contractHtml = data.contractHtml ?? renderContractHtml(contractJson)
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

