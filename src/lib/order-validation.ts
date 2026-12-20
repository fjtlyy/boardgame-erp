/** 创建/修改订单 AI 校验：确定性规则 + 历史对比（纯函数，模型提示在服务端合并）。 */
import { matchDies, parseCardSizeInput, type CardDie } from './die-match'
import { normalizeProductName } from './product-identity'

export type ValidationLevel = 'red' | 'yellow' | 'green'
export type ValidationIssue = {
  level: Exclude<ValidationLevel, 'green'>
  code: string
  scope: string
  message: string
  basis: string
  suggestion?: string
  source: '规则' | '历史' | '刀模库' | 'AI推测'
}
export type ValidationComponent = {
  id?: string | null
  type: string
  alias?: string | null
  productName?: string | null
  productSets?: number | null
  values: Record<string, unknown>
}
export type ValidationHistoryProduct = {
  name: string
  sourceLabel?: string | null
  components: Array<{ type: string; alias?: string | null; values: Record<string, unknown> }>
}
export type OrderValidationInput = {
  currency?: string | null
  totalAmount?: number | null
  expectedShipDate?: string | null
  components: ValidationComponent[]
  /** 选中配件 id（对话作用域）；非空时只校验这些配件，订单级金额/交期仍校验 */
  selectedComponentIds?: string[]
  historyProducts?: ValidationHistoryProduct[]
  dies?: CardDie[]
  /** 同客户历史单套价（同币种），服务端仅管理员传入 */
  historyUnitPrices?: number[]
  today?: string
}
export type OrderValidationResult = {
  level: ValidationLevel
  issues: ValidationIssue[]
  summary: string
  checkedComponents: number
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v))
const num = (v: unknown) => {
  const n = typeof v === 'number' ? v : Number(str(v).replace(/,/g, ''))
  return Number.isFinite(n) ? n : null
}
const isCard = (c: ValidationComponent) => c.type === 'card' || /卡/.test(str(c.alias))

