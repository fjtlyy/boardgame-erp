import { NextResponse, type NextRequest } from 'next/server'

import { logServerError } from '@/lib/server-errors'
import { validateRecording } from '@/lib/voice-assistant'
import { getCurrentUser } from '@/server/auth'
import { loadVoiceHotwords, transcribeRecording, VoiceTranscribeError } from '@/server/voice-transcribe'

export const dynamic = 'force-dynamic'

/**
 * POST /api/dashboard-assistant/transcribe 方案B录音转写。
 * 登录可用（语音只是输入方式，意图权限在助手接口复核）；
 * 录音不落库，转写文字返回前端填入输入框可编辑确认。
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser()
  if (!user) {
    return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  }
  const form = await req.formData().catch(() => null)
  const file = form?.get('file')
  if (!(file instanceof File)) {
    return NextResponse.json({ ok: false, error: '缺少录音文件。' }, { status: 400 })
  }
  if (form?.get('privacyAck') !== '1') {
    return NextResponse.json(
      { ok: false, error: '录音会发送给语音模型服务转写，请先确认隐私提示。' },
      { status: 400 },
    )
  }
  const durationRaw = Number(form?.get('durationMs'))
  const validation = validateRecording({
    mimeType: file.type,
    sizeBytes: file.size,
    durationMs: Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : null,
  })
  if (!validation.ok) {
    return NextResponse.json({ ok: false, error: validation.error }, { status: 400 })
  }
  try {
    const buffer = new Uint8Array(await file.arrayBuffer())
    const hotwords = await loadVoiceHotwords().catch(() => [])
    const { text, model } = await transcribeRecording(buffer, file.type, validation.extension, {
      hotwords,
    })
    return NextResponse.json({ ok: true, text, model })
  } catch (e) {
    if (e instanceof VoiceTranscribeError) {
      const status = e.code === 'AI_NOT_CONFIGURED' ? 422 : 502
      return NextResponse.json({ ok: false, error: e.message, code: e.code }, { status })
    }
    const requestId = logServerError('POST /api/dashboard-assistant/transcribe', e)
    return NextResponse.json({ ok: false, error: 'INTERNAL', requestId }, { status: 500 })
  }
}
