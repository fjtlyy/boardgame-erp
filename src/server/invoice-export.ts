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

import { formatCardQuantity } from '@/lib/contract-card-quantity'
import type { InvoiceModel } from '@/server/invoices'

type Align = (typeof AlignmentType)[keyof typeof AlignmentType]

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
        children: [new TextRun({ text: text || '\u00a0', bold: opts?.bold })],
      }),
    ],
  })
}

export async function buildInvoiceDocxBuffer(model: InvoiceModel): Promise<Buffer> {
  const title = `发票（网页保存版）`

  const head = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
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
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [
                  new TextRun({ text: '发票信息（系统导出）', bold: true }),
                  new TextRun({ text: `    ${model.id.slice(0, 8)}`, bold: true }),
                ],
              }),
              new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [new TextRun({ text: `开票日期：${model.invoiceDate}` })],
              }),
            ],
          }),
        ],
      }),
      new TableRow({
        children: [
          new TableCell({
            borders: {
              top: { style: BorderStyle.SINGLE, size: 2, color: '8A1F2D' },
              bottom: { style: BorderStyle.SINGLE, size: 1, color: '8A1F2D' },
              left: { style: BorderStyle.SINGLE, size: 2, color: '8A1F2D' },
              right: { style: BorderStyle.SINGLE, size: 1, color: '8A1F2D' },
            },
            width: { size: 50, type: WidthType.PERCENTAGE },
            children: [
              new Paragraph({ children: [new TextRun({ text: '购方信息', bold: true })] }),
              new Paragraph({ children: [new TextRun({ text: `名称：${model.buyerName}` })] }),
              new Paragraph({ children: [new TextRun({ text: '纳税人识别号：____________________' })] }),
            ],
          }),
          new TableCell({
            borders: {
              top: { style: BorderStyle.SINGLE, size: 2, color: '8A1F2D' },
              bottom: { style: BorderStyle.SINGLE, size: 1, color: '8A1F2D' },
              left: { style: BorderStyle.SINGLE, size: 1, color: '8A1F2D' },
              right: { style: BorderStyle.SINGLE, size: 2, color: '8A1F2D' },
            },
            width: { size: 50, type: WidthType.PERCENTAGE },
            children: [
              new Paragraph({ children: [new TextRun({ text: '销方信息', bold: true })] }),
              new Paragraph({ children: [new TextRun({ text: `名称：${model.supplierName}` })] }),
              new Paragraph({
                children: [
                  new TextRun({
                    text: `税务登记号：${model.supplierTaxRegistrationNo?.trim() ? model.supplierTaxRegistrationNo : '____________________'}`,
                  }),
                ],
              }),
            ],
          }),
        ],
      }),
    ],
  })

  const linesTable = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      new TableRow({
        children: [
          cell('货物或应税劳务名称', { bold: true, wPct: 34 }),
          cell('单位', { bold: true, wPct: 10, align: AlignmentType.CENTER }),
          cell('数量', { bold: true, wPct: 12, align: AlignmentType.RIGHT }),
          cell('单价', { bold: true, wPct: 14, align: AlignmentType.RIGHT }),
          cell('行小计', { bold: true, wPct: 10, align: AlignmentType.RIGHT }),
          cell('备注', { bold: true, wPct: 20 }),
        ],
      }),
      ...model.lines.map(
        (ln) =>
          new TableRow({
            children: [
              cell(ln.itemName, { wPct: 34 }),
              cell(ln.unit ?? '', { wPct: 10, align: AlignmentType.CENTER }),
              cell(String(ln.quantity), { wPct: 12, align: AlignmentType.RIGHT }),
              cell(String(ln.unitPrice), { wPct: 14, align: AlignmentType.RIGHT }),
              cell(String(ln.lineSubtotal.toFixed(2)), { wPct: 10, align: AlignmentType.RIGHT }),
              cell(ln.remark ?? '', { wPct: 20 }),
            ],
          }),
      ),
      new TableRow({
        children: [
          cell('价税合计', { bold: true, wPct: 34 }),
          cell('', { wPct: 10 }),
          cell('', { wPct: 12 }),
          cell('', { wPct: 14 }),
          cell('', { wPct: 10 }),
          cell(
            `${model.currency} ${model.totals.amountIncTax.toFixed(2)}（${model.totals.amountIncTaxCnUpper}）`,
            { bold: true, wPct: 20 },
          ),
        ],
      }),
    ],
  })

  const doc = new Document({
    sections: [
      {
        children: [
          new Paragraph({ text: title, heading: HeadingLevel.HEADING_2, alignment: AlignmentType.CENTER }),
          new Paragraph({ text: '' }),
          head,
          new Paragraph({ text: '' }),
          linesTable,
        ],
      },
    ],
  })

  return Buffer.from(await Packer.toBuffer(doc))
}

