import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { getAdminUser } from '@/server/auth'
import {
  OrderFileError,
  restoreOrderFile,
  rollbackOrderFile,
  softDeleteOrderFile, confirmPrintVersion, voidPrintVersion, linkSharedOrderFile, unlinkSharedOrderFile, mergeFileIntoVersionChain,
} from '@/server/order-files'

export const dynamic = 'force-dynamic'

/** DELETE /api/order-files/[id] — 软删除（仅管理员；删当前版自动提升上一版） */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await getAdminUser()
  if (!admin) return NextResponse.json({ ok: false, error: 'FORBIDDEN' }, { status: 403 })
  try {
    const { id } = await params
    await softDeleteOrderFile(id, admin.id)
    return NextResponse.json({ ok: true })
  } catch (e) {
    if (e instanceof OrderFileError) {
      return NextResponse.json({ ok: false, error: e.message }, { status: e.status })
    }
    const requestId = logServerError('DELETE /api/order-files/[id]', e)
    return NextResponse.json({ ok: false, error: '删除失败', requestId }, { status: 500 })
  }
}

/** PATCH /api/order-files/[id] { action: 'restore' | 'rollback' } — 恢复/回滚为当前版（仅管理员） */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await getAdminUser()
  if (!admin) return NextResponse.json({ ok: false, error: 'FORBIDDEN' }, { status: 403 })
  try {
    const { id } = await params
    const body = (await req.json().catch(() => null)) as { action?: string; confirmedBy?: string; evidenceFileId?: string|null; checkedDiff?: boolean; changeNote?: string|null; componentIds?: string[]; targetFileId?: string } | null
    if (body?.action === 'restore') await restoreOrderFile(id, admin.id)
    else if (body?.action === 'rollback') await rollbackOrderFile(id, admin.id)
    else if (body?.action === 'confirm_version') await confirmPrintVersion(id,{confirmedBy:body.confirmedBy??'',evidenceFileId:body.evidenceFileId,checkedDiff:!!body.checkedDiff,changeNote:body.changeNote},admin.id)
    else if (body?.action === 'void_version') await voidPrintVersion(id, admin.id)
    else if (body?.action === 'link_shared') await linkSharedOrderFile(id, body.componentIds ?? [], admin.id)
    else if (body?.action === 'unlink_shared') await unlinkSharedOrderFile(id, admin.id)
    else if (body?.action === 'merge_into_version') {
      if (!body.targetFileId) return NextResponse.json({ ok: false, error: '缺少目标文件' }, { status: 400 })
      const merged = await mergeFileIntoVersionChain(id, body.targetFileId, admin.id)
      return NextResponse.json({ ok: true, ...merged })
    }
    else return NextResponse.json({ ok: false, error: 'action 不合法' }, { status: 400 })
    return NextResponse.json({ ok: true })
  } catch (e) {
    if (e instanceof OrderFileError) {
      return NextResponse.json({ ok: false, error: e.message }, { status: e.status })
    }
    const requestId = logServerError('PATCH /api/order-files/[id]', e)
    return NextResponse.json({ ok: false, error: '操作失败', requestId }, { status: 500 })
  }
}
