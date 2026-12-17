/**
 * 语音助手双方案（可对比测试）：
 * A 浏览器语音：Web Speech API 识别 + speechSynthesis 播报，免费即时，
 *   需 HTTPS（或 localhost）与浏览器支持（Chrome/Edge/Android Chrome 较好，iOS Safari 有限）。
 * B 录音上传模型转写：MediaRecorder 录音上传服务端走 OpenAI 兼容
 *   /audio/transcriptions，专业词准确率通常更好，但有模型费用与延迟，
 *   录音会发送给模型服务，服务端不落库、转写后即弃。
 * 语音只是输入方式：转写文本先进输入框可编辑确认，意图与权限与打字完全一致；
 * 写操作确认卡默认仍需点按，语音说“确认/取消”是可开关选项且默认关，防误听误操作。
 */

export type VoiceScheme = 'browser' | 'model'

export type VoiceSettings = {
  scheme: VoiceScheme
  /** 语音播报结果 */
  ttsEnabled: boolean
  /** 播报语速 0.7–1.4 */
  ttsRate: number
  /** 连续识别（方案 A）；false 为单次 */
  continuous: boolean
  /** 允许语音说“确认/取消”操作确认卡，默认关 */
  voiceConfirmEnabled: boolean
  /** 转写完成后自动发送，默认关（写操作仍停在授权确认卡等待手点允许） */
  autoSendOnStop: boolean
  /** 微信式按住说话（松手结束、上滑取消），默认关 */
  holdToTalk: boolean
}

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  scheme: 'browser',
  ttsEnabled: false,
  ttsRate: 1,
  continuous: false,
  voiceConfirmEnabled: false,
  autoSendOnStop: false,
  holdToTalk: false,
}

export const VOICE_SETTINGS_STORAGE_KEY = 'erp-voice-assistant-settings'
/** 方案B 录音上传隐私提示已确认标记（按设备本机记住，避免每次说话都弹窗） */
export const VOICE_PRIVACY_ACK_STORAGE_KEY = 'erp-voice-privacy-ack-v1'

export const PREFERRED_RECORDER_MIMES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
  'audio/ogg',
] as const

/** 挑选当前浏览器 MediaRecorder 支持的音频 MIME（规避 iOS Safari 留空导致校验失败） */
export function pickRecorderMimeType(
  isTypeSupported?: (mime: string) => boolean,
): string | undefined {
  if (!isTypeSupported) return undefined
  return PREFERRED_RECORDER_MIMES.find((m) => {
    try {
      return isTypeSupported(m)
    } catch {
      return false
    }
  })
}

/** 归一化录音 Blob 的 MIME：优先使用 MediaRecorder/分片回报的非空类型，留空时回退预设或 audio/mp4 */
export function resolveRecordingMimeType(
  recorderMime?: string | null,
  chunkMime?: string | null,
  pickedMime?: string | null,
): string {
  const direct = recorderMime?.trim() || chunkMime?.trim()
  if (direct) return direct
  return pickedMime?.trim() || 'audio/mp4'
}

export function parseVoiceSettings(raw: unknown): VoiceSettings {
  const s = { ...DEFAULT_VOICE_SETTINGS }
  if (!raw || typeof raw !== 'object') return s
  const o = raw as Record<string, unknown>
  if (o.scheme === 'browser' || o.scheme === 'model') s.scheme = o.scheme
  if (typeof o.ttsEnabled === 'boolean') s.ttsEnabled = o.ttsEnabled
  if (typeof o.continuous === 'boolean') s.continuous = o.continuous
  if (typeof o.voiceConfirmEnabled === 'boolean') {
    s.voiceConfirmEnabled = o.voiceConfirmEnabled
  }
  if (typeof o.autoSendOnStop === 'boolean') {
    s.autoSendOnStop = o.autoSendOnStop
  }
  if (typeof o.holdToTalk === 'boolean') {
    s.holdToTalk = o.holdToTalk
  }
  if (typeof o.ttsRate === 'number' && Number.isFinite(o.ttsRate)) {
    s.ttsRate = Math.min(1.4, Math.max(0.7, o.ttsRate))
  }
  return s
}

export const VOICE_SCHEME_INFO: Record<
  VoiceScheme,
  { label: string; points: string[] }
> = {
  browser: {
    label: '方案A 浏览器语音',
    points: [
      '免费、即时出字（实时转写）',
      '需 HTTPS（或 localhost），Chrome / Edge / 安卓 Chrome 支持较好，iOS Safari 有限',
      '专业词（英文游戏名等）可能听错，转写可编辑后再发送',
    ],
  },
  model: {
    label: '方案B 录音模型转写',
    points: [
      '录音上传服务端用语音模型转写，专业词准确率通常更好',
      '需配置语音模型（LLM_AUDIO_MODEL），有模型费用与几秒延迟',
      '录音会发送给模型服务，服务端不落库、转写后即弃',
    ],
  },
}

export const VOICE_PRIVACY_NOTICE =
  '录音将上传服务器并发送给已配置的语音模型服务转写，服务端不保存录音。语音只是输入方式，转写文字会先填入输入框供你核对修改，确认发送后才执行；写操作仍需点按确认。是否继续？'

