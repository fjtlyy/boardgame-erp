import Link from 'next/link'
import { Download } from 'lucide-react'

import { FilePreviewButton } from '@/components/file-preview'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  ORDER_FILE_CATEGORIES,
  ORDER_FILE_CATEGORY_LABELS,
  formatFileSize,
  isOrderFileCategory,
  isPreviewableImage,
} from '@/lib/order-files'
import { searchOrderFiles, type OrderFileRow } from '@/server/order-files'
import { orderFilePath } from '@/lib/order-file-scope'

export const dynamic = 'force-dynamic'

export default async function OrderFilesSearchPage(props: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}) {
  const sp = (await props.searchParams) ?? {}
  const get = (k: string) => (Array.isArray(sp[k]) ? (sp[k] as string[])[0] : (sp[k] as string | undefined))
  const q = get('q') ?? ''
  const category = get('category') ?? ''
  const allVersions = get('allVersions') === '1'

  let files: OrderFileRow[] = []
  let migrated = true
  try {
    files = await searchOrderFiles({ keyword: q, category, currentOnly: !allVersions })
  } catch {
    migrated = false
  }

  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-6 md:px-8 space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">订单文件</h1>
        <p className="text-sm text-muted-foreground">
          跨订单搜索刀模、印刷稿件、打样稿件等文件；默认只看当前版。上传与版本管理在订单详情页。
        </p>
      </header>

      {!migrated && (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
          订单文件表还没迁移（需先跑迁移 0032），暂时无法搜索。
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">搜索</CardTitle>
          <CardDescription>按文件名、订单号、订单标题、客户、游戏名、部件搜索；结果显示游戏/部件路径</CardDescription>
        </CardHeader>
        <CardContent>
          <form className="flex flex-wrap items-end gap-3" action="/order-files" method="get">
            <div className="space-y-1">
              <Label htmlFor="q" className="text-xs">
                关键词
              </Label>
              <Input id="q" name="q" defaultValue={q} placeholder="如：刀模 / ORD-2026 / 游戏名" className="w-72" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="category" className="text-xs">
                类别
              </Label>
              <select
                id="category"
                name="category"
                defaultValue={isOrderFileCategory(category) ? category : ''}
                className="h-9 rounded-md border bg-background px-2 text-sm"
              >
                <option value="">全部类别</option>
                {ORDER_FILE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {ORDER_FILE_CATEGORY_LABELS[c]}
                  </option>
                ))}
              </select>
            </div>
            <label className="flex items-center gap-1.5 pb-2 text-sm">
              <input type="checkbox" name="allVersions" value="1" defaultChecked={allVersions} />
              含历史版本
            </label>
            <Button type="submit" size="sm">
              搜索
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">结果（{files.length}）</CardTitle>
        </CardHeader>
        <CardContent>
          {files.length === 0 ? (
            <div className="rounded border border-dashed py-8 text-center text-sm text-muted-foreground">
              没有匹配的文件
            </div>
          ) : (
            <ul className="space-y-2">
              {files.map((f) => (
                <li key={f.id} className="flex flex-wrap items-center gap-3 rounded-md border p-3">
                  {isPreviewableImage(f.mimeType) ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={`/api/order-files/${f.id}/download`}
                      alt={f.fileName}
                      className="size-12 rounded border object-cover"
                      loading="lazy"
                    />
                  ) : (
                    <div className="flex size-12 items-center justify-center rounded border text-[10px] font-medium uppercase text-muted-foreground">
                      {f.fileName.split('.').pop()?.slice(0, 4) || 'FILE'}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium">{f.fileName}</span>
                      <Badge variant="secondary">{ORDER_FILE_CATEGORY_LABELS[f.category]}</Badge>
                      <Badge variant={f.isCurrent ? 'default' : 'outline'}>v{f.version}</Badge>
                      {f.isReference && <Badge variant="outline">引用自 {f.sourceOrderCode ?? '来源订单'}</Badge>}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      <Link href={`/orders/${f.orderId}`} className="font-mono hover:underline">
                        {f.orderCode}
                      </Link>
                      {' · '}
                      {f.orderTitle} · {f.customerName}
                      {' · '}{orderFilePath(f)}
                      {' · '}
                      {formatFileSize(f.sizeBytes)} · {f.createdAt.slice(0, 10)}
                    </p>
                  </div>
                  <span className="flex shrink-0 items-center gap-1">
                    <FilePreviewButton
                      src={`/api/order-files/${f.id}/download`}
                      downloadSrc={`/api/order-files/${f.id}/download?download=1`}
                      fileName={f.fileName}
                      mimeType={f.mimeType}
                    />
                    <Button size="sm" variant="outline" asChild>
                      <a href={`/api/order-files/${f.id}/download?download=1`}>
                        <Download className="size-3.5" /> 下载
                      </a>
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </main>
  )
}
