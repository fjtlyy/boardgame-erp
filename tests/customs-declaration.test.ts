import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  allocateBatchAmountCents,
  buildDeclarationElements,
  buildDocumentNumbers,
  computePacking,
  computeTotals,
  missingFields,
  splitAmountByWeights,
  suggestHsCode,
  validateDocuments,
  validateTotals,
  type CustomsHeader,
  type CustomsLine,
} from '@/lib/customs-declaration'
import { buildCustomsExcelXml } from '@/lib/customs-export'

function line(patch: Partial<CustomsLine>): CustomsLine {
  return {
    productKey: '示例桌游',
    itemName: '纸质游戏套装',
    englishName: 'paper game set',
    brand: '无品牌',
    declarationElements: '品牌类型：无品牌|种类：桌面游戏套装|品牌:无品牌',
    spec: '卡牌 63×88mm',
    hsCode: '9504904000',
    quantity: 100,
    unit: '套',
    cardsPerSet: 54,
    cardTotal: 5400,
    legalQuantity: 100,
    legalUnit: '副',
    finalDestination: '美国',
    domesticSourcePlace: '宁波其他（33029）',
    unitPrice: 10,
    totalAmountCents: 100000,
    originCountry: '中国',
    exemption: '一般征税',
    setsPerCarton: 20,
    cartonCount: 5,
    tailQuantity: 0,
    cartonGrossKg: 12,
    cartonNetKg: 11,
    cartonLengthCm: 60,
    cartonWidthCm: 40,
    cartonHeightCm: 30,
    totalGrossKg: 60,
    totalNetKg: 55,
    totalVolumeCbm: 0.36,
    source: '自动计算',
    notes: null,
    ...patch,
  }
}

function header(patch: Partial<CustomsHeader>): CustomsHeader {
  return {
    domesticShipper: '示例代理有限公司',
    domesticShipperCode: '91330000AGENT',
    overseasConsignee: 'Example Buyer Ltd',
    consigneeAddress: '1 Example Street',
    buyerPhone: '555-0100',
    transportMode: '水路运输',
    tradeMode: '一般贸易',
    exemptionNature: '一般征税',
    incoterm: 'CIF',
    tradeCountry: '美国',
    destinationCountry: '美国',
    destinationPort: '洛杉矶',
    exitCustoms: '示例海关',
    departurePort: '示例港',
    transportTool: null,
    billNo: null,
    licenseNo: null,
    currency: 'USD',
    marks: '退税 无纸化报关',
    attachedDocuments: null,
    remark: null,
    amountBasis: '分摊',
    status: 'draft',
    contractNo: 'ORD-2026-0001',
    invoiceNo: 'ORD-2026-0001-I-1',
    packingNo: 'ORD-2026-0001-P-1',
    documentDate: '2026-01-15',
    contractDate: '2026-01-01',
    arrivalDate: '2026-02-15',
    sellerName: '示例进出口有限公司',
    sellerAddress: '示例市示例路 1 号',
    sellerUscc: '91330000SELLER',
    sellerCustomsCode: '33020000AA',
    sellerPhone: null,
    agentName: '示例代理有限公司',
    agentNameEn: 'Example Agent Co., Ltd.',
    agentAddress: '示例市代理路 2 号',
    agentAddressEn: null,
    agentUscc: '91330000AGENT',
    agentCustomsCode: '33020000BB',
    agentPhone: '0574-00000000',
    freightCents: 152100,
    insuranceCents: 1000,
    miscCents: 0,
    packagingType: '纸制或纤维板制盒/箱',
    otherPackaging: null,
    paymentTerms: 'TT',
    transportMethod: 'Best Way',
    customsContactName: '示例联系人',
    customsContactPhone: '13800000000',
    specialRelationship: false,
    priceImpact: false,
    royaltyPayment: false,
    ...patch,
  }
}

