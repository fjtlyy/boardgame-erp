import { NextResponse, type NextRequest } from 'next/server'
import { logServerError } from '@/lib/server-errors'
import { getAdminUser, getCurrentUser } from '@/server/auth'
import { OrderFileError } from '@/server/order-files'
import { createFileAnnotation, listFileAnnotations, setAnnotationStatus } from '@/server/order-file-annotations'
export const dynamic = 'force-dynamic'
function fail(e: unknown, ctx: string) {
  if (e instanceof OrderFileError) return NextResponse.json({ ok:false, error:e.message }, { status:e.status })
  return NextResponse.json({ ok:false, error:'批注操作失败（可能未跑迁移 0068）', requestId: logServerError(ctx,e) }, { status:500 })
}
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await getCurrentUser())) return NextResponse.json({ ok:false, error:'FORBIDDEN' }, { status:403 })
  try { return NextResponse.json({ ok:true, ...(await listFileAnnotations((await params).id)) }) }
  catch(e){ return fail(e,'GET annotations') }
}
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await getAdminUser()
  if (!admin) return NextResponse.json({ ok:false, error:'仅管理员可批注' }, { status:403 })
  try {
    const body = await req.json().catch(()=>null)
    return NextResponse.json({ ok:true, ...(await createFileAnnotation((await params).id, body ?? {}, admin.id)) })
  } catch(e){ return fail(e,'POST annotations') }
}
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await getAdminUser()
  if (!admin) return NextResponse.json({ ok:false, error:'仅管理员可处理批注' }, { status:403 })
  try {
    const body = await req.json().catch(()=>null) as { annotationId?:string; resolved?:boolean } | null
    if (!body?.annotationId) return NextResponse.json({ ok:false, error:'缺少批注 id' }, { status:400 })
    await setAnnotationStatus((await params).id, body.annotationId, Boolean(body.resolved), admin.id)
    return NextResponse.json({ ok:true })
  } catch(e){ return fail(e,'PATCH annotations') }
}
