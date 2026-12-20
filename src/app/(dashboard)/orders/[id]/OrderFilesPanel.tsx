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
import { buildOrderFileTree, type OrderFileScopeOption } from '@/lib/order-file-scope'
import type { OrderFileRow } from '@/server/order-files'

export type { OrderFileScopeOption }

type UploadTarget =
  | { kind: 'component'; option: OrderFileScopeOption }
  | { kind: 'order' }
  | { kind: 'unassigned' }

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
  /** 细化到部件的缺失提醒，如「游戏A·卡牌缺图稿」 */
  missing: string[]
  requiredCategories: OrderFileCategory[]
  settingsPersisted: boolean
  scopeOptions: OrderFileScopeOption[]
}) {
  const [files, setFiles] = useState(initialFiles)
  const [filter, setFilter] = useState<'all' | OrderFileCategory>('all')
  const [category, setCategory] = useState<OrderFileCategory>('artwork')
  const [note, setNote] = useState('')
  const [uploading, setUploading] = useState(false)
  const [showDeleted, setShowDeleted] = useState(false)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [required, setRequired] = useState<OrderFileCategory[]>(requiredCategories)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [assignTarget, setAssignTarget] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const targetRef = useRef<UploadTarget>({ kind: 'order' })

  async function refresh(includeDeleted = showDeleted) {
    const res = await fetch(`/api/orders/${orderId}/files${includeDeleted ? '?deleted=1' : ''}`)
    const data = (await res.json().catch(() => null)) as { ok?: boolean; files?: OrderFileRow[] } | null
    if (res.ok && data?.files) setFiles(data.files)
  }

  function pickFiles(target: UploadTarget) {
    targetRef.current = target
    inputRef.current?.click()
  }

  async function upload(fileList: FileList | File[], target: UploadTarget) {
    const list = [...fileList]
    if (list.length === 0) return
    setUploading(true)
    try {
      const form = new FormData()
      form.set('category', category)
      if (note.trim()) form.set('note', note.trim())
      if (target.kind === 'component') {
        // 归属由所在部件行自动带入，不用手选
        form.set('componentId', target.option.componentId)
        if (target.option.productName) form.set('productName', target.option.productName)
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
      const where =
        target.kind === 'component'
          ? `到 ${target.option.productName ?? '游戏'}·${target.option.label}`
          : target.kind === 'order'
            ? '到整单'
            : '到未归属（可再指派）'
      toast.success(`已上传 ${data.results?.length ?? 0} 个文件${where}${dup ? `（${dup} 个与当前版相同，未产生新版本）` : ''}`)
      setNote('')
      await refresh()
    } finally {
      setUploading(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  async function act(file: OrderFileRow, action: 'delete' | 'restore' | 'rollback' | 'confirm_version' | 'void_version') {
    let extra: Record<string, unknown> = {}
    if (action === 'confirm_version') {
      const confirmedBy = window.prompt('客户确认人（必填）')?.trim()
      if (!confirmedBy) return
      if (!window.confirm('已勾选核对差异清单（条码/像素热力图为第二档，未检项请人工看）？')) return
      extra = { confirmedBy, checkedDiff: true }
    }
    if (action === 'void_version' && !window.confirm(`作废 v${file.version}？`)) return
    if (action === 'delete' && !window.confirm(`删除「${file.fileName}」v${file.version}？\n软删除可恢复；删当前版时上一版自动成为当前版。`)) return
    const res =
      action === 'delete'
        ? await fetch(`/api/order-files/${file.id}`, { method: 'DELETE' })
        : await fetch(`/api/order-files/${file.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action, ...extra }),
          })
    const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null
    if (!res.ok || !data?.ok) {
      toast.error(data?.error ?? '操作失败')
      return
    }
    toast.success(action === 'delete' ? '已删除（可恢复）' : action === 'restore' ? '已恢复' : action === 'confirm_version' ? '已确认生产版' : action === 'void_version' ? '已作废' : '已设为当前版')
    await refresh()
  }

  async function assign(fileIds: string[], componentId: string | null) {
    const res = await fetch(`/api/orders/${orderId}/files/assign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileIds, componentId }),
    })
    const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; assigned?: number; merged?: number } | null
    if (!res.ok || !data?.ok) {
      toast.error(data?.error ?? '指派失败')
      return
    }
    toast.success(`已指派 ${data.assigned ?? 0} 组文件${data.merged ? `（${data.merged} 组与目标同名链合并版本）` : ''}`)
    setSelected(new Set())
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
    else toast.success('必备类别已保存（按每个游戏部件判定，合同按整单）')
  }

  const visible = files.filter((f) => filter === 'all' || f.category === filter)
  const tree = useMemo(
    () => buildOrderFileTree(scopeOptions, visible, required),
    [scopeOptions, visible, required],
  )
  const orderLevel = tree.unassigned.filter((f) => f.category === 'contract')
  const unassigned = tree.unassigned.filter((f) => f.category !== 'contract')

  function renderGroups(list: OrderFileRow[], selectable = false) {
    const map = new Map<string, OrderFileRow[]>()
    for (const f of list) {
      const arr = map.get(f.versionGroupId) ?? []
      arr.push(f)
      map.set(f.versionGroupId, arr)
    }
    const groups = [...map.values()].map((arr) => arr.sort((a, b) => b.version - a.version))
    if (groups.length === 0) return <p className="py-2 text-xs text-muted-foreground">暂无文件，点右侧上传。</p>
    return (
      <ul className="space-y-2">
        {groups.map((versions) => {
          const head = versions.find((v) => v.isCurrent && !v.deletedAt) ?? versions[0]
          const history = versions.filter((v) => v.id !== head.id)
          const open = expanded.has(head.versionGroupId)
          return (
            <li key={head.versionGroupId} className="rounded-md border p-3">
              <div className="flex items-start gap-2">
                {selectable && (
                  <input
                    type="checkbox"
                    className="mt-3"
                    aria-label={`选择 ${head.fileName}`}
                    checked={selected.has(head.id)}
                    onChange={(e) =>
                      setSelected((s) => {
                        const next = new Set(s)
                        if (e.target.checked) next.add(head.id)
                        else next.delete(head.id)
                        return next
                      })
                    }
                  />
                )}
                <div className="min-w-0 flex-1">
                  <FileRow file={head} isAdmin={isAdmin} onAct={act} />
                </div>
              </div>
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
    )
  }

  function uploadButton(target: UploadTarget, label: string) {
    return (
      <Button
        size="sm"
        variant="outline"
        disabled={uploading}
        onClick={() => pickFiles(target)}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          void upload(e.dataTransfer.files, target)
        }}
        title="点击选择或拖拽文件到此按钮上传，自动归属到这一行"
      >
        <FileUp className="size-3.5" /> {label}
      </Button>
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">订单文稿（按游戏 / 部件）</CardTitle>
        <CardDescription>
          每个游戏的盒子、卡牌、说明书等部件各有独立文稿与版本链；在部件行上传自动归属，不用手选。
          合同等整单文件放整单组；旧文件在未归属组可勾选批量指派。单文件上限 50MB，删除与回滚仅管理员。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {missing.length > 0 && (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
            缺必备文稿：{missing.join('；')}（上传到对应部件后自动消除）
          </div>
        )}
        {!settingsPersisted && (
          <p className="text-xs text-amber-700 dark:text-amber-400">
            文件设置/归属迁移未跑（0032/0040），必备类别暂用默认值（图稿、刀模）。
          </p>
        )}

        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <Label className="text-xs">上传类别（对所有上传按钮生效）</Label>
            <Select value={category} onValueChange={(v) => setCategory(v as OrderFileCategory)}>
              <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
              <SelectContent>
                {ORDER_FILE_CATEGORIES.map((c) => (
                  <SelectItem key={c} value={c}>{ORDER_FILE_CATEGORY_LABELS[c]}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">备注（可选）</Label>
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="如：客户确认版" className="w-48" />
          </div>
          {uploading && <p className="pb-2 text-xs text-muted-foreground">上传中…</p>}
          <input
            ref={inputRef}
            type="file"
            multiple
            accept={ORDER_FILE_ACCEPT}
            className="hidden"
            onChange={(e) => e.target.files && void upload(e.target.files, targetRef.current)}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant={filter === 'all' ? 'default' : 'outline'} onClick={() => setFilter('all')}>全部</Button>
          {ORDER_FILE_CATEGORIES.map((c) => (
            <Button key={c} size="sm" variant={filter === c ? 'default' : 'outline'} onClick={() => setFilter(c)}>
              {ORDER_FILE_CATEGORY_LABELS[c]}
            </Button>
          ))}
          {isAdmin && (
            <label className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
              <input type="checkbox" checked={showDeleted} onChange={(e) => { setShowDeleted(e.target.checked); void refresh(e.target.checked) }} />
              显示已删除
            </label>
          )}
        </div>

        {tree.products.length === 0 && (
          <div className="rounded border border-dashed py-6 text-center text-sm text-muted-foreground">
            订单还没有游戏部件，先在订单里添加游戏与盒子/卡牌/说明书，文稿会按部件分组。
          </div>
        )}

        {tree.products.map((product) => (
          <section key={product.key} className="space-y-2 rounded-lg border p-3">
            <h3 className="text-sm font-semibold">游戏：{product.productName}</h3>
            {product.components.map(({ option, files: compFiles, missing: compMissing }) => (
              <div key={option.componentId} className="space-y-2 rounded-md bg-muted/30 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium">{option.label}</span>
                  {compMissing.map((c) => (
                    <Badge key={c} variant="outline" className="border-amber-500/50 text-amber-700 dark:text-amber-400">
                      缺{ORDER_FILE_CATEGORY_LABELS[c]}
                    </Badge>
                  ))}
                  <span className="ml-auto">{uploadButton({ kind: 'component', option }, `上传到${option.label}`)}</span>
                </div>
                {renderGroups(compFiles)}
              </div>
            ))}
          </section>
        ))}

        <section className="space-y-2 rounded-lg border p-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold">整单文件（合同等）</h3>
            <span className="ml-auto">{uploadButton({ kind: 'order' }, '上传整单文件')}</span>
          </div>
          {renderGroups(orderLevel)}
        </section>

        {(unassigned.length > 0 || tree.orphan.length > 0) && (
          <section className="space-y-2 rounded-lg border border-amber-500/40 p-3">
            <h3 className="text-sm font-semibold">未归属 / 部件已删除</h3>
            <p className="text-xs text-muted-foreground">
              旧文件或部件删除后保留在这里，不会丢失。勾选后选择目标游戏部件批量指派（整条版本链一起移动）。
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Select value={assignTarget} onValueChange={setAssignTarget}>
                <SelectTrigger className="w-64"><SelectValue placeholder="选择目标游戏 · 部件" /></SelectTrigger>
                <SelectContent>
                  {scopeOptions.map((o) => (
                    <SelectItem key={o.componentId} value={o.componentId}>
                      {o.productName ?? '游戏'} · {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                size="sm"
                disabled={selected.size === 0 || !assignTarget}
                onClick={() => void assign([...selected], assignTarget)}
              >
                指派所选 {selected.size} 组
              </Button>
              {uploadButton({ kind: 'unassigned' }, '上传到未归属')}
            </div>
            {renderGroups([...unassigned, ...tree.orphan], true)}
          </section>
        )}

        {isAdmin && (
          <div className="rounded-md border px-3 py-2 text-xs">
            <span className="font-medium">必备类别（仅管理员，按每个部件判定，合同按整单）：</span>
            <span className="ml-2 inline-flex flex-wrap gap-3">
              {ORDER_FILE_CATEGORIES.map((c) => (
                <label key={c} className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={required.includes(c)}
                    onChange={(e) => void saveRequired(e.target.checked ? [...required, c] : required.filter((x) => x !== c))}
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
  onAct: (file: OrderFileRow, action: 'delete' | 'restore' | 'rollback' | 'confirm_version' | 'void_version') => Promise<void>
}) {
  const deleted = Boolean(file.deletedAt)
  return (
    <div className={`flex flex-wrap items-center gap-3 ${deleted ? 'opacity-50' : ''}`}>
      {isPreviewableImage(file.mimeType) && !deleted ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`/api/order-files/${file.id}/download`} alt={file.fileName} className="size-12 rounded border object-cover" loading="lazy" />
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
          {file.category==='artwork' && <Badge variant={file.versionStatus==='confirmed'?'default':file.versionStatus==='draft'?'secondary':'destructive'}>{file.versionStatus==='confirmed'?'确认生产版':file.versionStatus==='draft'?'草稿待确认':'已作废'}</Badge>}
          {file.isReference && <Badge variant="outline">引用自 {file.sourceOrderCode ?? '来源订单'}</Badge>}
          {deleted && <Badge variant="destructive">已删除</Badge>}
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {formatFileSize(file.sizeBytes)}
          {file.productName && <> · {file.productName}</>}
          {file.componentLabel && <> · {file.componentLabel}</>}
          {!file.componentId && <> · 未归属/整单</>}
          {file.uploadedByName && <> · {file.uploadedByName}</>}
          <> · {file.createdAt.slice(0, 16).replace('T', ' ')}</>
          {file.note && <> · {file.note}</>}
          {file.changeNote && <> · 更新说明：{file.changeNote}</>}
          {file.confirmedBy && <> · 客户确认：{file.confirmedBy} {file.confirmedAt?.slice(0,16).replace('T',' ')}</>}
          {file.externalSourceUrl && <> · 源文件登记：{file.externalSourceUrl}</>}
        </p>
        {file.diffSummary && file.diffSummary.length > 0 && (
          <ul className="mt-1 list-disc pl-4 text-[11px] text-muted-foreground">
            {file.diffSummary.map((d, i) => <li key={i}>{d.label}：{d.detail}</li>)}
          </ul>
        )}
        {file.aiChangeSummary && <p className="mt-1 whitespace-pre-wrap text-[11px] text-muted-foreground">{file.aiChangeSummary}</p>}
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
{isAdmin && !deleted && file.category==='artwork' && file.versionStatus==='draft' && (
          <Button size="sm" variant="outline" onClick={() => void onAct(file, 'confirm_version')}>客户确认生产版</Button>
        )}
        {isAdmin && !deleted && file.category==='artwork' && file.versionStatus!=='void' && !file.isCurrent && (
          <Button size="sm" variant="ghost" onClick={() => void onAct(file, 'void_version')}>作废</Button>
        )}
        {isAdmin && !deleted && !file.isCurrent && file.versionStatus!=='void' && (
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
