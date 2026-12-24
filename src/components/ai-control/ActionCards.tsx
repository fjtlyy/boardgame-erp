'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { Check, Download, ExternalLink, Loader2, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import type { AiActionProposal } from '@/lib/ai-actions'
import { buildDielineDocument } from '@/lib/dieline/build-document'
import { dielineDocToPdf } from '@/lib/dieline/pdf-v2'
import { sheetToSvg } from '@/lib/dieline/svg-dxf'
import type { DielinePreview } from '@/server/dashboard-assistant'
import { executeMobileAction } from '@/server/mobile-actions'
import { generateClientId } from '@/lib/client-id'

// 确认标识必须是 UUID：LAN http 非安全上下文没有 crypto.randomUUID，
// 旧 fallback 生成 ai-时间戳 格式会被服务端 isValidIdempotencyKey 拒绝（确认卡点允许报错）。
const newKey = generateClientId

/** 统一差异确认卡：旧→新逐行展示，点允许才执行，防重复提交 */
export function ActionProposalCard({
  proposal,
  onDone,
  onPendingChange,
}: {
  proposal: AiActionProposal
  onDone?: (summary: string) => void
  /** 待确认状态上报（控制台自动刷新据此暂停）；done/rejected 后为 false */
  onPendingChange?: (pending: boolean) => void
}) {
  const [state, setState] = useState<'idle' | 'running' | 'done' | 'rejected' | 'error'>('idle')
  const [message, setMessage] = useState('')
  const [key] = useState(newKey)
  const canRun = proposal.missing.length === 0 && proposal.payload !== null

  useEffect(() => {
    onPendingChange?.(state !== 'done' && state !== 'rejected')
    return () => onPendingChange?.(false)
    // onPendingChange 为父级稳定回调，只随确认状态变化上报
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state])

  async function run() {
    if (!canRun || state === 'running' || state === 'done') return
    setState('running')
    try {
      const r = await executeMobileAction(proposal, key)
      if (r.ok) {
        setState('done')
        setMessage(r.receipt.summary)
        onDone?.(r.receipt.summary)
      } else {
        setState('error')
        setMessage(r.errors.join('；'))
      }
    } catch {
      setState('error')
      setMessage('执行失败，请检查连接后重试（重复点击不会重复执行）')
    }
  }

  return (
    <div className="rounded-xl border bg-background p-3 space-y-2">
      <p className="text-sm font-medium">{proposal.title}</p>
      <p className="text-xs text-muted-foreground">{proposal.summary}</p>
      <ul className="divide-y text-sm">
        {proposal.diff.map((d, i) => (
          <li key={i} className="flex items-baseline justify-between gap-3 py-1.5">
            <span className="shrink-0 text-muted-foreground">{d.label}</span>
            <span className="min-w-0 text-right">
              {d.before ? <span className="text-muted-foreground line-through">{d.before}</span> : null}
              {d.before ? ' → ' : null}
              <span className="font-medium">{d.after}</span>
            </span>
          </li>
        ))}
      </ul>
      {proposal.missing.length > 0 ? (
        <ul className="list-inside list-disc text-xs text-amber-700 dark:text-amber-400">
          {proposal.missing.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      ) : null}
      {state === 'done' ? (
        <p className="flex items-center gap-1.5 text-sm text-emerald-700 dark:text-emerald-400">
          <Check className="size-4" /> {message}
        </p>
      ) : state === 'rejected' ? (
        <p className="text-sm text-muted-foreground">已取消，没有保存任何修改。</p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" disabled={!canRun || state === 'running'} onClick={run}>
            {state === 'running' ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
            允许
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={state === 'running'}
            onClick={() => setState('rejected')}
          >
            <X className="size-4" /> 拒绝
          </Button>
          <span className="text-xs text-muted-foreground">确认后才落库，并记审计</span>
        </div>
      )}
      {state === 'error' ? <p className="text-xs text-red-600 dark:text-red-400">{message}</p> : null}
    </div>
  )
}

/** 刀线生成预览卡：成品/出血/安全区 SVG + 参数表 + 三个去向 */
export function DielinePreviewCard({
  dieline,
  onDone,
  onPendingChange,
}: {
  dieline: DielinePreview
  onDone?: (summary: string) => void
  onPendingChange?: (pending: boolean) => void
}) {
  const svg = useMemo(() => {
    try {
      const doc = buildDielineDocument(dieline.templateId, dieline.params)
      return sheetToSvg(doc, 0)
    } catch {
      return null
    }
  }, [dieline])

  function downloadPdf() {
    const doc = buildDielineDocument(dieline.templateId, dieline.params)
    const blob = dielineDocToPdf(doc, { mode: 'annotated' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${doc.fileBase}-annotated.pdf`
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="rounded-xl border bg-background p-3 space-y-2">
      <p className="text-sm font-medium">
        {dieline.templateLabel} · 成品 {dieline.finishedSizeLabel}
      </p>
      {svg ? (
        <div
          className="max-h-64 overflow-auto rounded-md border bg-white p-2 [&_svg]:mx-auto [&_svg]:max-h-60 [&_svg]:w-auto"
          // SVG 由自有刀线引擎按数值参数生成，不含用户文本
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : null}
      <ul className="grid gap-1 text-xs text-muted-foreground sm:grid-cols-2">
        <li>展开：{dieline.flatSizeLabel}（{dieline.sheetCount} 张）</li>
        <li>
          参数：
          {Object.entries(dieline.params)
            .map(([k, v]) => `${k}=${v}`)
            .join(' · ')}
        </li>
        {dieline.defaultsUsed.map((d) => (
          <li key={d}>默认：{d}</li>
        ))}
        {dieline.dieMatchLines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" asChild>
          <Link href={dieline.toolHref}>
            <ExternalLink className="size-4" /> 打开刀线工具微调
          </Link>
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={downloadPdf}>
          <Download className="size-4" /> 下载标注 PDF
        </Button>
      </div>
      {dieline.saveProposal ? (
        <ActionProposalCard proposal={dieline.saveProposal} onDone={onDone} onPendingChange={onPendingChange} />
      ) : (
        <p className="text-xs text-muted-foreground">
          在订单详情页生成时，可一键保存到对应游戏/部件的刀模类别。
        </p>
      )}
    </div>
  )
}
