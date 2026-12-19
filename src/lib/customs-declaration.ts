/**
 * 报关单草稿：纯计算逻辑（可单测，不依赖 DB）。
 *
 * 口径约定：
 * - 金额整数分；单价币种单位 4 位小数；重量 kg 3 位；体积 CBM 4 位。
 * - 本批金额按「累计发货套数比例」分摊订单总金额：用累计取整差额法，
 *   使各批次分摊之和恰好等于订单总金额（最后一批自动补齐尾差）。
 * - 箱数 = ceil(数量 / 每箱套数)；尾箱净重按套数比例折算，
 *   尾箱毛重 = 尾箱净重 + 整箱皮重（整箱毛重-整箱净重），
 *   尾箱体积按整箱尺寸计（外箱不变小）。全部可手动覆盖。
 */

export type CustomsLine = {
  productKey: string | null
  itemName: string
  englishName: string | null
  brand: string | null
  declarationElements: string | null
  spec: string | null
  hsCode: string | null
  quantity: number
  unit: string
  /** 卡牌每套张数之和（内部保留，合同只在规格文字逐牌组记张数） */
  cardsPerSet: number | null
  /** 卡牌总张数（内部保留，合同不展示）：套数×每套张数（本批实际发货张数优先），无卡牌为 null */
  cardTotal: number | null
  legalQuantity: number | null
  legalUnit: string | null
  finalDestination: string | null
  domesticSourcePlace: string | null
  unitPrice: number | null
  totalAmountCents: number | null
  originCountry: string | null
  exemption: string | null
  setsPerCarton: number | null
  cartonCount: number | null
  tailQuantity: number | null
  cartonGrossKg: number | null
  cartonNetKg: number | null
  cartonLengthCm: number | null
  cartonWidthCm: number | null
  cartonHeightCm: number | null
  totalGrossKg: number | null
  totalNetKg: number | null
  totalVolumeCbm: number | null
  source: string | null
  notes: string | null
}

export type CustomsHeader = {
  domesticShipper: string | null
  domesticShipperCode: string | null
  overseasConsignee: string | null
  consigneeAddress: string | null
  buyerPhone: string | null
  transportMode: string | null
  tradeMode: string | null
  exemptionNature: string | null
  incoterm: string | null
  tradeCountry: string | null
  destinationCountry: string | null
  destinationPort: string | null
  exitCustoms: string | null
  departurePort: string | null
  transportTool: string | null
  billNo: string | null
  licenseNo: string | null
  currency: string
  marks: string | null
  attachedDocuments: string | null
  remark: string | null
  amountBasis: string | null
  status: 'draft' | 'confirmed'
  // 六单证共用：编号与日期
  contractNo: string | null
  invoiceNo: string | null
  packingNo: string | null
  documentDate: string | null
  contractDate: string | null
  arrivalDate: string | null
  // 卖方（生产销售单位）快照
  sellerName: string | null
  sellerAddress: string | null
  sellerUscc: string | null
  sellerCustomsCode: string | null
  sellerPhone: string | null
  // 出口代理人（境内发货人）快照
  agentName: string | null
  agentNameEn: string | null
  agentAddress: string | null
  agentAddressEn: string | null
  agentUscc: string | null
  agentCustomsCode: string | null
  agentPhone: string | null
  // 费用（分）：CIF 口径下为总价构成说明，不另行加总
  freightCents: number | null
  insuranceCents: number | null
  miscCents: number | null
  packagingType: string | null
  otherPackaging: string | null
  paymentTerms: string | null
  transportMethod: string | null
  customsContactName: string | null
  customsContactPhone: string | null
  specialRelationship: boolean
  priceImpact: boolean
  royaltyPayment: boolean
}

export type CustomsTotals = {
  totalAmountCents: number | null
  totalCartons: number | null
  totalGrossKg: number | null
  totalNetKg: number | null
  totalVolumeCbm: number | null
}

export function roundTo(value: number, digits: number): number {
  const f = 10 ** digits
  return Math.round((value + Number.EPSILON) * f) / f
}

/**
 * 本批金额分摊（累计取整差额法）：
 * 本批 = round(订单总额 × (已发+本批)/订单总套数) − round(订单总额 × 已发/订单总套数)
 * 各批之和 = 订单总额，不留尾差。参数不合法返回 null。
 */
