'use client'

import { useMemo, useRef, useState } from 'react'
import { Download, FileUp, History, RotateCcw, Trash2, Undo2 } from 'lucide-react'
import { toast } from 'sonner'

import { FilePreviewButton } from '@/components/file-preview'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  ORDER_FILE_ACCEPT,
  ORDER_FILE_CATEGORIES,
  ORDER_FILE_CATEGORY_LABELS,
  formatFileSize,
  isPreviewableImage,
  type OrderFileCategory,
} from '@/lib/order-files'
import type { OrderFileRow } from '@/server/order-files'

export type OrderFileScopeOption = {
  productName: string | null
  componentId: string
  label: string
}

export function OrderFilesPanel({
  orderId,
  initialFiles,
  isAdmin,
  missing,
  requiredCategories,
  settingsPersisted,
  scopeOptions,
}: {
  orderId: string
  initialFiles: OrderFileRow[]
  isAdmin: boolean
  missing: OrderFileCategory[]
  requiredCategories: OrderFileCategory[]
  settingsPersisted: boolean
  scopeOptions: OrderFileScopeOption[]
}) {
  const [files, setFiles] = useState(initialFiles)
  const [filter, setFilter] = useState<'all' | OrderFileCategory>('all')
  const [category, setCategory] = useState<OrderFileCategory>('artwork')
  const [scope, setScope] = useState('__order__')
  const [note, setNote] = useState('')
  const [uploading, setUploading] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [showDeleted, setShowDeleted] = useState(false)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [required, setRequired] = useState<OrderFileCategory[]>(requiredCategories)
  const inputRef = useRef<HTMLInputElement>(null)

  const productNames = useMemo(
    () => [...new Set(scopeOptions.map((o) => o.productName).filter(Boolean))] as string[],
    [scopeOptions],
  )

  async function refresh(includeDeleted = showDeleted) {
    const res = await fetch(
      `/api/orders/${orderId}/files${includeDeleted ? '?deleted=1' : ''}`,
    )
    const data = (await res.json().catch(() => null)) as { ok?: boolean; files?: OrderFileRow[] } | null
    if (res.ok && data?.files) setFiles(data.files)
  }

  async function upload(fileList: FileList | File[]) {
    const list = [...fileList]
    if (list.length === 0) return
    setUploading(true)
    try {
      const form = new FormData()
      form.set('category', category)
      if (note.trim()) form.set('note', note.trim())
      if (scope.startsWith('product:')) form.set('productName', scope.slice('product:'.length))
      if (scope.startsWith('component:')) {
        const opt = scopeOptions.find((o) => o.componentId === scope.slice('component:'.length))
        if (opt) {
          form.set('componentId', opt.componentId)
          form.set('componentLabel', opt.label)
          if (opt.productName) form.set('productName', opt.productName)
        }
      }
      for (const f of list) form.append('files', f)
      const res = await fetch(`/api/orders/${orderId}/files`, { method: 'POST', body: form })
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean
        error?: string
        results?: Array<{ fileName: string; version: number; duplicate: boolean }>
      } | null
      if (!res.ok || !data?.ok) {
        toast.error(data?.error ?? '上传失败')
        return
      }
      const dup = data.results?.filter((r) => r.duplicate).length ?? 0
      toast.success(
        `已上传 ${data.results?.length ?? 0} 个文件${dup ? `（${dup} 个与当前版内容相同，未产生新版本）` : ''}`,
      )
      setNote('')
      await refresh()
    } finally {
      setUploading(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  async function act(file: OrderFileRow, action: 'delete' | 'restore' | 'rollback') {
    if (action === 'delete') {
      const ok = window.confirm(
        `删除「${file.fileName}」v${file.version}？\n软删除可恢复；若删的是当前版，上一版会自动成为当前版。`,
      )
      if (!ok) return
    }
    const res =
      action === 'delete'
        ? await fetch(`/api/order-files/${file.id}`, { method: 'DELETE' })
        : await fetch(`/api/order-files/${file.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action }),
          })
    const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null
    if (!res.ok || !data?.ok) {
      toast.error(data?.error ?? '操作失败')
      return
    }
    toast.success(action === 'delete' ? '已删除（可恢复）' : action === 'restore' ? '已恢复' : '已设为当前版')
    await refresh()
  }

  async function saveRequired(next: OrderFileCategory[]) {
    setRequired(next)
    const res = await fetch('/api/order-files/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requiredCategories: next }),
    })
    if (!res.ok) toast.error('必备类别保存失败（可能未跑迁移 0032）')
    else toast.success('必备文件类别已保存，刷新页面后提醒口径更新')
  }

  const visible = files.filter((f) => filter === 'all' || f.category === filter)
  const groups = useMemo(() => {
    const map = new Map<string, OrderFileRow[]>()
    for (const f of visible) {
      const arr = map.get(f.versionGroupId) ?? []
      arr.push(f)
      map.set(f.versionGroupId, arr)
    }
    return [...map.values()].map((arr) => arr.sort((a, b) => b.version - a.version))
  }, [visible])

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">订单文件</CardTitle>
        <CardDescription>
          刀模 / 图稿 / 打样照片 / 客户确认 / 合同。同名同类别新上传自动成为新版本，旧版保留可回滚；
          单文件上限 50MB。登录可上传下载，删除与回滚仅管理员。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {missing.length > 0 && (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
            缺必备文件：{missing.map((c) => ORDER_FILE_CATEGORY_LABELS[c]).join('、')}
            （已确认订单应齐备，上传后自动消除提醒）
          </div>
        )}
        {!settingsPersisted && (
          <p className="text-xs text-amber-700 dark:text-amber-400">
            文件设置表还没迁移（0032），必备类别暂用默认值（图稿、刀模）。
          </p>
        )}

        <div
          className={`rounded-md border border-dashed px-4 py-5 text-center text-sm transition-colors ${
            dragOver ? 'border-primary bg-primary/5' : ''
          }`}
          onDragOver={(e) => {
            e.preventDefault()
            setDragOver(true)
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault()
            setDragOver(false)
            void upload(e.dataTransfer.files)
          }}
        >
          <FileUp className="mx-auto mb-2 size-5 text-muted-foreground" />
          <p>
            拖拽文件到这里，或
            <button
              type="button"
              className="mx-1 underline hover:no-underline"
              onClick={() => inputRef.current?.click()}
              disabled={uploading}
            >
              选择文件
            </button>
            （可多选，PDF/AI/EPS/PSD/图片/ZIP 等）
          </p>
          <input
            ref={inputRef}
            type="file"
            multiple
            accept={ORDER_FILE_ACCEPT}
            className="hidden"
            onChange={(e) => e.target.files && void upload(e.target.files)}
          />
          <div className="mt-3 flex flex-wrap items-end justify-center gap-3 text-left">
            <div className="space-y-1">
              <Label className="text-xs">类别</Label>
              <Select value={category} onValueChange={(v) => setCategory(v as OrderFileCategory)}>
                <SelectTrigger className="w-36">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ORDER_FILE_CATEGORIES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {ORDER_FILE_CATEGORY_LABELS[c]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">关联范围</Label>
              <Select value={scope} onValueChange={setScope}>
                <SelectTrigger className="w-52">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__order__">整个订单</SelectItem>
                  {productNames.map((n) => (
                    <SelectItem key={`p-${n}`} value={`product:${n}`}>
                      商品：{n}
                    </SelectItem>
                  ))}
                  {scopeOptions.map((o) => (
                    <SelectItem key={o.componentId} value={`component:${o.componentId}`}>
                      配件：{o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">备注（可选）</Label>
              <Input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="如：客户确认版"
                className="w-48"
              />
            </div>
          </div>
          {uploading && <p className="mt-2 text-xs text-muted-foreground">上传中…</p>}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant={filter === 'all' ? 'default' : 'outline'}
            onClick={() => setFilter('all')}
          >
            全部
          </Button>
          {ORDER_FILE_CATEGORIES.map((c) => (
            <Button
              key={c}
              size="sm"
              variant={filter === c ? 'default' : 'outline'}
              onClick={() => setFilter(c)}
            >
              {ORDER_FILE_CATEGORY_LABELS[c]}
            </Button>
          ))}
          {isAdmin && (
            <label className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={showDeleted}
                onChange={(e) => {
                  setShowDeleted(e.target.checked)
                  void refresh(e.target.checked)
                }}
              />
              显示已删除
            </label>
          )}
        </div>

        {groups.length === 0 ? (
          <div className="rounded border border-dashed py-6 text-center text-sm text-muted-foreground">
            暂无文件
          </div>
        ) : (
          <ul className="space-y-2">
            {groups.map((versions) => {
              const head = versions.find((v) => v.isCurrent && !v.deletedAt) ?? versions[0]
              const history = versions.filter((v) => v.id !== head.id)
              const open = expanded.has(head.versionGroupId)
              return (
                <li key={head.versionGroupId} className="rounded-md border p-3">
                  <FileRow file={head} isAdmin={isAdmin} onAct={act} />
                  {history.length > 0 && (
                    <>
                      <button
                        type="button"
                        className="mt-2 flex items-center gap-1 text-xs text-muted-foreground hover:underline"
                        onClick={() =>
                          setExpanded((s) => {
                            const next = new Set(s)
                            if (next.has(head.versionGroupId)) next.delete(head.versionGroupId)
                            else next.add(head.versionGroupId)
                            return next
                          })
                        }
                      >
                        <History className="size-3" />
                        历史版本 {history.length} 个{open ? '（收起）' : '（展开）'}
                      </button>
                      {open && (
                        <ul className="mt-2 space-y-2 border-l pl-3">
                          {history.map((v) => (
                            <li key={v.id}>
                              <FileRow file={v} isAdmin={isAdmin} onAct={act} />
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  )}
                </li>
              )
            })}
          </ul>
        )}

        {isAdmin && (
          <div className="rounded-md border px-3 py-2 text-xs">
            <span className="font-medium">必备文件类别（仅管理员）：</span>
            <span className="ml-2 inline-flex flex-wrap gap-3">
              {ORDER_FILE_CATEGORIES.map((c) => (
                <label key={c} className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={required.includes(c)}
                    onChange={(e) =>
                      void saveRequired(
                        e.target.checked ? [...required, c] : required.filter((x) => x !== c),
                      )
                    }
                  />
                  {ORDER_FILE_CATEGORY_LABELS[c]}
                </label>
              ))}
            </span>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

function FileRow({
  file,
  isAdmin,
  onAct,
}: {
  file: OrderFileRow
  isAdmin: boolean
  onAct: (file: OrderFileRow, action: 'delete' | 'restore' | 'rollback') => Promise<void>
}) {
  const deleted = Boolean(file.deletedAt)
  return (
    <div className={`flex flex-wrap items-center gap-3 ${deleted ? 'opacity-50' : ''}`}>
      {isPreviewableImage(file.mimeType) && !deleted ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={`/api/order-files/${file.id}/download`}
          alt={file.fileName}
          className="size-12 rounded border object-cover"
          loading="lazy"
        />
      ) : (
        <div className="flex size-12 items-center justify-center rounded border text-[10px] font-medium uppercase text-muted-foreground">
          {file.fileName.split('.').pop()?.slice(0, 4) || 'FILE'}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-sm font-medium">{file.fileName}</span>
          <Badge variant="secondary">{ORDER_FILE_CATEGORY_LABELS[file.category]}</Badge>
          <Badge variant={file.isCurrent && !deleted ? 'default' : 'outline'}>v{file.version}</Badge>
          {file.isReference && (
            <Badge variant="outline">引用自 {file.sourceOrderCode ?? '来源订单'}</Badge>
          )}
          {deleted && <Badge variant="destructive">已删除</Badge>}
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {formatFileSize(file.sizeBytes)}
          {file.productName && <> · 商品 {file.productName}</>}
          {file.componentLabel && <> · 配件 {file.componentLabel}</>}
          {file.uploadedByName && <> · {file.uploadedByName}</>}
          <> · {file.createdAt.slice(0, 16).replace('T', ' ')}</>
          {file.note && <> · {file.note}</>}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {!deleted && (
          <>
            <FilePreviewButton
              src={`/api/order-files/${file.id}/download`}
              downloadSrc={`/api/order-files/${file.id}/download?download=1`}
              fileName={file.fileName}
              mimeType={file.mimeType}
            />
            <Button size="sm" variant="outline" asChild>
              <a href={`/api/order-files/${file.id}/download?download=1`}>
                <Download className="size-3.5" /> 下载
              </a>
            </Button>
          </>
        )}
        {isAdmin && !deleted && !file.isCurrent && (
          <Button size="sm" variant="ghost" onClick={() => void onAct(file, 'rollback')}>
            <RotateCcw className="size-3.5" /> 设为当前版
          </Button>
        )}
        {isAdmin && !deleted && (
          <Button size="sm" variant="ghost" onClick={() => void onAct(file, 'delete')}>
            <Trash2 className="size-3.5" /> 删除
          </Button>
        )}
        {isAdmin && deleted && (
          <Button size="sm" variant="ghost" onClick={() => void onAct(file, 'restore')}>
            <Undo2 className="size-3.5" /> 恢复
          </Button>
        )}
      </div>
    </div>
  )
}
