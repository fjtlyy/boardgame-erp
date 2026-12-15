import 'server-only'

import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx'

import type { ComponentsBom } from '@/config/accessoryConfig'
import { query } from '@/lib/db'
import { requireUser } from '@/server/auth'

type Align = (typeof AlignmentType)[keyof typeof AlignmentType]

type SupplierLite = { id: string; code: string; name: string }

export async function listInvoiceSuppliersForShipment(shipmentId: string): Promise<SupplierLite[]> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const r = await query<SupplierLite>(
    `SELECT DISTINCT sup.id, sup.code, sup.name
     FROM erp.shipments s
     JOIN erp.shipment_items si ON si.shipment_id = s.id
     JOIN erp.sub_contract_items sci
       ON sci.order_id = s.order_id
      AND sci.component_id = si.component_id
     JOIN erp.sub_contracts sc ON sc.id = sci.sub_contract_id
     JOIN erp.suppliers sup ON sup.id = sc.supplier_id
     WHERE s.id = $1
     ORDER BY sup.code ASC`,
    [shipmentId],
  )
  return r.rows
}

type ShipmentHeader = {
  shipment_id: string
  shipment_code: string
  batch_no: number
  ship_date: string | null
  carrier: string | null
  tracking_no: string | null
  order_id: string
  order_code: string
  order_title: string
  customer_code: string
  customer_name: string
  currency: string
  total_amount: string | null
  components: ComponentsBom
}

type ShipmentItemRow = { component_id: string; quantity: number }

type AllocRow = { component_id: string; supplier_id: string; allocated_quantity: number }

type InvoiceLine = {
  itemName: string
  quantity: number
  unit: string
  unitPrice: string
  remark: string
}

function cell(text: string, opts?: { bold?: boolean; align?: Align; wPct?: number }) {
  return new TableCell({
    width: opts?.wPct ? { size: opts.wPct, type: WidthType.PERCENTAGE } : undefined,
    margins: { top: 90, bottom: 90, left: 120, right: 120 },
    borders: {
      top: { style: BorderStyle.SINGLE, size: 1, color: '8A1F2D' },
      bottom: { style: BorderStyle.SINGLE, size: 1, color: '8A1F2D' },
      left: { style: BorderStyle.SINGLE, size: 1, color: '8A1F2D' },
      right: { style: BorderStyle.SINGLE, size: 1, color: '8A1F2D' },
    },
    children: [
      new Paragraph({
        alignment: opts?.align as unknown as never,
        children: [new TextRun({ text, bold: opts?.bold })],
      }),
    ],
  })
}

function splitPiecesByAllocation(
  shippedPieces: number,
  allocs: Array<{ supplierId: string; allocated: number }>,
): Map<string, number> {
  const out = new Map<string, number>()
  const total = allocs.reduce((s, a) => s + a.allocated, 0)
  if (total <= 0) return out
  const sorted = [...allocs].sort((a, b) => a.supplierId.localeCompare(b.supplierId))
  let remain = shippedPieces
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i]
    const isLast = i === sorted.length - 1
    const qty = isLast ? remain : Math.floor((shippedPieces * a.allocated) / total)
    remain -= qty
    out.set(a.supplierId, (out.get(a.supplierId) ?? 0) + qty)
  }
  return out
}

