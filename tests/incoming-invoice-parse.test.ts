import { describe, expect, it } from 'vitest'

import {
  centsToYuan,
  moneyToCents,
  parseIncomingInvoiceText,
  suggestInvoiceType,
} from '@/lib/incoming-invoice-parse'

// 合成数电发票文本（版式仿真实发票，数据均为虚构）
const SYNTHETIC = `
发票号码: 12345678901234567890
电子发票(普通发票)
开票日期: 2026年01月15日
购 销
买 名 称:示例买方有限公司 售 名 称:示例卖方贸易有限公司
方 方
信 信
统一社会信用代码/纳税人识别号:91330000AAAAAAAAAA 统一社会信用代码/纳税人识别号:91330000BBBBBBBBBB
息 息
项目名称 规格型号 单位 数 量 单 价 金 额 税率/征收率 税 额
*办公用品*打印纸 A4
支 2 50.00 100.00 13% 13.00
*办公用品*打印纸 A4
-10.00 13% -1.30
合 计 ¥90.00 ¥11.70
价税合计(大写) 壹佰零壹圆柒角 (小写) ¥101.70
订单号:TEST-ORDER-001
开票人: 张三
`

describe('parseIncomingInvoiceText（合成数电发票）', () => {
  it('提取发票号码、日期、购销方与税号', () => {
    const r = parseIncomingInvoiceText(SYNTHETIC)
    expect(r.invoiceNumber).toBe('12345678901234567890')
    expect(r.invoiceDate).toBe('2026-01-15')
    expect(r.buyerName).toBe('示例买方有限公司')
    expect(r.sellerName).toBe('示例卖方贸易有限公司')
    expect(r.buyerTaxNo).toBe('91330000AAAAAAAAAA')
    expect(r.sellerTaxNo).toBe('91330000BBBBBBBBBB')
    expect(r.remark).toBe('订单号:TEST-ORDER-001')
  })

  it('提取明细行与折扣行，金额整数分', () => {
    const r = parseIncomingInvoiceText(SYNTHETIC)
    expect(r.lines).toHaveLength(2)
    expect(r.lines[0]).toMatchObject({
      unit: '支',
      quantity: 2,
      unitPrice: 50,
      taxRate: 0.13,
      amountCents: 10000,
      taxCents: 1300,
    })
    expect(r.lines[1].amountCents).toBe(-1000)
    expect(r.lines[1].taxCents).toBe(-130)
    expect(r.lines[1].quantity).toBeNull()
  })

  it('合计与价税合计，勾稽通过无警告', () => {
    const r = parseIncomingInvoiceText(SYNTHETIC)
    expect(r.amountCents).toBe(9000)
    expect(r.taxCents).toBe(1170)
    expect(r.totalCents).toBe(10170)
    expect(r.warnings).toEqual([])
  })

  it('勾稽不平时给出警告', () => {
    const bad = SYNTHETIC.replace('¥101.70', '¥999.99')
    const r = parseIncomingInvoiceText(bad)
    expect(r.warnings.some((w) => w.includes('勾稽不平'))).toBe(true)
  })

  it('明细合计与发票合计不一致时给出警告', () => {
    const bad = SYNTHETIC.replace('合 计 ¥90.00', '合 计 ¥80.00').replace('¥101.70', '¥91.70')
    const r = parseIncomingInvoiceText(bad)
    expect(r.warnings.some((w) => w.includes('明细金额合计'))).toBe(true)
  })

  it('缺字段时字段为 null 并警告，不抛错', () => {
    const r = parseIncomingInvoiceText('这不是发票\n随便一些文字')
    expect(r.invoiceNumber).toBeNull()
    expect(r.invoiceDate).toBeNull()
    expect(r.lines).toEqual([])
    expect(r.warnings.length).toBeGreaterThan(3)
  })
})

describe('moneyToCents / centsToYuan', () => {
  it('精确转换含负数与千分位', () => {
    expect(moneyToCents('92.92')).toBe(9292)
    expect(moneyToCents('-8.85')).toBe(-885)
    expect(moneyToCents('1,234.5')).toBe(123450)
    expect(centsToYuan(9500)).toBe('95.00')
    expect(centsToYuan(-885)).toBe('-8.85')
  })
})

describe('suggestInvoiceType（类型建议）', () => {
  it('税号匹配到供应商 → 供应商发票，否则费用发票', () => {
    expect(suggestInvoiceType(true)).toBe('supplier')
    expect(suggestInvoiceType(false)).toBe('expense')
  })
})

