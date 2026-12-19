import { injectCardQuantityIntoSpec } from './contract-card-quantity'
import { toCnUpperMoney } from './money-cn'
import {
  computeTotals,
  missingFields,
  validateDocuments,
  type CustomsHeader,
  type CustomsLine,
} from './customs-declaration'

/**
 * 出口单证 Excel 导出：SpreadsheetML（.xls）六工作表，对应六份单证
 * （报关单/INVOICE/CONTRACT/代理报关委托书/PACKING LIST/代理出口委托书）。
 * 项目无 xlsx 依赖，此格式 Excel/WPS 均可打开，
 * 避免为导出新增依赖与锁文件变更。
 */

export type CustomsExportMeta = {
  shipmentCode: string
  batchNo: number
  orderCode: string
  orderTitle: string
  customerName: string
  shipDate: string | null
  carrier: string | null
  trackingNo: string | null
}

function esc(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return ''
  return String(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function cell(v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === '') return '<Cell><Data ss:Type="String"></Data></Cell>'
  if (typeof v === 'number' && Number.isFinite(v)) {
    return `<Cell><Data ss:Type="Number">${v}</Data></Cell>`
  }
  return `<Cell><Data ss:Type="String">${esc(v)}</Data></Cell>`
}

function row(cells: Array<string | number | null | undefined>): string {
  return `<Row>${cells.map(cell).join('')}</Row>`
}

function sheet(name: string, rows: string[]): string {
  return `<Worksheet ss:Name="${esc(name)}"><Table>${rows.join('')}</Table></Worksheet>`
}

export function buildCustomsExcelXml(
  meta: CustomsExportMeta,
  header: CustomsHeader,
  lines: CustomsLine[],
): string {
  const totals = computeTotals(lines)
  const missing = missingFields(header, lines)
  const money = (cents: number | null) => (cents === null ? null : cents / 100)

  const declarationRows: string[] = [
    row(['出口报关单数据（草稿，以报关行申报为准）']),
    row(['发货批次', meta.shipmentCode, '批次号', meta.batchNo, '发货日', meta.shipDate]),
    row(['订单号', meta.orderCode, '订单标题', meta.orderTitle, '客户', meta.customerName]),
    row(['承运商', meta.carrier, '物流号', meta.trackingNo]),
    row([]),
    row(['合同协议号', header.contractNo, '发票号', header.invoiceNo, '装箱单号', header.packingNo]),
    row(['单证日期', header.documentDate, '合同签订时间', header.contractDate, '到达日期', header.arrivalDate]),
    row(['境内发货人（出口代理人）', header.agentName ?? header.domesticShipper, '统一社会信用代码', header.agentUscc ?? header.domesticShipperCode, '海关编码', header.agentCustomsCode]),
    row(['生产销售单位（卖方）', header.sellerName, '统一社会信用代码', header.sellerUscc, '海关编码', header.sellerCustomsCode]),
    row(['卖方地址', header.sellerAddress, '卖方电话', header.sellerPhone]),
    row(['出口代理人地址', header.agentAddress, '代理人电话', header.agentPhone]),
    row(['境外收货人', header.overseasConsignee, '收货人地址', header.consigneeAddress, '买方电话', header.buyerPhone]),
    row(['出境关别', header.exitCustoms, '离境口岸', header.departurePort, '运输方式', header.transportMode]),
    row(['运输工具及航次', header.transportTool, '提运单号', header.billNo, '许可证号', header.licenseNo]),
    row(['贸易方式', header.tradeMode, '征免性质', header.exemptionNature, '贸易国（地区）', header.tradeCountry]),
    row(['成交方式', header.incoterm, '运抵国（地区）', header.destinationCountry, '指运港', header.destinationPort]),
    row(['运费', money(header.freightCents), '保费', money(header.insuranceCents), '杂费', money(header.miscCents), '币制', header.currency]),
    row(['包装种类', header.packagingType, '其他包装种类', header.otherPackaging]),
    row(['结汇方式', header.paymentTerms, '运输方法', header.transportMethod]),
    row(['报关联系人', header.customsContactName, '联系电话', header.customsContactPhone]),
    row(['特殊关系确认', header.specialRelationship ? '是' : '否', '价格影响确认', header.priceImpact ? '是' : '否', '支付特许权使用费确认', header.royaltyPayment ? '是' : '否']),
    row(['标记唛码及备注', header.marks, '随附单证', header.attachedDocuments]),
    row(['金额口径', header.amountBasis]),
    row(['备注', header.remark]),
    row([]),
    row([
      '项号', '商品编码', '商品名称', '英文品名', '品牌', '申报要素', '规格型号',
      '法定数量', '法定单位', '数量', '单位', '单价', '总价',
      '币制', '原产国（地区）', '最终目的国（地区）', '境内货源地', '征免',
      '毛重(kg)', '净重(kg)', '体积(CBM)', '箱数', '数据来源',
    ]),
    ...lines.map((l, i) =>
      row([
        i + 1, l.hsCode, l.itemName, l.englishName, l.brand, l.declarationElements,
        l.spec, l.legalQuantity, l.legalUnit, l.quantity, l.unit, l.unitPrice,
        money(l.totalAmountCents), header.currency, l.originCountry,
        l.finalDestination, l.domesticSourcePlace, l.exemption,
        l.totalGrossKg, l.totalNetKg, l.totalVolumeCbm, l.cartonCount, l.source,
      ]),
    ),
    row([
      '', '', '合计', '', '', '', '',
      lines.reduce((a, l) => a + (l.legalQuantity ?? 0), 0), '',
      lines.reduce((a, l) => a + l.quantity, 0), '', '',
      money(totals.totalAmountCents), header.currency, '', '', '', '',
      totals.totalGrossKg, totals.totalNetKg, totals.totalVolumeCbm, totals.totalCartons, '',
    ]),
    row([]),
    row(['待补清单', missing.length ? missing.join('；') : '无']),
    row(['一致性警告', validateDocuments(header, lines).join('；') || '无']),
  ]

  // 装箱单：按行展开箱号范围（整箱 + 尾箱分开列示）
  const packingRows: string[] = [
    row(['装箱单数据（草稿）']),
    row(['发货批次', meta.shipmentCode, '订单号', meta.orderCode, '客户', meta.customerName]),
    row([]),
    row([
      '商品名称', '箱号范围', '箱数', '每箱数量', '本段数量', '单箱毛重(kg)', '单箱净重(kg)',
      '箱尺寸(cm)', '毛重小计(kg)', '净重小计(kg)', '体积小计(CBM)',
    ]),
  ]
  let cartonCursor = 1
  for (const l of lines) {
    const dims =
      l.cartonLengthCm && l.cartonWidthCm && l.cartonHeightCm
        ? `${l.cartonLengthCm}×${l.cartonWidthCm}×${l.cartonHeightCm}`
        : null
    if (!l.cartonCount || !l.setsPerCarton) {
      packingRows.push(
        row([l.itemName, '待补箱规', l.cartonCount, l.setsPerCarton, l.quantity,
          l.cartonGrossKg, l.cartonNetKg, dims, l.totalGrossKg, l.totalNetKg, l.totalVolumeCbm]),
      )
      continue
    }
    const tail = l.tailQuantity ?? l.quantity % l.setsPerCarton
    const full = tail === 0 ? l.cartonCount : l.cartonCount - 1
    const perCartonCbm =
      l.cartonLengthCm && l.cartonWidthCm && l.cartonHeightCm
        ? Math.round(((l.cartonLengthCm * l.cartonWidthCm * l.cartonHeightCm) / 1_000_000) * 10000) / 10000
        : null
    if (full > 0) {
      packingRows.push(
        row([
          l.itemName,
          full === 1 ? `${cartonCursor}` : `${cartonCursor}-${cartonCursor + full - 1}`,
          full, l.setsPerCarton, full * l.setsPerCarton,
          l.cartonGrossKg, l.cartonNetKg, dims,
          l.cartonGrossKg === null ? null : Math.round(full * l.cartonGrossKg * 1000) / 1000,
          l.cartonNetKg === null ? null : Math.round(full * l.cartonNetKg * 1000) / 1000,
          perCartonCbm === null ? null : Math.round(full * perCartonCbm * 10000) / 10000,
        ]),
      )
      cartonCursor += full
    }
    if (tail > 0) {
      const tailNet =
        l.cartonNetKg === null ? null : Math.round(((l.cartonNetKg * tail) / l.setsPerCarton) * 1000) / 1000
      const tailGross =
        l.cartonGrossKg === null || l.cartonNetKg === null || tailNet === null
          ? null
          : Math.round((tailNet + Math.max(0, l.cartonGrossKg - l.cartonNetKg)) * 1000) / 1000
      packingRows.push(
        row([
          `${l.itemName}（尾箱）`, `${cartonCursor}`, 1, tail, tail,
          tailGross, tailNet, dims, tailGross, tailNet, perCartonCbm,
        ]),
      )
      cartonCursor += 1
    }
  }
  packingRows.push(
    row(['合计', '', totals.totalCartons, '', lines.reduce((a, l) => a + l.quantity, 0),
      '', '', '', totals.totalGrossKg, totals.totalNetKg, totals.totalVolumeCbm]),
    row([]),
    row(['装箱单号', header.packingNo, '日期', header.documentDate, '目的地', header.destinationCountry]),
    row(['卖方', header.sellerName, 'SHIP TO', header.overseasConsignee, '出口代理人', header.agentName]),
    row(['包装种类', header.packagingType, '体积(CBM)', totals.totalVolumeCbm]),
  )

  const totalMoney = money(totals.totalAmountCents)
  const amountUpper =
    totals.totalAmountCents === null ? null : toCnUpperMoney(totals.totalAmountCents / 100)
  const desc = (l: CustomsLine) =>
    [l.brand, l.itemName, l.englishName].filter(Boolean).join(' ')
  const contractDesc = (l: CustomsLine) =>
    [desc(l), injectCardQuantityIntoSpec(l.spec ?? '', [], l.cardsPerSet)]
      .filter(Boolean)
      .join('；')
  const invoiceRows: string[] = [
    row(['INVOICE']),
    row(['INVOICE NO', header.invoiceNo, 'DATE', header.documentDate]),
    row(['卖方', header.sellerName, '卖方地址', header.sellerAddress]),
    row(['SHIP TO', header.overseasConsignee, '地址', header.consigneeAddress]),
    row(['出口代理人', header.agentName, header.agentNameEn, '地址', header.agentAddress]),
    row(['成交方式', `${header.incoterm ?? ''} ${header.destinationCountry ?? ''}`.trim(), '币制', header.currency]),
    row(['运费', money(header.freightCents), '保费', money(header.insuranceCents), '杂费', money(header.miscCents)]),
    row([]),
    row(['项号', '产品及型号 DESCRIPTION', '数量 QUANTITY', '单位', '单价 UNIT PRICE', '总价 AMOUNT']),
    ...lines.map((l, i) =>
      row([i + 1, desc(l), l.quantity, l.unit, l.unitPrice, money(l.totalAmountCents)]),
    ),
    row(['TOTAL AMOUNT', header.currency, totalMoney]),
  ]
  const contractRows: string[] = [
    row(['CONTRACT']),
    row(['合同编号', header.contractNo, '合同签订时间', header.contractDate]),
    row(['卖方', header.sellerName, '地址', header.sellerAddress, '电话', header.sellerPhone]),
    row(['买方', header.overseasConsignee, '地址', header.consigneeAddress, '电话', header.buyerPhone]),
    row(['出口代理人', header.agentName, header.agentNameEn, '地址', header.agentAddress, '电话', header.agentPhone]),
    row(['成交方式', `${header.incoterm ?? ''} ${header.destinationCountry ?? ''}`.trim(), '币制', header.currency]),
    row(['运费', money(header.freightCents), '保费', money(header.insuranceCents)]),
    row([]),
    row(['设备内容及型号', '数量', '单位', '单价', `总价(${header.currency})`]),
    ...lines.map((l) =>
      row([contractDesc(l), l.quantity, l.unit, l.unitPrice, money(l.totalAmountCents)]),
    ),
    row(['合计', header.currency, totalMoney]),
    row(['合同总金额大写', amountUpper]),
    row(['结汇方式', header.paymentTerms, '目的地', header.destinationCountry]),
    row(['运输方法', header.transportMethod, '到达日期', header.arrivalDate ? `不迟于${header.arrivalDate}` : null]),
  ]
  const packingListRows: string[] = [
    row(['PACKING LIST']),
    row(['PACKINGLIST NO', header.packingNo, 'DATE', header.documentDate]),
    row(['卖方', header.sellerName, '卖方地址', header.sellerAddress]),
    row(['SHIP TO', header.overseasConsignee, '地址', header.consigneeAddress]),
    row(['出口代理人', header.agentName, header.agentNameEn, '地址', header.agentAddress]),
    row([]),
    row(['项号', '产品及型号 DESCRIPTION', '数量 QUANTITY', '单位', '件数 PKS', '净重 NET WEIGHT(KG)', '毛重 GROSS WEIGHT(KG)']),
    ...lines.map((l, i) =>
      row([i + 1, desc(l), l.quantity, l.unit, l.cartonCount, l.totalNetKg, l.totalGrossKg]),
    ),
    row(['运输包装种类', header.packagingType, '其他包装种类', header.otherPackaging]),
    row(['目的地', header.destinationCountry, '体积(CBM)', totals.totalVolumeCbm]),
    row(['合计', '', lines.reduce((a, l) => a + l.quantity, 0), '', totals.totalCartons, totals.totalNetKg, totals.totalGrossKg]),
  ]
  const agencyRows: string[] = [
    row(['代理出口委托书']),
    row(['甲方（委托方）', header.sellerName, '地址', header.sellerAddress]),
    row(['乙方（受托方）', header.agentName, '地址', header.agentAddress]),
    row([]),
    row(['序号', '品名', '规格&型号', '净重(KG)', '毛重(KG)', '单价', '币种', '件数', '合计']),
    ...lines.map((l, i) =>
      row([i + 1, l.itemName, l.englishName ?? l.spec, l.totalNetKg, l.totalGrossKg,
        l.unitPrice, header.currency, l.cartonCount, money(l.totalAmountCents)]),
    ),
    row(['总计', '', '', totals.totalNetKg, totals.totalGrossKg, '', header.currency, totals.totalCartons, totalMoney]),
    row(['日期', header.documentDate]),
  ]
  const entrustRows: string[] = [
    row(['代理报关委托书（委托报关协议）']),
    row(['委托方', header.sellerName, '统一社会信用代码', header.sellerUscc]),
    row(['被委托方', header.agentName, '报关企业编码', header.agentCustomsCode]),
    row(['合同号', header.contractNo, '发票号', header.invoiceNo, '装箱单号', header.packingNo]),
    row(['提单号', header.billNo, '贸易方式', header.tradeMode]),
    row(['原产地/货源地', lines[0]?.domesticSourcePlace ?? null, '进出口日期', header.documentDate]),
    row(['其他要求', header.remark]),
    row(['委托方业务签章', '', '被委托方业务签章', '']),
    row(['经办报关员签字', header.customsContactName, '联系电话', header.customsContactPhone]),
  ]

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<?mso-application progid="Excel.Sheet"?>',
    '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"',
    ' xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">',
    sheet('报关单数据', declarationRows),
    sheet('INVOICE', invoiceRows),
    sheet('CONTRACT', contractRows),
    sheet('代理报关委托书', entrustRows),
    sheet('PACKING LIST', packingListRows),
    sheet('代理出口委托书', agencyRows),
    sheet('装箱明细', packingRows),
    '</Workbook>',
  ].join('\n')
}
