/**
 * 进项发票保存校验（纯函数，可单测）。
 *
 * 服务端保存/编辑时必须重跑本校验，不信任客户端算好的金额、
 * 警告或勾选状态之外的字段（勾选本身是用户确认动作，服务端
 * 只认它表示“已知抬头异常仍录入”，异常与否由服务端按本公司
 * 设置重新判定并落库）。
 */

import type { IncomingInvoiceType, InvoiceKind } from '@/lib/incoming-invoice-parse'

export type CompanyIdentity = {
  name: string
  taxNo: string | null
}

export const DEFAULT_COMPANY_NAME = '宁波皓驰进出口贸易有限公司'

export type BuyerTitleCheck = {
  abnormal: boolean
  reasons: string[]
}

function normalizeName(v: string): string {
  return v.replace(/[\s　]/g, '').replace(/（/g, '(').replace(/）/g, ')')
}

function normalizeTaxNo(v: string): string {
  return v.replace(/[\s-]/g, '').toUpperCase()
}

/**
 * 购方抬头核对：名称与本公司不一致、税号缺失（个人抬头）或
 * 与本公司税号不一致，都算异常。公司税号未维护时只比名称，
 * 并提示税号无法核对（不因此把每张发票都标异常）。
 */
export function checkBuyerTitle(
  buyerName: string | null | undefined,
  buyerTaxNo: string | null | undefined,
  company: CompanyIdentity,
): BuyerTitleCheck {
  const reasons: string[] = []
  const name = (buyerName ?? '').trim()
  const taxNo = (buyerTaxNo ?? '').trim()
  if (!name) {
    reasons.push('购方名称为空')
  } else if (normalizeName(name) !== normalizeName(company.name)) {
    reasons.push(`购方抬头「${name}」与本公司「${company.name}」不一致`)
  }
  if (!taxNo) {
    reasons.push('购方无税号（个人抬头或未识别）')
  } else if (company.taxNo && normalizeTaxNo(taxNo) !== normalizeTaxNo(company.taxNo)) {
    reasons.push('购方税号与本公司税号不一致')
  }
  return { abnormal: reasons.length > 0, reasons }
}

/** 税号格式：15/18/20 位字母数字（统一社会信用代码 18 位，旧税号 15/20 位）。 */
export function isValidTaxNo(v: string): boolean {
  return /^[0-9A-Z]{15}$|^[0-9A-Z]{18}$|^[0-9A-Z]{20}$/.test(normalizeTaxNo(v))
}

/** 发票号码：数电发票 20 位，旧版 8/10/12 位纯数字。 */
export function isValidInvoiceNumber(v: string): boolean {
  return /^\d{8}$|^\d{10}$|^\d{12}$|^\d{20}$/.test(v.trim())
}

