import { afterEach, describe, expect, it, vi } from 'vitest'

import { isPublicRegisterAllowed } from '@/lib/register-policy'

describe('isPublicRegisterAllowed（自助注册默认关闭）', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it.each([undefined, '', '0', 'false', 'no', 'yes', '2', 'on', 'garbage', '  '])(
    'value=%j 时关闭',
    (value) => {
      expect(isPublicRegisterAllowed(value)).toBe(false)
    },
  )

  it.each(['1', 'true', 'TRUE', ' True ', ' 1 '])('value=%j 时开放', (value) => {
    expect(isPublicRegisterAllowed(value)).toBe(true)
  })

  it('未设置环境变量时默认关闭', () => {
    vi.stubEnv('ALLOW_PUBLIC_REGISTER', '')
    // stubEnv 设为空串等同未配置的有效值；再直接删掉验证 undefined 分支
    delete process.env.ALLOW_PUBLIC_REGISTER
    expect(isPublicRegisterAllowed()).toBe(false)
  })

  it('环境变量显式为 1 时开放', () => {
    vi.stubEnv('ALLOW_PUBLIC_REGISTER', '1')
    expect(isPublicRegisterAllowed()).toBe(true)
  })
})
