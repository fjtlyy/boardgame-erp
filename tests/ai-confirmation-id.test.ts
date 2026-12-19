import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { generateClientId } from '@/lib/client-id'
import { isValidIdempotencyKey } from '@/lib/mobile-chat'

// 真实失败场景：手机经 LAN http://192.168.x.x:3000 访问（非安全上下文），
// crypto.randomUUID 不存在。确认卡 fallback 若生成非 UUID 标识，
// 服务端 isValidIdempotencyKey 会拒绝，点「允许」报「确认标识不合法」。
describe('AI 确认卡标识（非安全上下文）', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('无 randomUUID 时仍生成服务端认可的 UUID 标识', () => {
    vi.stubGlobal('crypto', {
      getRandomValues: (arr: Uint8Array) => {
        for (let i = 0; i < arr.length; i++) arr[i] = (i * 37 + 11) % 256
        return arr
      },
    })
    const key = generateClientId()
    expect(isValidIdempotencyKey(key)).toBe(true)
    expect(key[14]).toBe('4') // UUID v4
  })

  it('连 getRandomValues 都没有时格式仍合法且不重复', () => {
    vi.stubGlobal('crypto', {})
    const keys = new Set(Array.from({ length: 200 }, () => generateClientId()))
    expect(keys.size).toBe(200)
    for (const k of keys) expect(isValidIdempotencyKey(k)).toBe(true)
  })

  it('旧的 ai-时间戳 fallback 确实会被服务端拒绝（根因回归）', () => {
    expect(isValidIdempotencyKey(`ai-${Date.now()}-abc123`)).toBe(false)
  })

  it('确认卡与手机聊天入口统一用 generateClientId，不再自写 fallback', () => {
    const cards = readFileSync(
      join(process.cwd(), 'src/components/ai-control/ActionCards.tsx'),
      'utf8',
    )
    const mobile = readFileSync(join(process.cwd(), 'src/app/m/MobileChat.tsx'), 'utf8')
    expect(cards).toContain('generateClientId')
    expect(cards).not.toContain('ai-${Date.now()}')
    expect(mobile).toContain('generateClientId')
  })
})
