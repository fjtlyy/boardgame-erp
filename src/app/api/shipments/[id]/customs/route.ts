import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { getAdminUser, getCurrentUser } from '@/server/auth'
import {
  getCustomsDeclaration,
  saveCustomsDeclaration,
  saveCustomsSchema,
} from '@/server/customs-declarations'

export const dynamic = 'force-dynamic'

/** GET：查看已保存报关草稿，登录可用。 */
export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const user = await getCurrentUser()
  if (!user) return NextResponse.json({ ok: false, error: '未登录' }, { status: 401 })
  const { id } = await context.params
  try {
    const view = await getCustomsDeclaration(id)
    if (!view) return NextResponse.json({ ok: false, error: '尚未生成报关单' }, { status: 404 })
    return NextResponse.json({ ok: true, view })
  } catch (e) {
    const requestId = logServerError('GET /api/shipments/[id]/customs', e)
    return NextResponse.json({ ok: false, error: '读取失败', requestId }, { status: 500 })
  }
}

/** PUT：保存/编辑报关草稿，仅管理员。 */
export async function PUT(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const admin = await getAdminUser()
  if (!admin) return NextResponse.json({ ok: false, error: '需要管理员权限' }, { status: 403 })
  const { id } = await context.params
  try {
    const parsed = saveCustomsSchema.safeParse(await req.json())
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: '数据校验失败', issues: parsed.error.issues },
        { status: 400 },
      )
    }
    const result = await saveCustomsDeclaration(id, parsed.data, admin.id)
    const view = await getCustomsDeclaration(id)
    return NextResponse.json({ ok: true, ...result, view })
  } catch (e) {
    if (e instanceof Error && e.message.includes('不存在')) {
      return NextResponse.json({ ok: false, error: e.message }, { status: 404 })
    }
    const requestId = logServerError('PUT /api/shipments/[id]/customs', e)
    return NextResponse.json({ ok: false, error: '保存失败', requestId }, { status: 500 })
  }
}
