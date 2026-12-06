'use server'

import 'server-only'

import { cookies } from 'next/headers'

const SESSION_COOKIE = 'erp_session'

export async function logoutAction() {
  const cookieStore = await cookies()
  cookieStore.set(SESSION_COOKIE, '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 0,
  })
}