describe('专票明细同行版式（合成）', () => {
  const TEXT = `
发票号码: 11112222333344445555
电子发票（增值税专用发票）
开票日期: 2026年10月31日
买 名 称:示例买方有限公司 售 名 称:示例印务有限公司
统一社会信用代码/纳税人识别号:91330000AAAAAAAAAA 统一社会信用代码/纳税人识别号:91330000BBBBBBBBBB
项目名称 规格型号 单位 数 量 单 价 金 额 税率/征收率 税 额
*纸制品*卡片游戏套装 副 1856 5.8407079646018 10840.35 13% 1409.25
*纸制品*卡片游戏套装 副 1536 5.8407079646018 8971.33 13% 1166.27
合 计 ¥19811.68 ¥2575.52
价税合计（大写）贰万贰仟叁佰捌拾柒圆贰角整 （小写）¥22387.20
`
  it('品名单位数量超长单价全字段与价税合计小写', () => {
    const r = parseIncomingInvoiceText(TEXT)
    expect(r.lines).toHaveLength(2)
    expect(r.lines[0]).toMatchObject({ itemName: '*纸制品*卡片游戏套装', spec: null, unit: '副', quantity: 1856, amountCents: 1084035, taxCents: 140925 })
    expect(r.lines[0].unitPrice).toBeCloseTo(5.8407079646018, 12)
    expect(r.lines[1]).toMatchObject({ unit: '副', quantity: 1536, amountCents: 897133, taxCents: 116627 })
    expect(r.totalCents).toBe(2238720)
    expect(r.warnings).toEqual([])
  })
  it('价税合计原文缺失时按金额加税额推导并标注', () => {
    const r = parseIncomingInvoiceText(TEXT.replace(/价税合计.*\n/, ''))
    expect(r.totalCents).toBe(2238720)
    expect(r.warnings.some((w) => w.includes('推导'))).toBe(true)
  })
})

describe('专票明细真实文本层变体（合成）', () => {
  const head = `
发票号码: 11112222333344445555
电子发票（增值税专用发票）
开票日期: 2026年10月31日
买 名 称:示例买方有限公司 售 名 称:示例印务有限公司
统一社会信用代码/纳税人识别号:91330000AAAAAAAAAA 统一社会信用代码/纳税人识别号:91330000BBBBBBBBBB
项目名称 规格型号 单位 数 量 单 价 金 额 税率/征收率 税 额
`
  const tail = `
合 计 ¥19811.68 ¥2575.52
价税合计（大写）贰万贰仟叁佰捌拾柒圆贰角整 （小写）¥22387.20
`
  const expectLines = (text: string) => {
    const r = parseIncomingInvoiceText(head + text + tail)
    expect(r.lines).toHaveLength(2)
    expect(r.lines[0]).toMatchObject({ itemName: '*纸制品*卡片游戏套装', unit: '副', quantity: 1856, amountCents: 1084035, taxCents: 140925 })
    expect(r.lines[0].unitPrice).toBeCloseTo(5.8407079646018, 12)
    expect(r.lines[1]).toMatchObject({ itemName: '*纸制品*卡片游戏套装', unit: '副', quantity: 1536, amountCents: 897133, taxCents: 116627 })
    expect(r.lines[1].unitPrice).toBeCloseTo(5.8407079646018, 12)
    expect(r.warnings).toEqual([])
  }

  it('数量与单价粘连、分号分隔时按金额锚点拆分', () => {
    expectLines(`
*纸制品*卡片游戏套装;副;18565.8407079646018 10840.35 13% 1409.25
*纸制品*卡片游戏套装;副;15365.8407079646018 8971.33 13% 1166.27
`)
  })

  it('品名拆行且单位数量单价各占一行、数字内带空格', () => {
    expectLines(`
*纸制品*
卡片游戏套装
副
1856
5. 8407079646018
10840. 35 13% 1409. 25
*纸制品*
卡片游戏套装
副
1536
5. 8407079646018
8971. 33 13% 1166. 27
`)
  })

  it('列顺序交错（数量/单价在品名前后互换）', () => {
    expectLines(`
1856 副 *纸制品*卡片游戏套装 5.8407079646018 10840.35 13% 1409.25
5.8407079646018 1536 副 *纸制品*卡片游戏套装 8971.33 13% 1166.27
`)
  })

  it('全角数字与全角标点', () => {
    expectLines(`
＊纸制品＊卡片游戏套装；副；１８５６；５．８４０７０７９６４６０１８；１０８４０．３５ １３％ １４０９．２５
＊纸制品＊卡片游戏套装；副；１５３６；５．８４０７０７９６４６０１８；８９７１．３３ １３％ １１６６．２７
`)
  })

  it('数量单价落在金额行之后一行', () => {
    expectLines(`
*纸制品*卡片游戏套装 副 10840.35 13% 1409.25
1856 5.8407079646018
*纸制品*卡片游戏套装 副 8971.33 13% 1166.27
1536 5.8407079646018
`)
  })
})
