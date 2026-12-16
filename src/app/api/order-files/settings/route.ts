import { NextResponse, type NextRequest } from 'next/server'

import { isOrderFileCategory, type OrderFileCategory } from '@/lib/order-files'
import { logServerError } from '@/lib/server-errors'
import { getAdminUser } from '@/server/auth'
import { getOrderFileSettings, updateOrderFileSettings } from '@/server/order-files'

export const dynamic = 'force-dynamic'

/** PUT /api/order-files/settings { requiredCategories: [...] } — 必备文件类别（仅管理员） */
export async function PUT(req: NextRequest) {
  const admin = await getAdminUser()
  if (!admin) return NextResponse.json({ ok: false, error: 'FORBIDDEN' }, { status: 403 })
  try {
    const body = (await req.json().catch(() => null)) as {
      requiredCategories?: unknown
    } | null
    if (!Array.isArray(body?.requiredCategories)) {
      return NextResponse.json({ ok: false, error: 'requiredCategories 须为数组' }, { status: 400 })
    }
    const required = body.requiredCategories.filter(isOrderFileCategory) as OrderFileCategory[]
    await updateOrderFileSettings(required, admin.id)
    const settings = await getOrderFileSettings()
    return NextResponse.json({ ok: true, settings })
  } catch (e) {
    const requestId = logServerError('PUT /api/order-files/settings', e)
    return NextResponse.json({ ok: false, error: '保存失败', requestId }, { status: 500 })
  }
}
