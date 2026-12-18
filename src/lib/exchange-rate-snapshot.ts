/**
 * 汇率快照选取（DB 审计第 5 批）：按业务日期取汇率，而非最新汇率。
 *
 * 补录历史收付款/退税时，旧逻辑取每币种最新一条冻结进快照，
 * 等于用今天的汇率记上月的账。现按业务日期取 rate_date <= 业务日期
 * 的最近一条；业务日期之前无汇率时返回 null（不静默拿未来汇率），
 * 由调用方留空折算并提示手填。
 */

export type ExchangeRateRow = {
  currency: string
  rateToCny: number
  rateDate: string
  note: string | null
}

export type ExchangeRateSnapshot = {
  rateToCny: number
  /** 实际汇率日期；手动填写/CNY 为业务日期 */
  exchangeRateDate: string
  /** maintained=汇率表 / manual=手动填写 / cny=人民币固定 1 */
  exchangeRateSource: 'maintained' | 'manual' | 'cny'
  /** 维护汇率的来源备注（如自动同步标注），手动/CNY 为 null */
  note: string | null
}

/** 纯函数：从汇率行中按业务日期选最近一条（rate_date <= businessDate）。 */
export function pickExchangeRateAsOf(
  rows: ExchangeRateRow[],
  currency: string,
  businessDate: string,
): ExchangeRateSnapshot | null {
  if (currency === 'CNY') {
    return {
      rateToCny: 1,
      exchangeRateDate: businessDate,
      exchangeRateSource: 'cny',
      note: null,
    }
  }
  let best: ExchangeRateRow | null = null
  for (const row of rows) {
    if (row.currency !== currency) continue
    if (row.rateDate > businessDate) continue
    if (!best || row.rateDate > best.rateDate) best = row
  }
  if (!best) return null
  return {
    rateToCny: best.rateToCny,
    exchangeRateDate: best.rateDate,
    exchangeRateSource: 'maintained',
    note: best.note ?? null,
  }
}

/** 手动填写汇率的快照：日期记业务日期，来源标 manual。 */
export function manualExchangeRateSnapshot(
  rateToCny: number,
  businessDate: string,
): ExchangeRateSnapshot {
  return {
    rateToCny,
    exchangeRateDate: businessDate,
    exchangeRateSource: 'manual',
    note: null,
  }
}
