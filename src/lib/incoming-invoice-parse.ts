/**
 * 电子发票（数电发票）文本解析器：纯函数，可单测。
 *
 * 输入是 PDF 文字层重建后的逐行文本（见 src/server/incoming-invoice-pdf.ts
 * 按坐标重排行），输出结构化字段 + 警告列表。金额一律整数分，
 * 避免浮点误差。解析不全时不抛错，缺失字段为 null 并在 warnings 说明，
 * 由核对界面人工补齐；无文字层（扫描件）在提取层就报错，本期不做 OCR。
 */

export type ParsedInvoiceLine = {
  itemName: string
  spec: string | null
  unit: string | null
  quantity: number | null
  unitPrice: number | null // 元
  taxRate: number // 小数，如 0.13；免税/不征税行为 0
  taxExempt: boolean // 税率栏为 免税/不征税/*** 
  amountCents: number // 不含税，折扣/红字行为负
  taxCents: number
}

export type InvoiceKind = 'special' | 'ordinary' | 'unknown'

export type ParsedIncomingInvoice = {
  invoiceKind: InvoiceKind
  isRedLetter: boolean
  invoiceNumber: string | null
  invoiceDate: string | null // YYYY-MM-DD
  buyerName: string | null
  buyerTaxNo: string | null
  sellerName: string | null
  sellerTaxNo: string | null
  amountCents: number | null
  taxCents: number | null
  totalCents: number | null
  remark: string | null
  lines: ParsedInvoiceLine[]
  warnings: string[]
}

export type IncomingInvoiceType = 'supplier' | 'expense'

/** 销方税号匹配到已有供应商 → 建议供应商发票；否则费用发票。 */
export function suggestInvoiceType(matchedSupplier: boolean): IncomingInvoiceType {
  return matchedSupplier ? 'supplier' : 'expense'
}

/** "92.92" / "-8.85" / "1,234.5" → 整数分（精确字符串运算）。 */
export function moneyToCents(raw: string): number {
  const s = raw.replace(/[¥￥,\s]/g, '')
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(s)
  if (!m) return NaN
  const cents = Number(m[2]) * 100 + Number((m[3] ?? '').padEnd(2, '0') || '0')
  return m[1] === '-' ? -cents : cents
}

