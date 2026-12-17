'use client'

import { useEffect, useState } from 'react'

import { parseCardSizeInput, type DieMatchResult } from '@/lib/die-match'
import { cn } from '@/lib/utils'

/**
 * 卡牌尺寸输入即时刀模提示：输入 63x88 立刻显示有无现成刀模；
 * 没有则显示前后最接近的两个尺寸。只提示、不改用户输入。
 */
export function DieMatchHint({ sizeText }: { sizeText: string }) {
  const [state, setState] = useState<{
    forText: string
    lines: string[]
    exact: boolean
  } | null>(null)

  useEffect(() => {
    const size = parseCardSizeInput(sizeText ?? '')
    if (!size) return
    const key = `${size.widthMm}x${size.heightMm}`
    const timer = setTimeout(() => {
      fetch(`/api/card-dies?size=${encodeURIComponent(key)}`)
        .then((r) => r.json())
        .then((j: { ok?: boolean; result?: DieMatchResult; lines?: string[] }) => {
          if (j.ok && j.result && j.lines) {
            setState({ forText: key, lines: j.lines, exact: j.result.kind === 'exact' })
          }
        })
        .catch(() => {})
    }, 300)
    return () => clearTimeout(timer)
  }, [sizeText])

  const size = parseCardSizeInput(sizeText ?? '')
  if (!size || !state || state.forText !== `${size.widthMm}x${size.heightMm}`) return null
  return (
    <div
      className={cn(
        'rounded-md border px-2.5 py-2 text-xs leading-relaxed',
        state.exact
          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
          : 'border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200',
      )}
      role="status"
    >
      {state.lines.map((line, i) => (
        <div key={i} className={i === 0 ? 'font-medium' : undefined}>
          {line}
        </div>
      ))}
    </div>
  )
}
