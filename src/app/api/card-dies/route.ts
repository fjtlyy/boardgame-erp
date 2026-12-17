import { NextResponse, type NextRequest } from 'next/server'

import { describeDieMatch, parseCardSizeInput } from '@/lib/die-match'
import { logServerError } from '@/lib/server-errors'
import { getAdminUser, getCurrentUser } from '@/server/auth'
import { importCardDies, listCardDies, matchCardDies, upsertCardDie } from '@/server/card-dies'

export const dynamic = 'force-dynamic'

/**
 * GET /api/card-dies            刀模列表（登录可查）
 * GET /api/card-dies?size=63x88 尺寸匹配（登录可查）
 */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser()
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  try {
    const sizeText = req.nextUrl.searchParams.get('size')
    if (sizeText) {
      const size = parseCardSizeInput(sizeText)
      if (!size) {
        return NextResponse.json(
          { ok: false, error: '尺寸格式不对，请填如 63x88（单位 mm）' },
          { status: 400 },
        )
      }
      const { result, migrated } = await matchCardDies(size)
      return NextResponse.json({ ok: true, result, lines: describeDieMatch(result), migrated })
    }
    const { dies, migrated } = await listCardDies()
    return NextResponse.json({ ok: true, dies, migrated, isAdmin: user.role === 'admin' })
  } catch (e) {
    const requestId = logServerError('GET /api/card-dies', e)
    return NextResponse.json({ ok: false, error: 'INTERNAL', requestId }, { status: 500 })
  }
}

/** POST 新增/编辑/停用刀模（管理员）；multipart 文件为 Excel/CSV 导入更新 */
export async function POST(req: NextRequest) {
  const admin = await getAdminUser()
  if (!admin) return NextResponse.json({ ok: false, error: '仅管理员可维护刀模' }, { status: 403 })
  try {
    const contentType = req.headers.get('content-type') ?? ''
    if (contentType.includes('multipart/form-data')) {
      const form = await req.formData()
      const file = form.get('file')
      if (!(file instanceof File)) {
        return NextResponse.json({ ok: false, error: '请选择 Excel/CSV 文件' }, { status: 400 })
      }
      if (file.size === 0 || file.size > 10 * 1024 * 1024) {
        return NextResponse.json({ ok: false, error: '文件为空或超过 10MB' }, { status: 400 })
      }
      const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
      if (!['xlsx', 'xls', 'csv'].includes(ext)) {
        return NextResponse.json({ ok: false, error: '只支持 .xlsx/.xls/.csv' }, { status: 400 })
      }
      const buffer = new Uint8Array(await file.arrayBuffer())
      const out = await importCardDies(ext, buffer, admin.id)
      return NextResponse.json({ ok: true, ...out })
    }
    const body = (await req.json()) as {
      id?: string
      model?: string
      widthMm?: number
      heightMm?: number
      cornerRadiusMm?: number | null
      note?: string
      active?: boolean
    }
    await upsertCardDie(
      {
        model: body.model ?? '',
        widthMm: body.widthMm,
        heightMm: body.heightMm,
        cornerRadiusMm: body.cornerRadiusMm,
        note: body.note,
        active: body.active,
      },
      admin.id,
      body.id,
    )
    return NextResponse.json({ ok: true })
  } catch (e) {
    const message = e instanceof Error ? e.message : '保存失败'
    return NextResponse.json({ ok: false, error: message }, { status: 400 })
  }
}
