import { SignJWT } from 'jose'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  token: undefined as string | undefined,
  dbRole: 'admin' as 'admin' | 'staff',
  query: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (state.token ? { name, value: state.token } : undefined),
    set: () => {},
  }),
  headers: async () => new Headers(),
}))
vi.mock('@/lib/db', () => ({
  query: state.query,
  withTransaction: async (cb: (client: { query: typeof state.query }) => Promise<unknown>) =>
    cb({ query: state.query }),
}))

import { POST as syncRatesRoute } from '@/app/api/quotes/rates/sync/route'
import {
  AUTO_SYNC_NOTE_PREFIX,
  formatRateSourceLabel,
  formatShanghaiDate,
  isAutoSyncedNote,
  parseBocWhpjHtml,
  parseFrankfurterJson,
  parseOpenErApiJson,
} from '@/lib/exchange-rate-sync'
import {
  fetchInternetExchangeRates,
  resetExchangeRateSyncCacheForTest,
  syncExchangeRates,
} from '@/server/exchange-rate-sync'

process.env.SESSION_SECRET = 'test-session-secret-for-vitest-only'

const BOC_SAMPLE_HTML = `
<html><body><table>
  <tr>
    <th>货币名称</th><th>现汇买入价</th><th>现钞买入价</th><th>现汇卖出价</th><th>现钞卖出价</th><th>中行折算价</th><th>发布日期</th><th>发布时间</th>
  </tr>
  <tr><td>日元</td><td>4.45</td><td>4.31</td><td>4.48</td><td>4.48</td><td>4.46</td><td>2026/12/18 11:35:18</td><td>11:35:18</td></tr>
  <tr><td>欧元</td><td>717.34</td><td>717.34</td><td>722.6</td><td>722.6</td><td>719.05</td><td>2026/12/18 11:35:18</td><td>11:35:18</td></tr>
  <tr><td>英镑</td><td>855.42</td><td>855.42</td><td>861.77</td><td>861.77</td><td>857.11</td><td>2026/12/18 11:35:18</td><td>11:35:18</td></tr>
  <tr><td>美元</td><td>669.55</td><td>669.55</td><td>672.36</td><td>672.36</td><td>670.6</td><td>2026/12/18 11:35:18</td><td>11:35:18</td></tr>
</table></body></html>
`

