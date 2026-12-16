'use client'

import { startTransition, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Check, ChevronDown, Loader2, Mic, Monitor, SendHorizonal, ShieldCheck, Square, X } from 'lucide-react'

import type { OrderQueryFilter } from '@/lib/dashboard-assistant'
import {
  buildDraftCard,
  canConfirm,
  MOBILE_CHAT_CHIPS,
  MOBILE_CHAT_HISTORY_KEY,
  nextConfirmState,
  parseChatHistory,
  trimChatHistory,
  type ConfirmState,
} from '@/lib/mobile-chat'
import {
  browserSpeechFallbackHint,
  cleanTranscript,
  DEFAULT_VOICE_SETTINGS,
  MAX_RECORDING_MS,
  parseVoiceSettings,
  VOICE_PRIVACY_NOTICE,
  VOICE_SETTINGS_STORAGE_KEY,
  type VoiceSettings,
} from '@/lib/voice-assistant'
import type { AssistantReply } from '@/server/dashboard-assistant'
import { confirmMobileOrderDraft } from '@/server/mobile-chat'

type Turn = {
  id: string
  question: string
  reply: AssistantReply
  confirmState: ConfirmState
  idempotencyKey: string
  receipt: { orderId: string; orderCode: string } | null
  confirmErrors: string[]
}

type SpeechRecognitionLike = {
  lang: string
  continuous: boolean
  interimResults: boolean
  start: () => void
  stop: () => void
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
}

function speechCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as Record<string, unknown>
  const ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition
  return typeof ctor === 'function' ? (ctor as new () => SpeechRecognitionLike) : null
}

function newKey(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16)
      })
}

/**
 * 手机端一问一答聊天：与电脑端完整界面分离的全屏对话。
 * 复用控制台助手意图/解析与语音双方案；建单先出订单信息卡，
 * 授权式确认卡点「允许」才保存，拒绝取消，重复确认防重。
 */
