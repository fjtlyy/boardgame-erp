import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { logServerError } from '@/lib/server-errors'
import {
  confirmAssistantImport,
  previewAssistantImport,
  type ImportUploadFile,
} from '@/server/assistant-file-import'
import { getCurrentUser } from '@/server/auth'

export const dynamic = 'force-dynamic'

const ConfirmItemSchema = z.object({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  action: z.enum(['invoice', 'table']),
  entity: z.enum(['customer', 'supplier', 'payment', 'order']).optional(),
  mapping: z.record(z.string(), z.number().int().min(0).max(49)).optional(),
  skipRowNos: z.array(z.number().int().min(2).max(1001)).max(1000).optional(),
  buyerTitleAck: z.boolean().optional(),
})

async function readFiles(req: NextRequest): Promise<{
  files: ImportUploadFile[]
  mode: string
  items: z.infer<typeof ConfirmItemSchema>[]
  overrides: Array<{ entity?: 'customer' | 'supplier' | 'payment' | 'order' } | undefined>
}> {
  const form = await req.formData()
  const mode = String(form.get('mode') ?? 'preview')
  const rawFiles = form.getAll('files').filter((f): f is File => f instanceof File)
  const files: ImportUploadFile[] = []
  for (const f of rawFiles) {
    files.push({
      fileName: f.name,
      mimeType: f.type,
      buffer: new Uint8Array(await f.arrayBuffer()),
    })
  }
  let items: z.infer<typeof ConfirmItemSchema>[] = []
  let overrides: Array<{ entity?: 'customer' | 'supplier' | 'payment' | 'order' } | undefined> = []
  if (mode === 'preview' && form.get('overrides')) {
    const parsed = z
      .array(z.object({ entity: z.enum(['customer', 'supplier', 'payment', 'order']).optional() }).optional())
      .max(10)
      .safeParse(JSON.parse(String(form.get('overrides'))))
    if (!parsed.success) throw new Error('预览参数不合法')
    overrides = parsed.data
  }
  if (mode === 'confirm') {
    const parsed = z
      .array(ConfirmItemSchema)
      .max(10)
      .safeParse(JSON.parse(String(form.get('items') ?? '[]')))
    if (!parsed.success) throw new Error('确认参数不合法，请重新预览')
    items = parsed.data
  }
  return { files, mode, items, overrides }
}

/**
 * POST /api/dashboard-assistant/import（multipart）
 * mode=preview：上传解析出导入预览卡，绝不写库。
 * mode=confirm：重新上传同一文件（哈希核对）+ items，服务端复核后才导入。
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser()
  if (!user) {
    return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  }
  try {
    const { files, mode, items, overrides } = await readFiles(req)
    if (files.length === 0) {
      return NextResponse.json({ ok: false, error: '没有选择文件' }, { status: 400 })
    }
    if (mode === 'confirm') {
      if (items.length === 0) {
        return NextResponse.json({ ok: false, error: '没有要确认的导入项' }, { status: 400 })
      }
      const results = await confirmAssistantImport(files, items)
      return NextResponse.json({ ok: true, results })
    }
    const previews = await previewAssistantImport(files, overrides)
    return NextResponse.json({ ok: true, previews })
  } catch (e) {
    if (e instanceof Error && /文件|上限|参数|表格|映射|权限|管理员/.test(e.message)) {
      return NextResponse.json({ ok: false, error: e.message }, { status: 400 })
    }
    const requestId = logServerError('POST /api/dashboard-assistant/import', e)
    return NextResponse.json({ ok: false, error: '处理失败', requestId }, { status: 500 })
  }
}