async function loginAs(role: 'admin' | 'staff') {
  state.dbRole = role
  state.token = await new SignJWT({ username: `${role}-user`, role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject('user-id-1')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(process.env.SESSION_SECRET))
}

describe('汇率解析纯函数', () => {
  it('解析中国银行外汇牌价 HTML（每 100 单位外币换算为 1 单位人民币）', () => {
    const parsed = parseBocWhpjHtml(BOC_SAMPLE_HTML, '2026-12-18')
    expect(parsed.map((r) => r.currency)).toEqual(['USD', 'EUR', 'GBP'])
    expect(parsed[0]).toMatchObject({
      currency: 'USD',
      rateToCny: 6.6955,
      rateDate: '2026-12-18',
      publishedAt: '2026-12-18 11:35:18',
      source: 'boc_spot_buy',
      note: '自动同步:中国银行现汇买入价(2026-12-18 11:35:18)',
    })
    expect(parsed[1].rateToCny).toBe(7.1734)
    expect(parsed[2].rateToCny).toBe(8.5542)
  })

  it('支持中国银行表头列顺序变化', () => {
    const reorderedHtml = `
      <table>
        <tr><th>发布日期</th><th>货币名称</th><th>中行折算价</th><th>现汇买入价</th></tr>
        <tr><td>2026.12.18</td><td>美元</td><td>670.60</td><td>669.80</td></tr>
        <tr><td>2026.12.18</td><td>欧元</td><td>719.00</td><td>718.10</td></tr>
        <tr><td>2026.12.18</td><td>英镑</td><td>857.00</td><td>856.20</td></tr>
      </table>
    `
    const parsed = parseBocWhpjHtml(reorderedHtml, '2026-12-18')
    expect(parsed).toHaveLength(3)
    expect(parsed[0].rateToCny).toBe(6.698)
    expect(parsed[0].publishedAt).toBe('2026-12-18')
  })

  it('解析 open.er-api 与 frankfurter 备源 JSON（取倒数）', () => {
    const er = parseOpenErApiJson(
      {
        result: 'success',
        time_last_update_utc: 'Fri, 18 Dec 2026 00:02:31 +0000',
        rates: { USD: 0.149, EUR: 0.139, GBP: 0.116 },
      },
      '2026-12-18',
    )
    expect(er).toHaveLength(3)
    expect(er[0].rateToCny).toBeCloseTo(1 / 0.149, 5)
    expect(er[0].note).toContain(`${AUTO_SYNC_NOTE_PREFIX}备源中间价(ER-API`)

    const fk = parseFrankfurterJson(
      {
        base: 'CNY',
        date: '2026-12-17',
        rates: { USD: 0.14914, EUR: 0.13924, GBP: 0.11675 },
      },
      '2026-12-18',
    )
    expect(fk).toHaveLength(3)
    expect(fk[0].rateToCny).toBeCloseTo(1 / 0.14914, 5)
    expect(fk[0].note).toBe('自动同步:备源中间价(ECB 2026-12-17)')
  })

  it('备注标记识别与上海日期格式', () => {
    expect(isAutoSyncedNote('自动同步:中国银行现汇买入价(2026-12-18 11:35:18)')).toBe(true)
    expect(isAutoSyncedNote('结汇锁定')).toBe(false)
    expect(formatRateSourceLabel('自动同步:中国银行现汇买入价(2026-12-18 11:35:18)')).toBe(
      '中行现汇买入价 11:35',
    )
    expect(formatRateSourceLabel('自动同步:备源中间价(ECB 2026-12-17)')).toBe('备源中间价')
    expect(formatRateSourceLabel(null)).toBe('手动维护')
    expect(formatShanghaiDate(new Date('2026-12-18T01:00:00Z'))).toBe('2026-12-18')
  })
})

describe('服务端联网同步与保护机制', () => {
  beforeEach(() => {
    resetExchangeRateSyncCacheForTest()
    state.token = undefined
    state.dbRole = 'admin'
    state.query.mockReset()
  })

  it('主源中国银行成功时直接返回中行现汇买入价且不降级', async () => {
    const fetchMock = vi.fn(async () => new Response(BOC_SAMPLE_HTML, { status: 200 }))
    const res = await fetchInternetExchangeRates({
      fetchImpl: fetchMock as unknown as typeof fetch,
      syncDate: '2026-12-18',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(res.source).toBe('boc_spot_buy')
    expect(res.isFallback).toBe(false)
    expect(res.rates.map((r) => r.rateToCny)).toEqual([6.6955, 7.1734, 8.5542])
  })

  it('主源不可用时自动降级到 open.er-api，再次失败则降级到 frankfurter', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url)
      if (u.includes('boc.cn')) return new Response('unavailable', { status: 503 })
      if (u.includes('open.er-api.com')) return new Response('err', { status: 502 })
      return new Response(
        JSON.stringify({
          base: 'CNY',
          date: '2026-12-17',
          rates: { USD: 0.15, EUR: 0.14, GBP: 0.12 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })

    const res = await fetchInternetExchangeRates({
      fetchImpl: fetchMock as unknown as typeof fetch,
      syncDate: '2026-12-18',
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(res.source).toBe('frankfurter')
    expect(res.isFallback).toBe(true)
    expect(res.fallbackReason).toContain('中国银行外汇牌价暂不可用')
  })

  it('每日自动同步：今日 3 币种均已有记录时跳过网络请求', async () => {
    const fetchMock = vi.fn()
    state.query.mockImplementation(async (sql: string) => {
      if (sql.includes('WHERE rate_date = $1')) {
        return {
          rows: [
            { currency: 'USD', note: '手动锁汇' },
            { currency: 'EUR', note: '自动同步:中国银行现汇买入价(2026-12-18 09:40:00)' },
            { currency: 'GBP', note: '自动同步:中国银行现汇买入价(2026-12-18 09:40:00)' },
          ],
        }
      }
      if (sql.includes('DISTINCT ON (currency)')) {
        return {
          rows: [{ currency: 'USD', rate_to_cny: '7.10', rate_date: '2026-12-18', note: '手动锁汇' }],
        }
      }
      return { rows: [] }
    })

    const res = await syncExchangeRates({
      force: false,
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: new Date('2026-12-18T03:00:00Z'),
    })
    expect(res.synced).toBe(false)
    expect(res.skippedReason).toBe('already_up_to_date')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('一键同步：overwriteManual=false 时不覆盖当日手动汇率，仅更新其余币种', async () => {
    const fetchMock = vi.fn(async () => new Response(BOC_SAMPLE_HTML, { status: 200 }))
    const insertedOrUpdated: Array<{ sql: string; params: unknown[] | undefined }> = []

    state.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('WHERE rate_date = $1')) {
        return {
          rows: [
            { currency: 'USD', note: null },
            { currency: 'EUR', note: '自动同步:中国银行现汇买入价(2026-12-18 09:40:00)' },
          ],
        }
      }
      if (sql.includes('INSERT INTO erp.exchange_rates')) {
        insertedOrUpdated.push({ sql, params })
        return { rowCount: 1, rows: [] }
      }
      if (sql.includes('DISTINCT ON (currency)')) {
        return { rows: [] }
      }
      return { rows: [] }
    })

    const res = await syncExchangeRates({
      force: true,
      overwriteManual: false,
      userId: 'admin-1',
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: new Date('2026-12-18T04:00:00Z'),
    })

    expect(res.skippedManualCurrencies).toEqual(['USD'])
    expect(res.updatedCurrencies).toEqual(['EUR', 'GBP'])
    expect(insertedOrUpdated).toHaveLength(2)
  })

  it('POST /api/quotes/rates/sync 拒绝非管理员（403）', async () => {
    await loginAs('staff')
    state.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM erp.users')) {
        return { rows: [{ id: 'user-id-1', username: 'staff-user', role: 'staff' }] }
      }
      return { rows: [] }
    })

    const req = new NextRequest('http://localhost/api/quotes/rates/sync', { method: 'POST' })
    const res = await syncRatesRoute(req)
    expect(res.status).toBe(403)
  })
})
