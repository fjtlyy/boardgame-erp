/**
 * 汇率联网同步纯解析与格式工具（不依赖 DB/网络，供服务端与客户端共享）：
 * - 主源：中国银行外汇牌价现汇买入价（USD / EUR / GBP）
 * - 备源：open.er-api.com 与 api.frankfurter.dev（国际中间价）
 */

export const SYNC_CURRENCIES = ['USD', 'EUR', 'GBP'] as const

export type SyncCurrency = (typeof SYNC_CURRENCIES)[number]

export type ExchangeRateSource = 'boc_spot_buy' | 'open_er_api' | 'frankfurter'

export const AUTO_SYNC_NOTE_PREFIX = '自动同步:'

export type FetchedExchangeRate = {
  currency: SyncCurrency
  rateToCny: number
  rateDate: string
  publishedAt: string | null
  source: ExchangeRateSource
  sourceLabel: string
  note: string
}

export type FetchRatesResult = {
  rates: FetchedExchangeRate[]
  source: ExchangeRateSource
  sourceLabel: string
  isFallback: boolean
  fallbackReason?: string
}

const BOC_CURRENCY_NAME_MAP: Record<string, SyncCurrency> = {
  美元: 'USD',
  欧元: 'EUR',
  英镑: 'GBP',
}

/** 返回上海时区 YYYY-MM-DD 日期字符串 */
export function formatShanghaiDate(date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(date)
}

/** 返回上海时区当前小时与分钟 */
export function getShanghaiHourMinute(date = new Date()): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date)
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0')
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0')
  return { hour: Number.isFinite(hour) ? hour : 0, minute: Number.isFinite(minute) ? minute : 0 }
}

/** 判断汇率备注是否由自动同步写入 */
export function isAutoSyncedNote(note: string | null | undefined): boolean {
  return typeof note === 'string' && note.startsWith(AUTO_SYNC_NOTE_PREFIX)
}

/** 将 exchange_rates.note 转换为页面可读短标签 */
export function formatRateSourceLabel(note: string | null | undefined): string {
  if (!isAutoSyncedNote(note)) {
    const trimmed = note?.trim()
    return trimmed ? trimmed : '手动维护'
  }
  const body = (note as string).slice(AUTO_SYNC_NOTE_PREFIX.length)
  if (body.startsWith('中国银行现汇买入价')) {
    const timeMatch = /\(\d{4}-\d{2}-\d{2}\s+(\d{2}:\d{2})/.exec(body)
    return timeMatch ? `中行现汇买入价 ${timeMatch[1]}` : '中行现汇买入价'
  }
  if (body.startsWith('备源中间价')) {
    return '备源中间价'
  }
  return body || '自动同步'
}

function stripHtmlTags(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizeBocPublishedAt(dateCell: string, timeCell: string): string | null {
  const rawDate = dateCell.trim()
  const rawTime = timeCell.trim()
  const fullMatch = /(\d{4})[./-](\d{1,2})[./-](\d{1,2})(?:\s+(\d{1,2}:\d{2}(?::\d{2})?))?/.exec(
    rawDate,
  )
  if (!fullMatch) return null
  const yyyy = fullMatch[1]
  const mm = fullMatch[2].padStart(2, '0')
  const dd = fullMatch[3].padStart(2, '0')
  const timePart =
    fullMatch[4] ?? (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(rawTime) ? rawTime : null)
  return timePart ? `${yyyy}-${mm}-${dd} ${timePart}` : `${yyyy}-${mm}-${dd}`
}

/**
 * 解析中国银行外汇牌价页 HTML（https://www.boc.cn/sourcedb/whpj/index.html），
 * 提取美元、欧元、英镑的「现汇买入价」（每 100 单位外币折人民币 ÷ 100）。
 */
export function parseBocWhpjHtml(html: string, syncDate: string): FetchedExchangeRate[] {
  const rows = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)]
  let nameIdx = 0
  let spotBuyIdx = 1
  let dateIdx = 6
  let timeIdx = 7

  const found = new Map<SyncCurrency, FetchedExchangeRate>()

  for (const row of rows) {
    const cells = [...row[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) =>
      stripHtmlTags(c[1]),
    )
    if (cells.length < 2) continue

    const headerNameIdx = cells.findIndex((c) => c === '货币名称')
    if (headerNameIdx !== -1) {
      nameIdx = headerNameIdx
      const sIdx = cells.findIndex((c) => c === '现汇买入价')
      const dIdx = cells.findIndex((c) => c === '发布日期')
      const tIdx = cells.findIndex((c) => c === '发布时间')
      if (sIdx !== -1) spotBuyIdx = sIdx
      if (dIdx !== -1) dateIdx = dIdx
      if (tIdx !== -1) timeIdx = tIdx
      continue
    }

    const currencyName = cells[nameIdx]
    const currency = BOC_CURRENCY_NAME_MAP[currencyName]
    if (!currency || found.has(currency)) continue

    const rawSpotBuy = (cells[spotBuyIdx] ?? '').replace(/,/g, '')
    const spotBuy = Number(rawSpotBuy)
    if (!Number.isFinite(spotBuy) || spotBuy <= 10 || spotBuy >= 100000) continue

    const rateToCny = Number((spotBuy / 100).toFixed(6))
    if (!Number.isFinite(rateToCny) || rateToCny <= 0.1 || rateToCny >= 100) continue

    const publishedAt = normalizeBocPublishedAt(cells[dateIdx] ?? '', cells[timeIdx] ?? '')
    const note = publishedAt
      ? `${AUTO_SYNC_NOTE_PREFIX}中国银行现汇买入价(${publishedAt})`
      : `${AUTO_SYNC_NOTE_PREFIX}中国银行现汇买入价`

    found.set(currency, {
      currency,
      rateToCny,
      rateDate: syncDate,
      publishedAt,
      source: 'boc_spot_buy',
      sourceLabel: '中国银行现汇买入价',
      note,
    })
  }

  return SYNC_CURRENCIES.flatMap((c) => {
    const item = found.get(c)
    return item ? [item] : []
  })
}