describe('allocateBatchAmountCents（分批金额分摊）', () => {
  it('按累计套数比例分摊，各批之和等于订单总额', () => {
    // 订单 1000 套共 $10000.01，分三批 333/333/334
    const total = 1000001
    const b1 = allocateBatchAmountCents({
      orderTotalCents: total, orderTotalUnits: 1000, shippedBeforeUnits: 0, batchUnits: 333,
    })!
    const b2 = allocateBatchAmountCents({
      orderTotalCents: total, orderTotalUnits: 1000, shippedBeforeUnits: 333, batchUnits: 333,
    })!
    const b3 = allocateBatchAmountCents({
      orderTotalCents: total, orderTotalUnits: 1000, shippedBeforeUnits: 666, batchUnits: 334,
    })!
    expect(b1 + b2 + b3).toBe(total)
    expect(b1).toBe(333000)
  })

  it('订单总金额缺失或套数为 0 时返回 null（待手动填写）', () => {
    expect(
      allocateBatchAmountCents({
        orderTotalCents: null, orderTotalUnits: 100, shippedBeforeUnits: 0, batchUnits: 10,
      }),
    ).toBeNull()
    expect(
      allocateBatchAmountCents({
        orderTotalCents: 1000, orderTotalUnits: 0, shippedBeforeUnits: 0, batchUnits: 10,
      }),
    ).toBeNull()
  })

  it('splitAmountByWeights 最大余数法保证行合计等于总额', () => {
    expect(splitAmountByWeights(100, [1, 1, 1])).toEqual([34, 33, 33])
    expect(splitAmountByWeights(100000, [300, 100])).toEqual([75000, 25000])
  })
})

describe('computePacking（箱数/毛净重/体积，含尾箱）', () => {
  it('整箱：100 套每箱 20 套 = 5 箱', () => {
    const r = computePacking({
      quantity: 100, setsPerCarton: 20, cartonGrossKg: 12, cartonNetKg: 11,
      cartonLengthCm: 60, cartonWidthCm: 40, cartonHeightCm: 30,
    })
    expect(r).toEqual({
      cartonCount: 5, tailQuantity: 0,
      totalGrossKg: 60, totalNetKg: 55, totalVolumeCbm: 0.36,
    })
  })

  it('尾箱：110 套 = 5 整箱 + 尾箱 10 套，净重折算、毛重含皮重、体积按整箱', () => {
    const r = computePacking({
      quantity: 110, setsPerCarton: 20, cartonGrossKg: 12, cartonNetKg: 11,
      cartonLengthCm: 60, cartonWidthCm: 40, cartonHeightCm: 30,
    })
    expect(r.cartonCount).toBe(6)
    expect(r.tailQuantity).toBe(10)
    expect(r.totalNetKg).toBe(60.5) // 5×11 + 11×10/20
    expect(r.totalGrossKg).toBe(66.5) // 5×12 + (5.5 + 皮重 1)
    expect(r.totalVolumeCbm).toBe(0.432) // 6 箱 × 0.072
  })

  it('箱规不全时对应项为 null（待补，不编造）', () => {
    const r = computePacking({
      quantity: 50, setsPerCarton: null, cartonGrossKg: null, cartonNetKg: null,
      cartonLengthCm: null, cartonWidthCm: null, cartonHeightCm: null,
    })
    expect(r.cartonCount).toBeNull()
    expect(r.totalGrossKg).toBeNull()
    const partial = computePacking({
      quantity: 50, setsPerCarton: 10, cartonGrossKg: null, cartonNetKg: 9,
      cartonLengthCm: null, cartonWidthCm: null, cartonHeightCm: null,
    })
    expect(partial.cartonCount).toBe(5)
    expect(partial.totalNetKg).toBe(45)
    expect(partial.totalGrossKg).toBeNull()
    expect(partial.totalVolumeCbm).toBeNull()
  })
})

