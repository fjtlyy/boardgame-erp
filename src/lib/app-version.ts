// 控制台版本号显示：构建时注入（next.config.ts 的 env），运行时不联网查询。
// 注入来源优先级：部署脚本传入的 APP_BUILD_COMMIT / APP_BUILD_TIME
//   → 本地构建时 git 当前 commit → 仅 package.json 版本号降级。
// 本地开发（next dev）统一显示 dev，避免把开发机 commit 误认成部署版本。

export interface AppVersionInfo {
  /** package.json 版本号，如 0.1.0 */
  version: string
  /** 完整 Git commit（可能带 +dirty 后缀），无注入时为 null */
  commit: string | null
  /** 短 commit（7 位，可能带 +dirty），无注入时为 null */
  shortCommit: string | null
  /** 构建/部署时间 ISO 字符串，无注入或不合法时为 null */
  buildTime: string | null
  /** 是否本地开发显示 */
  isDev: boolean
}

export interface AppVersionEnv {
  NEXT_PUBLIC_APP_VERSION?: string
  NEXT_PUBLIC_BUILD_COMMIT?: string
  NEXT_PUBLIC_BUILD_TIME?: string
}

const COMMIT_RE = /^[0-9a-f]{7,40}(\+dirty)?$/i

function clean(value: string | undefined): string | null {
  const v = value?.trim()
  return v ? v : null
}

/** 纯函数：把构建时注入的环境变量解析成版本信息，非法值一律降级为 null。 */
export function resolveAppVersion(env: AppVersionEnv): AppVersionInfo {
  const rawVersion = clean(env.NEXT_PUBLIC_APP_VERSION)
  if (rawVersion === 'dev') {
    return { version: 'dev', commit: null, shortCommit: null, buildTime: null, isDev: true }
  }
  const version = rawVersion ?? '0.0.0'

  const rawCommit = clean(env.NEXT_PUBLIC_BUILD_COMMIT)
  const commit = rawCommit && COMMIT_RE.test(rawCommit) ? rawCommit.toLowerCase() : null
  const shortCommit = commit
    ? commit.replace('+dirty', '').slice(0, 7) + (commit.endsWith('+dirty') ? '+dirty' : '')
    : null

  const rawTime = clean(env.NEXT_PUBLIC_BUILD_TIME)
  const buildTime = rawTime && !Number.isNaN(Date.parse(rawTime)) ? rawTime : null

  return { version, commit, shortCommit, buildTime, isDev: false }
}

/** 构建日期按 Asia/Shanghai 显示 YYYY-MM-DD；无时间或不合法返回 null。 */
export function formatBuildDate(buildTime: string | null): string | null {
  if (!buildTime) return null
  const date = new Date(buildTime)
  if (Number.isNaN(date.getTime())) return null
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

/** 徽章上的一行短标签，如 v0.1.0 · 6a3da91 · 2026-12-16。 */
export function formatVersionLabel(info: AppVersionInfo): string {
  if (info.isDev) return 'dev'
  const segments = [`v${info.version}`]
  if (info.shortCommit) segments.push(info.shortCommit)
  const date = formatBuildDate(info.buildTime)
  if (date) segments.push(date)
  return segments.join(' · ')
}

/** 悬停详情：完整 commit 与构建时间，方便和 git log 对照核对是否最新。 */
export function formatVersionDetail(info: AppVersionInfo): string {
  if (info.isDev) return '本地开发版本（next dev），非部署构建'
  const lines = [`版本 v${info.version}`]
  lines.push(info.commit ? `Git commit：${info.commit}` : 'Git commit：未注入（仅版本号）')
  if (info.commit?.endsWith('+dirty')) {
    lines.push('注意：构建时工作区有未提交改动，commit 后缀 +dirty')
  }
  lines.push(info.buildTime ? `构建时间：${info.buildTime}` : '构建时间：未注入')
  lines.push('核对是否最新：与仓库 git log --oneline -1 的短 commit 对照')
  return lines.join('\n')
}

/** 读取构建时注入的版本信息（服务端组件调用）。 */
export function getAppVersion(): AppVersionInfo {
  return resolveAppVersion({
    NEXT_PUBLIC_APP_VERSION: process.env.NEXT_PUBLIC_APP_VERSION,
    NEXT_PUBLIC_BUILD_COMMIT: process.env.NEXT_PUBLIC_BUILD_COMMIT,
    NEXT_PUBLIC_BUILD_TIME: process.env.NEXT_PUBLIC_BUILD_TIME,
  })
}
