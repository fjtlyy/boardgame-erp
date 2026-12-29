'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { List, Loader2, Network, SendHorizonal, Sparkles, X } from 'lucide-react'
import { motion } from 'motion/react'

import { OrderMindmap } from '@/components/order-mindmap/OrderMindmap'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { aiCoverage, parsePageContext } from '@/lib/ai-control'
import type { OrderQueryFilter } from '@/lib/dashboard-assistant'
import { assistantCardToMindmapOrder } from '@/lib/order-mindmap'
import { componentKey, orderKey, selectionScopeLabel, toggleByKey, type SelectedComponentRef, type SelectedOrderRef, type SelectionMode } from '@/lib/ai-selection'
import type { AssistantReply } from '@/server/dashboard-assistant'

import { ActionProposalCard, DielinePreviewCard } from './ActionCards'

type Turn = { question: string; reply: AssistantReply }

const QUICK_BY_KIND: Record<string, string[]> = {
  order_detail: ['把预计出货改到下周五', '生成一个 63×88 的刀线', '这个订单还缺什么文件？'],
  order_list: ['哪些订单逾期了？', '查一下未发完的订单'],
  dieline_tool: ['生成一个 63×88 的刀线', '生成 66×91×22.5 反插卡牌盒刀线'],
  invoice: ['进项发票待确认有几张'],
  incoming_invoice: ['进项发票待确认有几张'],
  dashboard: ['查一下上个月未发货的订单', '你能做什么'],
}
const DEFAULT_QUICK = ['你能做什么', '查一下未发完的订单', '生成一个 63×88 的刀线']

/**
 * 全局 AI 入口（全覆盖总控第一批）：所有 dashboard 页面右下角悬浮按钮 + Ctrl+K 面板。
 * 带当前页面上下文复用同一助手后端；写操作走差异确认卡，确认才落库。
 * 控制台原 AssistantPanel 与手机 /m 保持可用。
 */
