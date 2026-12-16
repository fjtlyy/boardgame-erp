import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import {
  createRebateFromDeclaration,
  createRebateSchema,
  TaxRebateValidationError,
} from '@/server/tax-rebate'
import { getAdminUser } from '@/server/auth'

export const dynamic = 'force-dynamic'

/** POST /api/tax-rebates：从一份出口单证生成退税跟踪记录。退税数据仅管理员。 */
export async function POST(req: NextRequest) {
  const admin = await getAdminUser()
  if (!admin) return NextResponse.json({ ok: false, error: 'FORBIDDEN' }, { status: 403 })
  try {
    const parsed = createRebateSchema.safeParse(await req.json())
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: '数据校验失败', issues: parsed.error.issues },
        { status: 400 },
      )
    }
    const saved = await createRebateFromDeclaration(parsed.data.declarationId, admin.id)
    return NextResponse.json({ ok: true, ...saved })
  } catch (e) {
    if (e instanceof TaxRebateValidationError) {
      return NextResponse.json({ ok: false, error: e.message, errors: e.errors }, { status: 422 })
    }
    const requestId = logServerError('POST /api/tax-rebates', e)
    return NextResponse.json({ ok: false, error: '服务器错误', requestId }, { status: 500 })
  }
}