describe('computeTotals / validateTotals（合计勾稽）', () => {
  it('明细合计正确汇总', () => {
    const totals = computeTotals([line({}), line({ quantity: 50, totalAmountCents: 50000, cartonCount: 3, totalGrossKg: 36, totalNetKg: 33, totalVolumeCbm: 0.216 })])
    expect(totals).toEqual({
      totalAmountCents: 150000, totalCartons: 8,
      totalGrossKg: 96, totalNetKg: 88, totalVolumeCbm: 0.576,
    })
  })

  it('任一行缺失则合计为 null，不以 0 冒充完整', () => {
    expect(computeTotals([line({ totalGrossKg: null })]).totalGrossKg).toBeNull()
  })

  it('单头合计与明细不一致、毛重小于净重、单价×数量对不上时警告', () => {
    const lines = [line({ totalGrossKg: 50, totalNetKg: 55, unitPrice: 9 })]
    const warnings = validateTotals(lines, {
      totalAmountCents: 99999, totalCartons: 5,
      totalGrossKg: 50, totalNetKg: 55, totalVolumeCbm: 0.36,
    })
    expect(warnings.some((w) => w.includes('总价不一致'))).toBe(true)
    expect(warnings.some((w) => w.includes('毛重小于净重'))).toBe(true)
    expect(warnings.some((w) => w.includes('单价×数量'))).toBe(true)
  })

  it('勾稽一致时无警告', () => {
    const lines = [line({})]
    expect(validateTotals(lines, computeTotals(lines))).toEqual([])
  })
})

describe('missingFields（待补清单）', () => {
  it('必填齐全时为空', () => {
    expect(missingFields(header({}), [line({})])).toEqual([])
  })

  it('缺失项逐项列出', () => {
    const missing = missingFields(
      header({ domesticShipperCode: null, transportMode: null, marks: ' ' }),
      [line({ hsCode: null, englishName: null, legalQuantity: null, setsPerCarton: null, cartonCount: null, totalGrossKg: null })],
    )
    expect(missing).toContain('境内发货人统一社会信用代码/海关编码')
    expect(missing).toContain('运输方式')
    expect(missing).toContain('标记唛码')
    expect(missing.some((m) => m.includes('商品编码'))).toBe(true)
    expect(missing.some((m) => m.includes('每箱套数'))).toBe(true)
    expect(missing.some((m) => m.includes('毛重'))).toBe(true)
    expect(missing.some((m) => m.includes('英文品名'))).toBe(true)
    expect(missing.some((m) => m.includes('法定数量'))).toBe(true)
  })
})

describe('suggestHsCode（HS 建议，可改）', () => {
  it('卡牌建议 9504400000，纸质游戏套装建议 9504904000', () => {
    expect(suggestHsCode('定制卡牌', ['card'])).toBe('9504400000')
    expect(suggestHsCode('纸质游戏套装', ['card', 'box'])).toBe('9504904000')
    expect(suggestHsCode('未知散件', [])).toBeNull()
  })
})

describe('buildCustomsExcelXml（Excel 六单证导出）', () => {
  it('含六份单证工作表，尾箱单独列示，合计正确', () => {
    const xml = buildCustomsExcelXml(
      {
        shipmentCode: 'SHIP-ORD-2026-0001-01', batchNo: 1, orderCode: 'ORD-2026-0001',
        orderTitle: '示例订单', customerName: 'Example Buyer Ltd',
        shipDate: '2026-01-15', carrier: 'DHL', trackingNo: '123',
      },
      header({}),
      [line({ quantity: 110, cartonCount: 6, tailQuantity: 10, totalGrossKg: 66.5, totalNetKg: 60.5, totalVolumeCbm: 0.432, totalAmountCents: 110000, unitPrice: 10 })],
    )
    for (const name of ['报关单数据', 'INVOICE', 'CONTRACT', '代理报关委托书', 'PACKING LIST', '代理出口委托书', '装箱明细']) {
      expect(xml).toContain(`ss:Name="${name}"`)
    }
    expect(xml).toContain('尾箱')
    expect(xml).toContain('1-5') // 整箱箱号范围
    expect(xml).toContain('66.5')
    expect(xml).toContain('9504904000')
    expect(xml).toContain('ORD-2026-0001-I-1')
    expect(xml).toContain('ORD-2026-0001-P-1')
    expect(xml).toContain('paper game set')
    // 合同总金额大写：1100.00 -> 壹仟壹佰元整
    expect(xml).toContain('壹仟壹佰元整')
    // CONTRACT 卡牌数量两列，数值型可求和；无卡牌行显示 —
    expect(xml).toContain('卡牌数量（张/套）')
    expect(xml).toContain('卡牌总数量（张）')
    expect(xml).toContain('<Data ss:Type="Number">54</Data>')
    expect(xml).toContain('<Data ss:Type="Number">5400</Data>')
    const noCardXml = buildCustomsExcelXml(
      {
        shipmentCode: 'SHIP-1', batchNo: 1, orderCode: 'ORD-1',
        orderTitle: '示例', customerName: 'Example',
        shipDate: null, carrier: null, trackingNo: null,
      },
      header({}),
      [line({ cardsPerSet: null, cardTotal: null })],
    )
    expect(noCardXml).toContain('<Data ss:Type="String">—</Data>')
  })
})

