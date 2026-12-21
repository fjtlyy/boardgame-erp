import 'server-only'

import bcrypt from 'bcryptjs'
import { SignJWT, jwtVerify } from 'jose'
import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'

import { query } from '@/lib/db'
import { isPublicRegisterAllowed } from '@/lib/register-policy'
import { sessionSecretKey } from '@/lib/session-secret'

const SESSION_COOKIE = 'erp_session'

type SessionUser = {
  id: string
  username: string
  role: string
}

// 登录失败锁定：同一账号连续失败达到上限后锁定一段时间。
// 计数存数据库（erp.users.failed_login_attempts / locked_until，迁移 0023），
// 重启不丢失、多实例也一致；不引入新依赖。
// 注意：这防的是针对单个账号的在线爆破；跨账号喷洒（password spraying）
// 仍建议在 nginx / 网关层对 /login 做 limit_req。
const MAX_FAILED_LOGIN_ATTEMPTS = 5
const LOGIN_LOCK_MINUTES = 15

// 用户不存在时也跑一次 bcrypt 校验（与真实校验同成本），
// 避免响应时间差异泄露用户名是否存在。此哈希对应一个无意义口令，不是真实凭据。
const DUMMY_PASSWORD_HASH = '$2b$10$FBClNu9PD9ddWi2XFaj6wuLPdza6uVlgA/vO8bSMDP3brSGmxYlGe'

async function setSessionCookie(user: SessionUser, sessionVersion = 0) {
  const token = await new SignJWT({ username: user.username, role: user.role, sv: sessionVersion })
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

/** 改密后给当前会话重发 cookie（新 session_version），其他旧会话随版本递增失效 */
export async function refreshSessionCookie(user: SessionUser, sessionVersion: number) {
  await setSessionCookie(user, sessionVersion)
}

export async function loginAction(username: string, password: string) {
  'use server'

  const u = username.trim()
  if (!u || !password) return { ok: false as const, error: 'INVALID_CREDENTIALS' as const }

  const r = await query<{
    id: string
    username: string
    role: string
    password_hash: string
    locked_until: string | null
    active: boolean
    session_version: number | null
  }>(
    `SELECT id, username, role, password_hash, locked_until::text AS locked_until, active,
            session_version
     FROM erp.users WHERE username = $1 LIMIT 1`,
    [u],
  )
  const row = r.rows[0]
  if (!row) {
    // 与密码错误走同样的 bcrypt 成本，消除计时枚举
    await bcrypt.compare(password, DUMMY_PASSWORD_HASH)
    return { ok: false as const, error: 'INVALID_CREDENTIALS' as const }
  }

  const lockedUntilMs = row.locked_until ? Date.parse(row.locked_until) : NaN
  const isLocked = Number.isFinite(lockedUntilMs) && lockedUntilMs > Date.now()

  const ok = await bcrypt.compare(password, row.password_hash)
  if (!row.active) {
    // 停用账号与密码错误同口径，不暴露账号状态
    return { ok: false as const, error: 'INVALID_CREDENTIALS' as const }
  }
  if (isLocked) {
    // 锁定期间即使密码正确也拒绝；不更新计数，锁定到期自动解除
    return { ok: false as const, error: 'ACCOUNT_LOCKED' as const }
  }
  if (!ok) {
    // 原子递增失败计数；上一次锁定已到期时从 1 重新计。
    // 达到上限即写入 locked_until，本次直接返回锁定提示。
    const upd = await query<{ failed_login_attempts: number; locked_until: string | null }>(
      `WITH cur AS (
         SELECT CASE
                  WHEN locked_until IS NOT NULL AND locked_until <= now() THEN 1
                  ELSE failed_login_attempts + 1
                END AS n
         FROM erp.users WHERE id = $1
       )
       UPDATE erp.users
       SET failed_login_attempts = (SELECT n FROM cur),
           locked_until = CASE
             WHEN (SELECT n FROM cur) >= $2
             THEN now() + ($3::int * interval '1 minute')
             ELSE NULL
           END
       WHERE id = $1
       RETURNING failed_login_attempts, locked_until::text AS locked_until`,
      [row.id, MAX_FAILED_LOGIN_ATTEMPTS, LOGIN_LOCK_MINUTES],
    )
    if (upd.rows[0]?.locked_until) {
      return { ok: false as const, error: 'ACCOUNT_LOCKED' as const }
    }
    return { ok: false as const, error: 'INVALID_CREDENTIALS' as const }
  }

  await query(
    `UPDATE erp.users
     SET last_login_at = now(), failed_login_attempts = 0, locked_until = NULL
     WHERE id = $1`,
    [row.id],
  )
  await setSessionCookie({ id: row.id, username: row.username, role: row.role }, row.session_version ?? 0)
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

  // 密钥配置错误（缺失/太短）要显式抛错，不能被下面的 catch 吞成"未登录"
  const key = sessionSecretKey()

  let id: unknown
  let tokenSv = 0
  try {
    const { payload } = await jwtVerify(token, key)
    id = payload.sub
    // 旧 token 无 sv 声明按 0 处理；改密/重置/停用递增 session_version 后旧 token 失效
    tokenSv = typeof payload.sv === 'number' ? payload.sv : 0
  } catch {
    return null
  }
  if (typeof id !== 'string' || !id) return null

  // 查库确认用户仍存在且未停用，username / role 以数据库为准：
  // 删用户、停用、改角色后旧 token 立即按新状态生效，不再信任 token 里的旧声明。
  // 代价是每次调用多一次主键查询（内网低并发可接受）；
  // middleware 只验签名不查库（edge 无 DB 连接），真正的拦截靠这里和各入口的 requireUser。
  const r = await query<{
    id: string
    username: string
    role: string
    session_version: number | null
  }>(
    'SELECT id, username, role, session_version FROM erp.users WHERE id = $1 AND active LIMIT 1',
    [id],
  )
  const row = r.rows[0]
  if (!row) return null
  if ((row.session_version ?? 0) !== tokenSv) return null
  return { id: row.id, username: row.username, role: row.role }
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

