import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import {
  audioExtensionForMime,
  BASE_TRANSCRIBE_PROMPT,
  browserSpeechFallbackHint,
  buildDynamicTranscribePrompt,
  cleanTranscript,
  DEFAULT_VOICE_SETTINGS,
  detectVoiceConfirmIntent,
  parseVoiceSettings,
  pickRecorderMimeType,
  PWA_MANIFEST,
  resolveRecordingMimeType,
  validateRecording,
  VOICE_PRIVACY_ACK_STORAGE_KEY,
  VOICE_SCHEME_INFO,
} from '@/lib/voice-assistant'
import {
  transcribeRecording,
  VoiceTranscribeError,
  voiceTranscribeConfigured,
} from '@/server/voice-transcribe'

describe('语音设置（方案切换/默认值）', () => {
  it('默认方案A、播报关、语音确认关（防误操作）、按住说话与自动发送默认关', () => {
    expect(DEFAULT_VOICE_SETTINGS.scheme).toBe('browser')
    expect(DEFAULT_VOICE_SETTINGS.ttsEnabled).toBe(false)
    expect(DEFAULT_VOICE_SETTINGS.voiceConfirmEnabled).toBe(false)
    expect(DEFAULT_VOICE_SETTINGS.autoSendOnStop).toBe(false)
    expect(DEFAULT_VOICE_SETTINGS.holdToTalk).toBe(false)
    expect(parseVoiceSettings(null)).toEqual(DEFAULT_VOICE_SETTINGS)
    expect(parseVoiceSettings('junk')).toEqual(DEFAULT_VOICE_SETTINGS)
  })

  it('切换方案B与开关可解析，语速夹在 0.7–1.4，非法值回默认', () => {
    const s = parseVoiceSettings({
      scheme: 'model',
      ttsEnabled: true,
      ttsRate: 9,
      continuous: true,
      voiceConfirmEnabled: true,
      autoSendOnStop: true,
      holdToTalk: true,
    })
    expect(s.scheme).toBe('model')
    expect(s.ttsRate).toBe(1.4)
    expect(s.voiceConfirmEnabled).toBe(true)
    expect(s.autoSendOnStop).toBe(true)
    expect(s.holdToTalk).toBe(true)
    expect(parseVoiceSettings({ scheme: 'x', ttsRate: 0.1 }).scheme).toBe('browser')
    expect(parseVoiceSettings({ ttsRate: 0.1 }).ttsRate).toBe(0.7)
  })

  it('双方案对比说明齐全', () => {
    expect(VOICE_SCHEME_INFO.browser.points.join()).toContain('HTTPS')
    expect(VOICE_SCHEME_INFO.model.points.join()).toContain('LLM_AUDIO_MODEL')
  })
})

describe('语音确认意图（整句才触发）', () => {
  it('确认/取消短语识别，正常指令不误触发', () => {
    expect(detectVoiceConfirmIntent('确认')).toBe('confirm')
    expect(detectVoiceConfirmIntent('确认。')).toBe('confirm')
    expect(detectVoiceConfirmIntent('取消')).toBe('cancel')
    expect(detectVoiceConfirmIntent('查一下待确认的发票')).toBeNull()
    expect(detectVoiceConfirmIntent('给客户确认交期')).toBeNull()
    expect(cleanTranscript('  查  一下  订单 ')).toBe('查 一下 订单')
  })
})

describe('降级提示', () => {
  it('不支持/拒绝/非 HTTPS 都有明确引导', () => {
    expect(browserSpeechFallbackHint('unsupported')).toContain('方案B')
    expect(browserSpeechFallbackHint('denied')).toContain('麦克风权限')
    expect(browserSpeechFallbackHint('insecure')).toContain('HTTPS')
  })
})

describe('录音校验', () => {
  it('WebM/MP4 放行，类型/大小/时长超限拒绝', () => {
    expect(audioExtensionForMime('audio/webm;codecs=opus')).toBe('webm')
    expect(audioExtensionForMime('audio/mp4')).toBe('m4a')
    expect(
      validateRecording({ mimeType: 'audio/webm', sizeBytes: 1024, durationMs: 3000 }),
    ).toEqual({ ok: true, extension: 'webm' })
    expect(validateRecording({ mimeType: 'video/mp4', sizeBytes: 1024 }).ok).toBe(false)
    expect(validateRecording({ mimeType: 'audio/webm', sizeBytes: 0 }).ok).toBe(false)
    expect(
      validateRecording({ mimeType: 'audio/webm', sizeBytes: 11 * 1024 * 1024 }).ok,
    ).toBe(false)
    expect(
      validateRecording({ mimeType: 'audio/webm', sizeBytes: 1024, durationMs: 120_000 }).ok,
    ).toBe(false)
  })

  it('iOS Safari 录音 MIME 探测与空类型兜底，且不覆盖非法非音频类型', () => {
    expect(pickRecorderMimeType((m) => m === 'audio/mp4')).toBe('audio/mp4')
    expect(pickRecorderMimeType(() => false)).toBeUndefined()
    expect(pickRecorderMimeType(undefined)).toBeUndefined()
    expect(resolveRecordingMimeType('audio/webm;codecs=opus', '', 'audio/mp4')).toBe('audio/webm;codecs=opus')
    expect(resolveRecordingMimeType('', 'audio/mp4', undefined)).toBe('audio/mp4')
    expect(resolveRecordingMimeType('', '', 'audio/mp4')).toBe('audio/mp4')
    expect(resolveRecordingMimeType('', '', undefined)).toBe('audio/mp4')
    expect(validateRecording({ mimeType: resolveRecordingMimeType('', '', undefined), sizeBytes: 512 })).toEqual({
      ok: true,
      extension: 'm4a',
    })
    expect(resolveRecordingMimeType('video/mp4', '', 'audio/mp4')).toBe('video/mp4')
    expect(VOICE_PRIVACY_ACK_STORAGE_KEY).toContain('privacy-ack')
  })
})

