/**
 * 登录回跳路径安全清洗（纯函数，可单测）。
 * 只允许站内相对路径，拒绝协议相对 URL（//evil.com）、反斜杠、控制字符、
 * 以及登录/注册/API/静态离线路径，防止开放重定向与重定向循环。
 */

const BLOCKED_NEXT_PREFIXES = ['/login', '/register', '/api/', '/sw.js', '/offline.html']

export function sanitizeNextPath(raw: string | null | undefined): string {
  if (!raw) return '/'
  const v = raw.trim()
  if (!v.startsWith('/') || v.startsWith('//') || v.includes('\\') || /[\u0000-\u001f\u007f]/.test(v)) {
    return '/'
  }
  const pathOnly = v.split(/[?#]/)[0]
  if (BLOCKED_NEXT_PREFIXES.some((p) => pathOnly === p || pathOnly.startsWith(`${p}/`) || (p.endsWith('/') && pathOnly.startsWith(p)))) {
    return '/'
  }
  return v
}

export function buildLoginRedirectUrl(pathname: string, search = ''): string {
  const safe = sanitizeNextPath(`${pathname}${search}`)
  return safe === '/' ? '/login' : `/login?next=${encodeURIComponent(safe)}`
}
