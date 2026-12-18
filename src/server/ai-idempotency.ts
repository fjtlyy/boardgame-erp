import 'server-only'

import { createHash } from 'node:crypto'

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`
}

/** 幂等键绑定的载荷指纹：同键不同动作/不同载荷视为冲突，不复用回执。 */
export function aiActionPayloadHash(actionType: string, payload: unknown): string {
  return createHash('sha256').update(`${actionType}\n${stableStringify(payload ?? {})}`).digest('hex')
}
