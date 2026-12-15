import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { query } from '@/lib/db'
import { containsLikePattern } from '@/lib/like-pattern'
import { getCurrentUser } from '@/server/auth'

export const dynamic = 'force-dynamic'

/**
 * GET /api/invoice-item-catalog?query=纸箱
 */
export async function GET(req: NextRequest) {
  // 纵深防御：不只靠 middleware，路由自身校验登录（返回 401 JSON 而非重定向）
  const user = await getCurrentUser()
  if (!user) {
    return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  }
  const url = new URL(req.url)
  const q = (url.searchParams.get('query') ?? '').trim()
  const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit') ?? '20') || 20))
  try {
    if (!q) {
      const r = await query<{ name: string; default_unit: string | null; usage_count: number }>(
        `SELECT name::text, default_unit, usage_count
         FROM erp.invoice_item_catalog
         ORDER BY usage_count DESC, last_used_at DESC
         LIMIT $1`,
        [limit],
      )
      return NextResponse.json({ ok: true, items: r.rows })
    }

    const r = await query<{ name: string; default_unit: string | null; usage_count: number }>(
      `SELECT name::text, default_unit, usage_count
       FROM erp.invoice_item_catalog
       WHERE name ILIKE $1 ESCAPE '\\'
       ORDER BY usage_count DESC, last_used_at DESC
       LIMIT $2`,
      [containsLikePattern(q), limit],
    )
    return NextResponse.json({ ok: true, items: r.rows })
  } catch (e) {
    const requestId = logServerError('GET /api/invoice-item-catalog', e)
    return NextResponse.json({ ok: false, error: 'INTERNAL', requestId }, { status: 500 })
  }
}

