'use client'

import { Star } from 'lucide-react'

import { cn } from '@/lib/utils'

export function StarRating({
  value,
  onChange,
  size = 18,
  max = 5,
  readOnly = false,
  allowClear = true,
}: {
  value: number | null | undefined
  onChange?: (v: number | null) => void
  size?: number
  max?: number
  readOnly?: boolean
  allowClear?: boolean
}) {
  return (
    <div className="inline-flex items-center gap-0.5">
      {Array.from({ length: max }).map((_, i) => {
        const idx = i + 1
        const filled = (value ?? 0) >= idx
        return (
          <button
            key={idx}
            type="button"
            disabled={readOnly}
            onClick={() => {
              if (readOnly || !onChange) return
              if (allowClear && value === idx) onChange(null)
              else onChange(idx)
            }}
            className={cn(
              'p-0.5 rounded-sm transition-colors',
              !readOnly && 'hover:scale-110 cursor-pointer',
              readOnly && 'cursor-default',
            )}
            aria-label={`${idx} 星`}
          >
            <Star
              style={{ width: size, height: size }}
              className={cn(
                'transition-colors',
                filled ? 'fill-amber-400 text-amber-500' : 'text-muted-foreground/40',
              )}
            />
          </button>
        )
      })}
    </div>
  )
}
