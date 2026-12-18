import 'server-only'

import { query } from '@/lib/db'
import { buildDynamicTranscribePrompt, cleanTranscript } from '@/lib/voice-assistant'

/**
 * 方案B 录音模型转写：复用 LLM 配置走 OpenAI 兼容 /audio/transcriptions。
 * 配置：LLM_API_BASE_URL + LLM_AUDIO_MODEL（语音转写模型，单独指定；
 * 不回退 LLM_MODEL，文本模型通常不能转写，未配置明示不可用），
 * LLM_API_KEY 按厂商要求（本地服务可不填）。
 * 隐私：录音原样发送给模型服务；服务端不落库、不写日志内容，转写后即弃。
 */

export class VoiceTranscribeError extends Error {
  code: 'AI_NOT_CONFIGURED' | 'AI_UNSUPPORTED' | 'AI_FAILED'
  constructor(code: VoiceTranscribeError['code'], message: string) {
    super(message)
    this.code = code
  }
}

type AudioConfig = { baseUrl: string; apiKey: string; model: string }

function audioConfigFromEnv(env: Record<string, string | undefined>): AudioConfig | null {
  const baseUrl = env.LLM_API_BASE_URL?.trim()
  const model = env.LLM_AUDIO_MODEL?.trim()
  if (!baseUrl || !model) return null
  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    apiKey: env.LLM_API_KEY?.trim() ?? '',
    model,
  }
}

export function voiceTranscribeConfigured(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return audioConfigFromEnv(env) !== null
}

const HOTWORD_TTL_MS = 5 * 60_000
let cachedHotwords: { expiresAt: number; words: string[] } | null = null

/** 加载近期活跃客户名、商品名与别名作为语音转写热词（5 分钟内存缓存，失败降级为空） */
export async function loadVoiceHotwords(): Promise<string[]> {
  const now = Date.now()
  if (cachedHotwords && cachedHotwords.expiresAt > now) {
    return cachedHotwords.words
  }
  try {
    const [customers, aliases, templates] = await Promise.all([
      query<{ name: string }>(
        `SELECT name FROM erp.customers WHERE active = true ORDER BY updated_at DESC NULLS LAST, created_at DESC LIMIT 25`,
      ),
      query<{ alias: string }>(
        `SELECT alias FROM erp.aliases ORDER BY usage_count DESC LIMIT 20`,
      ),
      query<{ name: string }>(
        `SELECT name FROM erp.products WHERE active ORDER BY last_used_at DESC LIMIT 20`,
      ),
    ])
    const words = [
      ...customers.rows.map((r) => r.name),
      ...templates.rows.map((r) => r.name),
      ...aliases.rows.map((r) => r.alias),
    ].filter((w) => typeof w === 'string' && w.trim().length >= 2)
    cachedHotwords = { expiresAt: now + HOTWORD_TTL_MS, words }
    return words
  } catch {
    return []
  }
}

type FetchImpl = typeof fetch

export async function transcribeRecording(
  buffer: Uint8Array,
  mimeType: string,
  extension: string,
  opts?: { fetchImpl?: FetchImpl; env?: Record<string, string | undefined>; hotwords?: string[] },
): Promise<{ text: string; model: string }> {
  const cfg = audioConfigFromEnv(opts?.env ?? process.env)
  if (!cfg) {
    throw new VoiceTranscribeError(
      'AI_NOT_CONFIGURED',
      '方案B未配置语音模型，录音转写不可用：请在服务器环境变量配置 LLM_API_BASE_URL 与 LLM_AUDIO_MODEL（语音转写模型），或切换方案A浏览器语音 / 打字输入',
    )
  }
  const fetchImpl = opts?.fetchImpl ?? fetch
  const form = new FormData()
  form.set(
    'file',
    new Blob([buffer as BlobPart], { type: mimeType.split(';')[0] }),
    `recording.${extension}`,
  )
  form.set('model', cfg.model)
  form.set('language', 'zh')
  form.set('prompt', buildDynamicTranscribePrompt(opts?.hotwords ?? []))
  form.set('response_format', 'json')

  let res: Response
  try {
    res = await fetchImpl(`${cfg.baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : undefined,
      body: form,
    })
  } catch {
    throw new VoiceTranscribeError('AI_FAILED', '语音模型连接失败，请检查 LLM_API_BASE_URL 后重试，或切换方案A。')
  }
  if (!res.ok) {
    if ([400, 404, 415, 422].includes(res.status)) {
      throw new VoiceTranscribeError(
        'AI_UNSUPPORTED',
        `语音模型拒绝了转写请求（HTTP ${res.status}）：当前模型 ${cfg.model} 可能不支持语音转写，请换转写模型（LLM_AUDIO_MODEL）后重试，或切换方案A。`,
      )
    }
    throw new VoiceTranscribeError('AI_FAILED', `语音转写失败（HTTP ${res.status}），请稍后重试或切换方案A。`)
  }
  const data = (await res.json().catch(() => null)) as { text?: unknown } | null
  const text = typeof data?.text === 'string' ? cleanTranscript(data.text) : ''
  if (!text) {
    throw new VoiceTranscribeError('AI_FAILED', '语音模型没有返回转写文字，请靠近麦克风重说一遍，或切换方案A。')
  }
  return { text, model: cfg.model }
}
