'use client'

import { startTransition, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  Bell,
  Camera,
  Check,
  ChevronDown,
  FileUp,
  History,
  Keyboard,
  List,
  Loader2,
  Mic,
  Monitor,
  Network,
  Pencil,
  Plus,
  RotateCcw,
  SendHorizonal,
  Settings2,
  ShieldCheck,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'

import { OrderMindmap } from '@/components/order-mindmap/OrderMindmap'
import {
  parseSseChunk,
  type AiActionReceipt,
  type LastOrderRef,
} from '@/lib/ai-actions'
import { IMPORT_ACCEPT } from '@/lib/assistant-file-import'
import { generateClientId } from '@/lib/client-id'
import type { OrderQueryFilter } from '@/lib/dashboard-assistant'
import {
  INVOICE_IMAGE_PRIVACY_NOTICE,
  isInvoiceImageFileName,
} from '@/lib/incoming-invoice-image'
import {
  AI_ORDER_DRAFT_STORAGE_KEY,
  buildDraftCard,
  canConfirm,
  MOBILE_CHAT_HISTORY_KEY,
  MOBILE_DRAFT_EDIT_HREF,
  mobileChatChips,
  mobileChatHistoryKey,
  nextConfirmState,
  parseChatHistory,
  trimChatHistory,
  assistantErrorMessage,
  shouldFallbackFromStream,
  type ConfirmState,
} from '@/lib/mobile-chat'
import { assistantCardToMindmapOrder } from '@/lib/order-mindmap'
import { componentKey, orderKey, selectionScopeLabel, toggleByKey, type SelectedComponentRef, type SelectedOrderRef, type SelectionMode } from '@/lib/ai-selection'
import type { SmartParseResult } from '@/lib/smart-order-entry'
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
import type { ImportPreviewItem } from '@/server/assistant-file-import'
import type { AssistantReply } from '@/server/dashboard-assistant'
import {
  executeMobileAction,
  listMyAiActionLogs,
  type AiActionLogRow,
} from '@/server/mobile-actions'
import type { MobileBriefing } from '@/server/mobile-briefing'
import { confirmMobileOrderDraft } from '@/server/mobile-chat'

type CustomerLite = { id: string; code: string; name: string }

type Turn = {
  id: string
  question: string
  reply: AssistantReply
  confirmState: ConfirmState
  idempotencyKey: string
  receipt: { orderId: string; orderCode: string } | null
  actionReceipt?: AiActionReceipt | null
  invoicePreview?: ImportPreviewItem | null
  invoiceReceipt?: string | null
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

const newKey = generateClientId

const TONE_CLASS: Record<MobileBriefing['items'][number]['tone'], string> = {
  danger: 'border-destructive/40 bg-destructive/10 text-destructive',
  warn: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  info: 'border-primary/30 bg-primary/5 text-foreground',
}

const ACTION_TYPE_LABELS: Record<AiActionLogRow['actionType'], string> = {
  create_order: '创建订单',
  advance_order_status: '推进订单状态',
  create_shipment: '登记分批发货',
  record_payment: '登记收付款',
  update_order: '修改订单',
  save_dieline_to_order: '保存刀线到订单',
  create_subcontract: '新建拆单',
  update_subcontract: '调整拆单',
  update_shipment: '修改发货批次',
  delete_shipment: '删除发货批次',
  confirm_invoice: '确认发票',
  update_invoice: '发票改匹配',
  copy_order: '复制订单',
  update_tax_rebate: '退税登记',
  convert_quote: '报价转订单',
  create_party: '新建客户/供应商',
  update_party: '修改客户/供应商',
  archive_party: '归档/恢复客户/供应商',
  update_dictionary: '字典维护',
  update_order_file: '文件重命名/改类别/指派',
  set_print_exemption: '确认无需印刷稿件',
  delete_order_file: '文件删除/恢复/回滚',
  generate_customs: '生成出口六单证',
  create_paper_order: '新建订纸工单',
  generate_paper_orders: '生成订纸工单',
  confirm_paper_order: '确认订纸工单',
  update_paper_order: '修改订纸工单',
  bulk_update_component_quantity: '批量改部件每套数量',
}

function emptyAssistantReply(message: string, partial: Partial<AssistantReply> = {}): AssistantReply {
  return {
    intent: 'unknown',
    engine: 'rule',
    message,
    filterLabels: [],
    orders: [],
    orderTotal: 0,
    orderFilter: null,
    draft: null,
    actionProposal: null,
    navHref: null,
    navLabel: null,
    summaryLines: [],
    links: [],
    examples: [],
    warnings: [],
    contextLabels: [],
    dieline: null,
    ...partial,
  }
}

/**
 * 手机端一问一答聊天：与电脑端完整界面分离的全屏对话。
 * 支持每日晨报、SSE 流式进度、多轮对话改草稿、草稿行内轻编辑、
 * 拍照/文件多模态导入、按住说话/热词转写、统一 ActionCard 授权卡与操作审计抽屉。
 */
export function MobileChat({
  userId,
  username,
  isAdmin,
  briefing,
  customers = [],
}: {
  userId: string
  username: string
  isAdmin: boolean
  briefing?: MobileBriefing
  customers?: CustomerLite[]
}) {
  const router = useRouter()
  const historyKey = mobileChatHistoryKey(userId)
  const chips = mobileChatChips(isAdmin)
  const briefingItems = briefing?.items ?? []

  const [text, setText] = useState('')
  const [loading, setLoading] = useState(false)
  const [stageLabel, setStageLabel] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [turns, setTurns] = useState<Turn[]>([])
  const [expandedOrders, setExpandedOrders] = useState<Set<string>>(new Set())
  /** 哪些轮次的查询结果切到了思维导图（默认列表） */
  const [mindmapTurns, setMindmapTurns] = useState<Set<string>>(new Set())
  const [selectionMode, setSelectionMode] = useState<SelectionMode>('single')
  const [selectedOrders, setSelectedOrders] = useState<SelectedOrderRef[]>([])
  const [selectedComponents, setSelectedComponents] = useState<SelectedComponentRef[]>([])
  const selectionRef = useRef({ orders: [] as SelectedOrderRef[], components: [] as SelectedComponentRef[] })
  useEffect(() => { selectionRef.current = { orders: selectedOrders, components: selectedComponents } }, [selectedOrders, selectedComponents])
  const [expandedDrafts, setExpandedDrafts] = useState<Set<string>>(new Set())
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null)
  const [customerSearch, setCustomerSearch] = useState('')
  const [voice, setVoice] = useState<VoiceSettings>(DEFAULT_VOICE_SETTINGS)
  const [showVoiceSettings, setShowVoiceSettings] = useState(false)
  const [showBriefing, setShowBriefing] = useState(false)
  const [showAttachMenu, setShowAttachMenu] = useState(false)
  const [showAuditLogs, setShowAuditLogs] = useState(false)
  const [auditLogs, setAuditLogs] = useState<AiActionLogRow[]>([])
  const [auditLoading, setAuditLoading] = useState(false)
  const [auditMissingMigration, setAuditMissingMigration] = useState(false)
  const [privacyAcked, setPrivacyAcked] = useState(false)
  const [listening, setListening] = useState(false)
  const [recording, setRecording] = useState(false)
  const [transcribing, setTranscribing] = useState(false)
  const [uploadingFile, setUploadingFile] = useState(false)
  const [interim, setInterim] = useState('')
  const [speaking, setSpeaking] = useState(false)
  const [hint, setHint] = useState<string | null>(null)
  const [holdCancel, setHoldCancel] = useState(false)
  const [holdKeyboardMode, setHoldKeyboardMode] = useState(false)

  const hydratedRef = useRef(false)
  const lastFilterRef = useRef<OrderQueryFilter | null>(null)
  const lastOrdersRef = useRef<LastOrderRef[]>([])
  const activeDraftRef = useRef<SmartParseResult | null>(null)
  const pendingFilesRef = useRef<Map<string, File>>(new Map())
  const bottomRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const cameraInputRef = useRef<HTMLInputElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const recordTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const startedRef = useRef(0)
  const holdStartYRef = useRef<number | null>(null)
  const holdCancelRef = useRef(false)
  const voiceRef = useRef(voice)
  const turnsRef = useRef(turns)

  useEffect(() => {
    voiceRef.current = voice
  }, [voice])

  useEffect(() => {
    turnsRef.current = turns
    const pendingDraftTurn = [...turns]
      .reverse()
      .find((t) => t.reply.draft && canConfirm(t.confirmState))
    activeDraftRef.current = pendingDraftTurn?.reply.draft ?? null
  }, [turns])

  useEffect(() => {
    try {
      // 清理早期未按账号隔离的旧键，避免同设备切账号看到他人财务查询历史
      localStorage.removeItem(MOBILE_CHAT_HISTORY_KEY)
      const hist = parseChatHistory<Turn>(localStorage.getItem(historyKey))
      // 历史里未完成的确认一律降为待确认，避免误以为已保存
      const restored = hist.map((t) => ({
        ...t,
        confirmState: t.confirmState === 'saving' ? ('pending' as ConfirmState) : t.confirmState,
      }))
      const lastWithFilter = [...restored].reverse().find((t) => t.reply.orderFilter)
      if (lastWithFilter?.reply.orderFilter) {
        lastFilterRef.current = lastWithFilter.reply.orderFilter
      }
      const lastWithOrders = [...restored].reverse().find((t) => t.reply.orders?.length > 0)
      if (lastWithOrders?.reply.orders?.length) {
        lastOrdersRef.current = lastWithOrders.reply.orders.map((o) => ({
          id: o.id,
          code: o.code,
          title: o.title,
          customerName: o.customerName,
        }))
      }
      startTransition(() => setTurns(restored))
      const raw = localStorage.getItem(VOICE_SETTINGS_STORAGE_KEY)
      if (raw) startTransition(() => setVoice(parseVoiceSettings(JSON.parse(raw))))
      if (localStorage.getItem(VOICE_PRIVACY_ACK_STORAGE_KEY) === '1') {
        startTransition(() => setPrivacyAcked(true))
      }
    } catch {
      /* 本机历史不可用则从空开始 */
    } finally {
      hydratedRef.current = true
    }
  }, [historyKey])

  useEffect(() => {
    if (hydratedRef.current) {
      try {
        localStorage.setItem(historyKey, JSON.stringify(trimChatHistory(turns)))
      } catch {
        /* 忽略 */
      }
    }
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [historyKey, turns, loading, uploadingFile])

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 112)}px`
  }, [text])

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop()
      if (recorderRef.current?.state === 'recording') recorderRef.current.stop()
      if (recordTimerRef.current) clearTimeout(recordTimerRef.current)
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel()
      }
    }
  }, [])

  function updateVoice(patch: Partial<VoiceSettings>) {
    setVoice((v) => {
      const next = parseVoiceSettings({ ...v, ...patch })
      try {
        localStorage.setItem(VOICE_SETTINGS_STORAGE_KEY, JSON.stringify(next))
      } catch {
        /* 存不了不影响本次使用 */
      }
      return next
    })
  }

  function stopSpeaking() {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel()
    }
    setSpeaking(false)
  }

  function speakText(content: string, force = false) {
    if ((!force && !voiceRef.current.ttsEnabled) || typeof window === 'undefined') return
    if (!('speechSynthesis' in window)) return
    const clean = content.trim()
    if (!clean) return
    window.speechSynthesis.cancel()
    const utter = new SpeechSynthesisUtterance(clean)
    utter.lang = 'zh-CN'
    utter.rate = voiceRef.current.ttsRate
    utter.onstart = () => setSpeaking(true)
    utter.onend = () => setSpeaking(false)
    utter.onerror = () => setSpeaking(false)
    window.speechSynthesis.speak(utter)
  }

  function buildReplySpeech(reply: AssistantReply): string {
    return [reply.message, ...reply.summaryLines.slice(0, 3)].filter(Boolean).join('。')
  }

  function openDraftInFullForm(draft: SmartParseResult) {
    try {
      sessionStorage.setItem(AI_ORDER_DRAFT_STORAGE_KEY, JSON.stringify(draft))
    } catch {
      /* sessionStorage 不可用时仍跳新建订单页 */
    }
    router.push(MOBILE_DRAFT_EDIT_HREF)
  }

  function mutateDraft(turnId: string, updater: (draft: SmartParseResult) => SmartParseResult) {
    setTurns((ts) =>
      ts.map((t) => {
        if (t.id !== turnId || !t.reply.draft || !canConfirm(t.confirmState)) return t
        const nextDraft = updater(structuredClone(t.reply.draft))
        return {
          ...t,
          idempotencyKey: newKey(),
          confirmState: 'pending',
          confirmErrors: [],
          reply: { ...t.reply, draft: nextDraft },
        }
      }),
    )
  }

  function clearHistory() {
    const hasPending = turns.some(
      (t) =>
        (t.reply.draft || t.reply.actionProposal || t.invoicePreview) &&
        canConfirm(t.confirmState),
    )
    if (hasPending && !window.confirm('还有未确认的操作/草稿，清空对话将丢弃，确定清空吗？')) {
      return
    }
    stopSpeaking()
    setTurns([])
    setExpandedOrders(new Set())
    setExpandedDrafts(new Set())
    setEditingDraftId(null)
    setError(null)
    setHint(null)
    lastFilterRef.current = null
    lastOrdersRef.current = []
    activeDraftRef.current = null
    pendingFilesRef.current.clear()
    try {
      localStorage.removeItem(historyKey)
    } catch {
      /* 忽略 */
    }
  }

  function resetPrivacyAck() {
    try {
      localStorage.removeItem(VOICE_PRIVACY_ACK_STORAGE_KEY)
    } catch {
      /* 忽略 */
    }
    setPrivacyAcked(false)
    setHint('已重置方案B隐私确认，下次录音将重新提示。')
  }

  async function toggleAuditLogs() {
    const nextOpen = !showAuditLogs
    setShowAuditLogs(nextOpen)
    if (!nextOpen) return
    setAuditLoading(true)
    try {
      const res = await listMyAiActionLogs(20)
      setAuditLogs(res.logs)
      setAuditMissingMigration(res.migrationMissing)
    } catch {
      setHint('加载最近操作记录失败。')
    } finally {
      setAuditLoading(false)
    }
  }

  async function readAssistantReply(res: Response): Promise<AssistantReply> {
    const ctype = res.headers.get('content-type') ?? ''
    if (!ctype.includes('text/event-stream') || !res.body) {
      const j = await res.json().catch(() => null)
      if (!res.ok || !j?.ok) throw new Error(j?.error ?? '请求失败')
      return j.reply as AssistantReply
    }

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    let finalReply: AssistantReply | null = null
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      const { events, rest } = parseSseChunk(buf)
      buf = rest
      for (const ev of events) {
        const parsed = JSON.parse(ev.data) as Record<string, unknown>
        if (ev.event === 'stage' && typeof parsed.label === 'string') {
          setStageLabel(parsed.label)
        } else if (ev.event === 'done' && parsed.ok && parsed.reply) {
          finalReply = parsed.reply as AssistantReply
        } else if (ev.event === 'error') {
          throw new Error(typeof parsed.error === 'string' ? parsed.error : '请求失败')
        }
      }
    }
    if (!finalReply) throw new Error('未收到助手回复')
    return finalReply
  }

  async function ask(question: string) {
    const q = question.trim()
    if (!q || loading) return
    setLoading(true)
    setStageLabel('正在连接助手…')
    setError(null)
    setHint(null)
    setShowBriefing(false)
    setShowAttachMenu(false)
    setText('')
    const payload = JSON.stringify({
      text: q,
      context: {
        lastOrderFilter: lastFilterRef.current,
        lastOrders: lastOrdersRef.current?.slice(0, 20),
        activeDraft: activeDraftRef.current,
        pendingPlan: turnsRef.current[turnsRef.current.length - 1]?.reply.clarification?.plan ?? null,
        pendingPlanText:
          turnsRef.current[turnsRef.current.length - 1]?.reply.clarification?.originalText ?? null,
        orderDialogue: turnsRef.current[turnsRef.current.length - 1]?.reply.orderDialogue ?? null,
        selectedOrders: selectionRef.current.orders,
        selectedComponents: selectionRef.current.components,
      },
    })
    async function requestAssistant(stream: boolean): Promise<AssistantReply> {
      const controller = new AbortController()
      const timer = window.setTimeout(() => controller.abort(), 90_000)
      try {
        const res = await fetch(stream ? '/api/dashboard-assistant?stream=1' : '/api/dashboard-assistant', {
          method: 'POST',
          credentials: 'same-origin',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            Accept: stream ? 'text/event-stream' : 'application/json',
          },
          body: payload,
        })
        if (!res.ok) {
          const j = await res.json().catch(() => null)
          const err = new Error(assistantErrorMessage(res.status, j?.error, j?.requestId)) as Error & { status?: number }
          err.status = res.status
          throw err
        }
        return await readAssistantReply(res)
      } finally {
        window.clearTimeout(timer)
      }
    }
    try {
      let reply: AssistantReply
      try {
        reply = await requestAssistant(true)
      } catch (e) {
        const status = (e as { status?: number })?.status ?? null
        if (!shouldFallbackFromStream(status)) throw e
        // 局域网 HTTP 下 SSE 长连接易被代理/浏览器中断：自动降级普通 JSON 重试一次
        setStageLabel('流式连接中断，正在普通模式重试…')
        reply = await requestAssistant(false)
      }
      if (reply.orderFilter) lastFilterRef.current = reply.orderFilter
      if (reply.orders?.length > 0) {
        lastOrdersRef.current = reply.orders.map((o) => ({
          id: o.id,
          code: o.code,
          title: o.title,
          customerName: o.customerName,
        }))
      }
      setTurns((ts) => {
        const baseTurns =
          reply.intent === 'patch_order_draft' && reply.draft
            ? ts.map((t) =>
                t.reply.draft && canConfirm(t.confirmState)
                  ? { ...t, confirmState: 'rejected' as ConfirmState }
                  : t,
              )
            : ts
        return trimChatHistory([
          ...baseTurns,
          {
            id: newKey(),
            question: q,
            reply,
            confirmState: 'pending' as ConfirmState,
            idempotencyKey: newKey(),
            receipt: null,
            actionReceipt: null,
            confirmErrors: [],
          },
        ])
      })
      speakText(buildReplySpeech(reply))
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : assistantErrorMessage(null))
      setText(q)
    } finally {
      setLoading(false)
      setStageLabel(null)
    }
  }

  async function handleFileUpload(fileList: FileList | null) {
    const files = fileList ? [...fileList] : []
    if (files.length === 0 || uploadingFile) return
    setShowAttachMenu(false)
    const hasImage = files.some((f) => isInvoiceImageFileName(f.name))
    if (hasImage && !window.confirm(INVOICE_IMAGE_PRIVACY_NOTICE)) return

    setUploadingFile(true)
    setError(null)
    setHint('正在上传并解析文件…')
    try {
      const form = new FormData()
      form.set('mode', 'preview')
      if (hasImage) form.set('aiPrivacyAck', '1')
      if (text.trim()) form.set('contextText', text.trim())
      for (const f of files) form.append('files', f)
      const res = await fetch('/api/dashboard-assistant/import', { method: 'POST', body: form })
      const j = await res.json().catch(() => null)
      if (!res.ok || !j?.ok) {
        setError(typeof j?.error === 'string' ? j.error : '文件解析失败，未写入任何数据。')
        return
      }
      const previews = (j.previews ?? []) as ImportPreviewItem[]
      const newTurns: Turn[] = []
      previews.forEach((pv, idx) => {
        const turnId = newKey()
        const srcFile = files[idx] ?? files[0]
        if (pv.route === 'order_draft' && pv.draft) {
          newTurns.push({
            id: turnId,
            question: `上传文件：${pv.fileName}`,
            reply: emptyAssistantReply(pv.message, {
              intent: 'create_order',
              draft: pv.draft,
              warnings: pv.warnings,
            }),
            confirmState: 'pending',
            idempotencyKey: newKey(),
            receipt: null,
            confirmErrors: [],
          })
        } else if ((pv.route === 'invoice' && pv.invoice) || (pv.route === 'order_file' && pv.orderFile)) {
          if (srcFile) pendingFilesRef.current.set(turnId, srcFile)
          newTurns.push({
            id: turnId,
            question: pv.route === 'order_file' ? `上传文稿：${pv.fileName}` : `上传发票：${pv.fileName}`,
            reply: emptyAssistantReply(pv.message, {
              intent: 'invoice_query',
              warnings: pv.warnings,
            }),
            confirmState: 'pending',
            idempotencyKey: newKey(),
            receipt: null,
            invoicePreview: pv,
            confirmErrors: [],
          })
        } else {
          newTurns.push({
            id: turnId,
            question: `上传文件：${pv.fileName}`,
            reply: emptyAssistantReply(pv.message, {
              links: pv.route === 'table' ? [{ href: '/', label: '去桌面完整版导入表格' }] : [],
              warnings: pv.warnings,
            }),
            confirmState: 'pending',
            idempotencyKey: newKey(),
            receipt: null,
            confirmErrors: [],
          })
        }
      })
      if (newTurns.length > 0) {
        setTurns((ts) => trimChatHistory([...ts, ...newTurns]))
        setHint('文件解析完成，请核对下方卡片。')
      }
    } catch {
      setError('文件上传失败，请检查连接后重试。')
    } finally {
      setUploadingFile(false)
    }
  }

  async function confirmInvoiceTurn(turn: Turn) {
    const pv = turn.invoicePreview
    const inv = pv?.invoice
    const orderFile = pv?.orderFile
    const file = pendingFilesRef.current.get(turn.id)
    if (!pv || (!inv && !orderFile) || !canConfirm(turn.confirmState)) return
    if (!file) {
      setTurns((ts) =>
        ts.map((t) =>
          t.id === turn.id
            ? { ...t, confirmState: 'failed', confirmErrors: ['页面刷新后原文件已失效，请重新拍照或选择文件上传'] }
            : t,
        ),
      )
      return
    }
    setTurns((ts) =>
      ts.map((t) =>
        t.id === turn.id
          ? { ...t, confirmState: nextConfirmState(t.confirmState, 'allow'), confirmErrors: [] }
          : t,
      ),
    )
    try {
      const form = new FormData()
      form.set('mode', 'confirm')
      form.append('files', file)
      form.set(
        'items',
        JSON.stringify([
          orderFile
            ? {
                sha256: pv.sha256,
                action: 'order_file',
                orderId: orderFile.orderId,
                componentId: orderFile.componentId,
                category: orderFile.category,
              }
            : {
                sha256: pv.sha256,
                action: 'invoice',
                buyerTitleAck: true,
                aiPrivacyAck: inv!.extractionEngine === 'ai_image',
                invoiceParsed: inv!.parsed ?? undefined,
              },
        ]),
      )
      const res = await fetch('/api/dashboard-assistant/import', { method: 'POST', body: form })
      const j = await res.json().catch(() => null)
      const item = Array.isArray(j?.results) ? j.results[0] : null
      if (!res.ok || !j?.ok || !item?.ok) {
        const msg =
          typeof item?.message === 'string'
            ? item.message
            : typeof j?.error === 'string'
              ? j.error
              : '发票入队失败'
        setTurns((ts) =>
          ts.map((t) =>
            t.id === turn.id ? { ...t, confirmState: 'failed', confirmErrors: [msg] } : t,
          ),
        )
        return
      }
      pendingFilesRef.current.delete(turn.id)
      setTurns((ts) =>
        ts.map((t) =>
          t.id === turn.id
            ? { ...t, confirmState: 'saved', invoiceReceipt: item.message }
            : t,
        ),
      )
      speakText(orderFile ? '文稿已写入订单' : '进项发票已加入待确认队列')
    } catch {
      setTurns((ts) =>
        ts.map((t) =>
          t.id === turn.id
            ? { ...t, confirmState: 'failed', confirmErrors: ['提交失败，请检查网络后重试'] }
            : t,
        ),
      )
    }
  }

  async function allow(turn: Turn) {
    if (!turn.reply.draft || !canConfirm(turn.confirmState)) return
    setTurns((ts) =>
      ts.map((t) =>
        t.id === turn.id
          ? { ...t, confirmState: nextConfirmState(t.confirmState, 'allow'), confirmErrors: [] }
          : t,
      ),
    )
    try {
      const r = await confirmMobileOrderDraft(turn.reply.draft, turn.idempotencyKey)
      setTurns((ts) =>
        ts.map((t) =>
          t.id !== turn.id
            ? t
            : r.ok
              ? {
                  ...t,
                  confirmState: 'saved' as ConfirmState,
                  receipt: { orderId: r.orderId, orderCode: r.orderCode },
                }
              : { ...t, confirmState: 'failed' as ConfirmState, confirmErrors: r.errors },
        ),
      )
      if (r.ok) {
        setEditingDraftId(null)
        speakText(`订单已保存，单号 ${r.orderCode}`)
      }
    } catch {
      setTurns((ts) =>
        ts.map((t) =>
          t.id === turn.id
            ? {
                ...t,
                confirmState: 'failed' as ConfirmState,
                confirmErrors: ['保存请求失败，可重试（不会重复建单）'],
              }
            : t,
        ),
      )
    }
  }

  async function allowAction(turn: Turn) {
    const proposal = turn.reply.actionProposal
    if (!proposal || !canConfirm(turn.confirmState)) return
    setTurns((ts) =>
      ts.map((t) =>
        t.id === turn.id
          ? { ...t, confirmState: nextConfirmState(t.confirmState, 'allow'), confirmErrors: [] }
          : t,
      ),
    )
    try {
      const r = await executeMobileAction(proposal, turn.idempotencyKey)
      setTurns((ts) =>
        ts.map((t) =>
          t.id !== turn.id
            ? t
            : r.ok
              ? { ...t, confirmState: 'saved' as ConfirmState, actionReceipt: r.receipt }
              : { ...t, confirmState: 'failed' as ConfirmState, confirmErrors: r.errors },
        ),
      )
      if (r.ok) speakText(r.receipt.summary)
    } catch {
      setTurns((ts) =>
        ts.map((t) =>
          t.id === turn.id
            ? {
                ...t,
                confirmState: 'failed' as ConfirmState,
                confirmErrors: ['执行请求失败，可重试（不会重复提交）'],
              }
            : t,
        ),
      )
    }
  }

  function reject(turn: Turn) {
    pendingFilesRef.current.delete(turn.id)
    setTurns((ts) =>
      ts.map((t) =>
        t.id === turn.id ? { ...t, confirmState: nextConfirmState(t.confirmState, 'reject') } : t,
      ),
    )
  }

  function handleTranscript(raw: string) {
    if (holdCancelRef.current) {
      holdCancelRef.current = false
      setHoldCancel(false)
      setHint('已上滑取消本次语音。')
      return
    }
    const t = cleanTranscript(raw)
    if (!t) return
    if (voiceRef.current.voiceConfirmEnabled) {
      const intent = detectVoiceConfirmIntent(t)
      const last = turnsRef.current[turnsRef.current.length - 1]
      if (intent && last && canConfirm(last.confirmState)) {
        if (last.reply.draft) {
          if (intent === 'confirm') {
            const card = buildDraftCard(last.reply.draft)
            if (card.missing.length === 0) {
              void allow(last)
              setHint('已语音触发允许保存。')
            } else {
              setHint('草稿尚有缺失项，请行内补齐或点「带草稿去完整版补齐」。')
            }
          } else {
            reject(last)
            setHint('已语音取消草稿确认，草稿未保存。')
          }
          return
        }
        if (last.reply.actionProposal) {
          if (intent === 'confirm') {
            if (last.reply.actionProposal.missing.length === 0) {
              void allowAction(last)
              setHint('已语音触发允许执行。')
            } else {
              setHint('操作要素尚不完整，无法执行。')
            }
          } else {
            reject(last)
            setHint('已语音取消操作。')
          }
          return
        }
      }
    }
    if (voiceRef.current.autoSendOnStop && !loading) {
      void ask(t)
      return
    }
    setText((prev) => (prev.trim() ? `${prev.trim()} ${t}` : t))
    setHint('转写已填入输入框，核对后点发送。')
  }

  function ensureSchemeBPrivacyAck(): boolean {
    if (privacyAcked) return true
    if (!window.confirm(VOICE_PRIVACY_NOTICE)) return false
    setPrivacyAcked(true)
    try {
      localStorage.setItem(VOICE_PRIVACY_ACK_STORAGE_KEY, '1')
    } catch {
      /* 忽略 */
    }
    return true
  }

  function startVoiceCapture() {
    if (transcribing || loading) return
    setHint(null)
    if (typeof window !== 'undefined' && !window.isSecureContext) {
      setHint(browserSpeechFallbackHint('insecure'))
      return
    }
    if (voiceRef.current.scheme === 'browser') {
      const Ctor = speechCtor()
      if (!Ctor) {
        setHint(browserSpeechFallbackHint('unsupported'))
        return
      }
      const rec = new Ctor()
      rec.lang = 'zh-CN'
      rec.continuous = voiceRef.current.continuous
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
          setHint(browserSpeechFallbackHint('denied'))
        } else if (e.error !== 'aborted' && e.error !== 'no-speech') {
          setHint(`语音识别出错（${e.error}），可重试或切换方案B / 打字输入。`)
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
        setHint(browserSpeechFallbackHint('unsupported'))
      }
      return
    }

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setHint('当前浏览器不支持录音，请切换方案A或打字输入。')
      return
    }
    if (!ensureSchemeBPrivacyAck()) return
    const pickedMime = pickRecorderMimeType(
      typeof MediaRecorder.isTypeSupported === 'function'
        ? (m) => MediaRecorder.isTypeSupported(m)
        : undefined,
    )
    void navigator.mediaDevices
      .getUserMedia({ audio: true })
      .then((stream) => {
        const recorder = pickedMime
          ? new MediaRecorder(stream, { mimeType: pickedMime })
          : new MediaRecorder(stream)
        chunksRef.current = []
        recorder.ondataavailable = (e) => {
          if (e.data.size > 0) chunksRef.current.push(e.data)
        }
        recorder.onstop = () => {
          stream.getTracks().forEach((t) => t.stop())
          if (recordTimerRef.current) clearTimeout(recordTimerRef.current)
          if (holdCancelRef.current) {
            holdCancelRef.current = false
            setHoldCancel(false)
            setHint('已上滑取消本次录音。')
            return
          }
          const mimeType = resolveRecordingMimeType(
            recorder.mimeType,
            chunksRef.current[0]?.type,
            pickedMime,
          )
          const blob = new Blob(chunksRef.current, { type: mimeType })
          const form = new FormData()
          form.set('file', blob, 'recording')
          form.set('privacyAck', '1')
          form.set('durationMs', String(Date.now() - startedRef.current))
          setTranscribing(true)
          setHint('正在转写语音…')
          void fetch('/api/dashboard-assistant/transcribe', { method: 'POST', body: form })
            .then((r) => r.json().catch(() => null))
            .then((j) => {
              if (j?.ok) handleTranscript(String(j.text ?? ''))
              else setHint(typeof j?.error === 'string' ? j.error : '转写失败，请重试或切换方案A。')
            })
            .catch(() => setHint('录音上传失败，请检查连接。'))
            .finally(() => setTranscribing(false))
        }
        recorderRef.current = recorder
        startedRef.current = Date.now()
        recorder.start()
        setRecording(true)
        recordTimerRef.current = setTimeout(() => {
          if (recorder.state === 'recording') {
            recorder.stop()
            setRecording(false)
          }
        }, MAX_RECORDING_MS)
      })
      .catch(() => setHint(browserSpeechFallbackHint('denied')))
  }

  function stopVoiceCapture() {
    if (voiceRef.current.scheme === 'browser') {
      if (listening) {
        recognitionRef.current?.stop()
        setListening(false)
        setInterim('')
      }
    } else if (recording) {
      if (recorderRef.current?.state === 'recording') recorderRef.current.stop()
      setRecording(false)
    }
  }

  function toggleVoice() {
    holdCancelRef.current = false
    setHoldCancel(false)
    if (listening || recording) stopVoiceCapture()
    else startVoiceCapture()
  }

  const filteredCustomers = customerSearch.trim()
    ? customers
        .filter((c) =>
          `${c.name} ${c.code}`.toLowerCase().includes(customerSearch.trim().toLowerCase()),
        )
        .slice(0, 12)
    : customers.slice(0, 12)

  return (
    <div className="mx-auto flex h-dvh w-full max-w-2xl flex-col bg-muted/30">
      <header className="flex items-center justify-between gap-2 border-b bg-background px-3 py-2.5 pt-[max(0.625rem,env(safe-area-inset-top))]">
        <div className="min-w-0">
          <h1 className="truncate text-base font-semibold">AI 一问一答</h1>
          <p className="truncate text-xs text-muted-foreground">
            {username} · 说一句，办一件事；写操作先确认
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {briefingItems.length > 0 && (
            <button
              type="button"
              aria-label="今日晨报待办"
              aria-expanded={showBriefing}
              onClick={() => setShowBriefing((v) => !v)}
              className={`relative flex h-8 items-center gap-1 rounded-md border px-2 text-xs ${
                showBriefing ? 'border-primary bg-primary/10 text-primary' : ''
              }`}
              title="今日晨报待办"
            >
              <Bell className="h-3.5 w-3.5" />
              <span className="tabular-nums font-medium">{briefingItems.length}</span>
            </button>
          )}
          <button
            type="button"
            aria-label="最近操作记录"
            aria-expanded={showAuditLogs}
            onClick={() => void toggleAuditLogs()}
            className={`flex h-8 w-8 items-center justify-center rounded-md border ${
              showAuditLogs ? 'border-primary bg-primary/10 text-primary' : ''
            }`}
            title="最近 AI 操作记录"
          >
            <History className="h-4 w-4" />
          </button>
          {speaking && (
            <button
              type="button"
              aria-label="停止语音播报"
              onClick={stopSpeaking}
              className="flex h-8 w-8 items-center justify-center rounded-md border text-primary"
              title="停止播报"
            >
              <VolumeX className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            aria-label="语音设置"
            aria-expanded={showVoiceSettings}
            onClick={() => setShowVoiceSettings((v) => !v)}
            className={`flex h-8 w-8 items-center justify-center rounded-md border ${
              showVoiceSettings ? 'border-primary bg-primary/10 text-primary' : ''
            }`}
            title="语音设置"
          >
            <Settings2 className="h-4 w-4" />
          </button>
          {turns.length > 0 && (
            <button
              type="button"
              aria-label="清空对话"
              onClick={clearHistory}
              className="flex h-8 w-8 items-center justify-center rounded-md border"
              title="清空对话"
            >
              <RotateCcw className="h-4 w-4" />
            </button>
          )}
          <Link href="/" className="flex h-8 items-center gap-1 rounded-md border px-2 text-xs">
            <Monitor className="h-3.5 w-3.5" /> 完整版
          </Link>
        </div>
      </header>
      <div className="flex flex-wrap items-center gap-1.5 border-b px-3 py-2 text-xs">
        <span className="font-medium">选中模式</span>
        {(['single','multi'] as const).map((m) => (
          <button key={m} type="button" onClick={() => setSelectionMode(m)}
            className={`rounded-full border px-2.5 py-1 ${selectionMode === m ? 'border-primary bg-primary font-semibold text-primary-foreground' : 'text-muted-foreground'}`}>
            {m === 'single' ? '单选' : '多选'}
          </button>
        ))}
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {selectionScopeLabel(selectedOrders, selectedComponents) || '点订单卡片选中点亮，展开后可点选配件'}
        </span>
        {(selectedOrders.length > 0 || selectedComponents.length > 0) && (
          <button type="button" className="underline" onClick={() => { setSelectedOrders([]); setSelectedComponents([]) }}>清空</button>
        )}
      </div>

      {showAuditLogs && (
        <section
          aria-label="最近 AI 操作记录"
          className="max-h-64 space-y-2 overflow-y-auto border-b bg-background px-3 py-2.5 text-xs"
        >
          <div className="flex items-center justify-between">
            <span className="font-medium">我最近的 AI 授权操作记录</span>
            <button type="button" onClick={() => setShowAuditLogs(false)} className="text-muted-foreground">
              收起
            </button>
          </div>
          {auditLoading ? (
            <p className="flex items-center gap-1.5 text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> 正在读取审计日志…
            </p>
          ) : auditMissingMigration ? (
            <p className="text-muted-foreground">
              审计表尚未初始化（部署时请运行 <code className="underline">pnpm db:migrate</code> 执行 0038 迁移）。
            </p>
          ) : auditLogs.length === 0 ? (
            <p className="text-muted-foreground">暂无已执行的 AI 写操作记录。</p>
          ) : (
            <div className="space-y-1.5">
              {auditLogs.map((log) => (
                <div key={log.id} className="flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5">
                  <div className="min-w-0">
                    <p className="truncate font-medium">
                      {log.status === 'succeeded' ? '✅' : log.status === 'failed' ? '❌' : '⏳'}{' '}
                      {ACTION_TYPE_LABELS[log.actionType] ?? log.actionType}
                      {log.targetLabel ? ` · ${log.targetLabel}` : ''}
                    </p>
                    <p className="truncate text-[11px] text-muted-foreground">
                      {log.result?.summary ?? log.errorMessage ?? '处理中'} · {log.createdAt.slice(0, 16).replace('T', ' ')}
                    </p>
                  </div>
                  {log.result?.href && (
                    <Link href={log.result.href} className="shrink-0 underline">
                      详情
                    </Link>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {showBriefing && briefingItems.length > 0 && (
        <section
          aria-label="今日晨报"
          className="space-y-2 border-b bg-background px-3 py-2.5 text-xs"
        >
          <div className="flex items-center justify-between">
            <span className="font-medium">今日待办晨报{briefing?.date ? `（${briefing.date}）` : ''}</span>
            <button type="button" onClick={() => setShowBriefing(false)} className="text-muted-foreground">
              收起
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {briefingItems.map((it) => (
              <button
                key={it.key}
                type="button"
                onClick={() => void ask(it.prompt)}
                className={`rounded-full border px-2.5 py-1 text-xs font-medium ${TONE_CLASS[it.tone]}`}
              >
                {it.label}
              </button>
            ))}
          </div>
        </section>
      )}

      {showVoiceSettings && (
        <section
          aria-label="语音设置"
          className="space-y-2.5 border-b bg-background px-3 py-3 text-xs"
        >
          <div className="grid grid-cols-2 gap-2">
            {(Object.keys(VOICE_SCHEME_INFO) as VoiceScheme[]).map((scheme) => (
              <button
                key={scheme}
                type="button"
                aria-pressed={voice.scheme === scheme}
                onClick={() => updateVoice({ scheme })}
                className={`rounded-lg border p-2 text-left transition ${
                  voice.scheme === scheme
                    ? 'border-primary bg-primary/5 ring-1 ring-primary/40'
                    : 'bg-background'
                }`}
              >
                <p className="font-medium">{VOICE_SCHEME_INFO[scheme].label}</p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {scheme === 'browser' ? '免费即时 · 依赖浏览器' : '模型转写 · 专业词更准'}
                </p>
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={voice.holdToTalk}
                onChange={(e) => {
                  setHoldKeyboardMode(false)
                  updateVoice({ holdToTalk: e.target.checked })
                }}
              />
              按住说话（上滑取消）
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={voice.autoSendOnStop}
                onChange={(e) => updateVoice({ autoSendOnStop: e.target.checked })}
              />
              转写后自动发送
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={voice.ttsEnabled}
                onChange={(e) => updateVoice({ ttsEnabled: e.target.checked })}
              />
              播报结果
            </label>
            <label className="flex items-center gap-1.5">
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
                className="w-20"
              />
              <span className="tabular-nums text-muted-foreground">{voice.ttsRate.toFixed(1)}x</span>
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={voice.continuous}
                disabled={voice.scheme !== 'browser'}
                onChange={(e) => updateVoice({ continuous: e.target.checked })}
              />
              连续识别(A)
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={voice.voiceConfirmEnabled}
                onChange={(e) => updateVoice({ voiceConfirmEnabled: e.target.checked })}
              />
              语音说“确认/取消”
            </label>
          </div>
          {voice.scheme === 'model' && privacyAcked && (
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span>已记住方案B录音上传隐私确认（服务端不保存录音）</span>
              <button type="button" onClick={resetPrivacyAck} className="underline">
                重置确认
              </button>
            </div>
          )}
        </section>
      )}

      <main className="flex-1 space-y-4 overflow-y-auto px-3 py-4">
        {turns.length === 0 && (
          <div className="space-y-4 pt-4">
            {briefingItems.length > 0 && (
              <div className="space-y-2 rounded-2xl border bg-background p-3">
                <p className="text-xs font-medium text-muted-foreground">
                  今日晨报待办{briefing?.date ? ` · ${briefing.date}` : ''}（点击直接提问）
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {briefingItems.map((it) => (
                    <button
                      key={it.key}
                      type="button"
                      onClick={() => void ask(it.prompt)}
                      className={`rounded-full border px-2.5 py-1 text-xs font-medium ${TONE_CLASS[it.tone]}`}
                    >
                      {it.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="space-y-3 pt-2 text-center">
              <p className="text-sm text-muted-foreground">
                例如：「生成一个美国客人示例，500 套，63×88 卡牌」
                <br />
                {isAdmin
                  ? '支持多轮改草稿、拍发票入账、查利润估价、推状态、发一批货。'
                  : '支持多轮改草稿、上传合同建单、查订单、推状态、登记发货。'}
              </p>
              <div className="flex flex-wrap justify-center gap-2">
                {chips.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => void ask(c)}
                    className="rounded-full border bg-background px-3 py-1.5 text-xs"
                  >
                    {c}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
        {turns.map((turn) => {
          const draft = turn.reply.draft
          const card = draft ? buildDraftCard(draft) : null
          const proposal = turn.reply.actionProposal
          const invPv = turn.invoicePreview
          const isOpen = expandedDrafts.has(turn.id)
          const isEditing = editingDraftId === turn.id && canConfirm(turn.confirmState)
          return (
            <div key={turn.id} className="space-y-2">
              <div className="flex justify-end">
                <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-primary px-3 py-2 text-sm text-primary-foreground">
                  {turn.question}
                </div>
              </div>
              <div className="flex justify-start">
                <div className="w-full max-w-[92%] space-y-2 rounded-2xl rounded-bl-sm border bg-background px-3 py-2 text-sm">
                  <div className="flex items-start justify-between gap-2">
                    <p className="min-w-0 flex-1">{turn.reply.message}</p>
                    <button
                      type="button"
                      aria-label="朗读此条回复"
                      onClick={() => speakText(buildReplySpeech(turn.reply), true)}
                      className="mt-0.5 shrink-0 text-muted-foreground hover:text-foreground"
                      title="朗读回复"
                    >
                      <Volume2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  {turn.reply.filterLabels.length > 0 && (
                    <p className="text-xs text-muted-foreground">
                      筛选：{turn.reply.filterLabels.join(' · ')}
                    </p>
                  )}
                  {turn.reply.summaryLines.map((l) => (
                    <p key={l} className="text-sm">
                      {l}
                    </p>
                  ))}
                  {turn.reply.orders.length > 0 && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setMindmapTurns((s) => {
                            const n = new Set(s)
                            n.delete(turn.id)
                            return n
                          })
                        }
                        className={`flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs ${
                          mindmapTurns.has(turn.id)
                            ? 'text-muted-foreground'
                            : 'border-primary bg-primary font-semibold text-primary-foreground'
                        }`}
                      >
                        <List className="h-3.5 w-3.5" /> 列表
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setMindmapTurns((s) => new Set(s).add(turn.id))
                        }
                        className={`flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs ${
                          mindmapTurns.has(turn.id)
                            ? 'border-primary bg-primary font-semibold text-primary-foreground'
                            : 'text-muted-foreground'
                        }`}
                      >
                        <Network className="h-3.5 w-3.5" /> 思维导图
                      </button>
                      {turn.reply.orderTotal > turn.reply.orders.length && (
                        <span className="text-[11px] text-muted-foreground">
                          共 {turn.reply.orderTotal} 个，先显示 {turn.reply.orders.length} 个
                        </span>
                      )}
                    </div>
                  )}
                  {turn.reply.orders.length > 0 && mindmapTurns.has(turn.id) && (
                    <OrderMindmap
                      orders={turn.reply.orders.map(assistantCardToMindmapOrder)}
                      centerTitle={
                        turn.reply.filterLabels.length > 0
                          ? turn.reply.filterLabels.join(' · ')
                          : '查询结果'
                      }
                      centerSub={`助手查询 · ${turn.reply.orderTotal || turn.reply.orders.length} 个订单`}
                      height={440}
                      selectedOrderIds={selectedOrders.map((o) => o.id)}
                      onToggleOrderSelect={(order) => setSelectedOrders((list) => toggleByKey(list, { id: order.id, code: order.code, title: order.title, customerName: order.customerName }, orderKey, selectionMode))}
                      onAskOrder={(order) => {
                        setText(`查看订单 ${order.code}（${order.title}）的当前进度与风险`)
                      }}
                    />
                  )}
                  {!mindmapTurns.has(turn.id) &&
                    turn.reply.orders.map((o) => (
                    <div key={o.id} className={`rounded-lg border px-3 py-2 text-left ${selectedOrders.some((x) => x.id === o.id) ? 'border-primary bg-primary/10 ring-2 ring-primary' : ''}`}>
                      <button
                        type="button"
                        aria-pressed={selectedOrders.some((x) => x.id === o.id)}
                        onClick={() => {
                          setSelectedOrders((list) => toggleByKey(list, { id: o.id, code: o.code, title: o.title, customerName: o.customerName }, orderKey, selectionMode))
                          setExpandedOrders((s) => {
                            const n = new Set(s)
                            if (n.has(o.id)) n.delete(o.id)
                            else n.add(o.id)
                            return n
                          })
                        }}
                        className="block w-full text-left"
                      >
                        <span className="flex items-center justify-between">
                          <span className="font-medium">
                            {selectedOrders.some((x) => x.id === o.id) ? '✓ 已选 · ' : ''}{o.code} · {o.title}
                          </span>
                          <ChevronDown className="h-4 w-4 text-muted-foreground" />
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {o.customerName} · {o.statusLabel} · {o.shippedSets}/{o.totalSets} 套
                        </span>
                      </button>
                      {expandedOrders.has(o.id) && (
                        <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs">
                          <span>预计出货 {o.expectedShipDate ?? '未填'}</span>
                          <button
                            type="button"
                            onClick={() => void ask(`查 ${o.code} 详情`)}
                            className="underline text-primary"
                          >
                            在对话中看全貌
                          </button>
                          <Link href={o.href} className="underline">
                            打开订单详情
                          </Link>
                          {(o.components ?? []).length > 0 && (
                            <span className="flex w-full flex-wrap gap-1.5 pt-1">
                              {(o.components ?? []).map((c) => {
                                const ref = { orderId: o.id, orderCode: o.code, componentId: c.id, productName: c.productName, label: c.label }
                                const on = selectedComponents.some((x) => componentKey(x) === componentKey(ref))
                                return (
                                  <button key={c.id} type="button" aria-pressed={on}
                                    onClick={() => setSelectedComponents((list) => toggleByKey(list, ref, componentKey, selectionMode))}
                                    className={`rounded-full border px-2 py-1 ${on ? 'border-primary bg-primary font-semibold text-primary-foreground' : 'text-muted-foreground'}`}>
                                    {on ? '✓ ' : ''}{c.productName ? `${c.productName} · ` : ''}{c.label}
                                  </button>
                                )
                              })}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                  {card && draft && (
                    <div className="space-y-2 rounded-lg border px-3 py-2">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-medium">订单信息</p>
                        {canConfirm(turn.confirmState) && (
                          <button
                            type="button"
                            onClick={() => {
                              setCustomerSearch('')
                              setEditingDraftId(isEditing ? null : turn.id)
                            }}
                            className="flex items-center gap-1 rounded border px-2 py-0.5 text-xs text-primary"
                          >
                            <Pencil className="h-3 w-3" />
                            {isEditing ? '收起修改' : !draft.fields.customerId ? '点此选客户/微调' : '行内补齐/修改'}
                          </button>
                        )}
                      </div>
                      <p className="text-xs">
                        客户：{card.customerLabel} · 标题：{card.title} · 共{' '}
                        {card.totalSets.toLocaleString()} 套
                        {card.amountLabel ? ` · 金额 ${card.amountLabel}` : ''}
                        {card.expectedShipDate ? ` · 预计出货 ${card.expectedShipDate}` : ''}
                      </p>
                      {card.products.map((p, i) => (
                        <p key={i} className="text-xs">
                          {p.name} {p.sets > 0 ? `${p.sets.toLocaleString()} 套` : '套数待填写'}
                          {p.components.length ? `（${p.components.join(' + ')}）` : ''}
                        </p>
                      ))}

                      {isEditing && (
                        <div className="space-y-2.5 rounded-lg bg-muted/50 p-2.5 text-xs">
                          <div className="space-y-1">
                            <label className="block font-medium">选择客户</label>
                            <input
                              type="text"
                              value={customerSearch}
                              onChange={(e) => setCustomerSearch(e.target.value)}
                              placeholder="输入客户名或代码筛选…"
                              className="w-full rounded-md border bg-background px-2.5 py-1.5 text-xs"
                            />
                            <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto pt-1">
                              {filteredCustomers.map((c) => (
                                <button
                                  key={c.id}
                                  type="button"
                                  onClick={() => {
                                    mutateDraft(turn.id, (d) => {
                                      d.fields.customerId = c.id
                                      d.fields.customerNameHint = c.name
                                      d.sources.customerId = '行内点选'
                                      return d
                                    })
                                    setCustomerSearch('')
                                  }}
                                  className={`rounded-full border px-2.5 py-1 text-[11px] ${
                                    draft.fields.customerId === c.id
                                      ? 'border-primary bg-primary text-primary-foreground'
                                      : 'bg-background'
                                  }`}
                                >
                                  {c.name} ({c.code})
                                </button>
                              ))}
                              {filteredCustomers.length === 0 && (
                                <span className="text-muted-foreground">无匹配客户</span>
                              )}
                            </div>
                          </div>
                          <div className="grid grid-cols-3 gap-2">
                            <label className="space-y-1">
                              <span className="block text-muted-foreground">套数</span>
                              <input
                                type="number"
                                min={1}
                                value={card.totalSets}
                                onChange={(e) => {
                                  const v = Math.max(1, Math.floor(Number(e.target.value) || 1))
                                  mutateDraft(turn.id, (d) => {
                                    d.fields.sets = v
                                    if (d.products.length === 1) {
                                      d.products[0].sets = v
                                      if (d.product) d.product.sets = v
                                    } else if (d.products.length === 0 && d.product) {
                                      d.product.sets = v
                                    }
                                    d.sources.sets = '行内微调'
                                    return d
                                  })
                                }}
                                className="w-full rounded-md border bg-background px-2 py-1 text-xs"
                              />
                            </label>
                            <label className="space-y-1">
                              <span className="block text-muted-foreground">总金额 ({draft.fields.currency ?? 'USD'})</span>
                              <input
                                type="number"
                                min={0}
                                step="0.01"
                                value={draft.fields.totalAmount ?? ''}
                                placeholder="选填"
                                onChange={(e) => {
                                  const raw = e.target.value.trim()
                                  const n = raw === '' ? null : Number(raw)
                                  mutateDraft(turn.id, (d) => {
                                    d.fields.totalAmount = n !== null && Number.isFinite(n) && n >= 0 ? n : null
                                    d.sources.totalAmount = '行内微调'
                                    return d
                                  })
                                }}
                                className="w-full rounded-md border bg-background px-2 py-1 text-xs"
                              />
                            </label>
                            <label className="space-y-1">
                              <span className="block text-muted-foreground">预计出货</span>
                              <input
                                type="date"
                                value={draft.fields.expectedShipDate ?? ''}
                                onChange={(e) => {
                                  const val = e.target.value || null
                                  mutateDraft(turn.id, (d) => {
                                    d.fields.expectedShipDate = val
                                    d.sources.expectedShipDate = '行内微调'
                                    return d
                                  })
                                }}
                                className="w-full rounded-md border bg-background px-1.5 py-1 text-xs"
                              />
                            </label>
                          </div>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-3 text-xs">
                        <button
                          type="button"
                          className="underline"
                          onClick={() =>
                            setExpandedDrafts((s) => {
                              const n = new Set(s)
                              if (n.has(turn.id)) n.delete(turn.id)
                              else n.add(turn.id)
                              return n
                            })
                          }
                        >
                          {isOpen ? '收起详情' : '查看详情'}
                        </button>
                        <button
                          type="button"
                          className="underline"
                          onClick={() => openDraftInFullForm(draft)}
                        >
                          带草稿去完整版修改
                        </button>
                      </div>
                      {isOpen && (
                        <div className="space-y-1 text-xs text-muted-foreground">
                          {card.poNumber && <p>PO：{card.poNumber}</p>}
                          {card.sources.map((s) => (
                            <p key={s}>来源 {s}</p>
                          ))}
                        </div>
                      )}
                      {card.missing.length > 0 && (
                        <div className="space-y-1 text-xs text-destructive">
                          <p>还缺：{card.missing.join('；')}，请直接说补充内容、点「行内补齐」或去完整版补齐。</p>
                          <button
                            type="button"
                            onClick={() => openDraftInFullForm(draft)}
                            className="rounded-md border border-destructive/40 px-2.5 py-1 text-xs font-medium text-destructive"
                          >
                            带草稿去完整版补齐
                          </button>
                        </div>
                      )}
                      {turn.confirmState === 'saved' && turn.receipt ? (
                        <p className="rounded-md bg-muted px-2 py-1.5 text-xs">
                          ✅ 已保存订单{' '}
                          <Link
                            href={`/orders/${turn.receipt.orderId}`}
                            className="font-medium underline"
                          >
                            {turn.receipt.orderCode}
                          </Link>
                        </p>
                      ) : turn.confirmState === 'rejected' ? (
                        <p className="text-xs text-muted-foreground">已取消，草稿未保存。</p>
                      ) : (
                        <div className="space-y-2 rounded-lg border-2 border-primary/40 px-3 py-2">
                          <p className="flex items-center gap-1 text-xs font-medium">
                            <ShieldCheck className="h-4 w-4 shrink-0" /> 授权确认：将创建订单「
                            {card.title}」{card.totalSets.toLocaleString()} 套
                            {card.amountLabel ? `，金额 ${card.amountLabel}` : ''}
                            。允许后立即保存，不可重复提交。
                          </p>
                          {turn.confirmErrors.map((e) => (
                            <p key={e} className="text-xs text-destructive">
                              {e}
                            </p>
                          ))}
                          <div className="flex gap-2">
                            <button
                              type="button"
                              disabled={!canConfirm(turn.confirmState) || card.missing.length > 0}
                              onClick={() => void allow(turn)}
                              className="flex flex-1 items-center justify-center gap-1 rounded-md bg-primary px-3 py-2.5 font-medium text-primary-foreground disabled:opacity-50"
                            >
                              {turn.confirmState === 'saving' ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : (
                                <Check className="h-4 w-4" />
                              )}{' '}
                              允许
                            </button>
                            <button
                              type="button"
                              disabled={!canConfirm(turn.confirmState)}
                              onClick={() => reject(turn)}
                              className="flex flex-1 items-center justify-center gap-1 rounded-md border px-3 py-2.5 disabled:opacity-50"
                            >
                              <X className="h-4 w-4" /> 拒绝
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                  {invPv?.orderFile && (
                    <div className="space-y-2 rounded-lg border px-3 py-2">
                      <p className="font-medium">订单文稿归属</p>
                      <p className="text-xs">
                        {invPv.orderFile.orderCode} · {invPv.orderFile.scopeLabel} · {invPv.orderFile.categoryLabel}
                      </p>
                      {turn.confirmState === 'saved' && turn.invoiceReceipt ? (
                        <p className="rounded-md bg-muted px-2 py-1.5 text-xs">✅ {turn.invoiceReceipt}</p>
                      ) : turn.confirmState === 'rejected' ? (
                        <p className="text-xs text-muted-foreground">已取消，文稿未写入。</p>
                      ) : (
                        <div className="flex gap-2">
                          <button
                            type="button"
                            disabled={!canConfirm(turn.confirmState)}
                            onClick={() => void confirmInvoiceTurn(turn)}
                            className="flex flex-1 items-center justify-center gap-1 rounded-md bg-primary px-3 py-2.5 font-medium text-primary-foreground disabled:opacity-50"
                          >
                            允许写入文稿
                          </button>
                          <button
                            type="button"
                            disabled={!canConfirm(turn.confirmState)}
                            onClick={() => reject(turn)}
                            className="flex flex-1 items-center justify-center gap-1 rounded-md border px-3 py-2.5 disabled:opacity-50"
                          >
                            拒绝
                          </button>
                        </div>
                      )}
                      {turn.confirmErrors.map((e) => (
                        <p key={e} className="text-xs text-destructive">{e}</p>
                      ))}
                    </div>
                  )}
                  {invPv?.invoice && (
                    <div className="space-y-2 rounded-lg border px-3 py-2">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-medium">进项发票核对卡</p>
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                          {invPv.invoice.extractionEngine === 'ai_image' ? 'AI 图片提取' : 'PDF 解析'}
                        </span>
                      </div>
                      <div className="space-y-0.5 text-xs">
                        <p>发票号：{invPv.invoice.invoiceNumber ?? '未识别'}</p>
                        <p>开票日期：{invPv.invoice.invoiceDate ?? '未识别'}</p>
                        <p>销方：{invPv.invoice.sellerName ?? '未识别'}</p>
                        <p>
                          价税合计：
                          {invPv.invoice.totalCents !== null
                            ? `¥${(invPv.invoice.totalCents / 100).toFixed(2)}`
                            : '未识别'}
                        </p>
                        {invPv.invoice.duplicate && (
                          <p className="text-destructive">⚠ 疑似与已有台账重复</p>
                        )}
                        {invPv.invoice.buyerAbnormal && (
                          <p className="text-amber-600 dark:text-amber-400">
                            ⚠ 抬头异常：{invPv.invoice.buyerReasons.join('；')}
                          </p>
                        )}
                        {invPv.invoice.permissionDenied && (
                          <p className="text-destructive">{invPv.invoice.permissionDenied}</p>
                        )}
                      </div>
                      {turn.confirmState === 'saved' && turn.invoiceReceipt ? (
                        <p className="rounded-md bg-muted px-2 py-1.5 text-xs">
                          ✅ {turn.invoiceReceipt}{' '}
                          <Link href="/incoming-invoices" className="font-medium underline">
                            去进项发票页核对
                          </Link>
                        </p>
                      ) : turn.confirmState === 'rejected' ? (
                        <p className="text-xs text-muted-foreground">已取消，发票未入队。</p>
                      ) : (
                        <div className="space-y-2 rounded-lg border-2 border-primary/40 px-3 py-2">
                          <p className="flex items-center gap-1 text-xs font-medium">
                            <ShieldCheck className="h-4 w-4 shrink-0" /> 授权确认：将写入进项发票「待确认」队列（绝不自动确认）。
                          </p>
                          {turn.confirmErrors.map((e) => (
                            <p key={e} className="text-xs text-destructive">
                              {e}
                            </p>
                          ))}
                          <div className="flex gap-2">
                            <button
                              type="button"
                              disabled={
                                !canConfirm(turn.confirmState) ||
                                Boolean(invPv.invoice.permissionDenied) ||
                                invPv.invoice.missingCore.length > 0
                              }
                              onClick={() => void confirmInvoiceTurn(turn)}
                              className="flex flex-1 items-center justify-center gap-1 rounded-md bg-primary px-3 py-2.5 font-medium text-primary-foreground disabled:opacity-50"
                            >
                              {turn.confirmState === 'saving' ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : (
                                <Check className="h-4 w-4" />
                              )}{' '}
                              允许入待确认队列
                            </button>
                            <button
                              type="button"
                              disabled={!canConfirm(turn.confirmState)}
                              onClick={() => reject(turn)}
                              className="flex flex-1 items-center justify-center gap-1 rounded-md border px-3 py-2.5 disabled:opacity-50"
                            >
                              <X className="h-4 w-4" /> 拒绝
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                  {proposal && (
                    <div className="space-y-2 rounded-lg border px-3 py-2">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-medium">{proposal.title}</p>
                        {proposal.adminOnly && (
                          <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                            仅管理员
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground">{proposal.summary}</p>
                      <div className="space-y-1 rounded-md bg-muted/50 px-2.5 py-2 text-xs">
                        {proposal.diff.map((d, idx) => (
                          <p key={idx}>
                            <span className="text-muted-foreground">{d.label}：</span>
                            {d.before ? (
                              <>
                                <span className="line-through opacity-70">{d.before}</span> →{' '}
                                <span className="font-medium">{d.after}</span>
                              </>
                            ) : (
                              <span className="font-medium">{d.after}</span>
                            )}
                          </p>
                        ))}
                      </div>
                      {proposal.missing.length > 0 && (
                        <p className="text-xs text-destructive">
                          阻断原因：{proposal.missing.join('；')}
                        </p>
                      )}
                      {turn.confirmState === 'saved' && turn.actionReceipt ? (
                        <p className="rounded-md bg-muted px-2 py-1.5 text-xs">
                          ✅ {turn.actionReceipt.summary}{' '}
                          {turn.actionReceipt.href && (
                            <Link href={turn.actionReceipt.href} className="font-medium underline">
                              查看详情
                            </Link>
                          )}
                        </p>
                      ) : turn.confirmState === 'rejected' ? (
                        <p className="text-xs text-muted-foreground">已取消，未执行任何变更。</p>
                      ) : (
                        <div className="space-y-2 rounded-lg border-2 border-primary/40 px-3 py-2">
                          <p className="flex items-center gap-1 text-xs font-medium">
                            <ShieldCheck className="h-4 w-4 shrink-0" /> 授权确认：点「允许」后立即写入系统并记入审计日志，不可重复提交。
                          </p>
                          {turn.confirmErrors.map((e) => (
                            <p key={e} className="text-xs text-destructive">
                              {e}
                            </p>
                          ))}
                          <div className="flex gap-2">
                            <button
                              type="button"
                              disabled={!canConfirm(turn.confirmState) || proposal.missing.length > 0}
                              onClick={() => void allowAction(turn)}
                              className="flex flex-1 items-center justify-center gap-1 rounded-md bg-primary px-3 py-2.5 font-medium text-primary-foreground disabled:opacity-50"
                            >
                              {turn.confirmState === 'saving' ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : (
                                <Check className="h-4 w-4" />
                              )}{' '}
                              允许
                            </button>
                            <button
                              type="button"
                              disabled={!canConfirm(turn.confirmState)}
                              onClick={() => reject(turn)}
                              className="flex flex-1 items-center justify-center gap-1 rounded-md border px-3 py-2.5 disabled:opacity-50"
                            >
                              <X className="h-4 w-4" /> 拒绝
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                  {turn.reply.warnings.map((w) => (
                    <p key={w} className="text-xs text-amber-600 dark:text-amber-400">
                      ⚠ {w}
                    </p>
                  ))}
                  {turn.reply.examples.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {turn.reply.examples.slice(0, 4).map((e) => (
                        <button
                          key={e}
                          type="button"
                          onClick={() => void ask(e)}
                          className="rounded-full border px-2 py-1 text-xs"
                        >
                          {e}
                        </button>
                      ))}
                    </div>
                  )}
                  {turn.reply.links.length > 0 && !card && !proposal && !invPv && (
                    <p className="flex flex-wrap gap-3 text-xs">
                      {turn.reply.links.map((l) => (
                        <Link key={l.href} href={l.href} className="underline">
                          {l.label}
                        </Link>
                      ))}
                    </p>
                  )}
                </div>
              </div>
            </div>
          )
        })}
        {(loading || uploadingFile) && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />{' '}
            {uploadingFile ? '正在解析上传文件…' : (stageLabel ?? '正在处理…')}
          </p>
        )}
        {error && <p className="text-sm text-destructive">{error}</p>}
        <div ref={bottomRef} />
      </main>

      <footer className="border-t bg-background px-3 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          capture="environment"
          className="hidden"
          aria-label="拍照上传发票"
          onChange={(e) => {
            void handleFileUpload(e.target.files)
            e.target.value = ''
          }}
        />
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={IMPORT_ACCEPT}
          className="hidden"
          aria-label="选择文件上传"
          onChange={(e) => {
            void handleFileUpload(e.target.files)
            e.target.value = ''
          }}
        />
        {showAttachMenu && (
          <div className="mb-2 flex gap-2">
            <button
              type="button"
              onClick={() => cameraInputRef.current?.click()}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border bg-muted/40 px-3 py-2 text-xs font-medium"
            >
              <Camera className="h-4 w-4" /> 拍发票 / 选图片
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border bg-muted/40 px-3 py-2 text-xs font-medium"
            >
              <FileUp className="h-4 w-4" /> 合同 PDF / Excel
            </button>
          </div>
        )}
        {(interim || listening || recording || transcribing) && (
          <p className={`pb-1 text-xs ${holdCancel ? 'text-destructive' : 'text-primary'}`}>
            {holdCancel
              ? '松开手指即可取消本次语音'
              : transcribing
                ? '正在上传并转写语音…'
                : recording
                  ? '正在录音（方案B），松开或再点停止…'
                  : interim
                    ? `正在听：${interim}`
                    : '正在聆听（方案A），请说话…'}
          </p>
        )}
        {hint && !transcribing && <p className="pb-1 text-xs text-muted-foreground">{hint}</p>}

        {voice.holdToTalk && !holdKeyboardMode ? (
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="展开拍照或上传"
              disabled={uploadingFile || loading}
              onClick={() => setShowAttachMenu((v) => !v)}
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border disabled:opacity-50"
            >
              <Plus className="h-5 w-5" />
            </button>
            <button
              type="button"
              disabled={transcribing || loading}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId)
                holdStartYRef.current = e.clientY
                holdCancelRef.current = false
                setHoldCancel(false)
                startVoiceCapture()
              }}
              onPointerMove={(e) => {
                if (holdStartYRef.current === null) return
                const canceled = holdStartYRef.current - e.clientY > 48
                holdCancelRef.current = canceled
                setHoldCancel(canceled)
              }}
              onPointerUp={() => {
                holdStartYRef.current = null
                stopVoiceCapture()
              }}
              onPointerCancel={() => {
                holdStartYRef.current = null
                holdCancelRef.current = true
                setHoldCancel(true)
                stopVoiceCapture()
              }}
              className={`flex h-12 flex-1 select-none items-center justify-center gap-2 rounded-xl border text-sm font-medium transition ${
                holdCancel
                  ? 'border-destructive bg-destructive text-destructive-foreground'
                  : listening || recording
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'bg-muted/40'
              }`}
            >
              {transcribing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" /> 正在转写…
                </>
              ) : holdCancel ? (
                '松开手指取消'
              ) : listening || recording ? (
                '正在说话，松开发送（上滑取消）'
              ) : (
                <>
                  <Mic className="h-4 w-4" /> 按住说话
                </>
              )}
            </button>
            <button
              type="button"
              aria-label="切换键盘输入"
              onClick={() => setHoldKeyboardMode(true)}
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border"
              title="切换键盘输入"
            >
              <Keyboard className="h-5 w-5" />
            </button>
          </div>
        ) : (
          <div className="flex items-end gap-2">
            <button
              type="button"
              aria-label="展开拍照或上传"
              disabled={uploadingFile || loading}
              onClick={() => setShowAttachMenu((v) => !v)}
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border disabled:opacity-50"
            >
              <Plus className="h-5 w-5" />
            </button>
            <button
              type="button"
              disabled={transcribing || loading}
              aria-label={
                transcribing
                  ? '正在转写语音'
                  : listening || recording
                    ? '停止语音输入'
                    : voice.scheme === 'browser'
                      ? '开始语音识别（方案A）'
                      : '开始录音转写（方案B）'
              }
              onClick={toggleVoice}
              className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full border disabled:opacity-50 ${
                listening || recording ? 'bg-destructive text-destructive-foreground' : ''
              }`}
            >
              {transcribing ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : listening || recording ? (
                <Square className="h-5 w-5" />
              ) : (
                <Mic className="h-5 w-5" />
              )}
            </button>
            <textarea
              ref={textareaRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  void ask(text)
                }
              }}
              rows={1}
              placeholder="说一句或打字，例如：查未发货订单"
              className="max-h-28 min-h-12 flex-1 resize-none rounded-xl border bg-background px-3 py-3 text-base"
            />
            {voice.holdToTalk && (
              <button
                type="button"
                aria-label="切回按住说话"
                onClick={() => setHoldKeyboardMode(false)}
                className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border"
                title="切回按住说话"
              >
                <Mic className="h-5 w-5 text-primary" />
              </button>
            )}
            <button
              type="button"
              aria-label="发送"
              disabled={loading || !text.trim()}
              onClick={() => void ask(text)}
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground disabled:opacity-50"
            >
              <SendHorizonal className="h-5 w-5" />
            </button>
          </div>
        )}
      </footer>
    </div>
  )
}
