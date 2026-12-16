import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { getAdminUser, getCurrentUser } from '@/server/auth'
import {
  getContractAttachments,
  saveContractAttachments,
  saveContractAttachmentsSchema,
} from '@/server/contract-attachments'

export const dynamic = 'force-dynamic'

/** GET：合同附件候选图片与已保存选择，登录可用。 */
export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const user = await getCurrentUser()
  if (!user) return NextResponse.json({ ok: false, error: '未登录' }, { status: 401 })
  const { id } = await context.params
  try {
    const view = await getContractAttachments(id)
    if (!view) return NextResponse.json({ ok: false, error: '发货批次不存在' }, { status: 404 })
    return NextResponse.json({ ok: true, view })
  } catch (e) {
    const requestId = logServerError('GET /api/shipments/[id]/customs/attachments', e)
    return NextResponse.json({ ok: false, error: '读取失败', requestId }, { status: 500 })
  }
}

/** PUT：保存合同附件选择，仅管理员（与单证生成/保存一致）。 */
export async function PUT(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const admin = await getAdminUser()
  if (!admin) return NextResponse.json({ ok: false, error: '需要管理员权限' }, { status: 403 })
  const { id } = await context.params
  try {
    const parsed = saveContractAttachmentsSchema.safeParse(await req.json())
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: '数据校验失败', issues: parsed.error.issues },
        { status: 400 },
      )
    }
    const view = await saveContractAttachments(id, parsed.data.items, admin.id)
    return NextResponse.json({ ok: true, view })
  } catch (e) {
    if (e instanceof Error && e.message) {
      const status = e.message.includes('不存在') ? 404 : 422
      return NextResponse.json({ ok: false, error: e.message }, { status })
    }
    const requestId = logServerError('PUT /api/shipments/[id]/customs/attachments', e)
    return NextResponse.json({ ok: false, error: '保存失败', requestId }, { status: 500 })
  }
}