/** 录音上限：时长 60 秒、大小 10MB（与文件导入单文件上限一致） */
export const MAX_RECORDING_MS = 60_000
export const MAX_RECORDING_BYTES = 10 * 1024 * 1024

const AUDIO_MIME_EXT: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/ogg': 'ogg',
}

export function audioExtensionForMime(mimeType: string): string | null {
  const base = mimeType.split(';')[0].trim().toLowerCase()
  return AUDIO_MIME_EXT[base] ?? null
}

export type RecordingValidation =
  | { ok: true; extension: string }
  | { ok: false; error: string }

/** 服务端录音校验：类型白名单 + 大小 + 时长（客户端上报，服务端复核上限） */
export function validateRecording(input: {
  mimeType: string
  sizeBytes: number
  durationMs?: number | null
}): RecordingValidation {
  const extension = audioExtensionForMime(input.mimeType)
  if (!extension) {
    return { ok: false, error: '不支持的录音格式，请用浏览器录音（WebM/MP4）或改用方案A/打字输入。' }
  }
  if (input.sizeBytes <= 0) return { ok: false, error: '录音为空，请重新录制。' }
  if (input.sizeBytes > MAX_RECORDING_BYTES) {
    return { ok: false, error: '录音文件超过 10MB 上限，请缩短录音后重试。' }
  }
  if (
    input.durationMs !== null &&
    input.durationMs !== undefined &&
    (!Number.isFinite(input.durationMs) || input.durationMs > MAX_RECORDING_MS + 5_000)
  ) {
    return { ok: false, error: '录音超过 60 秒上限，请分段说或缩短后重试。' }
  }
  return { ok: true, extension }
}

export const BASE_TRANSCRIBE_PROMPT =
  '桌游卡牌印刷 ERP 语音指令，可能包含：卡牌、盒子、说明书、套数、克重、铜版纸、白卡、黑芯纸、哑膜、两头插盒、交期、发货、应收、退税、进项发票、子合同，以及英文游戏名称。'

const MAX_TRANSCRIBE_PROMPT_CHARS = 450

/** 拼接动态业务热词（客户名/游戏名/别名）到转写提示词，去重并严格限长 */
export function buildDynamicTranscribePrompt(hotwords: string[] = []): string {
  const seen = new Set<string>()
  const cleanWords: string[] = []
  for (const w of hotwords) {
    const trimmed = w.trim()
    if (trimmed.length < 2 || seen.has(trimmed)) continue
    seen.add(trimmed)
    cleanWords.push(trimmed)
  }
  if (cleanWords.length === 0) return BASE_TRANSCRIBE_PROMPT

  let out = `${BASE_TRANSCRIBE_PROMPT} 常见客户与游戏名：`
  for (let i = 0; i < cleanWords.length; i++) {
    const piece = i === 0 ? cleanWords[i] : `、${cleanWords[i]}`
    if (out.length + piece.length > MAX_TRANSCRIBE_PROMPT_CHARS) break
    out += piece
  }
  return out
}

/** 转写文本清洗：去首尾空白与多余空格，不改业务内容 */
export function cleanTranscript(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

export type VoiceConfirmIntent = 'confirm' | 'cancel' | null

/**
 * 语音确认意图：仅整句就是确认/取消类短语才算，避免正常指令里带“确认”二字误触发。
 * 仅在用户开启语音确认开关时由界面调用。
 */
export function detectVoiceConfirmIntent(text: string): VoiceConfirmIntent {
  const t = cleanTranscript(text).replace(/[。！!？?，,、\s]/g, '')
  if (['确认', '确定', '好的确认', '确认执行', '就这样'].includes(t)) return 'confirm'
  if (['取消', '不要了', '算了', '取消执行'].includes(t)) return 'cancel'
  return null
}

/** 浏览器语音降级提示（不支持/权限拒绝/非安全上下文） */
export function browserSpeechFallbackHint(reason: 'unsupported' | 'denied' | 'insecure'): string {
  switch (reason) {
    case 'insecure':
      return '当前不是 HTTPS（或 localhost），浏览器不允许用麦克风语音识别。请用 HTTPS 访问，或切换方案B录音转写 / 打字输入。'
    case 'denied':
      return '麦克风权限被拒绝：请在浏览器地址栏权限里允许麦克风后重试，或切换方案B / 打字输入。'
    default:
      return '当前浏览器不支持语音识别（iOS Safari 等有限）：请换 Chrome/Edge，或切换方案B录音转写 / 打字输入。'
  }
}

/** PWA manifest 内容（app/manifest.ts 与测试共用同一份定义） */
export const PWA_MANIFEST = {
  name: '桌游 ERP · OEM/ODM 协作平台',
  short_name: '桌游ERP',
  description: '订单 / BOM / 拆单 / 分批发货 一体化，支持语音助手',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  orientation: 'portrait',
  lang: 'zh-CN',
  background_color: '#f7f7fa',
  theme_color: '#171717',
  icons: [
    { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
} as const
