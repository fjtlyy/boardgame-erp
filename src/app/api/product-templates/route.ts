import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { getProductTemplate, listProductTemplates } from '@/server/products'

export const dynamic = 'force-dynamic'

/**
 * GET /api/product-templates              ← 列出所有模板（仅元信息，按使用次数排序）
 * GET /api/product-templates?name=卡特岛  ← 拿到完整模板（含每个配件的 values）
 */
export async function GET(req: NextRequest) {
  // 纵深防御：不只靠 middleware，路由自身校验登录（返回 401 JSON 而非重定向）
  const user = await getCurrentUser()
  if (!user) {
    return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  }
  const url = new URL(req.url)
  const name = url.searchParams.get('name')
  const customerId = url.searchParams.get('customerId')
  try {
    if (name) {
      const tpl = await getProductTemplate(name, customerId)
      return NextResponse.json({ ok: true, template: tpl })
    }
    const list = await listProductTemplates()
    return NextResponse.json({ ok: true, templates: list })
  } catch (e) {
    const requestId = logServerError('GET /api/product-templates', e)
    return NextResponse.json({ ok: false, error: 'INTERNAL', requestId }, { status: 500 })
  }
}