describe('权限（生成/保存/导出限管理员，查看登录可用）', () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

  it('generate / save(PUT) / export 路由都校验管理员', () => {
    expect(read('src/app/api/shipments/[id]/customs/generate/route.ts')).toContain('getAdminUser')
    expect(read('src/app/api/shipments/[id]/customs/export/route.ts')).toContain('getAdminUser')
    const route = read('src/app/api/shipments/[id]/customs/route.ts')
    expect(route).toContain('getAdminUser') // PUT 保存
    expect(route).toContain('getCurrentUser') // GET 查看登录可用
  })

  it('页面要求登录，编辑控件按 isAdmin 禁用', () => {
    expect(read('src/app/(dashboard)/shipments/[id]/customs/page.tsx')).toContain('requireUser')
    expect(read('src/app/(dashboard)/shipments/[id]/customs/CustomsEditor.tsx')).toContain('disabled={!isAdmin}')
  })
})

describe('六单证编号与申报要素', () => {
  it('编号规则：合同=订单号，发票 -I-序，装箱单 -P-序', () => {
    expect(buildDocumentNumbers('ORD-2026-0001', 2)).toEqual({
      contractNo: 'ORD-2026-0001',
      invoiceNo: 'ORD-2026-0001-I-2',
      packingNo: 'ORD-2026-0001-P-2',
    })
  })

  it('申报要素模板填充品牌与种类，品牌缺省无品牌', () => {
    const text = buildDeclarationElements(null, null, '桌面游戏套装')
    expect(text).toContain('品牌类型：无品牌')
    expect(text).toContain('种类：桌面游戏套装')
    expect(text).toContain('不享受优惠关税')
  })
})

describe('validateDocuments（六单证一致性与费用口径）', () => {
  it('CIF 且运费保费齐全、合计完整时无警告', () => {
    // 总价 100000 分，运费+保费 153100 分 > 总价会警告，故用小费用
    const h = header({ freightCents: 10000, insuranceCents: 100 })
    expect(validateDocuments(h, [line({})])).toEqual([])
  })

  it('CIF 缺运费/保费、费用超过总价时警告（费用不另加总）', () => {
    const missing = validateDocuments(header({ freightCents: null, insuranceCents: null }), [line({})])
    expect(missing.some((w) => w.includes('运费未填写'))).toBe(true)
    expect(missing.some((w) => w.includes('保费未填写'))).toBe(true)
    const over = validateDocuments(header({}), [line({})])
    expect(over.some((w) => w.includes('超过货物总价'))).toBe(true)
  })

  it('件数/重量/体积不完整时警告装箱与报关无法勾稽', () => {
    const h = header({ freightCents: 100, insuranceCents: 10 })
    const warnings = validateDocuments(h, [
      line({ cartonCount: null, totalGrossKg: null, totalVolumeCbm: null }),
    ])
    expect(warnings.some((w) => w.includes('件数不完整'))).toBe(true)
    expect(warnings.some((w) => w.includes('毛重/净重不完整'))).toBe(true)
    expect(warnings.some((w) => w.includes('体积不完整'))).toBe(true)
  })
})