export function isValidDateString(v: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v)
  if (!m) return false
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false
  const dt = new Date(Date.UTC(y, mo - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d
}

export type InvoiceSaveLine = {
  itemName: string
  quantity?: number | null
  unitPrice?: number | null
  taxRate: number
  taxExempt?: boolean
  amountCents: number
  taxCents: number
}

export type InvoiceSaveInput = {
  invoiceNumber: string
  invoiceType: IncomingInvoiceType
  invoiceKind: InvoiceKind
  sellerName: string
  sellerTaxNo?: string | null
  buyerName?: string | null
  buyerTaxNo?: string | null
  buyerTitleAck?: boolean
  invoiceDate: string
  amountCents: number
  taxCents: number
  totalCents: number
  expenseCategory?: string | null
  supplierId?: string | null
  orderId?: string | null
  shipmentId?: string | null
  lines: InvoiceSaveLine[]
}

export type InvoiceSaveValidation = {
  errors: string[]
  buyerCheck: BuyerTitleCheck
  isRedLetter: boolean
  /** 按类型清理后的关联字段（费用发票一律清空供应商/订单/批次关联） */
  associations: { supplierId: string | null; orderId: string | null; shipmentId: string | null }
  /** 落库状态：费用发票 pending；供应商发票未关联供应商时 pending，关联后 confirmed */
  status: 'pending' | 'confirmed'
}

/**
 * 保存前全量校验。today 为服务端当天 YYYY-MM-DD（调用方传入，便于单测）。
 * 规则：
 * - 金额勾稽：金额+税额=价税合计、明细金额/税额合计=头合计，不平拒绝；
 * - 日期必须是真实日期且不晚于今天（未来日期拒绝，防录错年份）；
 * - 抬头异常必须 buyerTitleAck=true 才放行；
 * - 费用发票的供应商/订单/批次关联一律清空（不拒绝，但不落库）；
 * - 供应商发票未关联供应商只能 pending，关联后才 confirmed；
 * - 红字发票（价税合计为负）允许，明细数量可为负。
 */
export function validateInvoiceSave(
  input: InvoiceSaveInput,
  company: CompanyIdentity,
  today: string,
): InvoiceSaveValidation {
  const errors: string[] = []

  if (!isValidInvoiceNumber(input.invoiceNumber)) {
    errors.push('发票号码位数不正确（应为 8/10/12/20 位数字）')
  }
  if (!isValidDateString(input.invoiceDate)) {
    errors.push('开票日期不是合法日期')
  } else if (input.invoiceDate > today) {
    errors.push(`开票日期 ${input.invoiceDate} 晚于今天 ${today}，请核对`)
  }
  if (input.sellerTaxNo && !isValidTaxNo(input.sellerTaxNo)) {
    errors.push('销方税号格式不正确（应为 15/18/20 位字母数字）')
  }
  if (input.buyerTaxNo && !isValidTaxNo(input.buyerTaxNo)) {
    errors.push('购方税号格式不正确（应为 15/18/20 位字母数字）')
  }

  if (input.amountCents + input.taxCents !== input.totalCents) {
    errors.push('勾稽不平：金额 + 税额 ≠ 价税合计')
  }
  if (input.lines.length === 0) {
    errors.push('明细不能为空')
  } else {
    const lineAmount = input.lines.reduce((s, l) => s + l.amountCents, 0)
    const lineTax = input.lines.reduce((s, l) => s + l.taxCents, 0)
    if (lineAmount !== input.amountCents) errors.push('明细金额合计与发票金额不一致')
    if (lineTax !== input.taxCents) errors.push('明细税额合计与发票税额不一致')
    for (const [i, l] of input.lines.entries()) {
      if (l.taxExempt && l.taxCents !== 0) {
        errors.push(`第 ${i + 1} 行标记免税/不征税但税额不为 0`)
      }
      if (l.quantity === 0) errors.push(`第 ${i + 1} 行数量不能为 0`)
    }
  }

  const buyerCheck = checkBuyerTitle(input.buyerName, input.buyerTaxNo, company)
  if (buyerCheck.abnormal && !input.buyerTitleAck) {
    errors.push(`购方抬头异常（${buyerCheck.reasons.join('；')}），需勾选确认后才能保存`)
  }

  const associations =
    input.invoiceType === 'expense'
      ? { supplierId: null, orderId: null, shipmentId: null }
      : {
          supplierId: input.supplierId ?? null,
          orderId: input.orderId ?? null,
          shipmentId: input.shipmentId ?? null,
        }

  const status: 'pending' | 'confirmed' =
    input.invoiceType === 'expense' || !associations.supplierId ? 'pending' : 'confirmed'

  return {
    errors,
    buyerCheck,
    isRedLetter: input.totalCents < 0,
    associations,
    status,
  }
}

/** 可抵扣税额口径：仅增值税专用发票的税额计入可抵扣。 */
export function deductibleTaxCents(kind: InvoiceKind, taxCents: number): number {
  return kind === 'special' ? taxCents : 0
}
