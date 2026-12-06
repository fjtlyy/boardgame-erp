/** 客户端 / 服务端均可调用：生成配件实例 SKU */
export function generateAccessorySku(): string {
  const hex =
    typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID
      ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`.slice(0, 12)
  return `ACC-${hex}`
}