export function GlobalAssistant({ isAdmin }: { isAdmin: boolean }) {
  const pathname = usePathname() ?? '/'
  const searchParams = useSearchParams()
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [turns, setTurns] = useState<Turn[]>([])
  const [showCoverage, setShowCoverage] = useState(false)
  const [selectionMode, setSelectionMode] = useState<SelectionMode>('single')
  const [selectedOrders, setSelectedOrders] = useState<SelectedOrderRef[]>([])
  const [selectedComponents, setSelectedComponents] = useState<SelectedComponentRef[]>([])
  const lastFilterRef = useRef<OrderQueryFilter | null>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  const pageContext = parsePageContext(pathname, {
    deliveryOverdue: searchParams.get('deliveryOverdue') ?? undefined,
    deliveryDueSoon: searchParams.get('deliveryDueSoon') ?? undefined,
    keyword: searchParams.get('keyword') ?? undefined,
    status: searchParams.get('status') ?? undefined,
  })
  const lastReply = turns[turns.length - 1]?.reply
  const contextLabels =
    lastReply && lastReply.contextLabels.length > 0
      ? lastReply.contextLabels
      : [pageContext.label, ...pageContext.filterLabels]
  const quick = QUICK_BY_KIND[pageContext.kind] ?? DEFAULT_QUICK

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen((o) => !o)
      }
      if (e.key === 'Escape') setOpen(false)
    }
    function onOpenAssistant(e: Event) {
      const custom = e as CustomEvent<{ prompt?: string }>
      setOpen(true)
      if (custom.detail?.prompt) {
        setText(custom.detail.prompt)
      }
      requestAnimationFrame(() => inputRef.current?.focus())
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('erp:open-assistant', onOpenAssistant)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('erp:open-assistant', onOpenAssistant)
    }
  }, [])

  useEffect(() => {
    if (open) inputRef.current?.focus()
  }, [open])

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight })
  }, [turns, loading, open])

  async function ask(raw: string) {
    const question = raw.trim()
    if (!question || loading) return
    setLoading(true)
    setError(null)
    const lastOrders = (lastReply?.orders ?? []).map((o) => ({
      id: o.id,
      code: o.code,
      title: o.title,
      customerName: o.customerName,
    }))
    try {
      const res = await fetch('/api/dashboard-assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: question,
          context: {
            lastOrderFilter: lastFilterRef.current,
            lastOrders,
            pageContext,
            pendingPlan: lastReply?.clarification?.plan ?? null,
            pendingPlanText: lastReply?.clarification?.originalText ?? null,
            orderDialogue: lastReply?.orderDialogue ?? null,
            selectedOrders,
            selectedComponents,
          },
        }),
      })
      const j = await res.json().catch(() => null)
      if (!res.ok || !j?.ok) {
        setError(res.status === 401 ? '登录已过期，请重新登录后再试。' : '助手暂时处理不了这句，请稍后再试。')
        return
      }
      const reply = j.reply as AssistantReply
      if (reply.orderFilter) lastFilterRef.current = reply.orderFilter
      setTurns((t) => [...t.slice(-6), { question, reply }])
      setText('')
      if (reply.intent === 'navigate' && reply.navHref) {
        setOpen(false)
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
      // sessionStorage 不可用时仍跳新建订单页
    }
    setOpen(false)
    router.push('/orders/new?aiDraft=1')
  }

  return (
    <>
      <Button
        type="button"
        aria-label="打开 AI 助手（Ctrl+K）"
        onClick={() => setOpen((o) => !o)}
        className="fixed right-4 bottom-[max(1rem,env(safe-area-inset-bottom))] z-50 h-12 rounded-full px-4 shadow-lg"
      >
        <Sparkles className="size-5" />
        <span className="hidden sm:inline">AI 助手</span>
      </Button>

      {open ? (
        <motion.section
          aria-label="AI 自然语言总控"
          initial={{ opacity: 0, y: 12, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
          className="fixed right-3 bottom-20 z-50 flex max-h-[min(78vh,720px)] w-[min(430px,calc(100vw-1.5rem))] origin-bottom-right flex-col overflow-hidden rounded-2xl border bg-card shadow-2xl sm:right-4"
        >
          <header className="border-b p-3">
            <div className="flex items-center gap-2">
              <Sparkles className="size-5 text-primary" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold leading-tight">AI 助手 · 自然语言总控</p>
                <p className="text-xs text-muted-foreground">
                  任何页面可用 · Ctrl+K{isAdmin ? ' · 管理员' : ''}
                </p>
              </div>
              <Button type="button" variant="ghost" size="sm" onClick={() => setShowCoverage((s) => !s)}>
                能做什么
              </Button>
              <Button type="button" variant="ghost" size="icon" aria-label="关闭" onClick={() => setOpen(false)}>
                <X className="size-5" />
              </Button>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
              <span className="font-medium">选中模式</span>
              {(['single','multi'] as const).map((m) => (
                <button key={m} type="button" onClick={() => setSelectionMode(m)}
                  className={`rounded-full border px-2.5 py-1 ${selectionMode === m ? 'border-primary bg-primary font-semibold text-primary-foreground' : 'text-muted-foreground'}`}>
                  {m === 'single' ? '单选' : '多选'}
                </button>
              ))}
              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                {selectionScopeLabel(selectedOrders, selectedComponents) || '点订单选中点亮，展开配件可点选；选中后对话只对选中集起效'}
              </span>
              {(selectedOrders.length > 0 || selectedComponents.length > 0) && (
                <button type="button" className="underline" onClick={() => { setSelectedOrders([]); setSelectedComponents([]) }}>清空恢复全局</button>
              )}
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {contextLabels.map((l) => (
                <Badge key={l} variant="secondary">
                  {l}
                </Badge>
              ))}
            </div>
            {showCoverage ? (
              <ul className="mt-2 max-h-44 space-y-1 overflow-auto text-xs text-muted-foreground">
                {aiCoverage().map((g) => (
                  <li key={g.module}>
                    <span className="font-medium text-foreground">{g.module}</span>：已接通{' '}
                    {g.connected.map((a) => a.label).join('、') || '无'}
                    {g.pending.length ? `；不经 AI 执行 ${g.pending.map((a) => `${a.label}（${a.pendingReason ?? '需在页面操作'}）`).join('、')}` : ''}
                  </li>
                ))}
              </ul>
            ) : null}
          </header>

          <div ref={scrollRef} className="scrollbar-hidden flex-1 space-y-3 overflow-y-auto p-3">
            {turns.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                直接说要查什么、改什么、生成什么。写操作先出差异确认卡，你确认才保存。
              </p>
            ) : null}
            {turns.map((turn, i) => (
              <div key={i} className="space-y-2">
                <p className="ml-auto w-fit max-w-[90%] rounded-2xl rounded-br-sm bg-primary px-3 py-2 text-sm text-primary-foreground">
                  {turn.question}
                </p>
                <GlobalReply
                  reply={turn.reply}
                  selectedOrders={selectedOrders}
                  selectedComponents={selectedComponents}
                  onToggleOrder={(o) => setSelectedOrders((list) => toggleByKey(list, o, orderKey, selectionMode))}
                  onToggleComponent={(c) => setSelectedComponents((list) => toggleByKey(list, c, componentKey, selectionMode))}
                  onConfirmDraft={() => confirmDraft(turn.reply)}
                  onDone={() => router.refresh()}
                />
              </div>
            ))}
            {loading ? (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> 正在处理…
              </p>
            ) : null}
            {error ? <p className="text-sm text-red-600 dark:text-red-400">{error}</p> : null}
          </div>

          <div className="flex flex-wrap gap-1.5 px-3 pb-2">
            {quick.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => void ask(q)}
                className="rounded-full border px-2.5 py-1 text-xs hover:bg-muted"
              >
                {q}
              </button>
            ))}
          </div>
          <form
            className="flex items-end gap-2 border-t p-3"
            onSubmit={(e) => {
              e.preventDefault()
              void ask(text)
            }}
          >
            <Textarea
              ref={inputRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  void ask(text)
                }
              }}
              placeholder="说一句话，比如：把预计出货改到下周五"
              rows={2}
              className="min-h-10 flex-1 resize-none"
            />
            <Button type="submit" size="icon" disabled={loading || !text.trim()} aria-label="发送">
              <SendHorizonal className="size-5" />
            </Button>
          </form>
        </motion.section>
      ) : null}
    </>
  )
}

