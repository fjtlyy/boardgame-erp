'use client'

import { useEffect, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Loader2, Paperclip, Save } from 'lucide-react'
import { toast } from 'sonner'

import { FilePreviewButton } from '@/components/file-preview'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  CONTRACT_ATTACHMENT_MAX_COUNT,
  attachmentVersionNotice,
  defaultAttachmentTitle,
  groupCandidates,
  type ContractAttachmentCandidate,
  type ContractAttachmentSaved,
} from '@/lib/contract-attachments'
import { formatFileSize } from '@/lib/order-files'
import type { ContractAttachmentsView } from '@/server/contract-attachments'

type Selected = { fileId: string; title: string }

/**
 * 合同附件页选择：按配件分组勾选订单图片（卡牌图/盒子图/说明书图等），
 * 排序、改标题，保存到单证记录；打印 CONTRACT 时附件页逐页跟在合同末尾。
 * Excel 导出不含图片。仅管理员可保存，员工只读查看已选。
 */
export function ContractAttachments({
  shipmentId,
  isAdmin,
}: {
  shipmentId: string
  isAdmin: boolean
}) {
  const [view, setView] = useState<ContractAttachmentsView | null>(null)
  const [selected, setSelected] = useState<Selected[]>([])
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch(`/api/shipments/${shipmentId}/customs/attachments`)
      .then(async (res) => {
        const data = await res.json().catch(() => null)
        if (cancelled) return
        if (!res.ok || !data?.ok) {
          setLoadError(data?.error ?? '附件读取失败')
          return
        }
        setView(data.view)
        setSelected(
          (data.view.saved as ContractAttachmentSaved[]).map((s) => ({
            fileId: s.fileId,
            title: s.title,
          })),
        )
      })
      .catch(() => !cancelled && setLoadError('附件读取失败'))
    return () => {
      cancelled = true
    }
  }, [shipmentId])

  const candidateById = useMemo(
    () => new Map((view?.candidates ?? []).map((c) => [c.fileId, c])),
    [view],
  )
  const savedById = useMemo(
    () => new Map((view?.saved ?? []).map((s) => [s.fileId, s])),
    [view],
  )
  const groups = useMemo(() => groupCandidates(view?.candidates ?? []), [view])

  function toggle(candidate: ContractAttachmentCandidate, checked: boolean) {
    setSelected((prev) => {
      if (!checked) return prev.filter((s) => s.fileId !== candidate.fileId)
      if (prev.some((s) => s.fileId === candidate.fileId)) return prev
      if (prev.length >= CONTRACT_ATTACHMENT_MAX_COUNT) {
        toast.error(`合同附件最多 ${CONTRACT_ATTACHMENT_MAX_COUNT} 张`)
        return prev
      }
      return [
        ...prev,
        { fileId: candidate.fileId, title: defaultAttachmentTitle(prev.length, candidate) },
      ]
    })
  }

  function move(index: number, delta: number) {
    setSelected((prev) => {
      const next = [...prev]
      const target = index + delta
      if (target < 0 || target >= next.length) return prev
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
  }

  async function save() {
    setBusy(true)
    try {
      const res = await fetch(`/api/shipments/${shipmentId}/customs/attachments`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: selected }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok || !data?.ok) {
        toast.error(data?.error ?? '附件保存失败')
        return
      }
      setView(data.view)
      setSelected(
        (data.view.saved as ContractAttachmentSaved[]).map((s) => ({
          fileId: s.fileId,
          title: s.title,
        })),
      )
      toast.success('合同附件已保存，打印 CONTRACT 时将附在合同末尾')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <Paperclip className="size-4" /> 合同附件页（图片）
        </CardTitle>
        <CardDescription>
          勾选本订单图片（卡牌图、盒子图、说明书图等，按配件分组），排序并改标题后保存；
          打印 CONTRACT 或全部六份时，附件页逐页跟在合同末尾，一页一图。
          仅图片可附加（PDF 请先转图片或单独随附）；Excel 导出不含图片。
          最多 {CONTRACT_ATTACHMENT_MAX_COUNT} 张。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {loadError && <p className="text-sm text-destructive">{loadError}</p>}
        {!view && !loadError && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> 读取附件候选图片…
          </p>
        )}
        {view && !view.migrated && (
          <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
            合同附件表还没迁移（需先跑迁移 0036），暂时无法保存选择。
          </p>
        )}
        {view && view.candidates.length === 0 && (
          <p className="text-sm text-muted-foreground">
            本订单还没有图片文件。先到订单详情的「订单文件」上传图稿/打样照片（可关联配件），
            再回来勾选附加到合同。
          </p>
        )}
        {groups.map((group) => (
          <div key={group.label} className="space-y-2">
            <h3 className="text-sm font-medium">{group.label}</h3>
            <ul className="grid gap-2 md:grid-cols-2">
              {group.items.map((c) => {
                const checked = selected.some((s) => s.fileId === c.fileId)
                const saved = savedById.get(c.fileId)
                const notice = saved
                  ? attachmentVersionNotice(saved, saved.currentVersion ?? null)
                  : null
                return (
                  <li
                    key={c.fileId}
                    className="flex items-center gap-3 rounded-md border px-3 py-2"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={`/api/order-files/${c.fileId}/download`}
                      alt={c.fileName}
                      className="size-12 shrink-0 rounded border object-cover"
                      loading="lazy"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{c.fileName}</p>
                      <p className="text-xs text-muted-foreground">
                        {c.categoryLabel} · v{c.version} · {formatFileSize(c.sizeBytes)}
                      </p>
                      {notice && <p className="text-xs text-amber-700 dark:text-amber-400">⚠ {notice}</p>}
                    </div>
                    <FilePreviewButton
                      src={`/api/order-files/${c.fileId}/download`}
                      fileName={c.fileName}
                      mimeType={c.mimeType}
                    />
                    <label className="flex shrink-0 items-center gap-1 text-sm">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!isAdmin}
                        onChange={(e) => toggle(c, e.target.checked)}
                      />
                      附加
                    </label>
                  </li>
                )
              })}
            </ul>
          </div>
        ))}

        {selected.length > 0 && (
          <div className="space-y-2">
            <h3 className="text-sm font-medium">已选附件顺序（{selected.length}）</h3>
            <ol className="space-y-2">
              {selected.map((item, index) => {
                const candidate = candidateById.get(item.fileId)
                const saved = savedById.get(item.fileId)
                return (
                  <li key={item.fileId} className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2">
                    <Badge variant="secondary">{index + 1}</Badge>
                    <span className="max-w-48 truncate text-sm">
                      {candidate?.fileName ?? saved?.fileName ?? item.fileId}
                    </span>
                    {(candidate?.componentLabel ?? saved?.componentLabel) && (
                      <Badge variant="outline">
                        {candidate?.componentLabel ?? saved?.componentLabel}
                      </Badge>
                    )}
                    <Input
                      value={item.title}
                      disabled={!isAdmin}
                      onChange={(e) =>
                        setSelected((prev) =>
                          prev.map((s, i) => (i === index ? { ...s, title: e.target.value } : s)),
                        )
                      }
                      className="h-8 w-56"
                      placeholder="附件标题"
                    />
                    {isAdmin && (
                      <span className="ml-auto flex gap-1">
                        <Button size="sm" variant="ghost" onClick={() => move(index, -1)} disabled={index === 0}>
                          <ArrowUp className="size-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => move(index, 1)}
                          disabled={index === selected.length - 1}
                        >
                          <ArrowDown className="size-3.5" />
                        </Button>
                      </span>
                    )}
                  </li>
                )
              })}
            </ol>
          </div>
        )}

        {isAdmin ? (
          <Button size="sm" onClick={save} disabled={busy || !view}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
            保存合同附件
          </Button>
        ) : (
          <p className="text-xs text-muted-foreground">选择与保存合同附件需要管理员权限。</p>
        )}
      </CardContent>
    </Card>
  )
}