export async function buildShipmentInvoiceDocxBuffer(input: {
  shipmentId: string
  supplierId: string
}): Promise<{ filename: string; buf: ArrayBuffer }> {
  const head = await query<ShipmentHeader>(
    `SELECT
       s.id AS shipment_id,
       s.code AS shipment_code,
       s.batch_no,
       s.ship_date::text,
       s.carrier,
       s.tracking_no,
       o.id AS order_id,
       o.code AS order_code,
       o.title AS order_title,
       c.code AS customer_code,
       c.name AS customer_name,
       o.currency,
       o.total_amount::text AS total_amount,
       o.components
     FROM erp.shipments s
     JOIN erp.orders o ON o.id = s.order_id
     JOIN erp.customers c ON c.id = o.customer_id
     WHERE s.id = $1`,
    [input.shipmentId],
  )
  if (!head.rows.length) throw new Error('未找到发货批次')
  const h = head.rows[0]

  const sup = await query<SupplierLite>(
    `SELECT id, code, name FROM erp.suppliers WHERE id = $1`,
    [input.supplierId],
  )
  if (!sup.rows.length) throw new Error('未找到供应商')
  const supplier = sup.rows[0]

  const items = await query<ShipmentItemRow>(
    `SELECT component_id, quantity
     FROM erp.shipment_items
     WHERE shipment_id = $1
     ORDER BY component_id`,
    [input.shipmentId],
  )

  const alloc = await query<AllocRow>(
    `SELECT sci.component_id, sc.supplier_id, SUM(sci.allocated_quantity)::int AS allocated_quantity
     FROM erp.sub_contract_items sci
     JOIN erp.sub_contracts sc ON sc.id = sci.sub_contract_id
     WHERE sci.order_id = $1
     GROUP BY sci.component_id, sc.supplier_id`,
    [h.order_id],
  )
  const allocByComponent = new Map<string, Array<{ supplierId: string; allocated: number }>>()
  for (const r of alloc.rows) {
    const arr = allocByComponent.get(r.component_id) ?? []
    arr.push({ supplierId: r.supplier_id, allocated: r.allocated_quantity })
    allocByComponent.set(r.component_id, arr)
  }

  const bom = h.components as ComponentsBom
  const bomById = new Map(bom.items.map((x) => [x.id, x]))

  const bomByGroup = new Map<string, string[]>()
  for (const it of bom.items) {
    const g = (it.productGroup ?? '').trim()
    if (!g) continue
    const arr = bomByGroup.get(g) ?? []
    arr.push(it.id)
    bomByGroup.set(g, arr)
  }

  // 该批次中每个 component 的“本供应商应开票件数”（按拆单分配比例拆分）
  const piecesByComponent = new Map<string, number>()
  for (const it of items.rows) {
    const allocs = allocByComponent.get(it.component_id) ?? []
    const split = splitPiecesByAllocation(it.quantity, allocs)
    const myPieces = split.get(input.supplierId) ?? 0
    if (myPieces <= 0) continue
    piecesByComponent.set(it.component_id, myPieces)
  }

  // helpers
  function perSetQtyFor(componentId: string): number {
    const it = bomById.get(componentId)
    if (!it) return 0
    const v = it.values as Record<string, unknown> | undefined
    const q = typeof v?.quantity === 'number' ? (v.quantity as number) : typeof it.quantity === 'number' ? it.quantity : 0
    return Number.isFinite(q) ? q : 0
  }

  function setsFor(componentId: string, pieces: number): { sets: number; remainder: number; per: number } {
    const per = perSetQtyFor(componentId)
    if (per <= 0) return { sets: 0, remainder: pieces, per }
    const sets = Math.floor(pieces / per)
    const remainder = pieces - sets * per
    return { sets, remainder, per }
  }

  const lines: InvoiceLine[] = []
  const consumed = new Set<string>()
  const invoiceOrderCode = `${h.order_code}-${String(h.batch_no).padStart(2, '0')}`

  // 1) 优先识别“整套商品”：同一商品组（>1 配件）在该批次中，各配件可换算出的套数一致，则按“套”出 1 行
  for (const [, componentIds] of bomByGroup.entries()) {
    if (componentIds.length <= 1) continue
    const present = componentIds.filter((cid) => (piecesByComponent.get(cid) ?? 0) > 0)
    if (present.length !== componentIds.length) continue
    const counts = componentIds.map((cid) => setsFor(cid, piecesByComponent.get(cid) ?? 0).sets)
    const min = Math.min(...counts)
    const max = Math.max(...counts)
    if (min <= 0 || min !== max) continue

    const any = bomById.get(componentIds[0]!)
    const productName = (any?.productName ?? '').trim() || '未命名产品'
    lines.push({
      itemName: productName,
      quantity: min,
      unit: '套',
      unitPrice: '________',
      remark: `整套产品（按本批次装箱口径）`,
    })
    for (const cid of componentIds) consumed.add(cid)
  }

  // 2) 其余按“配件套数”显示：如 游戏卡牌100套（每套25张）
  for (const [componentId, pieces] of piecesByComponent.entries()) {
    if (consumed.has(componentId)) continue
    const bomItem = bomById.get(componentId)
    const baseName =
      (bomItem?.productName ?? '').trim() ||
      (bomItem?.alias ?? '').trim() ||
      (typeof bomItem?.values?.alias === 'string' ? String((bomItem!.values as Record<string, unknown>).alias) : '') ||
      componentId.slice(0, 8)

    const { sets, remainder, per } = setsFor(componentId, pieces)
    if (sets > 0 && per > 0) {
      const extra = remainder > 0 ? `；余${remainder}张未计入套数` : ''
      lines.push({
        itemName: baseName,
        quantity: sets,
        unit: '套',
        unitPrice: '________',
        remark: `配件：每套${per}张${extra}`,
      })
    } else {
      // 无法换算套数 → 退化为件数
      lines.push({
        itemName: baseName,
        quantity: pieces,
        unit: '件',
        unitPrice: '________',
        remark: `按件数口径（未配置单套用量）`,
      })
    }
  }

  if (lines.length === 0) {
    throw new Error('该发货批次未找到可归属于此供应商的发货明细（请检查拆单分配与本批次装箱内容）')
  }

  const title = `开票样式/要求（供应商开具）`
  const now = new Date()
  const date = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`

  // 票面式布局（用表格+边框模拟发票图片效果）
  const paper = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      // 标题
      new TableRow({
        children: [
          new TableCell({
            columnSpan: 2,
            borders: {
              top: { style: BorderStyle.SINGLE, size: 2, color: '8A1F2D' },
              bottom: { style: BorderStyle.SINGLE, size: 2, color: '8A1F2D' },
              left: { style: BorderStyle.SINGLE, size: 2, color: '8A1F2D' },
              right: { style: BorderStyle.SINGLE, size: 2, color: '8A1F2D' },
            },
            margins: { top: 160, bottom: 120, left: 120, right: 120 },
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [
                  new TextRun({ text: '电子发票（增值税专用发票）', bold: true }),
                  new TextRun({ text: `    ${invoiceOrderCode}`, bold: true }),
                ],
              }),
              new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [new TextRun({ text: `开票日期：${date}` })],
              }),
            ],
          }),
        ],
      }),
      // 购方/销方
      new TableRow({
        children: [
          new TableCell({
            borders: {
              top: { style: BorderStyle.SINGLE, size: 2, color: '8A1F2D' },
              bottom: { style: BorderStyle.SINGLE, size: 1, color: '8A1F2D' },
              left: { style: BorderStyle.SINGLE, size: 2, color: '8A1F2D' },
              right: { style: BorderStyle.SINGLE, size: 1, color: '8A1F2D' },
            },
            margins: { top: 140, bottom: 140, left: 140, right: 140 },
            width: { size: 50, type: WidthType.PERCENTAGE },
            children: [
              new Paragraph({ children: [new TextRun({ text: '购方信息', bold: true })] }),
              new Paragraph({ children: [new TextRun({ text: '名称：____________________________' })] }),
              new Paragraph({ children: [new TextRun({ text: '纳税人识别号：____________________' })] }),
              new Paragraph({ children: [new TextRun({ text: '地址电话：________________________' })] }),
              new Paragraph({ children: [new TextRun({ text: '开户行账号：______________________' })] }),
            ],
          }),
          new TableCell({
            borders: {
              top: { style: BorderStyle.SINGLE, size: 2, color: '8A1F2D' },
              bottom: { style: BorderStyle.SINGLE, size: 1, color: '8A1F2D' },
              left: { style: BorderStyle.SINGLE, size: 1, color: '8A1F2D' },
              right: { style: BorderStyle.SINGLE, size: 2, color: '8A1F2D' },
            },
            margins: { top: 140, bottom: 140, left: 140, right: 140 },
            width: { size: 50, type: WidthType.PERCENTAGE },
            children: [
              new Paragraph({ children: [new TextRun({ text: '销方信息', bold: true })] }),
              new Paragraph({ children: [new TextRun({ text: `名称：${supplier.name}` })] }),
              new Paragraph({ children: [new TextRun({ text: '纳税人识别号：____________________' })] }),
              new Paragraph({ children: [new TextRun({ text: '地址电话：________________________' })] }),
              new Paragraph({ children: [new TextRun({ text: '开户行账号：______________________' })] }),
            ],
          }),
        ],
      }),
      // 明细表头
      new TableRow({
        children: [
          new TableCell({
            columnSpan: 2,
            borders: {
              top: { style: BorderStyle.SINGLE, size: 1, color: '8A1F2D' },
              bottom: { style: BorderStyle.SINGLE, size: 1, color: '8A1F2D' },
              left: { style: BorderStyle.SINGLE, size: 2, color: '8A1F2D' },
              right: { style: BorderStyle.SINGLE, size: 2, color: '8A1F2D' },
            },
            margins: { top: 120, bottom: 120, left: 120, right: 120 },
            children: [
              new Paragraph({
                children: [new TextRun({ text: '项目名称 / 单位 / 数量 / 单价 / 备注（按本发货批次）', bold: true })],
              }),
            ],
          }),
        ],
      }),
      // 明细内容（嵌套一张无外边距表）
      new TableRow({
        children: [
          new TableCell({
            columnSpan: 2,
            borders: {
              top: { style: BorderStyle.SINGLE, size: 1, color: '8A1F2D' },
              bottom: { style: BorderStyle.SINGLE, size: 2, color: '8A1F2D' },
              left: { style: BorderStyle.SINGLE, size: 2, color: '8A1F2D' },
              right: { style: BorderStyle.SINGLE, size: 2, color: '8A1F2D' },
            },
            margins: { top: 120, bottom: 120, left: 120, right: 120 },
            children: [
              new Table({
                width: { size: 100, type: WidthType.PERCENTAGE },
                rows: [
                  new TableRow({
                    children: [
                      cell('项目名称', { bold: true, wPct: 44 }),
                      cell('单位', { bold: true, wPct: 10, align: AlignmentType.CENTER }),
                      cell('数量', { bold: true, wPct: 14, align: AlignmentType.RIGHT }),
                      cell('单价', { bold: true, wPct: 14, align: AlignmentType.RIGHT }),
                      cell('备注', { bold: true, wPct: 18 }),
                    ],
                  }),
                  ...lines.map(
                    (ln) =>
                      new TableRow({
                        children: [
                          cell(ln.itemName, { wPct: 44 }),
                          cell(ln.unit, { wPct: 10, align: AlignmentType.CENTER }),
                          cell(String(ln.quantity), { wPct: 14, align: AlignmentType.RIGHT }),
                          cell(ln.unitPrice, { wPct: 14, align: AlignmentType.RIGHT }),
                          cell(ln.remark, { wPct: 18 }),
                        ],
                      }),
                  ),
                ],
              }),
            ],
          }),
        ],
      }),
    ],
  })

  const notes = new Paragraph({
    children: [
      new TextRun({ text: '三、对工厂/供应商的要求', bold: true }),
      new TextRun({
        text:
          '\n1) 发票备注/附注：请注明订单号、发货批次号、物流单号（如有），便于退税资料匹配；' +
          '\n2) 发票内容应与本批次装箱明细一致（且按拆单分配比例归集到对应供应商）；' +
          '\n3) 开票后请回传发票扫描件/电子票。',
      }),
    ],
  })

  const doc = new Document({
    sections: [
      {
        children: [
          new Paragraph({ text: title, heading: HeadingLevel.HEADING_2, alignment: AlignmentType.CENTER }),
          new Paragraph({ text: '' }),
          paper,
          new Paragraph({ text: '' }),
          notes,
        ],
      },
    ],
  })

  const buf = await Packer.toBuffer(doc)
  const u8 = new Uint8Array(buf)
  const ab = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength)
  return { filename: `${invoiceOrderCode}-${supplier.code}-invoice.docx`, buf: ab }
}

