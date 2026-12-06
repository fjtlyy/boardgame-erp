import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { listDictionary, listDictionaryGroups } from '@/server/dictionary'

export const dynamic = 'force-dynamic'

/**
 * GET /api/dictionary?group=card.paperType
 * GET /api/dictionary?groups=card.paperType,card.finish
 */
export async function GET(req: NextRequest) {
  const url = new URL(req.url)
  const single = url.searchParams.get('group')
  const multi = url.searchParams.get('groups')

  try {
    if (single) {
      const items = await listDictionary(single)
      return NextResponse.json({ ok: true, group: single, items })
    }
    if (multi) {
      const keys = multi.split(',').map((s) => s.trim()).filter(Boolean)
      const groups = await listDictionaryGroups(keys)
      return NextResponse.json({ ok: true, groups })
    }
    return NextResponse.json(
      { ok: false, error: 'Missing query: group=... or groups=a,b,c' },
      { status: 400 },
    )
  } catch (e) {
    const requestId = logServerError('GET /api/dictionary', e)
    return NextResponse.json({ ok: false, error: 'INTERNAL', requestId }, { status: 500 })
  }
}
