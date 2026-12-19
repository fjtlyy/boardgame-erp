/**
 * 客户端临时 ID（BOM draftId 等）。
 * crypto.randomUUID 仅在 Secure Context 可用；LAN 直连 http://192.168.x.x 时需 fallback。
 * fallback 仍输出 UUID v4 格式，以便通过服务端 z.string().uuid() 校验。
 */
export function generateClientId(): string {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID()
  }
  // RFC 4122 UUID v4。getRandomValues 在非安全上下文也可用，优先用它保证唯一性；
  // 实在没有才退回 Math.random。格式必须合法，否则服务端幂等键校验会拒绝确认卡。
  const bytes = new Uint8Array(16)
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = (Math.random() * 256) | 0
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
