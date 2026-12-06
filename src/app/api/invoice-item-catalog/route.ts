import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { query } from '@/lib/db'

export const dynamic = 'force-dynamic'

/**
 * GET /api/invoice-item-catalog?query=纸箱
 */
export async function GET(req: NextRequest) {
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
       WHERE name ILIKE $1
       ORDER BY usage_count DESC, last_used_at DESC
       LIMIT $2`,
      [`%${q}%`, limit],
    )
    return NextResponse.json({ ok: true, items: r.rows })
  } catch (e) {
    const requestId = logServerError('GET /api/invoice-item-catalog', e)
    return NextResponse.json({ ok: false, error: 'INTERNAL', requestId }, { status: 500 })
  }
}

