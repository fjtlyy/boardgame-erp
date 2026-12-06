/**
 * 客户端临时 ID（BOM draftId 等）。
 * crypto.randomUUID 仅在 Secure Context 可用；LAN 直连 http://192.168.x.x 时需 fallback。
 * fallback 仍输出 UUID v4 格式，以便通过服务端 z.string().uuid() 校验。
 */
export function generateClientId(): string {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID()
  }
  // RFC 4122 UUID v4（非加密随机，仅保证格式合法）
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0
    const v = c === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}