export function allocateBatchAmountCents(input: {
  orderTotalCents: number | null
  orderTotalUnits: number
  shippedBeforeUnits: number
  batchUnits: number
}): number | null {
  const { orderTotalCents, orderTotalUnits, shippedBeforeUnits, batchUnits } = input
  if (orderTotalCents === null || !Number.isFinite(orderTotalCents)) return null
  if (orderTotalUnits <= 0 || batchUnits <= 0 || shippedBeforeUnits < 0) return null
  const cum = (units: number) =>
    Math.round((orderTotalCents * Math.min(units, orderTotalUnits)) / orderTotalUnits)
  return cum(shippedBeforeUnits + batchUnits) - cum(shippedBeforeUnits)
}

/** 把总金额按权重拆到各行（最大余数法），保证行合计 = 总额。 */
export function splitAmountByWeights(totalCents: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + Math.max(0, b), 0)
  if (weights.length === 0) return []
  if (sum <= 0) return weights.map(() => 0)
  const raw = weights.map((w) => (totalCents * Math.max(0, w)) / sum)
  const floored = raw.map((v) => Math.floor(v))
  let remainder = totalCents - floored.reduce((a, b) => a + b, 0)
  const order = raw
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac)
  for (const { i } of order) {
    if (remainder <= 0) break
    floored[i] += 1
    remainder -= 1
  }
  return floored
}

export type PackingResult = {
  cartonCount: number | null
  tailQuantity: number | null
  totalGrossKg: number | null
  totalNetKg: number | null
  totalVolumeCbm: number | null
}

/** 按箱规计算箱数/尾箱/总毛净重/总体积；箱规不全的项返回 null（待补）。 */
export function computePacking(input: {
  quantity: number
  setsPerCarton: number | null
  cartonGrossKg: number | null
  cartonNetKg: number | null
  cartonLengthCm: number | null
  cartonWidthCm: number | null
  cartonHeightCm: number | null
}): PackingResult {
  const { quantity, setsPerCarton } = input
  if (!setsPerCarton || setsPerCarton <= 0 || quantity <= 0) {
    return { cartonCount: null, tailQuantity: null, totalGrossKg: null, totalNetKg: null, totalVolumeCbm: null }
  }
  const cartonCount = Math.ceil(quantity / setsPerCarton)
  const tailQuantity = quantity % setsPerCarton
  const fullCartons = tailQuantity === 0 ? cartonCount : cartonCount - 1

  let totalNetKg: number | null = null
  let totalGrossKg: number | null = null
  if (input.cartonNetKg !== null) {
    const tailNet = tailQuantity === 0 ? 0 : (input.cartonNetKg * tailQuantity) / setsPerCarton
    totalNetKg = roundTo(fullCartons * input.cartonNetKg + tailNet, 3)
  }
  if (input.cartonGrossKg !== null && input.cartonNetKg !== null) {
    const tare = Math.max(0, input.cartonGrossKg - input.cartonNetKg)
    const tailNet = tailQuantity === 0 ? 0 : (input.cartonNetKg * tailQuantity) / setsPerCarton
    const tailGross = tailQuantity === 0 ? 0 : tailNet + tare
    totalGrossKg = roundTo(fullCartons * input.cartonGrossKg + tailGross, 3)
  } else if (input.cartonGrossKg !== null) {
    // 只有毛重没有净重：尾箱毛重按比例折算（无皮重信息，属估算，界面标注）
    const tailGross =
      tailQuantity === 0 ? 0 : (input.cartonGrossKg * tailQuantity) / setsPerCarton
    totalGrossKg = roundTo(fullCartons * input.cartonGrossKg + tailGross, 3)
  }

  let totalVolumeCbm: number | null = null
  if (input.cartonLengthCm && input.cartonWidthCm && input.cartonHeightCm) {
    const perCartonCbm =
      (input.cartonLengthCm * input.cartonWidthCm * input.cartonHeightCm) / 1_000_000
    // 尾箱外箱尺寸不变，体积按整箱计
    totalVolumeCbm = roundTo(cartonCount * perCartonCbm, 4)
  }
  return { cartonCount, tailQuantity, totalGrossKg, totalNetKg, totalVolumeCbm }
}

