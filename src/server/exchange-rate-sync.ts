import 'server-only'

import { query } from '@/lib/db'
import {
  AUTO_SYNC_NOTE_PREFIX,
  type ExchangeRateSource,
  type FetchRatesResult,
  formatShanghaiDate,
  getShanghaiHourMinute,
  isAutoSyncedNote,
  parseBocWhpjHtml,
  parseFrankfurterJson,
  parseOpenErApiJson,
  SYNC_CURRENCIES,
  type SyncCurrency,
} from '@/lib/exchange-rate-sync'
import { logger } from '@/lib/logger'
import type { ExchangeRate } from '@/lib/quote-profit'
import { listExchangeRates } from '@/server/quote-profit'

const BOC_WHPJ_URL = 'https://www.boc.cn/sourcedb/whpj/index.html'
const OPEN_ER_API_URL = 'https://open.er-api.com/v6/latest/CNY'
const FRANKFURTER_URL = 'https://api.frankfurter.dev/v1/latest?base=CNY&symbols=USD,EUR,GBP'

const DEFAULT_TIMEOUT_MS = 8000
const FAILURE_COOLDOWN_MS = 10 * 60 * 1000
const SCHEDULER_CHECK_INTERVAL_MS = 60 * 60 * 1000
const SCHEDULER_INITIAL_DELAY_MS = 10 * 1000

const SCHEDULER_KEY = Symbol.for('boardgame-erp.exchangeRateSchedulerStarted')

let lastSyncedDate: string | null = null
let lastFailedAt = 0
let inFlightEnsure: Promise<void> | null = null

export function resetExchangeRateSyncCacheForTest(): void {
  lastSyncedDate = null
  lastFailedAt = 0
  inFlightEnsure = null
}

export function isAutoSyncEnabled(): boolean {
  return (
    process.env.EXCHANGE_RATE_AUTO_SYNC !== '0' &&
    process.env.EXCHANGE_RATE_AUTO_SYNC !== 'false'
  )
}

