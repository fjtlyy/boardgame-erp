'use client'

import { Badge } from '@/components/ui/badge'

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function formatScalar(v: unknown): string {
  if (v === null) return 'null'
  if (v === undefined) return '—'
  if (typeof v === 'string') return v
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : String(v)
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  return String(v)
}

export function JsonKV({
  value,
  title,
}: {
  value: unknown
  title?: string
}) {
  if (!isPlainObject(value) && !Array.isArray(value)) {
    return (
      <div className="text-xs text-muted-foreground">
        {title && <span className="mr-2">{title}</span>}
        <Badge variant="secondary" className="font-mono">{formatScalar(value)}</Badge>
      </div>
    )
  }
  return (
    <div className="space-y-2">
      {title && <div className="text-xs font-medium text-muted-foreground">{title}</div>}
      <div className="text-xs font-mono whitespace-pre-wrap break-words rounded-md border bg-muted/30 p-3">
        {safeStringify(value)}
      </div>
    </div>
  )
}

function safeStringify(v: unknown): string {
  try {
    const seen = new WeakSet<object>()
    return JSON.stringify(
      v,
      (key, value) => {
        if (typeof value === 'object' && value !== null) {
          if (seen.has(value)) return '[Circular]'
          seen.add(value)
        }
        return value
      },
      2,
    )
  } catch {
    // fallback
    return String(v)
  }
}

