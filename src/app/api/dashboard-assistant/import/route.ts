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

const InvoiceParsedSchema = z.object({
  invoiceKind: z.enum(['special', 'ordinary', 'unknown']),
  isRedLetter: z.boolean(),
  invoiceNumber: z.string().max(32).nullable(),
  invoiceDate: z.string().max(10).nullable(),
  buyerName: z.string().max(200).nullable(),
  buyerTaxNo: z.string().max(32).nullable(),
  sellerName: z.string().max(200).nullable(),
  sellerTaxNo: z.string().max(32).nullable(),
  amountCents: z.number().int().nullable(),
  taxCents: z.number().int().nullable(),
  totalCents: z.number().int().nullable(),
  remark: z.string().max(500).nullable(),
  lines: z
    .array(
      z.object({
        itemName: z.string().max(500),
        spec: z.string().max(200).nullable(),
        unit: z.string().max(20).nullable(),
        quantity: z.number().nullable(),
        unitPrice: z.number().nullable(),
        taxRate: z.number().min(0).max(1),
        taxExempt: z.boolean(),
        amountCents: z.number().int(),
        taxCents: z.number().int(),
      }),
    )
    .max(100),
  warnings: z.array(z.string().max(500)).max(50),
})

const ConfirmItemSchema = z.object({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  action: z.enum(['invoice', 'table', 'order_file']),
  entity: z.enum(['customer', 'supplier', 'payment', 'order']).optional(),
  mapping: z.record(z.string(), z.number().int().min(0).max(49)).optional(),
  skipRowNos: z.array(z.number().int().min(2).max(1001)).max(1000).optional(),
  buyerTitleAck: z.boolean().optional(),
  aiPrivacyAck: z.boolean().optional(),
  invoiceParsed: InvoiceParsedSchema.optional(),
  orderId: z.string().uuid().optional(),
  componentId: z.string().max(200).nullable().optional(),
  category: z.enum(['die', 'artwork', 'sample_photo', 'customer_confirm', 'contract', 'other']).optional(),
})

async function readFiles(req: NextRequest): Promise<{
  files: ImportUploadFile[]
  mode: string
  items: z.infer<typeof ConfirmItemSchema>[]
  overrides: Array<{ entity?: 'customer' | 'supplier' | 'payment' | 'order' } | undefined>
  aiPrivacyAck: boolean
  contextText: string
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
  return { files, mode, items, overrides, aiPrivacyAck: form.get('aiPrivacyAck') === '1', contextText: String(form.get('contextText') ?? '').slice(0, 500) }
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
    const { files, mode, items, overrides, aiPrivacyAck, contextText } = await readFiles(req)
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
    const previews = await previewAssistantImport(files, overrides, { aiPrivacyAck, contextText })
    return NextResponse.json({ ok: true, previews })
  } catch (e) {
    if (e instanceof Error && /文件|上限|参数|表格|映射|权限|管理员|图片|视觉模型|隐私/.test(e.message)) {
      return NextResponse.json({ ok: false, error: e.message }, { status: 400 })
    }
    const requestId = logServerError('POST /api/dashboard-assistant/import', e)
    return NextResponse.json({ ok: false, error: '处理失败', requestId }, { status: 500 })
  }
}