function GlobalReply({
  reply, onConfirmDraft, onDone, selectedOrders, selectedComponents, onToggleOrder, onToggleComponent,
}: {
  reply: AssistantReply
  onConfirmDraft: () => void
  onDone: () => void
  selectedOrders: SelectedOrderRef[]
  selectedComponents: SelectedComponentRef[]
  onToggleOrder: (o: SelectedOrderRef) => void
  onToggleComponent: (c: SelectedComponentRef) => void
}) {
  const [ordersView, setOrdersView] = useState<'list' | 'mindmap'>('list')
  return (
    <div className="space-y-2 rounded-2xl rounded-bl-sm bg-muted/40 p-3">
      <p className="text-sm">{reply.message}</p>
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
        <ul className="grid gap-1.5 text-sm">
          {reply.summaryLines.map((line) => (
            <li key={line} className="rounded-md bg-background px-3 py-2 tabular-nums">
              {line}
            </li>
          ))}
        </ul>
      ) : null}
      {reply.orders.length > 0 ? (
        <>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant={ordersView === 'list' ? 'default' : 'outline'}
              className="h-7 rounded-full px-2.5 text-xs"
              onClick={() => setOrdersView('list')}
            >
              <List className="size-3.5" /> 列表
            </Button>
            <Button
              type="button"
              size="sm"
              variant={ordersView === 'mindmap' ? 'default' : 'outline'}
              className="h-7 rounded-full px-2.5 text-xs"
              onClick={() => setOrdersView('mindmap')}
            >
              <Network className="size-3.5" /> 思维导图
            </Button>
          </div>
          {ordersView === 'mindmap' ? (
            <OrderMindmap
              orders={reply.orders.map(assistantCardToMindmapOrder)}
              centerTitle={reply.filterLabels.join(' · ') || '查询结果'}
              centerSub={`助手查询 · ${reply.orderTotal || reply.orders.length} 个订单`}
              height={420}
              selectedOrderIds={selectedOrders.map((o) => o.id)}
              onToggleOrderSelect={(order) => onToggleOrder({ id: order.id, code: order.code, title: order.title, customerName: order.customerName })}
            />
          ) : (
            <ul className="divide-y rounded-md bg-background">
              {reply.orders.map((o) => (
                <li key={o.id} className={selectedOrders.some((x) => x.id === o.id) ? 'bg-primary/10 ring-2 ring-inset ring-primary' : ''}>
                  <button type="button" aria-pressed={selectedOrders.some((x) => x.id === o.id)}
                    onClick={() => onToggleOrder({ id: o.id, code: o.code, title: o.title, customerName: o.customerName })}
                    className="block w-full px-3 py-2.5 text-left text-sm hover:bg-muted/40">
                    <span className="font-mono text-xs">{selectedOrders.some((x) => x.id === o.id) ? '✓ 已选 · ' : ''}{o.code}</span>{' '}
                    <span className="font-medium">{o.title}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {o.customerName} · {o.statusLabel} · 已发 {o.shippedSets.toLocaleString()}/
                      {o.totalSets.toLocaleString()} 套 · 预计 {o.expectedShipDate ?? '未填'}
                    </span>
                  </button>
                  {(o.components ?? []).length > 0 && (
                    <div className="flex flex-wrap gap-1.5 px-3 pb-2">
                      {(o.components ?? []).map((c) => {
                        const ref = { orderId: o.id, orderCode: o.code, componentId: c.id, productName: c.productName, label: c.label }
                        const on = selectedComponents.some((x) => componentKey(x) === componentKey(ref))
                        return (
                          <button key={c.id} type="button" aria-pressed={on} onClick={() => onToggleComponent(ref)}
                            className={`rounded-full border px-2 py-1 text-xs ${on ? 'border-primary bg-primary font-semibold text-primary-foreground' : 'text-muted-foreground'}`}>
                            {on ? '✓ ' : ''}{c.productName ? `${c.productName} · ` : ''}{c.label}
                          </button>
                        )
                      })}
                      <Link href={o.href} className="px-1 py-1 text-xs text-primary hover:underline">打开详情</Link>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      ) : null}
      {reply.draft ? (
        <Button type="button" size="sm" onClick={onConfirmDraft}>
          去确认草稿
        </Button>
      ) : null}
      {reply.actionProposal ? (
        <ActionProposalCard proposal={reply.actionProposal} onDone={onDone} />
      ) : null}
      {reply.dieline ? <DielinePreviewCard dieline={reply.dieline} onDone={onDone} /> : null}
      {reply.warnings.map((w, i) => (
        <p key={i} className="text-xs text-amber-700 dark:text-amber-400">
          ⚠ {w}
        </p>
      ))}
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