export async function fetchInternetExchangeRates(options?: {
  fetchImpl?: typeof fetch
  syncDate?: string
  timeoutMs?: number
}): Promise<FetchRatesResult> {
  const fetchImpl = options?.fetchImpl ?? fetch
  const syncDate = options?.syncDate ?? formatShanghaiDate()
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS

  // 1. 主源：中国银行现汇买入价
  try {
    const res = await fetchImpl(BOC_WHPJ_URL, {
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'zh-CN,zh;q=0.9',
      },
    })
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`)
    }
    const html = await res.text()
    const rates = parseBocWhpjHtml(html, syncDate)
    if (rates.length === SYNC_CURRENCIES.length) {
      return {
        rates,
        source: 'boc_spot_buy',
        sourceLabel: '中国银行现汇买入价',
        isFallback: false,
      }
    }
    throw new Error(`仅解析到 ${rates.length}/${SYNC_CURRENCIES.length} 个币种`)
  } catch (err) {
    logger.warn({ err }, '中国银行外汇牌价获取失败，尝试备源')
  }

  // 2. 备源 1：open.er-api.com
  try {
    const res = await fetchImpl(OPEN_ER_API_URL, {
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Accept: 'application/json' },
    })
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`)
    }
    const json = (await res.json()) as unknown
    const rates = parseOpenErApiJson(json, syncDate)
    if (rates.length === SYNC_CURRENCIES.length) {
      return {
        rates,
        source: 'open_er_api',
        sourceLabel: '备源中间价（ER-API）',
        isFallback: true,
        fallbackReason: '中国银行外汇牌价暂不可用，已自动切换国际中间价备源',
      }
    }
    throw new Error(`ER-API 仅解析到 ${rates.length}/${SYNC_CURRENCIES.length} 个币种`)
  } catch (err) {
    logger.warn({ err }, 'ER-API 备源获取失败，尝试 Frankfurter')
  }

  // 3. 备源 2：api.frankfurter.dev
  try {
    const res = await fetchImpl(FRANKFURTER_URL, {
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Accept: 'application/json' },
    })
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`)
    }
    const json = (await res.json()) as unknown
    const rates = parseFrankfurterJson(json, syncDate)
    if (rates.length === SYNC_CURRENCIES.length) {
      return {
        rates,
        source: 'frankfurter',
        sourceLabel: '备源中间价（ECB）',
        isFallback: true,
        fallbackReason: '中国银行外汇牌价暂不可用，已自动切换国际中间价备源',
      }
    }
    throw new Error(`Frankfurter 仅解析到 ${rates.length}/${SYNC_CURRENCIES.length} 个币种`)
  } catch (err) {
    logger.warn({ err }, 'Frankfurter 备源获取失败')
  }

  throw new Error(
    '无法连接汇率数据源（中国银行及备源均请求失败），请检查服务器网络或稍后手动维护',
  )
}

export type SyncExchangeRatesOptions = {
  force?: boolean
  overwriteManual?: boolean
  userId?: string | null
  trigger?: 'manual' | 'daily_auto'
  fetchImpl?: typeof fetch
  now?: Date
}

export type SyncExchangeRatesResult = {
  synced: boolean
  skippedReason?: 'already_up_to_date'
  rateDate: string
  source?: ExchangeRateSource
  sourceLabel?: string
  isFallback?: boolean
  fallbackReason?: string
  updatedCurrencies: SyncCurrency[]
  skippedManualCurrencies: SyncCurrency[]
  rates: ExchangeRate[]
}

export async function syncExchangeRates(
  options: SyncExchangeRatesOptions = {},
): Promise<SyncExchangeRatesResult> {
  const force = options.force ?? false
  const overwriteManual = options.overwriteManual ?? false
  const userId = options.userId ?? null
  const trigger = options.trigger ?? (force ? 'manual' : 'daily_auto')
  const now = options.now ?? new Date()
  const today = formatShanghaiDate(now)

  const existing = await query<{ currency: string; note: string | null }>(
    `SELECT currency, note FROM erp.exchange_rates
     WHERE rate_date = $1 AND currency = ANY($2)`,
    [today, [...SYNC_CURRENCIES]],
  )

  const existingByCurrency = new Map(existing.rows.map((r) => [r.currency, r.note]))
  const missingCurrencies = SYNC_CURRENCIES.filter((c) => !existingByCurrency.has(c))

  if (!force && missingCurrencies.length === 0) {
    lastSyncedDate = today
    return {
      synced: false,
      skippedReason: 'already_up_to_date',
      rateDate: today,
      updatedCurrencies: [],
      skippedManualCurrencies: [],
      rates: await listExchangeRates(),
    }
  }

  const fetched = await fetchInternetExchangeRates({
    fetchImpl: options.fetchImpl,
    syncDate: today,
  })

  const updatedCurrencies: SyncCurrency[] = []
  const skippedManualCurrencies: SyncCurrency[] = []

  if (!force) {
    for (const item of fetched.rates) {
      if (!missingCurrencies.includes(item.currency)) continue
      const res = await query(
        `INSERT INTO erp.exchange_rates (currency, rate_to_cny, rate_date, note, created_by)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (currency, rate_date) DO NOTHING`,
        [item.currency, item.rateToCny, today, item.note, userId],
      )
      if ((res.rowCount ?? 0) > 0) {
        updatedCurrencies.push(item.currency)
      }
    }
  } else {
    for (const item of fetched.rates) {
      const existingNote = existingByCurrency.get(item.currency)
      const hasManualToday =
        existingByCurrency.has(item.currency) && !isAutoSyncedNote(existingNote)

      if (hasManualToday && !overwriteManual) {
        skippedManualCurrencies.push(item.currency)
        continue
      }

      if (overwriteManual) {
        await query(
          `INSERT INTO erp.exchange_rates (currency, rate_to_cny, rate_date, note, created_by)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (currency, rate_date)
           DO UPDATE SET rate_to_cny = EXCLUDED.rate_to_cny, note = EXCLUDED.note`,
          [item.currency, item.rateToCny, today, item.note, userId],
        )
        updatedCurrencies.push(item.currency)
      } else {
        const res = await query(
          `INSERT INTO erp.exchange_rates (currency, rate_to_cny, rate_date, note, created_by)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (currency, rate_date)
           DO UPDATE SET rate_to_cny = EXCLUDED.rate_to_cny, note = EXCLUDED.note
           WHERE erp.exchange_rates.note LIKE $6`,
          [item.currency, item.rateToCny, today, item.note, userId, `${AUTO_SYNC_NOTE_PREFIX}%`],
        )
        if ((res.rowCount ?? 0) > 0) {
          updatedCurrencies.push(item.currency)
        } else {
          skippedManualCurrencies.push(item.currency)
        }
      }
    }
  }

  lastSyncedDate = today
  logger.info(
    {
      trigger,
      rateDate: today,
      source: fetched.source,
      isFallback: fetched.isFallback,
      updatedCurrencies,
      skippedManualCurrencies,
    },
    '汇率联网同步完成',
  )

  return {
    synced: updatedCurrencies.length > 0,
    rateDate: today,
    source: fetched.source,
    sourceLabel: fetched.sourceLabel,
    isFallback: fetched.isFallback,
    fallbackReason: fetched.fallbackReason,
    updatedCurrencies,
    skippedManualCurrencies,
    rates: await listExchangeRates(),
  }
}

/**
 * 幂等保证当日汇率已同步：供 /quotes 页面与定时任务调用。
 * 失败时仅记录警告日志并进入短冷却，绝不抛错阻断业务页面。
 */
export async function ensureTodayExchangeRatesSynced(options?: {
  now?: Date
  fetchImpl?: typeof fetch
}): Promise<void> {
  if (!isAutoSyncEnabled()) return

  const now = options?.now ?? new Date()
  const today = formatShanghaiDate(now)
  if (lastSyncedDate === today) return
  if (lastFailedAt > 0 && now.getTime() - lastFailedAt < FAILURE_COOLDOWN_MS) return

  if (inFlightEnsure) {
    return inFlightEnsure
  }

  inFlightEnsure = (async () => {
    try {
      await syncExchangeRates({
        force: false,
        trigger: 'daily_auto',
        now,
        fetchImpl: options?.fetchImpl,
      })
      lastFailedAt = 0
    } catch (err) {
      lastFailedAt = Date.now()
      logger.warn({ err, rateDate: today }, '每日自动汇率同步失败，将在冷却后重试')
    } finally {
      inFlightEnsure = null
    }
  })()

  return inFlightEnsure
}

/**
 * 在 Node.js 运行时启动每日定时汇率同步（防重入，兼容 Next.js dev HMR）。
 */
export function startDailyExchangeRateScheduler(): void {
  if (!isAutoSyncEnabled()) return
  const g = globalThis as Record<symbol, boolean | undefined>
  if (g[SCHEDULER_KEY]) return
  g[SCHEDULER_KEY] = true

  setTimeout(() => {
    void ensureTodayExchangeRatesSynced()
  }, SCHEDULER_INITIAL_DELAY_MS).unref()

  setInterval(() => {
    const now = new Date()
    const today = formatShanghaiDate(now)
    const { hour, minute } = getShanghaiHourMinute(now)
    // 中国银行牌价工作日早盘约 09:30 前后刷新
    if ((hour > 9 || (hour === 9 && minute >= 35)) && lastSyncedDate !== today) {
      void ensureTodayExchangeRatesSynced({ now })
    }
  }, SCHEDULER_CHECK_INTERVAL_MS).unref()
}
