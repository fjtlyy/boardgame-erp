import { NextResponse, type NextRequest } from 'next/server'

import { isOrderFileCategory } from '@/lib/order-files'
import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { OrderFileError, listOrderFiles, listPrintExemptions, uploadOrderFiles } from '@/server/order-files'

export const dynamic = 'force-dynamic'

/** GET /api/orders/[id]/files — 订单文件列表（登录可用；?current=1 只看当前版，?deleted=1 含已删除） */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser()
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  try {
    const { id } = await params
    const sp = req.nextUrl.searchParams
    const [files, exemptions] = await Promise.all([
      listOrderFiles(id, {
        currentOnly: sp.get('current') === '1',
        includeDeleted: sp.get('deleted') === '1' && user.role === 'admin',
      }),
      listPrintExemptions(id),
    ])
    return NextResponse.json({ ok: true, files, exemptions })
  } catch (e) {
    const requestId = logServerError('GET /api/orders/[id]/files', e)
    return NextResponse.json({ ok: false, error: '读取失败', requestId }, { status: 500 })
  }
}

/**
 * POST /api/orders/[id]/files（multipart: files[] + category/productName/componentId/componentLabel/note）
 * 上传订单文件，登录可用；同名同类别自动新版本，内容相同不刷版本。
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser()
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  try {
    const { id } = await params
    let form: FormData
    try {
      form = await req.formData()
    } catch {
      return NextResponse.json(
        {
          ok: false,
          error:
            '上传请求体过大或连接中断（单文件上限见 ERP_FILE_MAX_MB（默认500MB））；若使用 Nginx 反向代理请同时检查 client_max_body_size',
        },
        { status: 413 },
      )
    }
    const category = form.get('category')
    if (!isOrderFileCategory(category)) {
      return NextResponse.json({ ok: false, error: '文件类别不合法' }, { status: 400 })
    }
    const rawFiles = form.getAll('files').filter((f): f is File => f instanceof File)
    if (rawFiles.length === 0) {
      return NextResponse.json({ ok: false, error: '没有选择文件' }, { status: 400 })
    }
    const str = (k: string) => {
      const v = form.get(k)
      return typeof v === 'string' && v.trim() ? v.trim().slice(0, 500) : null
    }
    const files = await Promise.all(
      rawFiles.map(async (f) => ({
        fileName: f.name,
        mimeType: f.type,
        buffer: new Uint8Array(await f.arrayBuffer()),
      })),
    )
    const results = await uploadOrderFiles({
      orderId: id,
      category,
      productName: str('productName'),
      componentId: str('componentId'),
      componentLabel: str('componentLabel'),
      note: str('note'), changeNote: str('changeNote'), externalSourceUrl: str('externalSourceUrl'), externalSourceSha256: str('externalSourceSha256'),
      targetFileId: str('targetFileId'), asNewFile: form.get('asNewFile') === '1',
      files,
      actorId: user.id,
    })
    return NextResponse.json({ ok: true, results })
  } catch (e) {
    if (e instanceof OrderFileError) {
      return NextResponse.json({ ok: false, error: e.message }, { status: e.status })
    }
    const requestId = logServerError('POST /api/orders/[id]/files', e)
    return NextResponse.json({ ok: false, error: `上传失败：服务器错误，文件未保存，请稍后重试或联系管理员（requestId=${requestId}）`, requestId }, { status: 500 })
  }
}
