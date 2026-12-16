'use client'

import { useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ArrowRight, Loader2, Paperclip, SendHorizonal, Sparkles, X } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import {
  IMPORT_ACCEPT,
  IMPORT_ENTITY_LABELS,
  IMPORT_FIELDS,
  type ImportEntity,
} from '@/lib/assistant-file-import'
import { ASSISTANT_EXAMPLES, type OrderQueryFilter } from '@/lib/dashboard-assistant'
import {
  INVOICE_IMAGE_PRIVACY_NOTICE,
  isInvoiceImageFileName,
} from '@/lib/incoming-invoice-image'
import { componentSummary } from '@/lib/smart-order-entry'
import type {
  ImportConfirmResultItem,
  ImportPreviewItem,
} from '@/server/assistant-file-import'
import type { AssistantReply } from '@/server/dashboard-assistant'

type Turn = { question: string; reply: AssistantReply }

/**
 * 控制台 AI 自然语言输入窗口：一句话建单草稿 / 查订单 / 查财务退税发票交期 / 导航。
 * 查询只读；建单只生成草稿，点确认才跳新建订单预填，保存仍走原表单与权限校验。
 */
export function AssistantPanel({ isAdmin }: { isAdmin: boolean }) {
  const router = useRouter()
  const [text, setText] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [turns, setTurns] = useState<Turn[]>([])
  const lastFilterRef = useRef<OrderQueryFilter | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [dragOver, setDragOver] = useState(false)
  const [importFiles, setImportFiles] = useState<File[]>([])
  const [previews, setPreviews] = useState<ImportPreviewItem[]>([])
  const [importBusy, setImportBusy] = useState<string | null>(null)
  const [uploadPct, setUploadPct] = useState<number | null>(null)
  const [importResults, setImportResults] = useState<ImportConfirmResultItem[]>([])

  function postImport(form: FormData): Promise<{ ok: boolean; [k: string]: unknown }> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('POST', '/api/dashboard-assistant/import')
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) setUploadPct(Math.round((e.loaded / e.total) * 100))
      }
      xhr.onload = () => {
        setUploadPct(null)
        try {
          resolve(JSON.parse(xhr.responseText))
        } catch {
          reject(new Error('bad response'))
        }
      }
      xhr.onerror = () => {
        setUploadPct(null)
        reject(new Error('network'))
      }
      xhr.send(form)
    })
  }

  async function previewFiles(files: File[], overrides?: Array<{ entity?: ImportEntity } | undefined>) {
    if (files.length === 0 || importBusy) return
    // 发票图片含税号金额且要发给视觉模型：上传前明示并需管理员确认
    const hasImage = files.some((f) => isInvoiceImageFileName(f.name))
    if (hasImage && !window.confirm(INVOICE_IMAGE_PRIVACY_NOTICE)) return
    setImportBusy('正在上传并解析文件…')
    setError(null)
    setImportResults([])
    try {
      const form = new FormData()
      form.set('mode', 'preview')
      if (hasImage) form.set('aiPrivacyAck', '1')
      for (const f of files) form.append('files', f)
      if (overrides) form.set('overrides', JSON.stringify(overrides))
      const j = await postImport(form)
      if (!j.ok) {
        setError(typeof j.error === 'string' ? j.error : '文件解析失败，未写入任何数据。')
        return
      }
      setImportFiles(files)
      setPreviews(j.previews as ImportPreviewItem[])
    } catch {
      setError('文件上传失败，请检查连接后重试。')
    } finally {
      setImportBusy(null)
    }
  }

  function cancelImport() {
    setImportFiles([])
    setPreviews([])
    setImportResults([])
  }

  async function confirmImport(items: Array<Record<string, unknown>>, summary: string) {
    if (!window.confirm(`确认导入？${summary}\n确认后将写入系统，预览阶段尚未写入任何数据。`)) return
    setImportBusy('正在导入…')
    setError(null)
    try {
      const form = new FormData()
      form.set('mode', 'confirm')
      for (const f of importFiles) form.append('files', f)
      form.set('items', JSON.stringify(items))
      const j = await postImport(form)
      if (!j.ok) {
        setError(typeof j.error === 'string' ? j.error : '导入失败。')
        return
      }
      const results = j.results as ImportConfirmResultItem[]
      setImportResults(results)
      setPreviews([])
      setImportFiles([])
      // 导入结果摘要进对话上下文，可继续追问
      setTurns((t) => [
        ...t.slice(-4),
        {
          question: '上传文件导入',
          reply: {
            intent: 'unknown', engine: 'rule',
            message: results.map((r) => `${r.fileName}：${r.message}`).join(' '),
            filterLabels: [], orders: [], orderTotal: 0, orderFilter: null,
            draft: null, navHref: null, navLabel: null, summaryLines: [],
            links: results.flatMap((r) => r.links), examples: [], warnings: [],
          },
        },
      ])
    } catch {
      setError('导入请求失败，请检查连接后重试。')
    } finally {
      setImportBusy(null)
    }
  }

  async function ask(raw: string) {
    const question = raw.trim()
    if (!question || loading) return
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/dashboard-assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: question,
          context: { lastOrderFilter: lastFilterRef.current },
        }),
      })
      const j = await res.json().catch(() => null)
      if (!res.ok || !j?.ok) {
        setError(
          res.status === 401
            ? '登录已过期，请重新登录后再试。'
            : '助手暂时处理不了这句，请稍后再试或换个说法。',
        )
        return
      }
      const reply = j.reply as AssistantReply
      if (reply.orderFilter) lastFilterRef.current = reply.orderFilter
      setTurns((t) => [...t.slice(-4), { question, reply }])
      setText('')
      if (reply.intent === 'navigate' && reply.navHref) {
        router.push(reply.navHref)
      }
    } catch {
      setError('网络请求失败，请检查连接后重试。')
    } finally {
      setLoading(false)
    }
  }

  function confirmDraft(reply: AssistantReply) {
    if (!reply.draft) return
    try {
      sessionStorage.setItem('erp-ai-order-draft', JSON.stringify(reply.draft))
    } catch {
      // sessionStorage 不可用时仍跳新建订单页，用户可用智能录入重贴文本
    }
    router.push('/orders/new?aiDraft=1')
  }

  return (
    <section
      aria-label="AI 智能助手"
      onDragOver={(e) => {
        e.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDragOver(false)
        void previewFiles([...e.dataTransfer.files])
      }}
      className={`rounded-2xl border bg-card p-4 shadow-sm sm:p-5 space-y-4 ${dragOver ? 'border-primary ring-2 ring-primary/30' : ''}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex size-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
          <Sparkles className="size-5" />
        </span>
        <div className="min-w-0">
          <h2 className="text-base font-semibold leading-tight">AI 智能助手</h2>
          <p className="text-xs text-muted-foreground">
            一句话建单草稿、查订单、问交期{isAdmin ? '、应收退税' : ''}；也可上传发票/合同/Excel 导入，先预览确认后才写入
          </p>
        </div>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault()
          void ask(text)
        }}
        className="flex items-end gap-2"
      >
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              void ask(text)
            }
          }}
          rows={2}
          placeholder="例如：给某客户做 5000 套卡牌，下月交货；或查一下上个月未发货的订单"
          aria-label="自然语言输入"
          className="min-h-11 flex-1 resize-none text-base sm:text-sm"
        />
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={IMPORT_ACCEPT}
          className="hidden"
          aria-label="上传文件导入"
          onChange={(e) => {
            void previewFiles([...(e.target.files ?? [])])
            e.target.value = ''
          }}
        />
        <Button
          type="button"
          variant="outline"
          disabled={Boolean(importBusy)}
          onClick={() => fileInputRef.current?.click()}
          className="shrink-0"
          title="上传发票 PDF/图片 / 合同 / Excel / CSV / Word 导入数据（先预览，确认后才写入）"
        >
          <Paperclip className="size-4" />
          <span className="hidden sm:inline">上传文件</span>
        </Button>
        <Button type="submit" disabled={loading || !text.trim()} className="shrink-0">
          {loading ? <Loader2 className="size-4 animate-spin" /> : <SendHorizonal className="size-4" />}
          <span className="hidden sm:inline">发送</span>
        </Button>
      </form>

      <div className="flex flex-wrap gap-1.5">
        {ASSISTANT_EXAMPLES.slice(0, isAdmin ? 7 : 5).map((ex) => (
          <button
            key={ex}
            type="button"
            disabled={loading}
            onClick={() => void ask(ex)}
            className="rounded-full border px-2.5 py-1 text-xs text-muted-foreground transition hover:border-primary/40 hover:text-foreground disabled:opacity-50"
          >
            {ex}
          </button>
        ))}
      </div>

      {error ? (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {loading ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> 正在理解并查询…
        </p>
      ) : null}

      {importBusy ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {importBusy}
          {uploadPct !== null ? ` 上传 ${uploadPct}%` : ''}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        支持拖拽上传：电子发票 PDF、发票图片 JPG/PNG/WebP（AI 提取，仅管理员，图片将发送给视觉模型）、合同/订单 PDF/Word/文本、Excel(.xlsx/.xls)/CSV 表格；单文件 ≤10MB、一次 ≤10 个。
      </p>

      {previews.length > 0 ? (
        <div className="space-y-3">
          {previews.map((preview, i) => (
            <ImportPreviewCard
              key={preview.sha256 + i}
              preview={preview}
              busy={Boolean(importBusy)}
              onCancel={cancelImport}
              onConfirmDraft={() => {
                if (!preview.draft) return
                try {
                  sessionStorage.setItem('erp-ai-order-draft', JSON.stringify(preview.draft))
                } catch { /* 草稿交接失败时仍跳新建订单 */ }
                router.push('/orders/new?aiDraft=1')
              }}
              onChangeEntity={(entity) => {
                const overrides = previews.map((_, j) => (j === i ? { entity } : undefined))
                void previewFiles(importFiles, overrides)
              }}
              onConfirm={(item, summary) => void confirmImport([item], summary)}
            />
          ))}
        </div>
      ) : null}

      {importResults.length > 0 ? (
        <div className="space-y-2">
          {importResults.map((r, i) => (
            <div key={i} className="rounded-xl border bg-muted/20 p-3 text-sm space-y-2">
              <p>{r.fileName}：{r.message}</p>
              {r.rowResults.some((x) => !x.ok) ? (
                <ul className="max-h-40 space-y-1 overflow-auto text-xs text-muted-foreground">
                  {r.rowResults.filter((x) => !x.ok).slice(0, 50).map((x) => (
                    <li key={x.rowNo}>第 {x.rowNo} 行：{x.message}</li>
                  ))}
                </ul>
              ) : null}
              <div className="flex flex-wrap gap-3">
                {r.failureCsv ? (
                  <button
                    type="button"
                    className="text-primary hover:underline"
                    onClick={() => downloadText(`${r.fileName}-失败行.csv`, r.failureCsv!)}
                  >
                    下载失败行 CSV
                  </button>
                ) : null}
                {r.links.map((l) => (
                  <Link key={l.href} href={l.href} className="text-primary hover:underline">
                    {l.label} →
                  </Link>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {turns.length > 0 ? (
        <div className="space-y-4">
          {turns.map((turn, i) => (
            <div key={i} className="space-y-2">
              <p className="text-sm">
                <span className="font-medium">你：</span>
                {turn.question}
              </p>
              <ReplyCard reply={turn.reply} onConfirmDraft={() => confirmDraft(turn.reply)} />
            </div>
          ))}
        </div>
      ) : null}
    </section>
  )
}

function ReplyCard({
  reply,
  onConfirmDraft,
}: {
  reply: AssistantReply
  onConfirmDraft: () => void
}) {
  return (
    <div className="rounded-xl border bg-muted/20 p-3 space-y-3 sm:p-4">
      <div className="flex flex-wrap items-start gap-2">
        <p className="min-w-0 flex-1 text-sm">{reply.message}</p>
        <Badge variant="secondary" className="shrink-0">
          {reply.engine === 'llm' ? 'AI 解析' : '规则识别'}
        </Badge>
      </div>

      {reply.filterLabels.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {reply.filterLabels.map((l) => (
            <Badge key={l} variant="outline">
              {l}
            </Badge>
          ))}
        </div>
      ) : null}

      {reply.summaryLines.length > 0 ? (
        <ul className="grid gap-1.5 text-sm sm:grid-cols-2">
          {reply.summaryLines.map((line) => (
            <li key={line} className="rounded-md bg-background px-3 py-2 tabular-nums">
              {line}
            </li>
          ))}
        </ul>
      ) : null}

      {reply.orders.length > 0 ? (
        <ul className="divide-y rounded-md bg-background">
          {reply.orders.map((o) => (
            <li key={o.id}>
              <Link
                href={o.href}
                className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm transition hover:bg-muted/40"
              >
                <span className="min-w-0">
                  <span className="font-mono text-xs">{o.code}</span>{' '}
                  <span className="font-medium">{o.title}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {o.customerName} · {o.statusLabel} · 已发 {o.shippedSets.toLocaleString()}/
                    {o.totalSets.toLocaleString()} 套 · 预计 {o.expectedShipDate ?? '未填'}
                  </span>
                </span>
                <ArrowRight className="size-4 shrink-0 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      ) : null}

      {reply.draft && (reply.draft.products?.length ?? 0) > 0 ? (
        <ul className="space-y-1.5">
          {reply.draft.products.map((prod, i) => (
            <li key={i} className="rounded-md bg-background px-3 py-2 text-sm">
              <span className="font-medium">{prod.name ?? '未命名商品'}</span>
              <span className="text-muted-foreground"> · {prod.sets.toLocaleString()} 套</span>
              {prod.components.length > 0 ? (
                <span className="block text-xs text-muted-foreground">
                  {prod.components.map((c) => componentSummary(c)).join(' + ')}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {reply.draft ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" onClick={onConfirmDraft}>
            去确认草稿
            <ArrowRight className="size-4" />
          </Button>
          <span className="text-xs text-muted-foreground">草稿未保存，确认页可改可弃</span>
        </div>
      ) : null}

      {reply.examples.length > 0 ? (
        <ul className="list-inside list-disc text-sm text-muted-foreground">
          {reply.examples.map((ex) => (
            <li key={ex}>{ex}</li>
          ))}
        </ul>
      ) : null}

      {reply.warnings.length > 0 ? (
        <ul className="space-y-1 text-xs text-amber-700 dark:text-amber-400">
          {reply.warnings.map((w, i) => (
            <li key={i}>⚠ {w}</li>
          ))}
        </ul>
      ) : null}

      {reply.links.length > 0 && !reply.draft ? (
        <div className="flex flex-wrap gap-3 text-sm">
          {reply.links.map((l) => (
            <Link key={l.href + l.label} href={l.href} className="text-primary hover:underline">
              {l.label} →
            </Link>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function downloadText(fileName: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.click()
  URL.revokeObjectURL(url)
}

/** 文件导入预览卡：确认前不写库；表格可改实体/映射、勾选跳过错误行。 */
function ImportPreviewCard({
  preview,
  busy,
  onCancel,
  onConfirmDraft,
  onChangeEntity,
  onConfirm,
}: {
  preview: ImportPreviewItem
  busy: boolean
  onCancel: () => void
  onConfirmDraft: () => void
  onChangeEntity: (entity: ImportEntity) => void
  onConfirm: (item: Record<string, unknown>, summary: string) => void
}) {
  const table = preview.table
  const invoice = preview.invoice
  const [mapping, setMapping] = useState<Record<string, number>>(table?.mapping ?? {})
  const [skipBad, setSkipBad] = useState(true)
  const [buyerAck, setBuyerAck] = useState(false)
  const rows = table?.rows ?? []
  const mappingChanged = table
    ? JSON.stringify(mapping) !== JSON.stringify(table.mapping)
    : false
  const errorRows = rows.filter((r) => r.errors.length > 0)
  const dupRows = rows.filter(
    (r) => r.duplicateInFile || table?.dbDuplicateRowNos.includes(r.rowNo),
  )
  const importable = rows.length - errorRows.length - dupRows.filter((r) => r.errors.length === 0).length
  const unmappedRequired = table
    ? IMPORT_FIELDS[table.entity]
        .filter((f) => f.required && mapping[f.key] === undefined)
        .map((f) => f.label)
    : []

  return (
    <div className="rounded-xl border bg-muted/20 p-3 space-y-3 sm:p-4">
      <div className="flex flex-wrap items-start gap-2">
        <p className="min-w-0 flex-1 text-sm">
          <span className="font-medium">{preview.fileName}</span>
          <span className="block text-muted-foreground">{preview.message}</span>
        </p>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel} disabled={busy}>
          <X className="size-4" /> 取消
        </Button>
      </div>

      {preview.warnings.length > 0 ? (
        <ul className="space-y-1 text-xs text-amber-700 dark:text-amber-400">
          {preview.warnings.slice(0, 5).map((w, i) => (
            <li key={i}>⚠ {w}</li>
          ))}
        </ul>
      ) : null}

      {preview.route === 'invoice' && preview.invoice ? (
        <div className="space-y-2 text-sm">
          <ul className="grid gap-1.5 sm:grid-cols-2">
            <li className="rounded-md bg-background px-3 py-2">
              发票号码 {preview.invoice.invoiceNumber ?? '未识别'}
              {preview.invoice.fieldSources.invoiceNumber ? '（AI 提取）' : ''}
            </li>
            <li className="rounded-md bg-background px-3 py-2">
              销方 {preview.invoice.sellerName ?? '未识别'}
              {preview.invoice.fieldSources.sellerName ? '（AI 提取）' : ''}
            </li>
            <li className="rounded-md bg-background px-3 py-2">
              价税合计 {preview.invoice.totalCents !== null ? `¥${(preview.invoice.totalCents / 100).toFixed(2)}` : '未识别'}
              {preview.invoice.fieldSources.totalCents ? '（AI 提取）' : ''}
            </li>
            <li className="rounded-md bg-background px-3 py-2">
              {preview.invoice.matchedSupplierName
                ? `已匹配供应商「${preview.invoice.matchedSupplierName}」`
                : '未匹配供应商，按费用发票待确认'}
            </li>
          </ul>
          {preview.invoice.duplicate ? (
            <p className="text-destructive">该发票号码已录入，确认导入会跳过，不会重复写入。</p>
          ) : null}
          {preview.invoice.missingCore.length > 0 ? (
            <p className="text-destructive">核心字段缺失：{preview.invoice.missingCore.join('、')}，不能导入。</p>
          ) : null}
          {preview.invoice.buyerAbnormal ? (
            <label className="flex items-start gap-2 text-amber-700 dark:text-amber-400">
              <input type="checkbox" checked={buyerAck} onChange={(e) => setBuyerAck(e.target.checked)} className="mt-1" />
              购方抬头异常（{preview.invoice.buyerReasons.join('；')}），确认仍导入待核对
            </label>
          ) : null}
          {preview.invoice.permissionDenied ? (
            <p className="text-destructive">{preview.invoice.permissionDenied}</p>
          ) : null}
          <Button
            type="button"
            size="sm"
            disabled={
              busy || preview.invoice.duplicate || preview.invoice.missingCore.length > 0 ||
              Boolean(preview.invoice.permissionDenied) ||
              (preview.invoice.buyerAbnormal && !buyerAck)
            }
            onClick={() =>
              onConfirm(
                {
                  sha256: preview.sha256,
                  action: 'invoice',
                  buyerTitleAck: buyerAck,
                  ...(invoice?.extractionEngine === 'ai_image'
                    ? { aiPrivacyAck: true, invoiceParsed: invoice.parsed }
                    : {}),
                },
                '将把这张发票写入进项发票待确认队列（不会自动确认）。',
              )
            }
          >
            确认导入待确认队列
          </Button>
        </div>
      ) : null}

      {preview.route === 'order_draft' && preview.draft ? (
        <div className="space-y-2">
          {(preview.draft.products?.length ?? 0) > 0 ? (
            <ul className="space-y-1.5">
              {preview.draft.products.map((prod, i) => (
                <li key={i} className="rounded-md bg-background px-3 py-2 text-sm">
                  <span className="font-medium">{prod.name ?? '未命名商品'}</span>
                  <span className="text-muted-foreground"> · {prod.sets.toLocaleString()} 套</span>
                  {prod.components.length > 0 ? (
                    <span className="block text-xs text-muted-foreground">
                      {prod.components.map((c) => componentSummary(c)).join(' + ')}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
          <Button type="button" size="sm" onClick={onConfirmDraft} disabled={busy}>
            去确认草稿 <ArrowRight className="size-4" />
          </Button>
          <span className="ml-2 text-xs text-muted-foreground">草稿未保存，确认页可改可弃</span>
        </div>
      ) : null}

      {preview.route === 'table' && table ? (
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-muted-foreground">导入为</label>
            <select
              value={table.entity}
              disabled={busy}
              onChange={(e) => onChangeEntity(e.target.value as ImportEntity)}
              className="rounded-md border bg-background px-2 py-1"
              aria-label="导入实体"
            >
              {(Object.keys(IMPORT_ENTITY_LABELS) as ImportEntity[]).map((e) => (
                <option key={e} value={e}>{IMPORT_ENTITY_LABELS[e]}</option>
              ))}
            </select>
            <span className="text-muted-foreground">
              共 {table.rowCount} 行，可导入 {Math.max(importable, 0)} 行，错误 {errorRows.length} 行，重复 {dupRows.length} 行
            </span>
          </div>

          <div className="grid gap-1.5 sm:grid-cols-2">
            {IMPORT_FIELDS[table.entity].map((f) => (
              <label key={f.key} className="flex items-center justify-between gap-2 rounded-md bg-background px-3 py-1.5">
                <span>{f.label}{f.required ? ' *' : ''}</span>
                <select
                  value={mapping[f.key] ?? -1}
                  disabled={busy}
                  onChange={(e) => {
                    const col = Number(e.target.value)
                    setMapping((m) => {
                      const next = { ...m }
                      if (col < 0) delete next[f.key]
                      else next[f.key] = col
                      return next
                    })
                  }}
                  className="max-w-40 rounded border bg-background px-1 py-0.5 text-xs"
                  aria-label={`${f.label}对应列`}
                >
                  <option value={-1}>不导入</option>
                  {table.headers.map((h, i) => (
                    <option key={i} value={i}>{h || `第${i + 1}列`}</option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          {mappingChanged ? (
            <p className="text-xs text-amber-700 dark:text-amber-400">
              映射已修改，行校验将在确认时由服务端按新映射复核；上方计数按原映射估算。
            </p>
          ) : null}
          {unmappedRequired.length > 0 ? (
            <p className="text-destructive">必填字段未映射：{unmappedRequired.join('、')}</p>
          ) : null}
          {table.permissionDenied ? <p className="text-destructive">{table.permissionDenied}</p> : null}

          {table.sampleRows.length > 0 ? (
            <div className="overflow-x-auto rounded-md bg-background">
              <table className="w-full text-xs">
                <thead>
                  <tr>{table.headers.map((h, i) => <th key={i} className="px-2 py-1 text-left font-medium">{h}</th>)}</tr>
                </thead>
                <tbody>
                  {table.sampleRows.map((r, i) => (
                    <tr key={i} className="border-t">
                      {table.headers.map((_, j) => <td key={j} className="px-2 py-1">{r[j] ?? ''}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          {errorRows.length > 0 ? (
            <ul className="max-h-32 space-y-1 overflow-auto text-xs text-destructive">
              {errorRows.slice(0, 20).map((r) => (
                <li key={r.rowNo}>第 {r.rowNo} 行：{r.errors.join('；')}</li>
              ))}
            </ul>
          ) : null}
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={skipBad} onChange={(e) => setSkipBad(e.target.checked)} />
            跳过错误行与重复行，只导入其余行
          </label>
          <Button
            type="button"
            size="sm"
            disabled={busy || unmappedRequired.length > 0 || Boolean(table.permissionDenied) || (!skipBad && (errorRows.length > 0 || dupRows.length > 0))}
            onClick={() =>
              onConfirm(
                {
                  sha256: preview.sha256,
                  action: 'table',
                  entity: table.entity,
                  mapping,
                  skipRowNos: skipBad
                    ? [...errorRows.map((r) => r.rowNo), ...dupRows.map((r) => r.rowNo)]
                    : [],
                },
                `将导入${table.entityLabel}约 ${Math.max(importable, 0)} 行（错误/重复行${skipBad ? '跳过' : '不跳过'}）。`,
              )
            }
          >
            确认批量导入
          </Button>
        </div>
      ) : null}
    </div>
  )
}