describe('方案B转写接口（mock）', () => {
  const env = {
    LLM_API_BASE_URL: 'https://api.example.com/v1/',
    LLM_AUDIO_MODEL: 'synthetic-transcribe-model',
    LLM_API_KEY: 'synthetic-key',
  }

  it('未配置明示不可用，不回退文本模型', async () => {
    expect(voiceTranscribeConfigured({})).toBe(false)
    expect(
      voiceTranscribeConfigured({ LLM_API_BASE_URL: 'x', LLM_MODEL: 'text-only' }),
    ).toBe(false)
    await expect(
      transcribeRecording(new Uint8Array([1, 2]), 'audio/webm', 'webm', { env: {} }),
    ).rejects.toMatchObject({ code: 'AI_NOT_CONFIGURED' })
  })

  it('mock 转写成功：走 /audio/transcriptions 并清洗文本', async () => {
    let seenUrl = ''
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      seenUrl = String(url)
      const form = init?.body as FormData
      expect(form.get('model')).toBe('synthetic-transcribe-model')
      expect(form.get('language')).toBe('zh')
      return new Response(JSON.stringify({ text: ' 查一下  未发货的订单 ' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    const out = await transcribeRecording(new Uint8Array([1, 2, 3]), 'audio/webm', 'webm', {
      env,
      fetchImpl: fetchImpl as never,
    })
    expect(seenUrl).toBe('https://api.example.com/v1/audio/transcriptions')
    expect(out.text).toBe('查一下 未发货的订单')
  })

  it('动态业务热词拼接去重且严格限制 450 字符内，transcribeRecording 支持透传 hotwords', async () => {
    expect(buildDynamicTranscribePrompt([])).toBe(BASE_TRANSCRIBE_PROMPT)
    const prompt = buildDynamicTranscribePrompt(['ABC Games', '星辰桌游', 'ABC Games', 'A'])
    expect(prompt).toContain('ABC Games、星辰桌游')
    const longWords = Array.from({ length: 80 }, (_, i) => `LongGameName_${i}_ABCDEFG`)
    expect(buildDynamicTranscribePrompt(longWords).length).toBeLessThanOrEqual(450)

    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const form = init?.body as FormData
      expect(String(form.get('prompt'))).toContain('Gloomhaven')
      return new Response(JSON.stringify({ text: '查 Gloomhaven 订单' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    const out = await transcribeRecording(new Uint8Array([1, 2]), 'audio/webm', 'webm', {
      env,
      hotwords: ['Gloomhaven'],
      fetchImpl: fetchImpl as never,
    })
    expect(out.text).toBe('查 Gloomhaven 订单')
  })

  it('模型不支持/空结果明确报错不假装识别', async () => {
    const unsupported = vi.fn(async () => new Response('no', { status: 404 }))
    await expect(
      transcribeRecording(new Uint8Array([1]), 'audio/webm', 'webm', {
        env,
        fetchImpl: unsupported as never,
      }),
    ).rejects.toBeInstanceOf(VoiceTranscribeError)
    const empty = vi.fn(
      async () =>
        new Response(JSON.stringify({ text: '  ' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    )
    await expect(
      transcribeRecording(new Uint8Array([1]), 'audio/webm', 'webm', {
        env,
        fetchImpl: empty as never,
      }),
    ).rejects.toMatchObject({ code: 'AI_FAILED' })
  })
})

describe('PWA manifest 与 service worker', () => {
  it('manifest 结构完整：standalone、图标 192/512/maskable', () => {
    expect(PWA_MANIFEST.display).toBe('standalone')
    expect(PWA_MANIFEST.start_url).toBe('/')
    const sizes = PWA_MANIFEST.icons.map((i) => `${i.sizes}:${i.purpose}`)
    expect(sizes).toContain('192x192:any')
    expect(sizes).toContain('512x512:any')
    expect(sizes).toContain('512x512:maskable')
  })

  it('sw.js 不缓存 API 业务数据，只缓存静态资源', () => {
    const sw = readFileSync(join(process.cwd(), 'public/sw.js'), 'utf8')
    expect(sw).toContain("url.pathname.startsWith('/api/')")
    expect(sw).toContain('/_next/static/')
    expect(sw).toContain("request.mode === 'navigate'")
  })
})
