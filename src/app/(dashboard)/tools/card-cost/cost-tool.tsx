'use client'

import { useState } from 'react'

import { BoxCostCalculator } from './box-cost-calculator'
import { CardCostCalculator } from './card-cost-calculator'

type Mode = 'card' | 'box'

export function CostTool() {
  const [mode, setMode] = useState<Mode>('card')

  return (
    <div className="space-y-6">
      <div className="flex gap-2">
        {(
          [
            ['card', '卡牌'],
            ['box', '盒子'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={`h-9 rounded-md border px-4 text-sm ${
              mode === id
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-border bg-background'
            }`}
            onClick={() => setMode(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {mode === 'card' ? <CardCostCalculator /> : <BoxCostCalculator />}
    </div>
  )
}