/** 明细合计（任一行缺失则该项为 null，表示不完整而非 0）。 */
export function computeTotals(lines: CustomsLine[]): CustomsTotals {
  const sumOrNull = (
    pick: (l: CustomsLine) => number | null,
    digits: number,
  ): number | null => {
    if (lines.length === 0) return null
    let total = 0
    for (const l of lines) {
      const v = pick(l)
      if (v === null || !Number.isFinite(v)) return null
      total += v
    }
    return roundTo(total, digits)
  }
  return {
    totalAmountCents: sumOrNull((l) => l.totalAmountCents, 0),
    totalCartons: sumOrNull((l) => l.cartonCount, 0),
    totalGrossKg: sumOrNull((l) => l.totalGrossKg, 3),
    totalNetKg: sumOrNull((l) => l.totalNetKg, 3),
    totalVolumeCbm: sumOrNull((l) => l.totalVolumeCbm, 4),
  }
}

/** 勾稽校验：明细合计与单头合计不一致时返回警告列表。 */
export function validateTotals(lines: CustomsLine[], header: CustomsTotals): string[] {
  const warnings: string[] = []
  const computed = computeTotals(lines)
  const check = (
    label: string,
    a: number | null,
    b: number | null,
    tolerance: number,
  ) => {
    if (a !== null && b !== null && Math.abs(a - b) > tolerance) {
      warnings.push(`${label}不一致：明细合计 ${a}，单头合计 ${b}`)
    }
  }
  check('总价', computed.totalAmountCents, header.totalAmountCents, 0)
  check('件数（箱数）', computed.totalCartons, header.totalCartons, 0)
  check('毛重(kg)', computed.totalGrossKg, header.totalGrossKg, 0.001)
  check('净重(kg)', computed.totalNetKg, header.totalNetKg, 0.001)
  check('体积(CBM)', computed.totalVolumeCbm, header.totalVolumeCbm, 0.0001)
  for (const [i, l] of lines.entries()) {
    if (
      l.totalGrossKg !== null &&
      l.totalNetKg !== null &&
      l.totalGrossKg + 0.001 < l.totalNetKg
    ) {
      warnings.push(`第 ${i + 1} 行毛重小于净重，请核对`)
    }
    if (
      l.unitPrice !== null &&
      l.totalAmountCents !== null &&
      Math.abs(Math.round(l.unitPrice * l.quantity * 100) - l.totalAmountCents) > 1
    ) {
      warnings.push(`第 ${i + 1} 行单价×数量与总价不一致（差额超过 1 分）`)
    }
  }
  return warnings
}

const HEADER_REQUIRED: Array<[keyof CustomsHeader, string]> = [
  ['domesticShipper', '境内发货人'],
  ['domesticShipperCode', '境内发货人统一社会信用代码/海关编码'],
  ['overseasConsignee', '境外收货人'],
  ['transportMode', '运输方式'],
  ['tradeMode', '贸易方式'],
  ['exemptionNature', '征免性质'],
  ['incoterm', '成交方式'],
  ['destinationCountry', '运抵国（地区）'],
  ['destinationPort', '指运港'],
  ['marks', '标记唛码'],
  ['contractNo', '合同协议号'],
  ['invoiceNo', '发票号'],
  ['packingNo', '装箱单号'],
  ['documentDate', '单证日期'],
  ['sellerName', '卖方（生产销售单位）'],
  ['sellerAddress', '卖方地址'],
  ['agentName', '出口代理人（境内发货人）'],
  ['exitCustoms', '出境关别'],
  ['departurePort', '离境口岸'],
  ['packagingType', '包装种类'],
]

/** 待补清单：必填项缺失逐项列出，不编造。 */
export function missingFields(header: CustomsHeader, lines: CustomsLine[]): string[] {
  const missing: string[] = []
  for (const [key, label] of HEADER_REQUIRED) {
    const v = header[key]
    if (v === null || (typeof v === 'string' && v.trim() === '')) missing.push(label)
  }
  if (lines.length === 0) missing.push('商品明细（本批次无发货明细）')
  lines.forEach((l, i) => {
    const at = `第 ${i + 1} 行「${l.itemName}」`
    if (!l.hsCode?.trim()) missing.push(`${at}商品编码（HS）`)
    if (!l.spec?.trim() && !l.declarationElements?.trim()) missing.push(`${at}规格型号/申报要素`)
    if (!l.englishName?.trim()) missing.push(`${at}英文品名`)
    if (l.legalQuantity === null || !l.legalUnit?.trim()) missing.push(`${at}法定数量及单位`)
    if (!l.finalDestination?.trim()) missing.push(`${at}最终目的国（地区）`)
    if (!l.domesticSourcePlace?.trim()) missing.push(`${at}境内货源地`)
    if (l.totalAmountCents === null) missing.push(`${at}总价`)
    if (!l.originCountry?.trim()) missing.push(`${at}原产国（地区）`)
    if (!l.setsPerCarton) missing.push(`${at}每箱套数（箱规）`)
    if (l.cartonCount === null) missing.push(`${at}箱数`)
    if (l.totalGrossKg === null) missing.push(`${at}毛重`)
    if (l.totalNetKg === null) missing.push(`${at}净重`)
    if (l.totalVolumeCbm === null) missing.push(`${at}体积`)
  })
  return missing
}