/**
 * 解析 open.er-api.com 返回 JSON（https://open.er-api.com/v6/latest/CNY）。
 */
export function parseOpenErApiJson(json: unknown, syncDate: string): FetchedExchangeRate[] {
  if (!json || typeof json !== 'object') return []
  const data = json as {
    result?: unknown
    rates?: Record<string, unknown>
    time_last_update_utc?: unknown
  }
  if (data.result !== 'success' || !data.rates || typeof data.rates !== 'object') return []

  const rawUtc = typeof data.time_last_update_utc === 'string' ? data.time_last_update_utc : null
  const parsedTime = rawUtc ? new Date(rawUtc) : null
  const publishedAt =
    parsedTime && !Number.isNaN(parsedTime.getTime())
      ? formatShanghaiDate(parsedTime)
      : syncDate

  const result: FetchedExchangeRate[] = []
  for (const currency of SYNC_CURRENCIES) {
    const cnyPerForeignInverse = Number(data.rates[currency])
    if (!Number.isFinite(cnyPerForeignInverse) || cnyPerForeignInverse <= 0) continue
    const rateToCny = Number((1 / cnyPerForeignInverse).toFixed(6))
    if (!Number.isFinite(rateToCny) || rateToCny <= 0.1 || rateToCny >= 100) continue
    result.push({
      currency,
      rateToCny,
      rateDate: syncDate,
      publishedAt,
      source: 'open_er_api',
      sourceLabel: '备源中间价（ER-API）',
      note: `${AUTO_SYNC_NOTE_PREFIX}备源中间价(ER-API ${publishedAt})`,
    })
  }
  return result
}

/**
 * 解析 Frankfurter 返回 JSON（https://api.frankfurter.dev/v1/latest?base=CNY&symbols=USD,EUR,GBP）。
 */
export function parseFrankfurterJson(json: unknown, syncDate: string): FetchedExchangeRate[] {
  if (!json || typeof json !== 'object') return []
  const data = json as {
    base?: unknown
    date?: unknown
    rates?: Record<string, unknown>
  }
  if (data.base !== 'CNY' || !data.rates || typeof data.rates !== 'object') return []
  const publishedAt = typeof data.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.date)
    ? data.date
    : syncDate

  const result: FetchedExchangeRate[] = []
  for (const currency of SYNC_CURRENCIES) {
    const cnyPerForeignInverse = Number(data.rates[currency])
    if (!Number.isFinite(cnyPerForeignInverse) || cnyPerForeignInverse <= 0) continue
    const rateToCny = Number((1 / cnyPerForeignInverse).toFixed(6))
    if (!Number.isFinite(rateToCny) || rateToCny <= 0.1 || rateToCny >= 100) continue
    result.push({
      currency,
      rateToCny,
      rateDate: syncDate,
      publishedAt,
      source: 'frankfurter',
      sourceLabel: '备源中间价（ECB）',
      note: `${AUTO_SYNC_NOTE_PREFIX}备源中间价(ECB ${publishedAt})`,
    })
  }
  return result
}
