'use client'

import { useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ArrowRight, Loader2, SendHorizonal, Sparkles } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { ASSISTANT_EXAMPLES, type OrderQueryFilter } from '@/lib/dashboard-assistant'
import { componentSummary } from '@/lib/smart-order-entry'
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
      className="rounded-2xl border bg-card p-4 shadow-sm sm:p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex size-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
          <Sparkles className="size-5" />
        </span>
        <div className="min-w-0">
          <h2 className="text-base font-semibold leading-tight">AI 智能助手</h2>
          <p className="text-xs text-muted-foreground">
            一句话建单草稿、查订单、问交期{isAdmin ? '、应收退税' : ''}；写操作先出草稿，确认后才执行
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
