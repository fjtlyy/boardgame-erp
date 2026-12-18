import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { logger } from '@/lib/logger'
import { logServerError } from '@/lib/server-errors'
import { getAdminUser } from '@/server/auth'
import { syncExchangeRates } from '@/server/exchange-rate-sync'

export const dynamic = 'force-dynamic'

const forbidden = () => NextResponse.json({ ok: false, error: 'FORBIDDEN' }, { status: 403 })

const syncBodySchema = z
  .object({
    overwriteManual: z.boolean().optional(),
  })
  .optional()

function isDbError(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false
  const obj = e as { code?: unknown; severity?: unknown }
  return typeof obj.code === 'string' && typeof obj.severity === 'string'
}

/** POST：立即从互联网同步汇率（主源：中国银行现汇买入价，USD / EUR / GBP）。仅管理员。 */
export async function POST(req: NextRequest) {
  const admin = await getAdminUser()
  if (!admin) return forbidden()

  try {
    let rawBody: unknown = undefined
    const text = await req.text()
    if (text.trim()) {
      try {
        rawBody = JSON.parse(text)
      } catch {
        return NextResponse.json({ ok: false, error: '请求体 JSON 格式错误' }, { status: 400 })
      }
    }

    const parsed = syncBodySchema.safeParse(rawBody)
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: '参数校验失败', issues: parsed.error.issues },
        { status: 400 },
      )
    }

    const result = await syncExchangeRates({
      force: true,
      overwriteManual: parsed.data?.overwriteManual ?? false,
      userId: admin.id,
      trigger: 'manual',
    })

    return NextResponse.json({ ok: true, ...result })
  } catch (e) {
    if (!isDbError(e) && e instanceof Error && e.message.includes('无法连接汇率数据源')) {
      logger.warn({ err: e }, '手动同步汇率失败：上游数据源不可达')
      return NextResponse.json({ ok: false, error: e.message }, { status: 502 })
    }
    const requestId = logServerError('POST /api/quotes/rates/sync', e)
    return NextResponse.json({ ok: false, error: '服务器错误', requestId }, { status: 500 })
  }
}
