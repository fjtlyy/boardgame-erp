/**
 * 控制台刷新与 AI 确认卡的纯逻辑（第 3 批）。
 * 暂停判定与确认状态机抽成纯函数，便于单测；组件只负责接线。
 */

/** 自动刷新间隔：用户拍板 5 分钟 */
export const CONSOLE_AUTO_REFRESH_MS = 5 * 60 * 1000

/** 助手当前活动状态，由 AssistantPanel 上报给刷新条 */
export type AssistantActivity = {
  /** 输入框有内容或正在聚焦输入 */
  typing: boolean
  /** 语音识别中 / 录音中 / 转写中 */
  voiceBusy: boolean
  /** 文件上传/解析/导入中，或助手请求处理中 */
  uploading: boolean
  /** 有待用户确认的卡片（导入预览、导入确认、草稿、差异确认） */
  pendingConfirm: boolean
}

export const IDLE_ASSISTANT_ACTIVITY: AssistantActivity = {
  typing: false,
  voiceBusy: false,
  uploading: false,
  pendingConfirm: false,
}

export type AutoRefreshPauseReason =
  | 'hidden'
  | 'pending-confirm'
  | 'voice'
  | 'uploading'
  | 'typing'

export const AUTO_REFRESH_PAUSE_LABELS: Record<AutoRefreshPauseReason, string> = {
  hidden: '页面在后台',
  'pending-confirm': '有待确认卡片',
  voice: '正在语音输入',
  uploading: '正在上传/处理',
  typing: '正在输入',
}

/**
 * 自动刷新暂停判定。优先级：后台 > 待确认 > 语音 > 上传 > 输入。
 * 返回 null 表示可以自动刷新。手动刷新不受此限制（用户主动点）。
 */
export function autoRefreshPauseReason(input: {
  documentHidden: boolean
  activity: AssistantActivity
}): AutoRefreshPauseReason | null {
  if (input.documentHidden) return 'hidden'
  if (input.activity.pendingConfirm) return 'pending-confirm'
  if (input.activity.voiceBusy) return 'voice'
  if (input.activity.uploading) return 'uploading'
  if (input.activity.typing) return 'typing'
  return null
}

/** 倒计时文案：mm:ss；到期或已过显示「即将刷新」 */
export function formatRefreshCountdown(remainingMs: number): string {
  if (remainingMs <= 0) return '即将刷新'
  const totalSeconds = Math.ceil(remainingMs / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

/** 上次更新时间文案（本地时区 HH:mm:ss） */
export function formatUpdatedAt(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/**
 * AI 写入确认卡状态机：
 * idle --request--> pending --confirm--> running --succeed--> done
 *                        |                    \--fail--> error --request--> pending（可重试）
 *                        \--cancel--> cancelled --request--> pending
 * running/done 时重复 confirm 无效，防重复提交。
 */
export type ConfirmCardState = 'idle' | 'pending' | 'running' | 'done' | 'cancelled' | 'error'

export type ConfirmCardEvent = 'request' | 'confirm' | 'cancel' | 'succeed' | 'fail' | 'reset'

export function confirmCardTransition(
  state: ConfirmCardState,
  event: ConfirmCardEvent,
): ConfirmCardState {
  switch (event) {
    case 'request':
      return state === 'running' || state === 'pending' ? state : 'pending'
    case 'confirm':
      return state === 'pending' ? 'running' : state
    case 'cancel':
      return state === 'pending' ? 'cancelled' : state
    case 'succeed':
      return state === 'running' ? 'done' : state
    case 'fail':
      return state === 'running' ? 'error' : state
    case 'reset':
      return state === 'running' ? state : 'idle'
  }
}

/** 该状态下是否算「有待确认卡片」（暂停自动刷新） */
export function confirmCardBlocksAutoRefresh(state: ConfirmCardState): boolean {
  return state === 'pending' || state === 'running'
}
