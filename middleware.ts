import { NextResponse, type NextRequest } from 'next/server'
import { jwtVerify } from 'jose'

const SESSION_COOKIE = 'erp_session'

const PUBLIC_PREFIXES = ['/login', '/register', '/api/health']

function isPublicPath(pathname: string) {
  return PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`))
}

function isRegisterAllowed() {
  return process.env.ALLOW_PUBLIC_REGISTER !== '0'
}

function sessionSecretKey() {
  const v = process.env.SESSION_SECRET
  if (!v) throw new Error('SESSION_SECRET is required')
  return new TextEncoder().encode(v)
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl

  if (!isRegisterAllowed() && (pathname === '/register' || pathname.startsWith('/register/'))) {
    return NextResponse.redirect(new URL('/login', req.url))
  }

  if (isPublicPath(pathname)) return NextResponse.next()

  const token = req.cookies.get(SESSION_COOKIE)?.value
  if (!token) {
    if (pathname.startsWith('/api/')) {
      return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
    }
    return NextResponse.redirect(new URL('/login', req.url))
  }

  try {
    await jwtVerify(token, sessionSecretKey())
    return NextResponse.next()
  } catch {
    if (pathname.startsWith('/api/')) {
      return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
    }
    return NextResponse.redirect(new URL('/login', req.url))
  }
}

export const config = {
  matcher: ['/((?!_next|favicon.ico).*)'],
}