export function MobileChat({ username }: { username: string }) {
  const [text, setText] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [turns, setTurns] = useState<Turn[]>([])
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [voice, setVoice] = useState<VoiceSettings>(DEFAULT_VOICE_SETTINGS)
  const [listening, setListening] = useState(false)
  const [recording, setRecording] = useState(false)
  const [hint, setHint] = useState<string | null>(null)
  const lastFilterRef = useRef<OrderQueryFilter | null>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const startedRef = useRef(0)

  useEffect(() => {
    try {
      const hist = parseChatHistory<Turn>(localStorage.getItem(MOBILE_CHAT_HISTORY_KEY))
      // 历史里未完成的确认一律降为待确认，避免误以为已保存
      startTransition(() =>
        setTurns(hist.map((t) => ({ ...t, confirmState: t.confirmState === 'saving' ? 'pending' : t.confirmState }))),
      )
      const raw = localStorage.getItem(VOICE_SETTINGS_STORAGE_KEY)
      if (raw) startTransition(() => setVoice(parseVoiceSettings(JSON.parse(raw))))
    } catch { /* 本机历史不可用则从空开始 */ }
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem(MOBILE_CHAT_HISTORY_KEY, JSON.stringify(trimChatHistory(turns)))
    } catch { /* 忽略 */ }
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [turns, loading])

  async function ask(question: string) {
    const q = question.trim()
    if (!q || loading) return
    setLoading(true)
    setError(null)
    setText('')
    try {
      const res = await fetch('/api/dashboard-assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: q, context: { lastOrderFilter: lastFilterRef.current } }),
      })
      const j = await res.json().catch(() => null)
      if (!res.ok || !j?.ok) throw new Error(j?.error ?? '请求失败')
      const reply = j.reply as AssistantReply
      if (reply.orderFilter) lastFilterRef.current = reply.orderFilter
      setTurns((ts) =>
        trimChatHistory([
          ...ts,
          { id: newKey(), question: q, reply, confirmState: 'pending' as ConfirmState, idempotencyKey: newKey(), receipt: null, confirmErrors: [] },
        ]),
      )
    } catch {
      setError('发送失败，请检查连接后重试。')
      setText(q)
    } finally {
      setLoading(false)
    }
  }

  async function allow(turn: Turn) {
    if (!turn.reply.draft || !canConfirm(turn.confirmState)) return
    setTurns((ts) => ts.map((t) => (t.id === turn.id ? { ...t, confirmState: nextConfirmState(t.confirmState, 'allow'), confirmErrors: [] } : t)))
    try {
      const r = await confirmMobileOrderDraft(turn.reply.draft, turn.idempotencyKey)
      setTurns((ts) =>
        ts.map((t) =>
          t.id !== turn.id
            ? t
            : r.ok
              ? { ...t, confirmState: 'saved' as ConfirmState, receipt: { orderId: r.orderId, orderCode: r.orderCode } }
              : { ...t, confirmState: 'failed' as ConfirmState, confirmErrors: r.errors },
        ),
      )
    } catch {
      setTurns((ts) => ts.map((t) => (t.id === turn.id ? { ...t, confirmState: 'failed' as ConfirmState, confirmErrors: ['保存请求失败，可重试（不会重复建单）'] } : t)))
    }
  }

  function reject(turn: Turn) {
    setTurns((ts) => ts.map((t) => (t.id === turn.id ? { ...t, confirmState: nextConfirmState(t.confirmState, 'reject') } : t)))
  }

  function handleTranscript(raw: string) {
    const t = cleanTranscript(raw)
    if (t) setText((prev) => (prev.trim() ? `${prev.trim()} ${t}` : t))
    setHint('转写已填入输入框，核对后点发送。')
  }

  function toggleVoice() {
    setHint(null)
    if (typeof window !== 'undefined' && !window.isSecureContext) {
      setHint(browserSpeechFallbackHint('insecure'))
      return
    }
    if (voice.scheme === 'browser') {
      if (listening) { recognitionRef.current?.stop(); setListening(false); return }
      const Ctor = speechCtor()
      if (!Ctor) { setHint(browserSpeechFallbackHint('unsupported')); return }
      const rec = new Ctor()
      rec.lang = 'zh-CN'
      rec.continuous = false
      rec.interimResults = true
      let finalText = ''
      rec.onresult = (e) => {
        for (let i = e.resultIndex; i < e.results.length; i++) {
          if (e.results[i].isFinal) finalText += e.results[i][0].transcript
        }
      }
      rec.onerror = (e) => {
        setListening(false)
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') setHint(browserSpeechFallbackHint('denied'))
      }
      rec.onend = () => { setListening(false); if (finalText) handleTranscript(finalText) }
      recognitionRef.current = rec
      try { rec.start(); setListening(true) } catch { setHint(browserSpeechFallbackHint('unsupported')) }
      return
    }
    // 方案B：录音上传模型转写（录音不落库）
    if (recording) { recorderRef.current?.stop(); setRecording(false); return }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setHint('当前浏览器不支持录音，请打字输入。')
      return
    }
    if (!window.confirm(VOICE_PRIVACY_NOTICE)) return
    void navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
      const recorder = new MediaRecorder(stream)
      chunksRef.current = []
      recorder.ondataavailable = (e) => { if (e.data.size > 0) chunksRef.current.push(e.data) }
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop())
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType })
        const form = new FormData()
        form.set('file', blob, 'recording')
        form.set('privacyAck', '1')
        form.set('durationMs', String(Date.now() - startedRef.current))
        void fetch('/api/dashboard-assistant/transcribe', { method: 'POST', body: form })
          .then((r) => r.json())
          .then((j) => { if (j?.ok) handleTranscript(String(j.text ?? '')); else setHint(typeof j?.error === 'string' ? j.error : '转写失败，请重试。') })
          .catch(() => setHint('录音上传失败，请检查连接。'))
      }
      recorderRef.current = recorder
      startedRef.current = Date.now()
      recorder.start()
      setRecording(true)
      setTimeout(() => { if (recorder.state === 'recording') { recorder.stop(); setRecording(false) } }, MAX_RECORDING_MS)
    }).catch(() => setHint(browserSpeechFallbackHint('denied')))
  }

  return (
    <div className="mx-auto flex h-dvh w-full max-w-2xl flex-col bg-muted/30">
      <header className="flex items-center justify-between border-b bg-background px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
        <div>
          <h1 className="text-base font-semibold">AI 一问一答</h1>
          <p className="text-xs text-muted-foreground">{username} · 说一句，办一件事；写操作先确认</p>
        </div>
        <Link href="/" className="flex items-center gap-1 rounded-md border px-2 py-1 text-xs">
          <Monitor className="h-3.5 w-3.5" /> 完整版
        </Link>
      </header>

      <main className="flex-1 space-y-4 overflow-y-auto px-3 py-4">
        {turns.length === 0 && (
          <div className="space-y-3 pt-8 text-center">
            <p className="text-sm text-muted-foreground">例如：「生成一个美国客人示例，500 套，63×88 卡牌」<br />或查订单、问应收退税。</p>
            <div className="flex flex-wrap justify-center gap-2">
              {MOBILE_CHAT_CHIPS.map((c) => (
                <button key={c} type="button" onClick={() => void ask(c)} className="rounded-full border bg-background px-3 py-1.5 text-xs">{c}</button>
              ))}
            </div>
          </div>
        )}
        {turns.map((turn) => {
          const draft = turn.reply.draft
          const card = draft ? buildDraftCard(draft) : null
          const isOpen = expanded.has(turn.id)
          return (
            <div key={turn.id} className="space-y-2">
              <div className="flex justify-end">
                <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-primary px-3 py-2 text-sm text-primary-foreground">{turn.question}</div>
              </div>
              <div className="flex justify-start">
                <div className="w-full max-w-[92%] space-y-2 rounded-2xl rounded-bl-sm border bg-background px-3 py-2 text-sm">
                  <p>{turn.reply.message}</p>
                  {turn.reply.filterLabels.length > 0 && (
                    <p className="text-xs text-muted-foreground">筛选：{turn.reply.filterLabels.join(' · ')}</p>
                  )}
                  {turn.reply.summaryLines.map((l) => <p key={l} className="text-sm">{l}</p>)}
                  {turn.reply.orders.map((o) => (
                    <button
                      key={o.id}
                      type="button"
                      onClick={() => setExpanded((s) => { const n = new Set(s); if (n.has(o.id)) n.delete(o.id); else n.add(o.id); return n })}
                      className="block w-full rounded-lg border px-3 py-2 text-left"
                    >
                      <span className="flex items-center justify-between">
                        <span className="font-medium">{o.code} · {o.title}</span>
                        <ChevronDown className="h-4 w-4 text-muted-foreground" />
                      </span>
                      <span className="text-xs text-muted-foreground">{o.customerName} · {o.statusLabel} · {o.shippedSets}/{o.totalSets} 套</span>
                      {expanded.has(o.id) && (
                        <span className="mt-1 block text-xs">
                          预计出货 {o.expectedShipDate ?? '未填'} ·{' '}
                          <Link href={o.href} className="underline" onClick={(e) => e.stopPropagation()}>打开订单详情</Link>
                        </span>
                      )}
                    </button>
                  ))}
                  {card && draft && (
                    <div className="space-y-2 rounded-lg border px-3 py-2">
                      <p className="font-medium">订单信息</p>
                      <p className="text-xs">客户：{card.customerLabel} · 标题：{card.title} · 共 {card.totalSets.toLocaleString()} 套{card.amountLabel ? ` · 金额 ${card.amountLabel}` : ''}{card.expectedShipDate ? ` · 预计出货 ${card.expectedShipDate}` : ''}</p>
                      {card.products.map((p, i) => (
                        <p key={i} className="text-xs">{p.name} {p.sets.toLocaleString()} 套{p.components.length ? `（${p.components.join(' + ')}）` : ''}</p>
                      ))}
                      <button type="button" className="text-xs underline" onClick={() => setExpanded((s) => { const n = new Set(s); if (n.has(turn.id)) n.delete(turn.id); else n.add(turn.id); return n })}>
                        {isOpen ? '收起详情' : '查看详情'}
                      </button>
                      {isOpen && (
                        <div className="space-y-1 text-xs text-muted-foreground">
                          {card.poNumber && <p>PO：{card.poNumber}</p>}
                          {card.sources.map((s) => <p key={s}>来源 {s}</p>)}
                          <Link href="/orders/new" className="underline">去完整版新建订单修改</Link>
                        </div>
                      )}
                      {card.missing.length > 0 && <p className="text-xs text-destructive">还缺：{card.missing.join('；')}，请补充说明或去完整版补齐。</p>}
                      {turn.confirmState === 'saved' && turn.receipt ? (
                        <p className="rounded-md bg-muted px-2 py-1.5 text-xs">
                          ✅ 已保存订单 <Link href={`/orders/${turn.receipt.orderId}`} className="font-medium underline">{turn.receipt.orderCode}</Link>
                        </p>
                      ) : turn.confirmState === 'rejected' ? (
                        <p className="text-xs text-muted-foreground">已取消，草稿未保存。</p>
                      ) : (
                        <div className="space-y-2 rounded-lg border-2 border-primary/40 px-3 py-2">
                          <p className="flex items-center gap-1 text-xs font-medium"><ShieldCheck className="h-4 w-4" /> 授权确认：将创建订单「{card.title}」{card.totalSets.toLocaleString()} 套{card.amountLabel ? `，金额 ${card.amountLabel}` : ''}。允许后立即保存，不可重复提交。</p>
                          {turn.confirmErrors.map((e) => <p key={e} className="text-xs text-destructive">{e}</p>)}
                          <div className="flex gap-2">
                            <button type="button" disabled={!canConfirm(turn.confirmState) || card.missing.length > 0} onClick={() => void allow(turn)} className="flex flex-1 items-center justify-center gap-1 rounded-md bg-primary px-3 py-2.5 font-medium text-primary-foreground disabled:opacity-50">
                              {turn.confirmState === 'saving' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} 允许
                            </button>
                            <button type="button" disabled={!canConfirm(turn.confirmState)} onClick={() => reject(turn)} className="flex flex-1 items-center justify-center gap-1 rounded-md border px-3 py-2.5 disabled:opacity-50">
                              <X className="h-4 w-4" /> 拒绝
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                  {turn.reply.warnings.map((w) => <p key={w} className="text-xs text-amber-600 dark:text-amber-400">⚠ {w}</p>)}
                  {turn.reply.examples.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {turn.reply.examples.slice(0, 4).map((e) => (
                        <button key={e} type="button" onClick={() => void ask(e)} className="rounded-full border px-2 py-1 text-xs">{e}</button>
                      ))}
                    </div>
                  )}
                  {turn.reply.links.length > 0 && !card && (
                    <p className="flex flex-wrap gap-3 text-xs">
                      {turn.reply.links.map((l) => <Link key={l.href} href={l.href} className="underline">{l.label}</Link>)}
                    </p>
                  )}
                </div>
              </div>
            </div>
          )
        })}
        {loading && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> 正在处理…</p>}
        {error && <p className="text-sm text-destructive">{error}</p>}
        <div ref={bottomRef} />
      </main>

      <footer className="border-t bg-background px-3 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        {hint && <p className="pb-1 text-xs text-muted-foreground">{hint}</p>}
        <div className="flex items-end gap-2">
          <button type="button" aria-label="语音输入" onClick={toggleVoice} className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full border ${listening || recording ? 'bg-destructive text-destructive-foreground' : ''}`}>
            {listening || recording ? <Square className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
          </button>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void ask(text) } }}
            rows={1}
            placeholder="说一句或打字，例如：查未发货订单"
            className="max-h-28 min-h-12 flex-1 resize-none rounded-xl border bg-background px-3 py-3 text-base"
          />
          <button type="button" aria-label="发送" disabled={loading || !text.trim()} onClick={() => void ask(text)} className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground disabled:opacity-50">
            <SendHorizonal className="h-5 w-5" />
          </button>
        </div>
      </footer>
    </div>
  )
}
