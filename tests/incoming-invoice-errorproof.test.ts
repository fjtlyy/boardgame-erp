import { describe, expect, it } from 'vitest'

import { parseIncomingInvoiceText } from '@/lib/incoming-invoice-parse'
import {
  checkBuyerTitle,
  deductibleTaxCents,
  validateInvoiceSave,
  type InvoiceSaveInput,
} from '@/lib/incoming-invoice-validate'

const COMPANY = { name: '示例本公司有限公司', taxNo: '91330000CCCCCCCCCC' }
const TODAY = '2026-12-16'

function baseInput(patch: Partial<InvoiceSaveInput> = {}): InvoiceSaveInput {
  return {
    invoiceNumber: '12345678901234567890',
    invoiceType: 'supplier',
    invoiceKind: 'special',
    sellerName: '示例卖方有限公司',
    sellerTaxNo: '91330000BBBBBBBBBB',
    buyerName: COMPANY.name,
    buyerTaxNo: COMPANY.taxNo,
    invoiceDate: '2026-12-01',
    amountCents: 10000,
    taxCents: 1300,
    totalCents: 11300,
    supplierId: '00000000-0000-4000-8000-000000000001',
    lines: [
      { itemName: '卡牌', quantity: 10, unitPrice: 10, taxRate: 0.13, amountCents: 10000, taxCents: 1300 },
    ],
    ...patch,
  }
}

describe('购方抬头校验', () => {
  it('抬头与税号一致不异常', () => {
    expect(checkBuyerTitle(COMPANY.name, COMPANY.taxNo, COMPANY).abnormal).toBe(false)
  })
  it('个人抬头（无税号）异常', () => {
    const r = checkBuyerTitle('张三', null, COMPANY)
    expect(r.abnormal).toBe(true)
    expect(r.reasons.join()).toContain('无税号')
  })
  it('抬头异常未勾选确认时保存校验拒绝，勾选后放行', () => {
    const bad = baseInput({ buyerName: '别家公司有限公司' })
    expect(validateInvoiceSave(bad, COMPANY, TODAY).errors.join()).toContain('抬头异常')
    const acked = baseInput({ buyerName: '别家公司有限公司', buyerTitleAck: true })
    const v = validateInvoiceSave(acked, COMPANY, TODAY)
    expect(v.errors).toEqual([])
    expect(v.buyerCheck.abnormal).toBe(true)
  })
})

describe('服务端勾稽与格式校验', () => {
  it('金额+税额≠价税合计拒绝', () => {
    const v = validateInvoiceSave(baseInput({ totalCents: 99999 }), COMPANY, TODAY)
    expect(v.errors.join()).toContain('勾稽不平')
  })
  it('明细合计不一致拒绝', () => {
    const v = validateInvoiceSave(
      baseInput({ lines: [{ itemName: 'x', taxRate: 0.13, amountCents: 1, taxCents: 1300 }] }),
      COMPANY, TODAY,
    )
    expect(v.errors.join()).toContain('明细金额合计')
  })
  it('非法日期与未来日期拒绝', () => {
    expect(validateInvoiceSave(baseInput({ invoiceDate: '2026-99-99' }), COMPANY, TODAY).errors.join())
      .toContain('合法日期')
    expect(validateInvoiceSave(baseInput({ invoiceDate: '2027-01-01' }), COMPANY, TODAY).errors.join())
      .toContain('晚于今天')
  })
  it('发票号码位数与税号格式校验', () => {
    expect(validateInvoiceSave(baseInput({ invoiceNumber: '123' }), COMPANY, TODAY).errors.join())
      .toContain('发票号码位数')
    expect(validateInvoiceSave(baseInput({ sellerTaxNo: 'ABC' }), COMPANY, TODAY).errors.join())
      .toContain('销方税号格式')
  })
  it('费用发票关联字段一律清空且 pending', () => {
    const v = validateInvoiceSave(
      baseInput({
        invoiceType: 'expense',
        orderId: '00000000-0000-4000-8000-000000000002',
        shipmentId: '00000000-0000-4000-8000-000000000003',
      }),
      COMPANY, TODAY,
    )
    expect(v.associations).toEqual({ supplierId: null, orderId: null, shipmentId: null })
    expect(v.status).toBe('pending')
  })
  it('供应商发票未关联供应商只能 pending，关联后 confirmed', () => {
    expect(validateInvoiceSave(baseInput({ supplierId: null }), COMPANY, TODAY).status).toBe('pending')
    expect(validateInvoiceSave(baseInput(), COMPANY, TODAY).status).toBe('confirmed')
  })
  it('红字发票负数可保存并标注', () => {
    const v = validateInvoiceSave(
      baseInput({
        amountCents: -10000, taxCents: -1300, totalCents: -11300,
        lines: [{ itemName: '卡牌', quantity: -10, unitPrice: 10, taxRate: 0.13, amountCents: -10000, taxCents: -1300 }],
      }),
      COMPANY, TODAY,
    )
    expect(v.errors).toEqual([])
    expect(v.isRedLetter).toBe(true)
  })
  it('可抵扣税额仅专票计入', () => {
    expect(deductibleTaxCents('special', 1300)).toBe(1300)
    expect(deductibleTaxCents('ordinary', 1300)).toBe(0)
    expect(deductibleTaxCents('unknown', 1300)).toBe(0)
  })
})

