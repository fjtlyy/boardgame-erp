'use client'

import dynamic from 'next/dynamic'

import type { PalletPlan } from '@/lib/pack-calc'

const CartonScene = dynamic(() => import('./pack-scene').then((m) => m.CartonScene), {
  ssr: false,
  loading: () => <SceneFallback />,
})

const PalletScene = dynamic(() => import('./pack-scene').then((m) => m.PalletScene), {
  ssr: false,
  loading: () => <SceneFallback />,
})

function SceneFallback() {
  return (
    <div className="flex h-[420px] items-center justify-center rounded-lg border bg-[#f4f0e8] text-sm text-muted-foreground">
      正在加载三维视图…
    </div>
  )
}

export function CartonView(
  props: {
    productL: number
    productW: number
    productH: number
    nL: number
    nW: number
    nH: number
    outerL: number
    outerW: number
    outerH: number
    wall: number
  },
) {
  return (
    <div className="h-[420px] overflow-hidden rounded-lg border">
      <CartonScene {...props} />
    </div>
  )
}

export function PalletView({ plan }: { plan: PalletPlan }) {
  return (
    <div className="h-[420px] overflow-hidden rounded-lg border">
      <PalletScene plan={plan} />
    </div>
  )
}