export function centsToYuan(cents: number): string {
  const sign = cents < 0 ? '-' : ''
  const abs = Math.abs(cents)
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`
}

const MONEY_RE = /-?[\d,]+\.\d{2}/g

/**
 * 文本层规范化：全角转半角、数字内空格合并。
 * 真实数电发票文本项常出现全角数字/标点，以及「10840. 35」「5. 8407…」
 * 这类小数点旁带空格的数字，不合并会让金额/单价 token 断裂。
 * 只合并小数点/千分位逗号旁的空格，不动「1856 5.84」这类列间空格。
 */
function normalizeLine(line: string): string {
  let out = line.replace(/[\uFF01-\uFF5E\u3000]/g, (ch) =>
    ch === '\u3000' ? ' ' : String.fromCharCode(ch.charCodeAt(0) - 0xfee0),
  )
  out = out.replace(/(\d)\s+([.,]\d)/g, '$1$2').replace(/(\d[.,])\s+(\d)/g, '$1$2')
  return out
}
const UNITS = '支个台套件箱张本批项次月年公斤克吨米平方米升包盒瓶罐卷册份人天小时副打双对组块片条根捆桶袋筒'

function parseHeader(lines: string[], out: ParsedIncomingInvoice) {
  const text = lines.join('\n')

  if (/增值税专用发票|电子发票\s*[（(]\s*增值税专用发票|专用发票/.test(text)) {
    out.invoiceKind = 'special'
  } else if (/普通发票/.test(text)) {
    out.invoiceKind = 'ordinary'
  } else {
    out.warnings.push('未识别到发票种类（专票/普票），请在核对时选择')
  }
  if (/红字/.test(text)) out.isRedLetter = true

  const num = /发票号码\s*[:：]\s*([0-9A-Za-z]+)/.exec(text)
  if (num) out.invoiceNumber = num[1]
  else out.warnings.push('未识别到发票号码')

  const dateCn = /开票日期\s*[:：]\s*(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(text)
  const dateIso = /开票日期\s*[:：]\s*(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text)
  const d = dateCn ?? dateIso
  if (d) {
    out.invoiceDate = `${d[1]}-${d[2].padStart(2, '0')}-${d[3].padStart(2, '0')}`
  } else {
    out.warnings.push('未识别到开票日期')
  }

  // 购/销方名称通常在同一行：买 名 称:<购方> 售 名 称:<销方>
  for (const line of lines) {
    const names = [...line.matchAll(/名\s*称\s*[:：]\s*([^\s].*?)(?=\s+[购售]?\s*名\s*称\s*[:：]|$)/g)]
    if (names.length >= 2) {
      // 版式竖排的「购/销」字可能黏在名称尾部，去掉
      out.buyerName = names[0][1].trim().replace(/\s*[购售]$/, '')
      out.sellerName = names[1][1].trim().replace(/\s*[购售]$/, '')
      break
    }
    if (names.length === 1 && !out.sellerName) {
      // 只有一处时先记为销方候选，后面若有双名称行会覆盖
      out.sellerName = names[0][1].trim()
    }
  }
  if (!out.sellerName) out.warnings.push('未识别到销方名称')
  if (!out.buyerName) out.warnings.push('未识别到购方名称')

  // 税号：版式上左购右销，出现顺序即购方、销方
  const taxNos = [...text.matchAll(/纳税人识别号\s*[:：]\s*([0-9A-Z]{15,20})/g)].map((m) => m[1])
  if (taxNos.length >= 2) {
    out.buyerTaxNo = taxNos[0]
    out.sellerTaxNo = taxNos[1]
  } else if (taxNos.length === 1) {
    out.sellerTaxNo = taxNos[0]
    out.warnings.push('只识别到一个税号，已暂记为销方税号，请核对')
  } else {
    out.warnings.push('未识别到购销方税号')
  }

  const orderNo = /订单号\s*[:：]\s*([0-9A-Za-z-]+)/.exec(text)
  if (orderNo) out.remark = `订单号:${orderNo[1]}`
}

function parseTotals(lines: string[], out: ParsedIncomingInvoice) {
  for (const line of lines) {
    if (/合\s*计/.test(line) && !/价税合计/.test(line)) {
      const money = [...line.matchAll(MONEY_RE)].map((m) => moneyToCents(m[0]))
      if (money.length >= 2) {
        out.amountCents = money[money.length - 2]
        out.taxCents = money[money.length - 1]
      }
    }
    if (/价税合计/.test(line)) {
      const small = /小写\s*[）)]?\s*[¥￥]?\s*(-?[\d,]+\.\d{2})/.exec(line)
      if (small) out.totalCents = moneyToCents(small[1])
    }
  }
  if (out.totalCents === null && out.amountCents !== null && out.taxCents !== null) {
    out.totalCents = out.amountCents + out.taxCents
    out.warnings.push('价税合计未识别到原文，已按金额+税额推导，请核对')
  }
  if (out.amountCents === null) out.warnings.push('未识别到合计金额')
  if (out.taxCents === null) out.warnings.push('未识别到合计税额')
  if (out.totalCents === null) out.warnings.push('未识别到价税合计')
}


type NumToken = { text: string; start: number; end: number; value: number; decimals: number }

function numTokens(segment: string): NumToken[] {
  return [...segment.matchAll(/-?\d[\d,]*(?:\.\d+)?/g)].map((m) => ({
    text: m[0],
    start: m.index,
    end: m.index + m[0].length,
    value: Number(m[0].replace(/,/g, '')),
    decimals: m[0].includes('.') ? m[0].split('.')[1].length : 0,
  }))
}

type AnchorFields = {
  quantity: number | null
  unitPrice: number | null
  amountCents: number
  rest: string
}

/**
 * 以金额为锚点向前提取数量/单价。
 *
 * 真实文本层里数量与单价两列间距过小会被坐标重建粘连成一个数字
 * （如数量 1856 与单价 5.8407… 粘成 18565.8407…），列顺序也可能交错、
 * 品名/单位/数量/单价拆到多行。固定顺序正则都会漏字段。
 * 这里枚举金额前的数字 token（含粘连数字的拆分候选），
 * 用「数量×单价≈金额」选正确组合，剩余文本即品名/单位/规格。
 */
function extractAnchorFields(segment: string): AnchorFields | null {
  const tokens = numTokens(segment)
  const amountToken = [...tokens].reverse().find((t) => t.decimals === 2)
  if (!amountToken) return null
  const amountCents = moneyToCents(amountToken.text)
  const before = tokens.filter((t) => t.end <= amountToken.start)

  type Candidate = { quantity: number; unitPrice: number; spans: [number, number][]; score: number }
  const candidates: Candidate[] = []
  const consider = (quantity: number, unitPrice: number, spans: [number, number][], bonus: number) => {
    if (!Number.isFinite(quantity) || !Number.isFinite(unitPrice) || quantity === 0) return
    const diff = Math.abs(Math.round(quantity * unitPrice * 100) - amountCents)
    candidates.push({ quantity, unitPrice, spans, score: diff - bonus })
  }
  // 两个独立 token：顺序可交错，单价须带小数（整数单价走粘连/位置兜底）
  for (const q of before) {
    for (const p of before) {
      if (q === p || p.decimals < 2) continue
      const bonus = (Number.isInteger(q.value) ? 0.4 : 0) + (q.start < p.start ? 0.2 : 0)
      consider(q.value, p.value, [[q.start, q.end], [p.start, p.end]], bonus)
    }
  }
  // 粘连 token：数量整数部分与单价粘在一起，逐位拆分用金额校验选对的
  for (const t of before) {
    const m = /^(-?\d+)(\.(\d+))?$/.exec(t.text.replace(/,/g, ''))
    if (!m) continue
    const intPart = m[1]
    const frac = m[3] ?? ''
    for (let k = 1; k < intPart.replace('-', '').length; k++) {
      const sign = intPart.startsWith('-') ? -1 : 1
      const digits = intPart.replace('-', '')
      const quantity = sign * Number(digits.slice(0, k))
      const priceInt = digits.slice(k)
      const unitPrice = Number(frac ? `${priceInt}.${frac}` : priceInt)
      if (frac.length < 2 && priceInt.length > 2) continue
      consider(quantity, unitPrice, [[t.start, t.end]], 0.1)
    }
  }
  candidates.sort((a, b) => a.score - b.score)
  const best = candidates[0]
  // 数量×单价与金额对得上（2 分容差）才采信；对不上时位置兜底：
  // 金额前最后一个带小数 token 作单价、其前一个 token 作数量，仍由校验环节警告
  let chosen: Candidate | null = best && best.score <= 2 ? best : null
  if (!chosen && before.length >= 2) {
    const priceTok = [...before].reverse().find((t) => t.decimals >= 2)
    const qtyTok = priceTok
      ? [...before].reverse().find((t) => t.end <= priceTok.start)
      : undefined
    if (priceTok && qtyTok) {
      chosen = {
        quantity: qtyTok.value,
        unitPrice: priceTok.value,
        spans: [[qtyTok.start, qtyTok.end], [priceTok.start, priceTok.end]],
        score: Number.POSITIVE_INFINITY,
      }
    }
  }

  const spans: [number, number][] = [...(chosen?.spans ?? []), [amountToken.start, amountToken.end]]
  let rest = segment
  for (const [a, b] of spans.sort((x, y) => y[0] - x[0])) {
    rest = rest.slice(0, a) + ' ' + rest.slice(b)
  }
  return {
    quantity: chosen?.quantity ?? null,
    unitPrice: chosen?.unitPrice ?? null,
    amountCents,
    rest: rest.replace(/[;|]/g, ' ').replace(/\s+/g, ' ').trim(),
  }
}

/** 从剩余文本提取单位（独立 token / 前缀 / 后缀）与规格，返回干净品名。 */
function splitNameUnitSpec(
  rest: string,
  hasQuantity: boolean,
): { itemName: string; unit: string | null; spec: string | null } {
  let text = rest.trim()
  let unit: string | null = null
  const parts = text.split(' ').filter(Boolean)
  const unitIdx = parts.findIndex((part) => part.length === 1 && UNITS.includes(part))
  if (unitIdx >= 0 && (hasQuantity || unitIdx === parts.length - 1)) {
    unit = parts[unitIdx]
    parts.splice(unitIdx, 1)
    text = parts.join(' ')
  } else if (hasQuantity) {
    const suffix = new RegExp(`([${UNITS}])$`).exec(text)
    if (suffix && text.length > 1) {
      unit = suffix[1]
      text = text.slice(0, -1).trim()
    }
  }
  let spec: string | null = null
  const specMatch = /\s([A-Za-z0-9][A-Za-z0-9\-/]{3,})$/.exec(text)
  if (specMatch && hasQuantity) {
    spec = specMatch[1]
    text = text.slice(0, specMatch.index).trim()
  }
  // 品名拆行/拆列产生的空格去掉（中文与星号分类之间），英文词间空格保留
  const itemName = text
    .replace(/(?<=[\u4e00-\u9fff*])\s+|\s+(?=[\u4e00-\u9fff*])/g, '')
    .replace(/^[;|\s]+|[;|\s]+$/g, '')
  return { itemName, unit, spec }
}

/**
 * 明细区解析。版式特点（数电发票）：
 * - 品名可跨多行，数据行（单位 数量 单价 金额 税率 税额）夹在品名行中间，
 *   数据行之后的非 * 开头行是上一条品名的续行；
 * - 折扣行只有 金额 税率 税额（负数），无数量/单价。
 */
function parseLines(lines: string[], out: ParsedIncomingInvoice) {
  const start = lines.findIndex((l) => /项目名称/.test(l) && /税率/.test(l))
  if (start < 0) {
    out.warnings.push('未找到明细表头（项目名称/税率），明细需手动录入')
    return
  }
  // 多页明细：取到最后一页的「合计」为止，中间分页表头/页脚跳过，不截断
  let end = -1
  for (let i = lines.length - 1; i > start; i--) {
    if (/合\s*计/.test(lines[i]) && !/价税合计/.test(lines[i])) { end = i; break }
  }
  const section = lines.slice(start + 1, end > start ? end : undefined)

  let pendingName: string[] = []
  const flushContinuation = (line: string) => {
    if (pendingName.length === 0 && out.lines.length > 0) {
      out.lines[out.lines.length - 1].itemName += line
    } else {
      pendingName.push(line)
    }
  }

  for (const raw of section) {
    const line = raw.trim()
    if (!line) continue
    if (/项目名称/.test(line) && /税率/.test(line)) continue // 分页重复表头
    if (/^第\s*\d+\s*页/.test(line) || /发票号码/.test(line)) continue // 页脚/续页头

    const rateMatch = /(\d+(?:\.\d+)?)\s*%/.exec(line)
    const exemptMatch = rateMatch ? null : /(免税|不征税|\*\*\*)/.exec(line)
    const rateToken = rateMatch ?? exemptMatch
    const moneyTokens = rateToken ? [...line.slice(0, rateToken.index).matchAll(MONEY_RE)] : []
    const taxAfter = rateToken
      ? /(-?[\d,]+\.\d{2})/.exec(line.slice(rateToken.index + rateToken[0].length))
      : null
    const isDataRow = Boolean(rateToken && moneyTokens.length >= 1 && (taxAfter || exemptMatch))
    if (!isDataRow || !rateToken) {
      if (line.startsWith('*')) {
        pendingName = [line]
      } else if (
        pendingName.length === 0 &&
        out.lines.length > 0 &&
        out.lines[out.lines.length - 1].quantity === null &&
        /^[\d\s.;|]+$/.test(line)
      ) {
        // 数量/单价落在金额行之后一行：用上一行金额作锚点回填
        const prev = out.lines[out.lines.length - 1]
        const fields = extractAnchorFields(`${line} ${centsToYuan(prev.amountCents)}`)
        if (fields?.quantity !== null && fields?.quantity !== undefined) {
          prev.quantity = fields.quantity
          prev.unitPrice = fields.unitPrice
          const { unit } = splitNameUnitSpec(fields.rest, true)
          if (unit && !prev.unit) prev.unit = unit
        } else {
          flushContinuation(line)
        }
      } else {
        flushContinuation(line)
      }
      continue
    }

    const taxExempt = Boolean(exemptMatch)
    const taxRate = rateMatch ? Number(rateMatch[1]) / 100 : 0
    const taxCents = taxAfter ? moneyToCents(taxAfter[1]) : 0
    const before = line.slice(0, rateToken.index).trim()

    // 品名/单位/数量/单价可能拆在前面几行，与数据行合并后统一锚点提取；
    // 数据行已含完整品名时不重复拼接
    const pendingJoined = pendingName.join(' ')
    const segment =
      pendingJoined && !before.includes(pendingName[0].replace(/\s/g, ''))
        ? `${pendingJoined} ${before}`
        : before
    pendingName = []
    const fields = extractAnchorFields(segment)
    if (!fields) continue
    const { itemName, unit, spec } = splitNameUnitSpec(fields.rest, fields.quantity !== null)

    out.lines.push({
      itemName: itemName || '（未识别品名）',
      spec,
      unit,
      quantity: fields.quantity,
      unitPrice: fields.unitPrice,
      taxRate,
      taxExempt,
      amountCents: fields.amountCents,
      taxCents,
    })
  }

  if (out.lines.length === 0) out.warnings.push('未识别到明细行，需手动录入')
}

function validate(out: ParsedIncomingInvoice) {
  const { amountCents, taxCents, totalCents } = out
  if (amountCents !== null && taxCents !== null && totalCents !== null) {
    if (amountCents + taxCents !== totalCents) {
      out.warnings.push(
        `勾稽不平：金额 ${centsToYuan(amountCents)} + 税额 ${centsToYuan(taxCents)} ≠ 价税合计 ${centsToYuan(totalCents)}`,
      )
    }
  }
  for (const l of out.lines) {
    if (l.quantity !== null && l.unitPrice !== null) {
      const expected = Math.round(l.quantity * l.unitPrice * 100)
      // 超长单价按原文精度计算，允许 2 分舍入容差
      if (Math.abs(expected - l.amountCents) > 2) {
        out.warnings.push(`明细「${l.itemName}」数量×单价与金额不一致，请核对`)
      }
    }
  }
  if (out.lines.length > 0) {
    const lineAmount = out.lines.reduce((s, l) => s + l.amountCents, 0)
    const lineTax = out.lines.reduce((s, l) => s + l.taxCents, 0)
    if (amountCents !== null && lineAmount !== amountCents) {
      out.warnings.push(
        `明细金额合计 ${centsToYuan(lineAmount)} 与发票合计金额 ${centsToYuan(amountCents)} 不一致`,
      )
    }
    if (taxCents !== null && lineTax !== taxCents) {
      out.warnings.push(
        `明细税额合计 ${centsToYuan(lineTax)} 与发票合计税额 ${centsToYuan(taxCents)} 不一致`,
      )
    }
  }
}

export function parseIncomingInvoiceText(text: string): ParsedIncomingInvoice {
  const lines = text
    .split(/\r?\n/)
    .map((l) => normalizeLine(l).replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  const out: ParsedIncomingInvoice = {
    invoiceKind: 'unknown',
    isRedLetter: false,
    invoiceNumber: null,
    invoiceDate: null,
    buyerName: null,
    buyerTaxNo: null,
    sellerName: null,
    sellerTaxNo: null,
    amountCents: null,
    taxCents: null,
    totalCents: null,
    remark: null,
    lines: [],
    warnings: [],
  }
  parseHeader(lines, out)
  parseTotals(lines, out)
  parseLines(lines, out)
  if (out.totalCents !== null && out.totalCents < 0) out.isRedLetter = true
  validate(out)
  return out
}
