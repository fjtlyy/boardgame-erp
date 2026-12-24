import { describe, expect, it } from 'vitest'

import {
  AUTO_REFRESH_PAUSE_LABELS,
  CONSOLE_AUTO_REFRESH_MS,
  IDLE_ASSISTANT_ACTIVITY,
  autoRefreshPauseReason,
  confirmCardBlocksAutoRefresh,
  confirmCardTransition,
  formatRefreshCountdown,
  formatUpdatedAt,
} from '@/lib/console-refresh'

describe('自动刷新暂停判定', () => {
  it('间隔为用户拍板的 5 分钟', () => {
    expect(CONSOLE_AUTO_REFRESH_MS).toBe(5 * 60 * 1000)
  })

  it('空闲且页面可见时不暂停', () => {
    expect(
      autoRefreshPauseReason({ documentHidden: false, activity: IDLE_ASSISTANT_ACTIVITY }),
    ).toBeNull()
  })

  it('页面后台优先于其他原因', () => {
    expect(
      autoRefreshPauseReason({
        documentHidden: true,
        activity: { typing: true, voiceBusy: true, uploading: true, pendingConfirm: true },
      }),
    ).toBe('hidden')
  })

  it('待确认卡片优先于语音/上传/输入', () => {
    expect(
      autoRefreshPauseReason({
        documentHidden: false,
        activity: { typing: true, voiceBusy: true, uploading: true, pendingConfirm: true },
      }),
    ).toBe('pending-confirm')
  })

  it('语音、上传、输入依次判定', () => {
    const base = { documentHidden: false }
    expect(
      autoRefreshPauseReason({
        ...base,
        activity: { typing: true, voiceBusy: true, uploading: true, pendingConfirm: false },
      }),
    ).toBe('voice')
    expect(
      autoRefreshPauseReason({
        ...base,
        activity: { typing: true, voiceBusy: false, uploading: true, pendingConfirm: false },
      }),
    ).toBe('uploading')
    expect(
      autoRefreshPauseReason({
        ...base,
        activity: { typing: true, voiceBusy: false, uploading: false, pendingConfirm: false },
      }),
    ).toBe('typing')
  })

  it('每个暂停原因都有中文标注', () => {
    for (const label of Object.values(AUTO_REFRESH_PAUSE_LABELS)) {
      expect(label.length).toBeGreaterThan(0)
    }
    expect(AUTO_REFRESH_PAUSE_LABELS.typing).toBe('正在输入')
  })
})

describe('倒计时与更新时间文案', () => {
  it('mm:ss 格式', () => {
    expect(formatRefreshCountdown(5 * 60 * 1000)).toBe('5:00')
    expect(formatRefreshCountdown(61_000)).toBe('1:01')
    expect(formatRefreshCountdown(9_500)).toBe('0:10')
  })

  it('到期显示即将刷新', () => {
    expect(formatRefreshCountdown(0)).toBe('即将刷新')
    expect(formatRefreshCountdown(-1000)).toBe('即将刷新')
  })

  it('上次更新 HH:mm:ss 补零', () => {
    expect(formatUpdatedAt(new Date(2026, 11, 24, 9, 5, 3))).toBe('09:05:03')
  })
})

describe('AI 确认卡状态机', () => {
  it('正常路径 idle→pending→running→done', () => {
    let st = confirmCardTransition('idle', 'request')
    expect(st).toBe('pending')
    st = confirmCardTransition(st, 'confirm')
    expect(st).toBe('running')
    st = confirmCardTransition(st, 'succeed')
    expect(st).toBe('done')
  })

  it('取消不执行，可重新请求', () => {
    let st = confirmCardTransition('pending', 'cancel')
    expect(st).toBe('cancelled')
    // 取消后直接 confirm 无效，必须重新 request
    expect(confirmCardTransition(st, 'confirm')).toBe('cancelled')
    st = confirmCardTransition(st, 'request')
    expect(st).toBe('pending')
  })

  it('running/done 重复确认无效，防重复提交', () => {
    expect(confirmCardTransition('running', 'confirm')).toBe('running')
    expect(confirmCardTransition('done', 'confirm')).toBe('done')
    expect(confirmCardTransition('running', 'request')).toBe('running')
    expect(confirmCardTransition('running', 'cancel')).toBe('running')
    expect(confirmCardTransition('running', 'reset')).toBe('running')
  })

  it('失败进 error，可重新请求重试', () => {
    let st = confirmCardTransition('running', 'fail')
    expect(st).toBe('error')
    st = confirmCardTransition(st, 'request')
    expect(st).toBe('pending')
  })

  it('pending/running 暂停自动刷新，其余不暂停', () => {
    expect(confirmCardBlocksAutoRefresh('pending')).toBe(true)
    expect(confirmCardBlocksAutoRefresh('running')).toBe(true)
    expect(confirmCardBlocksAutoRefresh('idle')).toBe(false)
    expect(confirmCardBlocksAutoRefresh('done')).toBe(false)
    expect(confirmCardBlocksAutoRefresh('cancelled')).toBe(false)
    expect(confirmCardBlocksAutoRefresh('error')).toBe(false)
  })
})
