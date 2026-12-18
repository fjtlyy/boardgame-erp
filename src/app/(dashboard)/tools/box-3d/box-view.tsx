'use client'

import dynamic from 'next/dynamic'

import type { BoxDieline, CardDieline, RigidBoxDieline } from '@/lib/box-dieline'
import type { FaceArtworkSettingsBySlot, FaceArtworkUrls } from '@/lib/dieline/face-artwork'
import type { Dieline3dSpec } from '@/lib/dieline/types'

const BoxScene = dynamic(() => import('./box-scene').then((module) => module.BoxScene), {
  ssr: false,
  loading: () => (
    <div className="flex h-full items-center justify-center bg-[#eef4ff] text-sm text-muted-foreground">
      正在加载 Three.js 三维视图…
    </div>
  ),
})

export function BoxView(props: {
  dieline: BoxDieline | null
  card: CardDieline | null
  rigid: RigidBoxDieline | null
  v2Preview?: Dieline3dSpec | null
  fold: number
  lid: number
  showDimensions: boolean
  showEdges: boolean
  xray?: boolean
  autoRotate: boolean
  faceArtworkUrls: FaceArtworkUrls
  faceArtworkSettings: FaceArtworkSettingsBySlot
  onCanvasReady: (canvas: HTMLCanvasElement | null) => void
}) {
  return (
    <div className="h-[560px] overflow-hidden rounded-xl border bg-[#eef4ff]">
      <BoxScene {...props} />
    </div>
  )
}
