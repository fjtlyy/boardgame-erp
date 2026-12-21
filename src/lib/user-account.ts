/**
 * 账号管理纯逻辑（校验与保护规则），不碰 DB，可单测。
 * 服务端执行在 src/server/users.ts，页面在 (dashboard)/users。
 */

export type UserRole = 'admin' | 'staff'

export const USER_ROLE_LABELS: Record<UserRole, string> = {
  admin: '管理员',
  staff: '员工',
}

export const MIN_PASSWORD_LENGTH = 10

export type AccountValidation =
  | { ok: true; username: string; role: UserRole }
  | { ok: false; error: string }

export function validateNewAccount(input: {
  username: string
  password: string
  role: string
}): AccountValidation {
  const username = input.username.trim()
  if (!username) return { ok: false, error: '用户名不能为空' }
  if (username.length > 64) return { ok: false, error: '用户名太长（最多 64 字）' }
  if (/\s/.test(username)) return { ok: false, error: '用户名不能含空格' }
  if (input.password.length < MIN_PASSWORD_LENGTH) {
    return { ok: false, error: `密码至少 ${MIN_PASSWORD_LENGTH} 位` }
  }
  if (input.role !== 'admin' && input.role !== 'staff') {
    return { ok: false, error: '角色只能是管理员或员工' }
  }
  return { ok: true, username, role: input.role }
}

export function validatePassword(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `密码至少 ${MIN_PASSWORD_LENGTH} 位`
  return null
}

/**
 * 停用/降级保护：不能动自己；不能停用或降级最后一个在用管理员
 * （否则系统无人能进账号管理）。返回错误文案，null = 允许。
 */
export function guardAdminRemoval(input: {
  actorId: string
  targetId: string
  targetRole: string
  targetActive: boolean
  /** 在用管理员总数（含目标） */
  activeAdminCount: number
  kind: 'disable' | 'demote'
}): string | null {
  if (input.actorId === input.targetId) {
    return input.kind === 'disable' ? '不能停用自己的账号' : '不能把自己的账号降级'
  }
  if (input.targetRole === 'admin' && input.targetActive && input.activeAdminCount <= 1) {
    return '这是最后一个在用管理员，不能停用或降级'
  }
  return null
}

/** 生成临时密码（字母+数字，避开易混字符），管理员建号/重置时显示一次 */
export function generateTempPassword(length = 14): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'
  const bytes = new Uint8Array(length)
  globalThis.crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('')
}
