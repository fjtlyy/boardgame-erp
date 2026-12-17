import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { buildLoginRedirectUrl, sanitizeNextPath } from '@/lib/auth-redirect'

describe('登录回跳路径安全清洗（?next=）', () => {
  it('允许站内合法路径（如 /m、带查询参数订单页）', () => {
    expect(sanitizeNextPath('/m')).toBe('/m')
    expect(sanitizeNextPath('/orders?deliveryOverdue=1')).toBe('/orders?deliveryOverdue=1')
    expect(sanitizeNextPath('/orders/abc-123')).toBe('/orders/abc-123')
  })

  it('拒绝外部 URL、协议相对路径、反斜杠、控制字符与登录/API 路径', () => {
    expect(sanitizeNextPath(undefined)).toBe('/')
    expect(sanitizeNextPath('')).toBe('/')
    expect(sanitizeNextPath('https://evil.example/m')).toBe('/')
    expect(sanitizeNextPath('//evil.example/m')).toBe('/')
    expect(sanitizeNextPath('/\\evil.example')).toBe('/')
    expect(sanitizeNextPath('/m\r\nSet-Cookie: a=1')).toBe('/')
    expect(sanitizeNextPath('/login')).toBe('/')
    expect(sanitizeNextPath('/login?next=/m')).toBe('/')
    expect(sanitizeNextPath('/register')).toBe('/')
    expect(sanitizeNextPath('/api/health')).toBe('/')
    expect(sanitizeNextPath('/sw.js')).toBe('/')
  })

  it('构造登录跳转链接：首页不带 next，子页带编码后的 next', () => {
    expect(buildLoginRedirectUrl('/')).toBe('/login')
    expect(buildLoginRedirectUrl('/m')).toBe('/login?next=%2Fm')
    expect(buildLoginRedirectUrl('/orders', '?deliveryOverdue=1')).toBe(
      '/login?next=%2Forders%3FdeliveryOverdue%3D1',
    )
    expect(buildLoginRedirectUrl('//evil.com')).toBe('/login')
  })

  it('middleware 与登录页接入回跳逻辑（静态核查）', () => {
    const mw = readFileSync(join(process.cwd(), 'middleware.ts'), 'utf8')
    const login = readFileSync(join(process.cwd(), 'src/app/(auth)/login/page.tsx'), 'utf8')
    expect(mw).toContain('buildLoginRedirectUrl')
    expect(login).toContain('sanitizeNextPath')
    expect(login).toContain('name="next"')
  })
})
