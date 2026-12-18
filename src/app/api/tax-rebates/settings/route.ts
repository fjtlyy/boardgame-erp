import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import {
  deleteRebateRate,
  rebateRateSchema,
  rebateSettingsSchema,
  saveRebateRate,
  saveRebateSettings,
} from '@/server/tax-rebate'
import { getAdminUser } from '@/server/auth'

export const dynamic = 'force-dynamic'

const forbidden = () => NextResponse.json({ ok: false, error: 'FORBIDDEN' }, { status: 403 })

function fail(e: unknown, where: string) {
  const requestId = logServerError(where, e)
  return NextResponse.json({ ok: false, error: '服务器错误', requestId }, { status: 500 })
}

/** PUT：保存退税设置（全局默认退税率/逾期阈值）。仅管理员。 */
export async function PUT(req: NextRequest) {
  const admin = await getAdminUser()
  if (!admin) return forbidden()
  try {
    const parsed = rebateSettingsSchema.safeParse(await req.json())
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: '数据校验失败（标黄天数须小于标红天数）', issues: parsed.error.issues },
        { status: 400 },
      )
    }
    await saveRebateSettings(parsed.data, admin.id)
    return NextResponse.json({ ok: true })
  } catch (e) {
    return fail(e, 'PUT /api/tax-rebates/settings')
  }
}

/** POST：新增/更新一条 HS 退税率（同 HS 编码覆盖）。仅管理员。 */
export async function POST(req: NextRequest) {
  const admin = await getAdminUser()
  if (!admin) return forbidden()
  try {
    const parsed = rebateRateSchema.safeParse(await req.json())
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: '数据校验失败', issues: parsed.error.issues },
        { status: 400 },
      )
    }
    await saveRebateRate(parsed.data, admin.id)
    return NextResponse.json({ ok: true })
  } catch (e) {
    return fail(e, 'POST /api/tax-rebates/settings')
  }
}

/** DELETE ?id=：删除一条 HS 退税率。仅管理员。 */
export async function DELETE(req: NextRequest) {
  const admin = await getAdminUser()
  if (!admin) return forbidden()
  try {
    const id = new URL(req.url).searchParams.get('id')
    if (!id) return NextResponse.json({ ok: false, error: '缺少 id' }, { status: 400 })
    await deleteRebateRate(id, admin.id)
    return NextResponse.json({ ok: true })
  } catch (e) {
    return fail(e, 'DELETE /api/tax-rebates/settings')
  }
}
