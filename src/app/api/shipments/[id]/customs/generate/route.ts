import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { getAdminUser } from '@/server/auth'
import {
  buildCustomsDraft,
  getCustomsDeclaration,
  saveCustomsDeclaration,
} from '@/server/customs-declarations'

export const dynamic = 'force-dynamic'

/**
 * POST：生成六单证数据，仅管理员。
 * 已有草稿时默认返回已有（不覆盖人工修正）；?regenerate=1 才按当前
 * 发货明细重新生成并覆盖。
 */
export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const admin = await getAdminUser()
  if (!admin) return NextResponse.json({ ok: false, error: '需要管理员权限' }, { status: 403 })
  const { id } = await context.params
  const regenerate = req.nextUrl.searchParams.get('regenerate') === '1'
  try {
    const existing = await getCustomsDeclaration(id)
    if (existing && !regenerate) {
      return NextResponse.json({ ok: true, view: existing, regenerated: false })
    }
    const draft = await buildCustomsDraft(id)
    if (!draft) return NextResponse.json({ ok: false, error: '发货批次不存在' }, { status: 404 })
    if (draft.lines.length === 0) {
      return NextResponse.json(
        { ok: false, error: '本批次无发货明细，无法生成出口单证' },
        { status: 400 },
      )
    }
    await saveCustomsDeclaration(
      id,
      { header: draft.header, lines: draft.lines },
      admin.id,
    )
    const view = await getCustomsDeclaration(id)
    return NextResponse.json({
      ok: true,
      view: view ? { ...view, warnings: [...draft.warnings, ...view.warnings] } : draft,
      regenerated: true,
    })
  } catch (e) {
    const requestId = logServerError('POST /api/shipments/[id]/customs/generate', e)
    return NextResponse.json({ ok: false, error: '生成失败', requestId }, { status: 500 })
  }
}
