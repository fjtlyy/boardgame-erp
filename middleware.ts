import { NextResponse, type NextRequest } from 'next/server'
import { jwtVerify } from 'jose'

import { buildLoginRedirectUrl } from '@/lib/auth-redirect'
import { isPublicRegisterAllowed } from '@/lib/register-policy'
import { sessionSecretKey } from '@/lib/session-secret'

const SESSION_COOKIE = 'erp_session'

const PUBLIC_PREFIXES = ['/login', '/register', '/api/health', '/manifest.webmanifest', '/icons', '/sw.js', '/offline.html']

function isPublicPath(pathname: string) {
  return PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`))
}

export async function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl

  if (!isPublicRegisterAllowed() && (pathname === '/register' || pathname.startsWith('/register/'))) {
    return NextResponse.redirect(new URL('/login', req.url))
  }

  if (isPublicPath(pathname)) return NextResponse.next()

  const token = req.cookies.get(SESSION_COOKIE)?.value
  if (!token) {
    if (pathname.startsWith('/api/')) {
      return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
    }
    return NextResponse.redirect(new URL(buildLoginRedirectUrl(pathname, search), req.url))
  }

  // 密钥缺失/太短在此显式抛错（500 + 日志指引），不被 catch 吞成 401
  const key = sessionSecretKey()
  try {
    await jwtVerify(token, key)
    return NextResponse.next()
  } catch {
    if (pathname.startsWith('/api/')) {
      return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
    }
    return NextResponse.redirect(new URL(buildLoginRedirectUrl(pathname, search), req.url))
  }
}

export const config = {
  matcher: ['/((?!_next|favicon.ico).*)'],
}

