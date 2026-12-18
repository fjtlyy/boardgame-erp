'use client'

import { useEffect, useState } from 'react'

import {
  parseCardSizeInput,
  type CardDie,
  type DieMatchResult,
} from '@/lib/die-match'
import { cn } from '@/lib/utils'

/**
 * 卡牌尺寸输入即时刀模提示：输入 63x88 立刻显示有无现成刀模；
 * 没有则显示前后最接近的两个尺寸。只提示、不改用户输入。
 */
export function DieMatchHint({
  sizeText,
  currentRadiusMm,
  onApplyDie,
}: {
  sizeText: string
  currentRadiusMm?: number
  onApplyDie?: (die: CardDie, swapped: boolean) => void
}) {
  const [state, setState] = useState<{
    forText: string
    lines: string[]
    exact: boolean
    result: DieMatchResult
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
            setState({ forText: key, lines: j.lines, exact: j.result.kind === 'exact', result: j.result })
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
      {onApplyDie ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {(state.result.kind === 'exact'
            ? [
                ...state.result.sameOrientation.map((die) => ({ die, swapped: false })),
                ...state.result.swapped.map((die) => ({ die, swapped: true })),
              ]
            : [
                ...(state.result.smaller?.dies.map((die) => ({ die, swapped: false })) ?? []),
                ...(state.result.larger?.dies.map((die) => ({ die, swapped: false })) ?? []),
              ]
          ).map(({ die, swapped }) => (
            <button
              key={`${die.id ?? die.model}-${swapped ? 'swapped' : 'same'}`}
              type="button"
              className="rounded border border-current/30 bg-background/60 px-2 py-1 font-medium hover:bg-background"
              onClick={() => onApplyDie(die, swapped)}
            >
              采用 {die.model}
              {die.cornerRadiusMm != null ? ` · R${die.cornerRadiusMm}` : ''}
              {swapped ? ' · 旋转' : ''}
            </button>
          ))}
        </div>
      ) : null}
      {state.result.kind === 'exact' &&
      currentRadiusMm != null &&
      [...state.result.sameOrientation, ...state.result.swapped].every(
        (die) =>
          die.cornerRadiusMm != null &&
          Math.abs(die.cornerRadiusMm - currentRadiusMm) > 0.001,
      ) ? (
        <div className="mt-1 font-medium">
          注意：尺寸有现成刀模，但圆角与当前 R{currentRadiusMm} 不一致，请采用对应型号或确认圆角。
        </div>
      ) : null}
    </div>
  )
}