const HEAD = (kindLine: string) => `
发票号码: 12345678901234567890
${kindLine}
开票日期: 2026年12月01日
买 名 称:示例本公司有限公司 售 名 称:示例卖方有限公司
统一社会信用代码/纳税人识别号:91330000CCCCCCCCCC 统一社会信用代码/纳税人识别号:91330000BBBBBBBBBB
项目名称 规格型号 单位 数 量 单 价 金 额 税率/征收率 税 额
`

describe('解析器防错扩展（合成文本）', () => {
  it('识别专票与普票种类', () => {
    const special = parseIncomingInvoiceText(
      HEAD('电子发票(增值税专用发票)') + '*游戏*卡牌\n套 10 10.00 100.00 13% 13.00\n合 计 ¥100.00 ¥13.00\n价税合计(小写) ¥113.00\n',
    )
    expect(special.invoiceKind).toBe('special')
    const ordinary = parseIncomingInvoiceText(
      HEAD('电子发票(普通发票)') + '*游戏*卡牌\n套 10 10.00 100.00 13% 13.00\n合 计 ¥100.00 ¥13.00\n价税合计(小写) ¥113.00\n',
    )
    expect(ordinary.invoiceKind).toBe('ordinary')
  })

  it('多页明细不截断：跳过分页表头，合计取最后一页', () => {
    const r = parseIncomingInvoiceText(
      HEAD('电子发票(普通发票)') +
        '*游戏*卡牌\n套 10 10.00 100.00 13% 13.00\n第 1 页\n' +
        '项目名称 规格型号 单位 数 量 单 价 金 额 税率/征收率 税 额\n' +
        '*游戏*盒子\n个 10 5.00 50.00 13% 6.50\n合 计 ¥150.00 ¥19.50\n价税合计(小写) ¥169.50\n',
    )
    expect(r.lines).toHaveLength(2)
    expect(r.amountCents).toBe(15000)
    expect(r.warnings).toEqual([])
  })

  it('免税/不征税行识别，税额为 0', () => {
    const r = parseIncomingInvoiceText(
      HEAD('电子发票(普通发票)') +
        '*服务*咨询费\n项 1 100.00 100.00 免税 ***\n合 计 ¥100.00 ¥0.00\n价税合计(小写) ¥100.00\n',
    )
    expect(r.lines).toHaveLength(1)
    expect(r.lines[0].taxExempt).toBe(true)
    expect(r.lines[0].taxCents).toBe(0)
  })

  it('红字发票负数量负金额解析并标注', () => {
    const r = parseIncomingInvoiceText(
      HEAD('电子发票(增值税专用发票) 红字') +
        '*游戏*卡牌\n套 -10 10.00 -100.00 13% -13.00\n合 计 ¥-100.00 ¥-13.00\n价税合计(小写) ¥-113.00\n',
    )
    expect(r.isRedLetter).toBe(true)
    expect(r.lines[0].quantity).toBe(-10)
    expect(r.totalCents).toBe(-11300)
  })
})