export function validateOrderDraft(input: OrderValidationInput): OrderValidationResult {
  const issues: ValidationIssue[] = []
  const add = (i: ValidationIssue) => issues.push(i)
  const selected = new Set(input.selectedComponentIds ?? [])
  const comps = selected.size
    ? input.components.filter((c) => c.id && selected.has(c.id))
    : input.components
  const today = input.today ?? new Date().toISOString().slice(0, 10)

  // ── 订单级：金额 / 币种 / 交期 ──
  const setsList = [...new Set(comps.map((c) => c.productSets).filter((n): n is number => !!n))]
  const totalSets = setsList.reduce((a, b) => a + b, 0)
  if (input.totalAmount != null) {
    if (!(input.totalAmount >= 0))
      add({ level: 'red', code: 'amount-negative', scope: '订单金额', message: '金额为负数，不能保存', basis: `当前 ${input.totalAmount}`, suggestion: '改成正确金额或清空', source: '规则' })
    else if (input.totalAmount === 0 && totalSets > 0)
      add({ level: 'yellow', code: 'amount-zero', scope: '订单金额', message: '金额为 0，是否漏填？', basis: `共 ${totalSets} 套`, suggestion: '填金额，或清空表示待定', source: '规则' })
    else if (totalSets > 0 && input.historyUnitPrices?.length) {
      const unit = input.totalAmount / totalSets
      const sorted = [...input.historyUnitPrices].filter((n) => n > 0).sort((a, b) => a - b)
      const median = sorted[Math.floor(sorted.length / 2)]
      if (median && (unit / median >= 3 || unit / median <= 1 / 3)) {
        const ratio = unit / median
        const mult = [10, 100, 0.1, 0.01].find((m) => Math.abs(ratio / m - 1) < 0.25)
        add({
          level: 'yellow', code: 'amount-outlier', scope: '订单金额',
          message: `单套价约为历史的 ${ratio >= 1 ? ratio.toFixed(1) + ' 倍' : '1/' + (1 / ratio).toFixed(1)}，金额可能填错`,
          basis: `本次单套 ${unit.toFixed(2)} ${input.currency ?? ''}，同客户历史中位单套 ${median.toFixed(2)}`,
          suggestion: mult ? `疑似小数点/位数错误，建议核对是否为 ${(input.totalAmount / mult).toFixed(2)}` : '核对金额与套数',
          source: '历史',
        })
      }
    }
  }
  if (input.currency && !/^[A-Z]{3}$/.test(input.currency))
    add({ level: 'red', code: 'currency', scope: '币种', message: '币种不合法，不能保存', basis: `当前 ${input.currency}`, suggestion: '选 USD/CNY/EUR 等三位币种', source: '规则' })
  if (input.expectedShipDate) {
    const days = Math.round((Date.parse(input.expectedShipDate) - Date.parse(today)) / 86400000)
    if (Number.isNaN(days))
      add({ level: 'red', code: 'date-invalid', scope: '交期', message: '交期格式不合法', basis: input.expectedShipDate, source: '规则' })
    else if (days < 0)
      add({ level: 'yellow', code: 'date-past', scope: '交期', message: '交期已过去，是否年份填错？', basis: `${input.expectedShipDate}，早于今天 ${today}`, suggestion: '核对年份', source: '规则' })
    else if (days < 14)
      add({ level: 'yellow', code: 'date-tight', scope: '交期', message: `交期只剩 ${days} 天，生产是否来得及？`, basis: `预计出货 ${input.expectedShipDate}`, source: '规则' })
    else if (days > 730)
      add({ level: 'yellow', code: 'date-far', scope: '交期', message: '交期超过 2 年，是否年份填错？', basis: input.expectedShipDate, source: '规则' })
  }

  // ── 配件级（选中作用域内）──
  const historyByName = new Map(
    (input.historyProducts ?? []).map((p) => [normalizeProductName(p.name), p]),
  )
  for (const c of comps) {
    const scope = `${c.productName ?? '未命名游戏'} · ${c.alias ?? c.type}`
    if (c.productSets != null && (!Number.isInteger(c.productSets) || c.productSets <= 0))
      add({ level: 'red', code: 'sets', scope, message: '套数必须是正整数', basis: `当前 ${c.productSets}`, source: '规则' })
    else if (c.productSets != null && (c.productSets < 100 || c.productSets > 200000))
      add({ level: 'yellow', code: 'sets-outlier', scope, message: `套数 ${c.productSets} 不常见，是否多/少打一位？`, basis: '常规订单 100–200,000 套', suggestion: '核对套数位数', source: '规则' })

    const hist = c.productName ? historyByName.get(normalizeProductName(c.productName)) : undefined
    const histComp = hist?.components.find(
      (h) => h.type === c.type && (h.alias ?? '') === (c.alias ?? ''),
    ) ?? hist?.components.find((h) => h.type === c.type)

    if (isCard(c)) {
      const sizeRaw = str(c.values.sizeMm)
      const qty = num(c.values.quantity)
      if (!sizeRaw)
        add({ level: 'yellow', code: 'card-size-missing', scope, message: '卡牌尺寸未填', basis: '规格缺失', suggestion: histComp ? `历史为 ${str(histComp.values.sizeMm)}` : '补填尺寸', source: '规则' })
      else {
        const size = parseCardSizeInput(sizeRaw)
        if (!size)
          add({ level: 'red', code: 'card-size-invalid', scope, message: '卡牌尺寸看不懂，不能保存', basis: `当前「${sizeRaw}」`, suggestion: '按 63x88 格式填 mm', source: '规则' })
        else if (size.widthMm < 20 || size.heightMm < 20)
          add({ level: 'red', code: 'card-size-cm', scope, message: '卡牌尺寸过小，疑似按厘米填写', basis: `当前 ${size.widthMm}x${size.heightMm}`, suggestion: `是否应为 ${size.widthMm * 10}x${size.heightMm * 10} mm？`, source: '规则' })
        else if (size.widthMm > 300 || size.heightMm > 300)
          add({ level: 'yellow', code: 'card-size-huge', scope, message: '卡牌尺寸异常大，是否填错？', basis: `当前 ${size.widthMm}x${size.heightMm} mm`, source: '规则' })
        else if (input.dies?.length) {
          const m = matchDies(size, input.dies)
          if (m.kind !== 'exact') {
            const near = [m.smaller, m.larger].filter(Boolean)
              .map((g) => `${g!.widthMm}x${g!.heightMm}`).join(' / ')
            add({ level: 'yellow', code: 'die-no-exact', scope, message: '刀模库无此尺寸，需新开刀模或尺寸填错', basis: `当前 ${size.widthMm}x${size.heightMm} mm`, suggestion: near ? `最接近现有刀模 ${near}` : undefined, source: '刀模库' })
          }
        }
        // 与历史同游戏对比
        const histSize = histComp ? parseCardSizeInput(str(histComp.values.sizeMm)) : null
        if (size && histSize && (size.widthMm !== histSize.widthMm || size.heightMm !== histSize.heightMm)) {
          const swapped = size.widthMm === histSize.heightMm && size.heightMm === histSize.widthMm
          add({
            level: 'yellow', code: 'history-size-diff', scope,
            message: swapped ? '卡牌尺寸与历史横竖互换，是否填反？' : '卡牌尺寸与历史同游戏不一致',
            basis: `本次 ${size.widthMm}x${size.heightMm}，历史 ${histSize.widthMm}x${histSize.heightMm}${hist?.sourceLabel ? `（${hist.sourceLabel}）` : ''}`,
            suggestion: `如无改版，建议 ${histSize.widthMm}x${histSize.heightMm}`,
            source: '历史',
          })
        }
      }
      if (qty == null || qty <= 0 || !Number.isInteger(qty))
        add({ level: 'red', code: 'card-qty', scope, message: '每套卡牌张数必须是正整数', basis: `当前 ${str(c.values.quantity) || '空'}`, source: '规则' })
      else {
        if (qty > 1000)
          add({ level: 'yellow', code: 'card-qty-huge', scope, message: `每套 ${qty} 张异常多，是否把总张数填进来了？`, basis: '此处应为每套张数', source: '规则' })
        const histQty = histComp ? num(histComp.values.quantity) : null
        if (histQty && histQty !== qty)
          add({ level: 'yellow', code: 'history-qty-diff', scope, message: '每套张数与历史同游戏不一致', basis: `本次 ${qty} 张/套，历史 ${histQty} 张/套`, suggestion: `如无改版，建议 ${histQty} 张`, source: '历史' })
      }
      for (const [field, label] of [['paperType', '纸张'], ['colorMode', '印刷色'], ['cardBackMode', '卡牌背面']] as const)
        if (!str(c.values[field]))
          add({ level: 'yellow', code: `missing-${field}`, scope, message: `${label}未选`, basis: '规格缺失', suggestion: histComp && str(histComp.values[field]) ? `历史为 ${str(histComp.values[field])}` : undefined, source: '规则' })
      if (histComp) {
        for (const [field, label] of [['paperType', '纸张'], ['cardBackMode', '卡牌背面']] as const) {
          const now = str(c.values[field]); const old = str(histComp.values[field])
          if (now && old && now !== old)
            add({ level: 'yellow', code: `history-${field}-diff`, scope, message: `${label}与历史同游戏不一致`, basis: `本次 ${now}，历史 ${old}`, source: '历史' })
        }
      }
    } else {
      // 非卡牌：关键尺寸缺失提醒
      const sizeField = ['outerSizeMm', 'sizeMm'].find((f) => f in c.values)
      if (sizeField && !str(c.values[sizeField]))
        add({ level: 'yellow', code: 'size-missing', scope, message: '尺寸未填', basis: '规格缺失', suggestion: histComp ? `历史为 ${str(histComp.values[sizeField])}` : undefined, source: '规则' })
    }
  }

  const level: ValidationLevel = issues.some((i) => i.level === 'red')
    ? 'red' : issues.length ? 'yellow' : 'green'
  return {
    level, issues, checkedComponents: comps.length,
    summary: level === 'green'
      ? `校验通过：${comps.length} 个配件未发现异常`
      : level === 'red'
        ? `有 ${issues.filter((i) => i.level === 'red').length} 项必须修正后才能保存`
        : `有 ${issues.length} 项异常提醒，确认无误后可保存`,
  }
}
