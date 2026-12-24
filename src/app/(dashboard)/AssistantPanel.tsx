'use client'

import { startTransition, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  ArrowRight,
  Check,
  List,
  Loader2,
  Mic,
  Network,
  Paperclip,
  SendHorizonal,
  Settings2,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'

import { ActionProposalCard, DielinePreviewCard } from '@/components/ai-control/ActionCards'
import { useConsoleRefreshActivity } from '@/components/console/console-refresh'
import { OrderMindmap } from '@/components/order-mindmap/OrderMindmap'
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
import {
  confirmCardBlocksAutoRefresh,
  confirmCardTransition,
  type ConfirmCardState,
} from '@/lib/console-refresh'
import { assistantCardToMindmapOrder } from '@/lib/order-mindmap'
import { componentSummary } from '@/lib/smart-order-entry'
import {
  browserSpeechFallbackHint,
  cleanTranscript,
  DEFAULT_VOICE_SETTINGS,
  detectVoiceConfirmIntent,
  MAX_RECORDING_MS,
  parseVoiceSettings,
  pickRecorderMimeType,
  resolveRecordingMimeType,
  VOICE_PRIVACY_ACK_STORAGE_KEY,
  VOICE_PRIVACY_NOTICE,
  VOICE_SCHEME_INFO,
  VOICE_SETTINGS_STORAGE_KEY,
  type VoiceScheme,
  type VoiceSettings,
} from '@/lib/voice-assistant'
import type {
  ImportConfirmResultItem,
  ImportPreviewItem,
} from '@/server/assistant-file-import'
import type { AssistantReply } from '@/server/dashboard-assistant'

type Turn = { question: string; reply: AssistantReply }

/** 快捷问题 chips：点击直接发送（走现有 ask 逻辑），与下方示例 chips 并存 */
const QUICK_QUESTIONS = ['本月未发货订单', '哪些订单缺印刷稿', '逾期订单汇总'] as const

/** Web Speech API 最小类型（TS DOM 库未含 SpeechRecognition） */
type SpeechRecognitionLike = {
  lang: string
  continuous: boolean
  interimResults: boolean
  start: () => void
  stop: () => void
  onresult: ((e: {
    resultIndex: number
    results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>
  }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
}

function speechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as Record<string, unknown>
  const ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition
  return typeof ctor === 'function'
    ? (ctor as new () => SpeechRecognitionLike)
    : null
}

/**
 * 控制台 AI 自然语言输入窗口：一句话建单草稿 / 查订单 / 查财务退税发票交期 / 导航。
 * 查询只读；建单只生成草稿，点确认才跳新建订单预填，保存仍走原表单与权限校验。
 */
export function AssistantPanel({ isAdmin }: { isAdmin: boolean }) {
  const router = useRouter()
  const { reportAssistantActivity } = useConsoleRefreshActivity()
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
  // 语音双方案对比测试：A 浏览器语音 / B 录音模型转写，设置存本机
  const [voice, setVoice] = useState<VoiceSettings>(DEFAULT_VOICE_SETTINGS)
  const [showVoiceSettings, setShowVoiceSettings] = useState(false)
  const [listening, setListening] = useState(false)
  const [recording, setRecording] = useState(false)
  const [transcribing, setTranscribing] = useState(false)
  const [interim, setInterim] = useState('')
  const [voiceHint, setVoiceHint] = useState<string | null>(null)
  const [dismissedDraftAt, setDismissedDraftAt] = useState<number | null>(null)
  const [inputFocused, setInputFocused] = useState(false)
  // 导入写入确认卡（替代 window.confirm）：pending 待确认，running 防重复提交
  const [pendingImport, setPendingImport] = useState<{
    items: Array<Record<string, unknown>>
    summary: string
  } | null>(null)
  const [importConfirmState, setImportConfirmState] = useState<ConfirmCardState>('idle')
  const [actionCardPending, setActionCardPending] = useState(false)
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const recordChunksRef = useRef<Blob[]>([])
  const recordStartedRef = useRef(0)
  const recordTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const voiceRef = useRef(voice)
  voiceRef.current = voice
  const turnsRef = useRef(turns)
  turnsRef.current = turns

  useEffect(() => {
    try {
      const raw = localStorage.getItem(VOICE_SETTINGS_STORAGE_KEY)
      if (raw) startTransition(() => setVoice(parseVoiceSettings(JSON.parse(raw))))
    } catch {
      // 本机设置读不到就用默认（方案A、播报关、语音确认关）
    }
  }, [])

  // 上报活动状态给控制台刷新条：输入/语音/上传/待确认时暂停自动刷新
  const lastTurn = turns[turns.length - 1]
  const draftPending = Boolean(lastTurn?.reply.draft) && dismissedDraftAt !== turns.length - 1
  useEffect(() => {
    reportAssistantActivity({
      typing: inputFocused || text.trim().length > 0,
      voiceBusy: listening || recording || transcribing,
      uploading: loading || Boolean(importBusy),
      pendingConfirm:
        previews.length > 0 ||
        confirmCardBlocksAutoRefresh(importConfirmState) ||
        draftPending ||
        actionCardPending,
    })
  }, [
    reportAssistantActivity,
    inputFocused,
    text,
    listening,
    recording,
    transcribing,
    loading,
    importBusy,
    previews.length,
    importConfirmState,
    draftPending,
    actionCardPending,
  ])

  function updateVoice(patch: Partial<VoiceSettings>) {
    setVoice((v) => {
      const next = parseVoiceSettings({ ...v, ...patch })
      try {
        localStorage.setItem(VOICE_SETTINGS_STORAGE_KEY, JSON.stringify(next))
      } catch {
        // 存不了不影响本次使用
      }
      return next
    })
  }

  function speak(message: string) {
    if (!voiceRef.current.ttsEnabled || typeof window === 'undefined') return
    if (!('speechSynthesis' in window)) return
    window.speechSynthesis.cancel()
    const utter = new SpeechSynthesisUtterance(message)
    utter.lang = 'zh-CN'
    utter.rate = voiceRef.current.ttsRate
    window.speechSynthesis.speak(utter)
  }

  /** 转写落入输入框可编辑；语音确认开启且整句是确认/取消时操作最新确认卡 */
  function handleTranscript(raw: string) {
    const transcript = cleanTranscript(raw)
    if (!transcript) return
    if (voiceRef.current.voiceConfirmEnabled) {
      const intent = detectVoiceConfirmIntent(transcript)
      const last = turnsRef.current[turnsRef.current.length - 1]
      if (intent && last?.reply.draft) {
        if (intent === 'confirm') {
          confirmDraft(last.reply)
        } else {
          setDismissedDraftAt(turnsRef.current.length - 1)
          setVoiceHint('已语音取消草稿确认，草稿未保存。')
        }
        return
      }
    }
    setText((t) => (t.trim() ? `${t.trim()} ${transcript}` : transcript))
    setVoiceHint('转写已填入输入框，核对修改后点发送。')
  }

  function startBrowserSpeech() {
    setVoiceHint(null)
    if (typeof window !== 'undefined' && !window.isSecureContext) {
      setVoiceHint(browserSpeechFallbackHint('insecure'))
      return
    }
    const Ctor = speechRecognitionCtor()
    if (!Ctor) {
      setVoiceHint(browserSpeechFallbackHint('unsupported'))
      return
    }
    const rec = new Ctor()
    rec.lang = 'zh-CN'
    rec.continuous = voice.continuous
    rec.interimResults = true
    let finalText = ''
    rec.onresult = (e) => {
      let interimText = ''
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i]
        if (r.isFinal) finalText += r[0].transcript
        else interimText += r[0].transcript
      }
      setInterim(interimText)
      if (finalText && !voiceRef.current.continuous) {
        handleTranscript(finalText)
        finalText = ''
      }
    }
    rec.onerror = (e) => {
      setListening(false)
      setInterim('')
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        setVoiceHint(browserSpeechFallbackHint('denied'))
      } else if (e.error !== 'aborted' && e.error !== 'no-speech') {
        setVoiceHint(`语音识别出错（${e.error}），可重试或切换方案B / 打字输入。`)
      }
    }
    rec.onend = () => {
      setListening(false)
      setInterim('')
      if (finalText) handleTranscript(finalText)
    }
    recognitionRef.current = rec
    try {
      rec.start()
      setListening(true)
    } catch {
      setVoiceHint(browserSpeechFallbackHint('unsupported'))
    }
  }

  function stopBrowserSpeech() {
    recognitionRef.current?.stop()
    setListening(false)
  }

  async function startRecording() {
    setVoiceHint(null)
    if (typeof window !== 'undefined' && !window.isSecureContext) {
      setVoiceHint(browserSpeechFallbackHint('insecure'))
      return
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setVoiceHint('当前浏览器不支持录音，请切换方案A或打字输入。')
      return
    }
    let acked = false
    try {
      acked = localStorage.getItem(VOICE_PRIVACY_ACK_STORAGE_KEY) === '1'
    } catch { /* 忽略 */ }
    if (!acked) {
      if (!window.confirm(VOICE_PRIVACY_NOTICE)) return
      try {
        localStorage.setItem(VOICE_PRIVACY_ACK_STORAGE_KEY, '1')
      } catch { /* 忽略 */ }
    }
    const pickedMime = pickRecorderMimeType(
      typeof MediaRecorder.isTypeSupported === 'function'
        ? (m) => MediaRecorder.isTypeSupported(m)
        : undefined,
    )
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const recorder = pickedMime
        ? new MediaRecorder(stream, { mimeType: pickedMime })
        : new MediaRecorder(stream)
      recordChunksRef.current = []
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) recordChunksRef.current.push(e.data)
      }
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop())
        if (recordTimerRef.current) clearTimeout(recordTimerRef.current)
        const durationMs = Date.now() - recordStartedRef.current
        const mimeType = resolveRecordingMimeType(
          recorder.mimeType,
          recordChunksRef.current[0]?.type,
          pickedMime,
        )
        const blob = new Blob(recordChunksRef.current, { type: mimeType })
        void uploadRecording(blob, durationMs)
      }
      recorderRef.current = recorder
      recordStartedRef.current = Date.now()
      recorder.start()
      setRecording(true)
      recordTimerRef.current = setTimeout(() => stopRecording(), MAX_RECORDING_MS)
    } catch {
      setVoiceHint(browserSpeechFallbackHint('denied'))
    }
  }

  function stopRecording() {
    if (recorderRef.current?.state === 'recording') recorderRef.current.stop()
    setRecording(false)
  }

  async function uploadRecording(blob: Blob, durationMs: number) {
    setTranscribing(true)
    try {
      const form = new FormData()
      form.set('file', blob, 'recording')
      form.set('privacyAck', '1')
      form.set('durationMs', String(durationMs))
      const res = await fetch('/api/dashboard-assistant/transcribe', {
        method: 'POST',
        body: form,
      })
      const j = await res.json().catch(() => null)
      if (!res.ok || !j?.ok) {
        setVoiceHint(
          typeof j?.error === 'string' ? j.error : '录音转写失败，可重试或切换方案A。',
        )
        return
      }
      handleTranscript(String(j.text ?? ''))
    } catch {
      setVoiceHint('录音上传失败，请检查连接后重试，或切换方案A。')
    } finally {
      setTranscribing(false)
    }
  }

  function toggleVoice() {
    if (voice.scheme === 'browser') {
      if (listening) stopBrowserSpeech()
      else startBrowserSpeech()
    } else if (recording) {
      stopRecording()
    } else {
      void startRecording()
    }
  }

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
      if (text.trim()) form.set('contextText', text.trim())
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
    setPendingImport(null)
    setImportConfirmState((st) => confirmCardTransition(st, 'reset'))
  }

  /** 点导入按钮先出内联确认卡，不直接写库（替代 window.confirm） */
  function requestImportConfirm(items: Array<Record<string, unknown>>, summary: string) {
    if (importConfirmState === 'running') return
    setPendingImport({ items, summary })
    setImportConfirmState((st) => confirmCardTransition(st, 'request'))
  }

  function cancelImportConfirm() {
    setImportConfirmState((st) => confirmCardTransition(st, 'cancel'))
  }

  async function confirmImport() {
    if (!pendingImport || importConfirmState !== 'pending') return
    const { items } = pendingImport
    setImportConfirmState((st) => confirmCardTransition(st, 'confirm'))
    setImportBusy('正在导入…')
    setError(null)
    try {
      const form = new FormData()
      form.set('mode', 'confirm')
      for (const f of importFiles) form.append('files', f)
      form.set('items', JSON.stringify(items))
      const j = await postImport(form)
      if (!j.ok) {
        setImportConfirmState((st) => confirmCardTransition(st, 'fail'))
        setError(typeof j.error === 'string' ? j.error : '导入失败。')
        return
      }
      setImportConfirmState((st) => confirmCardTransition(st, 'succeed'))
      setPendingImport(null)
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
            draft: null, actionProposal: null, navHref: null, navLabel: null, summaryLines: [],
            links: results.flatMap((r) => r.links), examples: [], warnings: [], contextLabels: [], dieline: null,
          },
        },
      ])
    } catch {
      setImportConfirmState((st) => confirmCardTransition(st, 'fail'))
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
          context: {
            lastOrderFilter: lastFilterRef.current,
            lastOrders: (turnsRef.current[turnsRef.current.length - 1]?.reply.orders ?? []).map(
              (o) => ({ id: o.id, code: o.code, title: o.title, customerName: o.customerName }),
            ),
            pendingPlan: turnsRef.current[turnsRef.current.length - 1]?.reply.clarification?.plan ?? null,
            pendingPlanText:
              turnsRef.current[turnsRef.current.length - 1]?.reply.clarification?.originalText ?? null,
            orderDialogue: turnsRef.current[turnsRef.current.length - 1]?.reply.orderDialogue ?? null,
          },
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
      setDismissedDraftAt(null)
      speak(reply.message)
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
      style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}
      className={`rounded-xl border border-border bg-card p-4 shadow-none sm:p-5 space-y-4 ${dragOver ? 'border-primary ring-2 ring-primary/30' : ''}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Sparkles className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold leading-tight">AI 智能助手</h2>
          <p className="text-xs text-muted-foreground">
            一句话建单草稿、查订单、问交期{isAdmin ? '、应收退税' : ''}；也可上传发票/合同/Excel 导入；文稿先在输入框写订单号+游戏+部件再上传，先预览确认后才写入
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="shrink-0"
          aria-expanded={showVoiceSettings}
          onClick={() => setShowVoiceSettings((s) => !s)}
        >
          <Settings2 className="size-4" />
          <span className="hidden sm:inline">语音设置</span>
        </Button>
      </div>

      {showVoiceSettings ? (
        <div className="space-y-3 rounded-xl border bg-muted/20 p-3 text-sm sm:p-4">
          <p className="font-medium">语音方案对比测试（切换即生效，设置存本机）</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {(Object.keys(VOICE_SCHEME_INFO) as VoiceScheme[]).map((scheme) => (
              <button
                key={scheme}
                type="button"
                aria-pressed={voice.scheme === scheme}
                onClick={() => updateVoice({ scheme })}
                className={`rounded-lg border p-3 text-left transition ${
                  voice.scheme === scheme
                    ? 'border-primary bg-primary/5 ring-1 ring-primary/40'
                    : 'bg-background hover:border-primary/40'
                }`}
              >
                <span className="font-medium">{VOICE_SCHEME_INFO[scheme].label}</span>
                {voice.scheme === scheme ? (
                  <Badge variant="secondary" className="ml-2">使用中</Badge>
                ) : null}
                <ul className="mt-1.5 list-inside list-disc space-y-0.5 text-xs text-muted-foreground">
                  {VOICE_SCHEME_INFO[scheme].points.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={voice.ttsEnabled}
                onChange={(e) => updateVoice({ ttsEnabled: e.target.checked })}
              />
              语音播报结果
            </label>
            <label className="flex items-center gap-2">
              语速
              <input
                type="range"
                min={0.7}
                max={1.4}
                step={0.1}
                value={voice.ttsRate}
                disabled={!voice.ttsEnabled}
                onChange={(e) => updateVoice({ ttsRate: Number(e.target.value) })}
                aria-label="播报语速"
              />
              <span className="tabular-nums text-muted-foreground">{voice.ttsRate.toFixed(1)}x</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={voice.continuous}
                disabled={voice.scheme !== 'browser'}
                onChange={(e) => updateVoice({ continuous: e.target.checked })}
              />
              连续识别（方案A）
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={voice.voiceConfirmEnabled}
                onChange={(e) => updateVoice({ voiceConfirmEnabled: e.target.checked })}
              />
              允许语音说“确认/取消”（默认关，防误操作）
            </label>
          </div>
          <p className="text-xs text-muted-foreground">
            语音需 HTTPS（或 localhost）；手机同局域网用 HTTP 打开时麦克风与安装到桌面都不可用，需给站点配 HTTPS。转写文字先填输入框可编辑，写操作默认仍需点按确认。
          </p>
        </div>
      ) : null}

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
          onFocus={() => setInputFocused(true)}
          onBlur={() => setInputFocused(false)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              void ask(text)
            }
          }}
          rows={2}
          placeholder="例如：给某客户做 5000 套卡牌，下月交货；或查一下上个月未发货的订单"
          aria-label="自然语言输入"
          className="min-h-11 flex-1 resize-none rounded-lg bg-background shadow-none focus-visible:border-primary focus-visible:ring-primary/30 text-base sm:text-sm"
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
          variant={listening || recording ? 'destructive' : 'outline'}
          disabled={transcribing || loading}
          onClick={toggleVoice}
          aria-label={
            listening
              ? '停止语音识别'
              : recording
                ? '停止录音并转写'
                : voice.scheme === 'browser'
                  ? '开始语音识别（方案A）'
                  : '开始录音转写（方案B）'
          }
          aria-pressed={listening || recording}
          className="size-12 shrink-0 rounded-full sm:size-11"
          title={
            voice.scheme === 'browser'
              ? '方案A 浏览器语音：点按开始说话，再点停止'
              : '方案B 录音转写：点按开始录音，再点停止上传转写'
          }
        >
          {transcribing ? (
            <Loader2 className="size-5 animate-spin" />
          ) : listening || recording ? (
            <Square className="size-5" />
          ) : (
            <Mic className="size-5" />
          )}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={Boolean(importBusy)}
          onClick={() => fileInputRef.current?.click()}
          className="h-11 shrink-0 rounded-lg"
          title="上传发票 PDF/图片 / 合同 / Excel / CSV / Word 导入数据（先预览，确认后才写入）"
        >
          <Paperclip className="size-4" />
          <span className="hidden sm:inline">上传文件</span>
        </Button>
        <Button type="submit" disabled={loading || !text.trim()} className="h-11 shrink-0 rounded-lg px-4">
          {loading ? <Loader2 className="size-4 animate-spin" /> : <SendHorizonal className="size-4" />}
          <span className="hidden sm:inline">发送</span>
        </Button>
      </form>

      {listening || recording || transcribing || interim || voiceHint ? (
        <p
          role="status"
          className={`flex items-start gap-2 rounded-md border px-3 py-2 text-sm ${
            listening || recording
              ? 'border-destructive/40 bg-destructive/10 text-destructive'
              : 'bg-muted/30 text-muted-foreground'
          }`}
        >
          {voice.ttsEnabled ? (
            <Volume2 className="mt-0.5 size-4 shrink-0" />
          ) : (
            <VolumeX className="mt-0.5 size-4 shrink-0" />
          )}
          <span>
            {listening
              ? `正在听（方案A${voice.continuous ? '连续' : '单次'}识别）…${interim ? ` ${interim}` : ''}`
              : recording
                ? '正在录音（方案B，最长 60 秒），再点麦克风停止并转写…'
                : transcribing
                  ? '录音已上传，正在模型转写…'
                  : voiceHint}
          </span>
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-xs text-muted-foreground">快捷问题</span>
        {QUICK_QUESTIONS.map((q) => (
          <button
            key={q}
            type="button"
            disabled={loading}
            onClick={() => void ask(q)}
            className="rounded-full border border-primary/40 bg-primary/[0.06] px-3 py-1 text-xs font-medium text-primary transition hover:border-primary hover:bg-primary/10 disabled:opacity-50"
          >
            {q}
          </button>
        ))}
        <span className="text-xs text-muted-foreground">写操作会先出确认，确认后才执行</span>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {ASSISTANT_EXAMPLES.slice(0, isAdmin ? 7 : 5).map((ex) => (
          <button
            key={ex}
            type="button"
            disabled={loading}
            onClick={() => void ask(ex)}
            className="rounded-full border border-border px-2.5 py-1 text-xs text-muted-foreground transition hover:border-primary/60 hover:text-primary disabled:opacity-50"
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

      {pendingImport && importConfirmState !== 'idle' && importConfirmState !== 'done' ? (
        <div
          role="alertdialog"
          aria-label="确认导入写入"
          className="space-y-2 rounded-xl border border-warning/50 bg-warning/10 p-3 text-sm sm:p-4"
        >
          <p className="font-medium">确认写入系统？</p>
          <ul className="list-inside list-disc space-y-0.5 text-muted-foreground">
            <li>{pendingImport.summary}</li>
            <li>预览阶段尚未写入任何数据，点「确认写入」后才写入，服务端会按现有权限与校验复核。</li>
          </ul>
          {importConfirmState === 'cancelled' ? (
            <p className="text-muted-foreground">已取消确认，未写入任何数据。预览还在，可改完再确认。</p>
          ) : importConfirmState === 'error' ? (
            <p className="text-destructive">导入失败，未确认写入成功。可检查上方错误后重新确认。</p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {importConfirmState === 'pending' || importConfirmState === 'running' ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  disabled={importConfirmState === 'running' || Boolean(importBusy)}
                  onClick={() => void confirmImport()}
                >
                  {importConfirmState === 'running' ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Check className="size-4" />
                  )}
                  {importConfirmState === 'running' ? '正在写入…' : '确认写入'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={importConfirmState === 'running'}
                  onClick={cancelImportConfirm}
                >
                  <X className="size-4" /> 取消，不写入
                </Button>
              </>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => requestImportConfirm(pendingImport.items, pendingImport.summary)}
              >
                重新确认
              </Button>
            )}
          </div>
        </div>
      ) : null}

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
              onConfirm={(item, summary) => requestImportConfirm([item], summary)}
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
              <ReplyCard
                reply={turn.reply}
                draftDismissed={dismissedDraftAt === i}
                onConfirmDraft={() => confirmDraft(turn.reply)}
                onDismissDraft={() => setDismissedDraftAt(i)}
                onActionPendingChange={i === turns.length - 1 ? setActionCardPending : undefined}
                onAsk={(q) => void ask(q)}
              />
            </div>
          ))}
        </div>
      ) : null}
    </section>
  )
}

function ReplyCard({
  reply,
  draftDismissed,
  onConfirmDraft,
  onDismissDraft,
  onActionPendingChange,
  onAsk,
}: {
  reply: AssistantReply
  draftDismissed?: boolean
  onConfirmDraft: () => void
  onDismissDraft?: () => void
  onActionPendingChange?: (pending: boolean) => void
  onAsk?: (question: string) => void
}) {
  const [ordersView, setOrdersView] = useState<'list' | 'mindmap'>('list')
  const mindmapOrders = useMemo(
    () => reply.orders.map(assistantCardToMindmapOrder),
    [reply.orders],
  )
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
          {reply.orderTotal > reply.orders.length ? (
            <span className="text-xs text-muted-foreground">
              共 {reply.orderTotal} 个，先显示 {reply.orders.length} 个
            </span>
          ) : null}
        </div>
      ) : null}

      {reply.orders.length > 0 && ordersView === 'mindmap' ? (
        <OrderMindmap
          orders={mindmapOrders}
          centerTitle={
            reply.filterLabels.length > 0 ? reply.filterLabels.join(' · ') : '查询结果'
          }
          centerSub={`助手查询 · ${reply.orderTotal || reply.orders.length} 个订单`}
          height={520}
        />
      ) : null}

      {reply.orders.length > 0 && ordersView === 'list' ? (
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
              <span className="text-muted-foreground"> · {prod.sets > 0 ? `${prod.sets.toLocaleString()} 套` : '套数待填写'}</span>
              {prod.components.length > 0 ? (
                <span className="block text-xs text-muted-foreground">
                  {prod.components.map((c) => componentSummary(c)).join(' + ')}
                </span>
              ) : null}
              {reply.draft?.sources[`products[${i}].history`] ? (
                <span className="block text-xs text-amber-700 dark:text-amber-400">
                  规格来源：{reply.draft?.sources[`products[${i}].history`]}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {reply.draft && !draftDismissed ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" onClick={onConfirmDraft}>
            去确认草稿
            <ArrowRight className="size-4" />
          </Button>
          {onDismissDraft ? (
            <Button type="button" size="sm" variant="outline" onClick={onDismissDraft}>
              <X className="size-4" /> 取消草稿
            </Button>
          ) : null}
          <span className="text-xs text-muted-foreground">草稿未保存，确认页可改可弃</span>
        </div>
      ) : null}
      {reply.draft && draftDismissed ? (
        <p className="text-xs text-muted-foreground">已取消确认，草稿未保存。</p>
      ) : null}

      {reply.clarification ? (
            <div className="flex flex-wrap gap-2">
              {reply.clarification.questions.flatMap((q) =>
                q.options.map((option) => (
                  <button
                    key={`${q.id}-${option}`}
                    type="button"
                    className="rounded-full border px-3 py-1 text-sm hover:bg-accent"
                    onClick={() => onAsk?.(option)}
                  >
                    {option}
                  </button>
                )),
              )}
            </div>
          ) : null}
          {reply.actionProposal ? <ActionProposalCard proposal={reply.actionProposal} onPendingChange={onActionPendingChange} /> : null}
      {reply.dieline ? <DielinePreviewCard dieline={reply.dieline} onPendingChange={onActionPendingChange} /> : null}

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

      {preview.route === 'order_file' && preview.orderFile ? (
        <div className="space-y-2 text-sm">
          <p className="rounded-md bg-background px-3 py-2">
            归属：{preview.orderFile.orderCode} · {preview.orderFile.scopeLabel} · {preview.orderFile.categoryLabel}
          </p>
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={() =>
              onConfirm(
                {
                  sha256: preview.sha256,
                  action: 'order_file',
                  orderId: preview.orderFile!.orderId,
                  componentId: preview.orderFile!.componentId,
                  category: preview.orderFile!.category,
                },
                `将把文稿写入 ${preview.orderFile!.orderCode} · ${preview.orderFile!.scopeLabel}。`,
              )
            }
          >
            确认写入订单文稿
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
                  <span className="text-muted-foreground"> · {prod.sets > 0 ? `${prod.sets.toLocaleString()} 套` : '套数待填写'}</span>
                  {prod.components.length > 0 ? (
                    <span className="block text-xs text-muted-foreground">
                      {prod.components.map((c) => componentSummary(c)).join(' + ')}
                    </span>
                  ) : null}
                  {preview.draft?.sources[`products[${i}].history`] ? (
                    <span className="block text-xs text-amber-700 dark:text-amber-400">
                      规格来源：{preview.draft?.sources[`products[${i}].history`]}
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
