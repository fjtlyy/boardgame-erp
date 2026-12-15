import 'server-only'

import bcrypt from 'bcryptjs'
import { SignJWT, jwtVerify } from 'jose'
import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'

import { query } from '@/lib/db'
import { isPublicRegisterAllowed } from '@/lib/register-policy'

const SESSION_COOKIE = 'erp_session'

type SessionUser = {
  id: string
  username: string
  role: string
}

function requireEnv(name: string) {
  const v = process.env[name]
  if (!v) throw new Error(`${name} is required`)
  return v
}

function sessionSecretKey() {
  return new TextEncoder().encode(requireEnv('SESSION_SECRET'))
}

async function setSessionCookie(user: SessionUser) {
  const token = await new SignJWT({ username: user.username, role: user.role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.id)
    .setIssuedAt()
    // 30 days
    .setExpirationTime('30d')
    .sign(sessionSecretKey())

  // 依据真实请求协议决定是否给 cookie 加 Secure：
  // - LAN 直连 HTTP（无 x-forwarded-proto 或 != 'https'）→ 不加 Secure，浏览器才肯收
  // - 公网 nginx 反代 HTTPS（需在 nginx 设 proxy_set_header X-Forwarded-Proto $scheme;）→ Secure
  const reqHeaders = await headers()
  const isHttps = reqHeaders.get('x-forwarded-proto') === 'https'

  const cookieStore = await cookies()
  cookieStore.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttps,
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  })
}

export async function loginAction(username: string, password: string) {
  'use server'

  const u = username.trim()
  if (!u || !password) return { ok: false as const, error: 'INVALID_CREDENTIALS' as const }

  const r = await query<{ id: string; username: string; role: string; password_hash: string }>(
    'SELECT id, username, role, password_hash FROM erp.users WHERE username = $1 LIMIT 1',
    [u],
  )
  const row = r.rows[0]
  if (!row) return { ok: false as const, error: 'INVALID_CREDENTIALS' as const }

  const ok = await bcrypt.compare(password, row.password_hash)
  if (!ok) return { ok: false as const, error: 'INVALID_CREDENTIALS' as const }

  await query('UPDATE erp.users SET last_login_at = now() WHERE id = $1', [row.id])
  await setSessionCookie({ id: row.id, username: row.username, role: row.role })
  return { ok: true as const }
}

export async function registerAction(username: string, password: string) {
  'use server'

  // 动作内再校验一次开关，不只靠 middleware 拦 /register 路径：
  // Server Action 是 POST 端点，路径拦截不是唯一防线。
  if (!isPublicRegisterAllowed()) return { ok: false as const, error: 'REGISTER_DISABLED' as const }

  const u = username.trim()
  if (!u) return { ok: false as const, error: 'INVALID_INPUT' as const }
  if (password.length < 10) return { ok: false as const, error: 'INVALID_INPUT' as const }

  const passwordHash = await bcrypt.hash(password, 10)

  try {
    await query(
      "INSERT INTO erp.users (username, password_hash, role) VALUES ($1, $2, 'staff')",
      [u, passwordHash],
    )
    return { ok: true as const }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (msg.toLowerCase().includes('unique') || msg.toLowerCase().includes('duplicate')) {
      return { ok: false as const, error: 'USERNAME_TAKEN' as const }
    }
    throw e
  }
}

export async function getCurrentUser(): Promise<SessionUser | null> {
  const cookieStore = await cookies()
  const token = cookieStore.get(SESSION_COOKIE)?.value
  if (!token) return null

  try {
    const { payload } = await jwtVerify(token, sessionSecretKey())
    const id = payload.sub
    const username = payload.username
    const role = payload.role

    if (typeof id !== 'string' || typeof username !== 'string' || typeof role !== 'string') return null
    return { id, username, role }
  } catch {
    return null
  }
}

export async function requireUser(): Promise<SessionUser> {
  const user = await getCurrentUser()
  if (!user) redirect('/login')
  return user
}

/** 仅管理员可访问的页面入口用（非 admin 跳回首页） */
export async function requireAdmin(): Promise<SessionUser> {
  const user = await requireUser()
  if (user.role !== 'admin') redirect('/')
  return user
}

/**
 * API 路由 / 返回结果型的 Server Action 用：非 admin 返回 null，
 * 由调用方返回 403 或错误结果（requireAdmin 的 redirect 不适合这类入口，
 * fetch 拿到重定向 HTML 会解析失败）。
 */
export async function getAdminUser(): Promise<SessionUser | null> {
  const user = await getCurrentUser()
  return user?.role === 'admin' ? user : null
}

