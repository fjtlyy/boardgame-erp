import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { getAdminUser, getCurrentUser } from '@/server/auth'
import {
  deleteDielineProject,
  DielineProjectConflictError,
  listDielineProjects,
  searchDielineProjectOrders,
  upsertDielineProject,
} from '@/server/dieline-projects'

export const dynamic = 'force-dynamic'

const MAX_PROJECT_REQUEST_BYTES = 512 * 1024

export async function GET(req: NextRequest) {
  const user = await getCurrentUser()
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  try {
    const ordersKeyword = req.nextUrl.searchParams.get('orders')
    if (ordersKeyword !== null) {
      const orders = await searchDielineProjectOrders(ordersKeyword)
      return NextResponse.json({ ok: true, orders })
    }
    const result = await listDielineProjects()
    return NextResponse.json({ ok: true, ...result, isAdmin: user.role === 'admin' })
  } catch (error) {
    const requestId = logServerError('GET /api/dieline-projects', error)
    return NextResponse.json({ ok: false, error: 'INTERNAL', requestId }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  const user = await getCurrentUser()
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  try {
    const raw = await req.text()
    if (new TextEncoder().encode(raw).length > MAX_PROJECT_REQUEST_BYTES) {
      return NextResponse.json(
        { ok: false, error: '项目数据过大（上限 512KB）' },
        { status: 413 },
      )
    }
    const body = JSON.parse(raw) as { project?: unknown }
    const project = await upsertDielineProject(body.project, user.id)
    return NextResponse.json({ ok: true, project })
  } catch (error) {
    if (error instanceof DielineProjectConflictError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 409 })
    }
    const message = error instanceof Error ? error.message : '保存项目失败'
    return NextResponse.json({ ok: false, error: message }, { status: 400 })
  }
}

export async function DELETE(req: NextRequest) {
  const admin = await getAdminUser()
  if (!admin) {
    return NextResponse.json({ ok: false, error: '仅管理员可删除数据库项目' }, { status: 403 })
  }
  const id = req.nextUrl.searchParams.get('id')?.trim()
  if (!id || id.length > 100) {
    return NextResponse.json({ ok: false, error: '项目 ID 不正确' }, { status: 400 })
  }
  try {
    const deleted = await deleteDielineProject(id, admin.id)
    return NextResponse.json({ ok: true, deleted })
  } catch (error) {
    const message = error instanceof Error ? error.message : '删除项目失败'
    return NextResponse.json({ ok: false, error: message }, { status: 400 })
  }
}
