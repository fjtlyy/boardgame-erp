import { NextResponse } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { listAccessoryCodesWithPersistedSku } from '@/server/products'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const codes = await listAccessoryCodesWithPersistedSku()
    return NextResponse.json({ ok: true as const, codes })
  } catch (e) {
    logServerError('GET /api/accessories/registered-codes', e)
    return NextResponse.json({ ok: false as const, codes: [] as string[] }, { status: 500 })
  }
}