/**
 * HS 编码建议（仅建议，必须可改并以报关行确认为准）：
 * 纸牌类 9504400000；纸质游戏套装/桌游类 9504904000。
 */
export function suggestHsCode(itemName: string, componentTypes: string[]): string | null {
  const text = `${itemName} ${componentTypes.join(' ')}`
  if (/卡牌|纸牌|扑克|playing cards/i.test(text) && !/桌游|棋盘|board game/i.test(text)) {
    return '9504400000'
  }
  if (/桌游|棋盘|游戏|board game|card game/i.test(text) || componentTypes.length > 0) {
    return '9504904000'
  }
  return null
}

export function normalizeProductKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ')
}

/** 单证编号规则：合同号=订单号，发票号=订单号-I-批次序，装箱单号=订单号-P-批次序。 */
export function buildDocumentNumbers(orderCode: string, batchNo: number): {
  contractNo: string
  invoiceNo: string
  packingNo: string
} {
  const seq = Math.max(1, Math.floor(batchNo) || 1)
  return {
    contractNo: orderCode,
    invoiceNo: `${orderCode}-I-${seq}`,
    packingNo: `${orderCode}-P-${seq}`,
  }
}

/** 申报要素：按模板填充品牌与种类（模板来自出口单证设置，可维护）。 */
export function buildDeclarationElements(
  template: string | null,
  brand: string | null,
  kind: string,
): string {
  const b = brand?.trim() || '无品牌'
  const tpl =
    template?.trim() ||
    '品牌类型：{brand}|出口享惠情况：出口货物在最终目的国（地区）不享受优惠关税|种类：{kind}|品牌:{brand}'
  return tpl.replaceAll('{brand}', b).replaceAll('{kind}', kind)
}

/**
 * 六单证一致性校验：一套数据出六份单证，核心数字必须一致。
 * - 发票总价 = 合同总价 = 报关总价 = 明细总价合计（同一数据源，此处校验费用口径）
 * - CIF 口径：运费/保费为总价构成说明，不另加总；缺失或超过总价时警告
 * - 装箱合计（件数/毛净重/体积）= 报关单件数/毛净重（同一 totals，此处校验完整性）
 */
export function validateDocuments(header: CustomsHeader, lines: CustomsLine[]): string[] {
  const warnings: string[] = []
  const totals = computeTotals(lines)
  if (totals.totalAmountCents !== null && totals.totalAmountCents <= 0) {
    warnings.push('单证总金额为 0 或负数，发票/合同/报关单总价异常，请核对')
  }
  const fees = (header.freightCents ?? 0) + (header.insuranceCents ?? 0) + (header.miscCents ?? 0)
  if ((header.incoterm ?? '').toUpperCase() === 'CIF') {
    if (header.freightCents === null) warnings.push('成交方式 CIF 但运费未填写，发票/合同/报关单运费栏将为空')
    if (header.insuranceCents === null) warnings.push('成交方式 CIF 但保费未填写，发票/合同/报关单保费栏将为空')
    if (totals.totalAmountCents !== null && fees > totals.totalAmountCents) {
      warnings.push('运费+保费+杂费超过货物总价，CIF 口径异常，请核对（费用为总价构成，不另行加总）')
    }
  } else if (fees > 0 && (header.incoterm ?? '').toUpperCase() === 'FOB') {
    warnings.push('成交方式 FOB 但填写了运费/保费，单证上将显示费用，请确认口径')
  }
  if (totals.totalCartons === null) warnings.push('装箱单件数不完整（有明细缺箱数），与报关单件数无法勾稽')
  if (totals.totalGrossKg === null || totals.totalNetKg === null) {
    warnings.push('毛重/净重不完整（有明细缺失），装箱单与报关单重量无法勾稽')
  }
  if (totals.totalVolumeCbm === null) warnings.push('体积不完整（有明细缺箱尺寸），装箱单体积将为空')
  const qtySum = lines.reduce((a, l) => a + l.quantity, 0)
  if (qtySum <= 0) warnings.push('明细数量合计为 0，六单证数量异常')
  return warnings
}