export async function buildInvoiceContractDocxBuffer(model: InvoiceModel): Promise<Buffer> {
  const cj = (model.contract?.contentJson ?? {}) as Record<string, unknown>
  const title = String(cj.title ?? '出口产品供需合同')
  const contractNo = String(cj.contractNo ?? '')
  const signedAt = String(cj.signedAt ?? model.invoiceDate)
  const cjLines = Array.isArray(cj.lines) ? (cj.lines as Record<string, unknown>[]) : []
  // 金额与行数量/单价以发票数据为准，不采用合同 JSON 里的 totalAmount/行金额
  // （旧数据可能被客户端伪造）；合同 JSON 只提供规格/品名等描述性字段。
  const total = model.totals.amountIncTax
  const clauses = Array.isArray(cj.clauses) ? (cj.clauses as unknown[]) : []

  const doc = new Document({
    sections: [
      {
        children: [
          new Paragraph({ text: title, heading: HeadingLevel.TITLE, alignment: AlignmentType.CENTER }),
          new Paragraph({ text: '' }),
          new Paragraph({
            children: [
              new TextRun({ text: '购方：', bold: true }),
              new TextRun(model.buyerName),
            ],
          }),
          new Paragraph({
            children: [
              new TextRun({ text: '销方：', bold: true }),
              new TextRun(model.supplierName),
            ],
          }),
          new Paragraph({
            children: [
              new TextRun({ text: '合同编号：', bold: true }),
              new TextRun(contractNo || '—'),
              new TextRun({ text: '    签订时间：', bold: true }),
              new TextRun(signedAt || '—'),
            ],
          }),
          new Paragraph({ text: '' }),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [
              new TableRow({
                children: [
                  cell('产品名称、种类、规格', { bold: true, wPct: 24 }),
                  cell('图片', { bold: true, wPct: 10, align: AlignmentType.CENTER }),
                  cell('产品名称', { bold: true, wPct: 12 }),
                  cell('数量', { bold: true, wPct: 8, align: AlignmentType.RIGHT }),
                  cell('单位', { bold: true, wPct: 6, align: AlignmentType.CENTER }),
                  cell('卡牌数量（张/套）', { bold: true, wPct: 10, align: AlignmentType.RIGHT }),
                  cell('卡牌总数量（张）', { bold: true, wPct: 10, align: AlignmentType.RIGHT }),
                  cell('单价（含税）', { bold: true, wPct: 10, align: AlignmentType.RIGHT }),
                  cell('总金额', { bold: true, wPct: 10, align: AlignmentType.RIGHT }),
                ],
              }),
              ...model.lines.map((ln, i) => {
                const cl = cjLines[i] ?? {}
                const spec = String(cl.spec ?? ln.itemName)
                const pn = String(cl.productName ?? ln.itemName)
                const qty = String(ln.quantity)
                const unit = ln.unit ?? '件'
                const up = String(ln.unitPrice)
                const lt = (Math.round(ln.quantity * ln.unitPrice * 100) / 100).toFixed(2)
                return new TableRow({
                  children: [
                    cell(spec, { wPct: 24 }),
                    cell('', { wPct: 10 }),
                    cell(pn, { wPct: 12 }),
                    cell(qty, { wPct: 8, align: AlignmentType.RIGHT }),
                    cell(unit, { wPct: 6, align: AlignmentType.CENTER }),
                    cell(formatCardQuantity(ln.cardsPerSet), { wPct: 10, align: AlignmentType.RIGHT }),
                    cell(formatCardQuantity(ln.cardTotal), { wPct: 10, align: AlignmentType.RIGHT }),
                    cell(up, { wPct: 10, align: AlignmentType.RIGHT }),
                    cell(lt, { wPct: 10, align: AlignmentType.RIGHT }),
                  ],
                })
              }),
              new TableRow({
                children: [
                  cell('总计：', { bold: true, wPct: 24 }),
                  cell('', { wPct: 10 }),
                  cell('', { wPct: 12 }),
                  cell('', { wPct: 8 }),
                  cell('', { wPct: 6 }),
                  cell('', { wPct: 10 }),
                  cell('', { wPct: 10 }),
                  cell('', { wPct: 10 }),
                  cell(total.toFixed(2), { bold: true, wPct: 10, align: AlignmentType.RIGHT }),
                ],
              }),
            ],
          }),
          new Paragraph({ text: '' }),
          ...clauses.map((c) => new Paragraph({ text: String(c || '').trim() || '\u00a0' })),
        ],
      },
    ],
  })

  return Buffer.from(await Packer.toBuffer(doc))
}

