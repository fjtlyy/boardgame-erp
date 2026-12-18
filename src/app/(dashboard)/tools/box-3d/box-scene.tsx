'use client'

import { useEffect, useMemo, useState } from 'react'
import { Canvas } from '@react-three/fiber'
import { Edges, Line, OrbitControls } from '@react-three/drei'
import * as THREE from 'three'

import { BOX_TYPE_LABELS, type BoxDieline, type CardDieline, type RigidBoxDieline } from '@/lib/box-dieline'
import {
  artworkDrawRect,
  DEFAULT_FACE_ARTWORK_SETTINGS,
  faceArtworkKey,
  type FaceArtworkKey,
  type FaceArtworkSettings,
  type FaceArtworkSettingsBySlot,
  type FaceArtworkUrls,
} from '@/lib/dieline/face-artwork'
import type { Dieline3dSpec } from '@/lib/dieline/types'

type Vec3 = [number, number, number]

const clamp01 = (value: number) => Math.max(0, Math.min(1, value))
const deg = (value: number) => THREE.MathUtils.degToRad(value)

function makePanelTexture(title: string, subtitle: string, colors: [string, string, string]) {
  const canvas = document.createElement('canvas')
  canvas.width = 1024
  canvas.height = 640
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  const gradient = ctx.createLinearGradient(0, 0, canvas.width, canvas.height)
  gradient.addColorStop(0, colors[0])
  gradient.addColorStop(0.58, colors[1])
  gradient.addColorStop(1, colors[2])
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.globalAlpha = 0.18
  ctx.fillStyle = '#ffffff'
  for (let i = 0; i < 9; i++) {
    ctx.beginPath()
    ctx.arc(110 + i * 105, 120 + (i % 3) * 150, 42 + (i % 4) * 18, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.globalAlpha = 1
  ctx.strokeStyle = 'rgba(255,255,255,.75)'
  ctx.lineWidth = 8
  ctx.strokeRect(28, 28, canvas.width - 56, canvas.height - 56)
  ctx.fillStyle = '#ffffff'
  ctx.textAlign = 'center'
  ctx.font = '800 92px Arial, sans-serif'
  ctx.fillText(title, canvas.width / 2, 292)
  ctx.font = '600 44px Arial, sans-serif'
  ctx.fillText(subtitle, canvas.width / 2, 372)
  ctx.font = '500 30px Arial, sans-serif'
  ctx.fillText('HAOCHI PACKAGING PREVIEW', canvas.width / 2, 492)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 8
  return texture
}

function useArtworkTextures(urls: FaceArtworkUrls) {
  const [loaded, setLoaded] = useState<
    Partial<Record<FaceArtworkKey, { url: string; texture: THREE.Texture }>>
  >({})
  const entriesKey = Object.entries(urls)
    .filter(([, url]) => Boolean(url))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([slot, url]) => `${slot}=${url}`)
    .join('|')

  useEffect(() => {
    const entries = entriesKey
      ? entriesKey.split('|').map((entry) => {
          const separator = entry.indexOf('=')
          return [
            entry.slice(0, separator) as FaceArtworkKey,
            entry.slice(separator + 1),
          ] as const
        })
      : []
    let cancelled = false
    const created: THREE.Texture[] = []
    const loader = new THREE.TextureLoader()
    entries.forEach(([slot, url]) => {
      loader.load(url, (texture: THREE.Texture) => {
        if (cancelled) {
          texture.dispose()
          return
        }
        texture.colorSpace = THREE.SRGBColorSpace
        texture.anisotropy = 8
        created.push(texture)
        setLoaded((previous) => ({ ...previous, [slot]: { url, texture } }))
      })
    })
    return () => {
      cancelled = true
      created.forEach((texture) => texture.dispose())
    }
  }, [entriesKey])

  return Object.fromEntries(
    Object.entries(loaded)
      .filter(([slot, item]) => item && urls[slot as FaceArtworkKey] === item.url)
      .map(([slot, item]) => [slot, item?.texture]),
  ) as Partial<Record<FaceArtworkKey, THREE.Texture>>
}

function deriveArtworkTexture(
  texture: THREE.Texture,
  panelWidth: number,
  panelHeight: number,
  settings: FaceArtworkSettings,
) {
  const image = texture.image as
    | { width?: number; height?: number }
    | undefined
  const imageWidth = image?.width ?? 0
  const imageHeight = image?.height ?? 0
  if (!image || imageWidth <= 0 || imageHeight <= 0) return texture
  const canvas = document.createElement('canvas')
  const maxSide = 1024
  const aspect = Math.max(0.05, panelWidth / Math.max(1, panelHeight))
  canvas.width = aspect >= 1 ? maxSide : Math.max(128, Math.round(maxSide * aspect))
  canvas.height = aspect >= 1 ? Math.max(128, Math.round(maxSide / aspect)) : maxSide
  const ctx = canvas.getContext('2d')
  if (!ctx) return texture
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  const rect = artworkDrawRect(
    canvas.width,
    canvas.height,
    imageWidth,
    imageHeight,
    settings.fit,
    settings.rotation,
  )
  ctx.save()
  ctx.translate(rect.x + rect.width / 2, rect.y + rect.height / 2)
  ctx.rotate((settings.rotation * Math.PI) / 180)
  ctx.scale(settings.flipX ? -1 : 1, settings.flipY ? -1 : 1)
  const drawWidth =
    settings.rotation === 90 || settings.rotation === 270 ? rect.height : rect.width
  const drawHeight =
    settings.rotation === 90 || settings.rotation === 270 ? rect.width : rect.height
  ctx.drawImage(
    image as CanvasImageSource,
    -drawWidth / 2,
    -drawHeight / 2,
    drawWidth,
    drawHeight,
  )
  ctx.restore()
  const derived = new THREE.CanvasTexture(canvas)
  derived.colorSpace = THREE.SRGBColorSpace
  derived.anisotropy = 8
  return derived
}

function Panel({
  width,
  height,
  position = [0, 0, 0],
  rotation = [0, 0, 0],
  texture,
  artworkSettings = DEFAULT_FACE_ARTWORK_SETTINGS,
  innerTexture,
  innerArtworkSettings = DEFAULT_FACE_ARTWORK_SETTINGS,
  color = '#2f80ed',
  showEdges,
  opacity = 1,
}: {
  width: number
  height: number
  position?: Vec3
  rotation?: Vec3
  texture?: THREE.Texture | null
  artworkSettings?: FaceArtworkSettings
  innerTexture?: THREE.Texture | null
  innerArtworkSettings?: FaceArtworkSettings
  color?: string
  showEdges: boolean
  opacity?: number
}) {
  const derivedTexture = useMemo(
    () =>
      texture
        ? deriveArtworkTexture(texture, width, height, artworkSettings)
        : null,
    [artworkSettings, height, texture, width],
  )
  const derivedInnerTexture = useMemo(
    () =>
      innerTexture
        ? deriveArtworkTexture(innerTexture, width, height, innerArtworkSettings)
        : null,
    [height, innerArtworkSettings, innerTexture, width],
  )
  useEffect(
    () => () => {
      if (derivedTexture && derivedTexture !== texture) derivedTexture.dispose()
      if (derivedInnerTexture && derivedInnerTexture !== innerTexture) derivedInnerTexture.dispose()
    },
    [derivedInnerTexture, derivedTexture, innerTexture, texture],
  )
  const materials = useMemo(() => {
    const edge = new THREE.MeshStandardMaterial({ color: '#d8c7aa', roughness: 0.92 })
    const outside = new THREE.MeshStandardMaterial({
      color: derivedTexture ? '#ffffff' : color,
      map: derivedTexture ?? undefined,
      roughness: 0.62,
      transparent: opacity < 1,
      opacity,
    })
    const inside = new THREE.MeshStandardMaterial({
      color: derivedInnerTexture ? '#ffffff' : '#f7f1e5',
      map: derivedInnerTexture ?? undefined,
      roughness: derivedInnerTexture ? 0.62 : 0.95,
      transparent: opacity < 1,
      opacity,
    })
    return [edge, edge, edge, edge, outside, inside]
  }, [color, derivedInnerTexture, derivedTexture, opacity])

  useEffect(
    () => () => {
      const unique = new Set(materials)
      unique.forEach((material) => material.dispose())
    },
    [materials],
  )

  return (
    <mesh position={position} rotation={rotation} material={materials} castShadow receiveShadow>
      <boxGeometry args={[width, height, 0.65]} />
      {showEdges ? <Edges color="#334155" threshold={15} /> : null}
    </mesh>
  )
}

function Dimension({
  from,
  to,
  label,
  labelPosition,
}: {
  from: Vec3
  to: Vec3
  label: string
  labelPosition: Vec3
}) {
  const texture = useMemo(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 512
    canvas.height = 128
    const ctx = canvas.getContext('2d')
    if (ctx) {
      ctx.fillStyle = 'rgba(255,255,255,.95)'
      ctx.strokeStyle = '#93c5fd'
      ctx.lineWidth = 5
      ctx.beginPath()
      ctx.roundRect(54, 18, 404, 92, 28)
      ctx.fill()
      ctx.stroke()
      ctx.fillStyle = '#172033'
      ctx.font = '700 48px Arial, sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(label, 256, 66)
    }
    const result = new THREE.CanvasTexture(canvas)
    result.colorSpace = THREE.SRGBColorSpace
    return result
  }, [label])

  useEffect(() => () => texture.dispose(), [texture])

  return (
    <group>
      <Line points={[from, to]} color="#2563eb" lineWidth={1.4} />
      {[from, to].map((point, index) => (
        <mesh key={index} position={point}>
          <sphereGeometry args={[1.6, 16, 12]} />
          <meshBasicMaterial color="#2563eb" depthTest={false} />
        </mesh>
      ))}
      <sprite position={labelPosition} scale={[58, 14.5, 1]} renderOrder={20}>
        <spriteMaterial map={texture} transparent depthTest={false} />
      </sprite>
    </group>
  )
}

function BoxModel({
  dieline,
  fold,
  lid,
  showEdges,
  faceArtworkUrls,
  faceArtworkSettings,
}: {
  dieline: BoxDieline
  fold: number
  lid: number
  showEdges: boolean
  faceArtworkUrls: FaceArtworkUrls
  faceArtworkSettings: FaceArtworkSettingsBySlot
}) {
  const { lengthMm: L, widthMm: W, heightMm: H } = dieline
  const faceTextures = useArtworkTextures(faceArtworkUrls)
  const textures = useMemo(
    () => ({
      front: makePanelTexture('BOARD GAME', `${L} × ${W} × ${H} mm`, ['#173a7a', '#2f80ed', '#7dd3fc']),
      top: makePanelTexture('BOARD GAME', BOX_TYPE_LABELS[dieline.boxType], ['#0f766e', '#14b8a6', '#99f6e4']),
      side: makePanelTexture('HAOCHI', `${W} × ${H} mm`, ['#7c2d12', '#ea580c', '#fdba74']),
      back: makePanelTexture('CUSTOM BOX', '350g WHITE CARD', ['#312e81', '#6366f1', '#c7d2fe']),
    }),
    [L, W, H, dieline.boxType],
  )

  useEffect(
    () => () => {
      Object.values(textures).forEach((texture) => texture?.dispose())
    },
    [textures],
  )

  const wallFold = clamp01(fold / 0.68)
  const flapFold = clamp01((fold - 0.52) / 0.48)
  const wallAngle = deg((1 - wallFold) * 90)
  const lidAngle = deg(flapFold * (90 - lid * 118))
  const tongueAngle = deg(flapFold * (90 - lid * 90))
  const frontTexture = faceTextures.front ?? textures.front
  const backTexture = faceTextures.back ?? textures.back
  const leftTexture = faceTextures.left ?? textures.side
  const rightTexture = faceTextures.right ?? textures.side
  const topTexture = faceTextures.top ?? textures.top
  const bottomTexture = faceTextures.bottom ?? null
  const frontInner = faceTextures[faceArtworkKey('front', 'inner')] ?? null
  const backInner = faceTextures[faceArtworkKey('back', 'inner')] ?? null
  const leftInner = faceTextures[faceArtworkKey('left', 'inner')] ?? null
  const rightInner = faceTextures[faceArtworkKey('right', 'inner')] ?? null
  const topInner = faceTextures[faceArtworkKey('top', 'inner')] ?? null
  const bottomInner = faceTextures[faceArtworkKey('bottom', 'inner')] ?? null
  const isMailer = dieline.boxType === 'mailer'

  return (
    <group>
      {/* Bottom / base */}
      <Panel
        width={L}
        height={W}
        position={[0, 0, 0]}
        rotation={[Math.PI / 2, 0, 0]}
        texture={bottomTexture}
        artworkSettings={faceArtworkSettings.bottom}
        innerTexture={bottomInner}
        innerArtworkSettings={faceArtworkSettings[faceArtworkKey('bottom', 'inner')]}
        color="#e9ddc9"
        showEdges={showEdges}
      />

      {/* Front wall + glue flap */}
      <group position={[0, 0, W / 2]} rotation={[wallAngle, 0, 0]}>
        <Panel
          width={L}
          height={H}
          position={[0, H / 2, 0]}
          texture={frontTexture}
          artworkSettings={faceArtworkSettings.front}
          innerTexture={frontInner}
          innerArtworkSettings={faceArtworkSettings[faceArtworkKey('front', 'inner')]}
          showEdges={showEdges}
        />
        {!isMailer && dieline.glueFlapMm > 0 ? (
          <group position={[-L / 2, H / 2, -0.8]} rotation={[0, deg(-flapFold * 90), 0]}>
            <Panel
              width={dieline.glueFlapMm}
              height={H}
              position={[-dieline.glueFlapMm / 2, 0, 0]}
              color="#86efac"
              opacity={0.78}
              showEdges={showEdges}
            />
          </group>
        ) : null}
      </group>

      {/* Back wall + lid + tongue */}
      <group position={[0, 0, -W / 2]} rotation={[-wallAngle, 0, 0]}>
        <Panel
          width={L}
          height={H}
          position={[0, H / 2, 0]}
          rotation={[0, Math.PI, 0]}
          texture={backTexture}
          artworkSettings={faceArtworkSettings.back}
          innerTexture={backInner}
          innerArtworkSettings={faceArtworkSettings[faceArtworkKey('back', 'inner')]}
          showEdges={showEdges}
        />
        <group position={[0, H, 0]} rotation={[lidAngle, 0, 0]}>
          <Panel
            width={L}
            height={W}
            position={[0, W / 2, 0]}
            rotation={[0, Math.PI, 0]}
            texture={topTexture}
            artworkSettings={faceArtworkSettings.top}
            innerTexture={topInner}
            innerArtworkSettings={faceArtworkSettings[faceArtworkKey('top', 'inner')]}
            showEdges={showEdges}
          />
          {isMailer ? (
            <>
              <group position={[-L / 2, W / 2, 0]} rotation={[0, deg(flapFold * 90), 0]}>
                <Panel
                  width={H}
                  height={W}
                  position={[-H / 2, 0, 0]}
                  texture={leftTexture}
                  artworkSettings={faceArtworkSettings.left}
                  innerTexture={leftInner}
                  innerArtworkSettings={faceArtworkSettings[faceArtworkKey('left', 'inner')]}
                  showEdges={showEdges}
                />
              </group>
              <group position={[L / 2, W / 2, 0]} rotation={[0, deg(-flapFold * 90), 0]}>
                <Panel
                  width={H}
                  height={W}
                  position={[H / 2, 0, 0]}
                  texture={rightTexture}
                  artworkSettings={faceArtworkSettings.right}
                  innerTexture={rightInner}
                  innerArtworkSettings={faceArtworkSettings[faceArtworkKey('right', 'inner')]}
                  showEdges={showEdges}
                />
              </group>
            </>
          ) : null}
          <group position={[0, W, 0]} rotation={[tongueAngle, 0, 0]}>
            <Panel
              width={Math.max(24, L - 28)}
              height={dieline.tongueMm}
              position={[0, dieline.tongueMm / 2, 0]}
              rotation={[0, Math.PI, 0]}
              texture={topTexture}
              showEdges={showEdges}
            />
          </group>
        </group>
      </group>

      {/* Side walls; tuck/lock boxes also fold dust flaps inward. */}
      {([1, -1] as const).map((sign) => (
        <group key={sign} position={[sign * L / 2, 0, 0]} rotation={[0, 0, sign > 0 ? -wallAngle : wallAngle]}>
          <Panel
            width={W}
            height={H}
            position={[0, H / 2, 0]}
            rotation={[0, sign > 0 ? Math.PI / 2 : -Math.PI / 2, 0]}
            texture={sign > 0 ? rightTexture : leftTexture}
            artworkSettings={sign > 0 ? faceArtworkSettings.right : faceArtworkSettings.left}
            innerTexture={sign > 0 ? rightInner : leftInner}
            innerArtworkSettings={
              sign > 0
                ? faceArtworkSettings[faceArtworkKey('right', 'inner')]
                : faceArtworkSettings[faceArtworkKey('left', 'inner')]
            }
            showEdges={showEdges}
          />
          {!isMailer ? (
            <group position={[0, H, 0]} rotation={[0, 0, deg(sign > 0 ? flapFold * 90 : -flapFold * 90)]}>
              <Panel
                width={Math.max(18, W - 4)}
                height={dieline.dustFlapMm}
                position={[0, dieline.dustFlapMm / 2, 0]}
                rotation={[0, sign > 0 ? Math.PI / 2 : -Math.PI / 2, 0]}
                texture={sign > 0 ? rightTexture : leftTexture} artworkSettings={sign > 0 ? faceArtworkSettings.right : faceArtworkSettings.left}
                showEdges={showEdges}
              />
            </group>
          ) : null}
        </group>
      ))}
    </group>
  )
}

function RigidTray({
  L,
  W,
  H,
  y,
  faceTextures,
  faceArtworkSettings,
  prefix,
  fallbackTexture,
  color,
  showEdges,
  wallFold,
  flipWalls = false,
}: {
  L: number
  W: number
  H: number
  y: number
  faceTextures: Partial<Record<FaceArtworkKey, THREE.Texture>>
  faceArtworkSettings: FaceArtworkSettingsBySlot
  prefix: 'lid' | 'base'
  fallbackTexture?: THREE.Texture | null
  color: string
  showEdges: boolean
  wallFold: number
  flipWalls?: boolean
}) {
  const wallAngle = deg((1 - wallFold) * 90)
  const wallY = flipWalls ? -H / 2 : H / 2
  const wallSign = flipWalls ? -1 : 1
  const topSlot = prefix === 'lid' ? 'lid_top' : 'base_bottom'
  const frontSlot = prefix === 'lid' ? 'lid_front' : 'base_front'
  const backSlot = prefix === 'lid' ? 'lid_back' : 'base_back'
  const leftSlot = prefix === 'lid' ? 'lid_left' : 'base_left'
  const rightSlot = prefix === 'lid' ? 'lid_right' : 'base_right'
  const topTexture = faceTextures[topSlot] ?? fallbackTexture ?? null
  const topInnerTexture = faceTextures[faceArtworkKey(topSlot, 'inner')] ?? null
  return (
    <group position={[0, y, 0]}>
      <Panel
        width={L}
        height={W}
        position={[0, 0, 0]}
        rotation={flipWalls ? [-Math.PI / 2, 0, 0] : [Math.PI / 2, 0, 0]}
        texture={topTexture}
        artworkSettings={faceArtworkSettings[topSlot]}
        innerTexture={topInnerTexture}
        innerArtworkSettings={faceArtworkSettings[faceArtworkKey(topSlot, 'inner')]}
        color={color}
        showEdges={showEdges}
      />
      <group position={[0, 0, W / 2]} rotation={[wallSign * wallAngle, 0, 0]}>
        <Panel
          width={L}
          height={H}
          position={[0, wallY, 0]}
          texture={faceTextures[frontSlot] ?? fallbackTexture}
          artworkSettings={faceArtworkSettings[frontSlot]}
          innerTexture={faceTextures[faceArtworkKey(frontSlot, 'inner')]}
          innerArtworkSettings={faceArtworkSettings[faceArtworkKey(frontSlot, 'inner')]}
          color={color}
          showEdges={showEdges}
        />
      </group>
      <group position={[0, 0, -W / 2]} rotation={[-wallSign * wallAngle, 0, 0]}>
        <Panel
          width={L}
          height={H}
          position={[0, wallY, 0]}
          rotation={[0, Math.PI, 0]}
          texture={faceTextures[backSlot] ?? fallbackTexture}
          artworkSettings={faceArtworkSettings[backSlot]}
          innerTexture={faceTextures[faceArtworkKey(backSlot, 'inner')]}
          innerArtworkSettings={faceArtworkSettings[faceArtworkKey(backSlot, 'inner')]}
          color={color}
          showEdges={showEdges}
        />
      </group>
      {([1, -1] as const).map((sign) => (
        <group key={sign} position={[sign * L / 2, 0, 0]} rotation={[0, 0, sign > 0 ? -wallSign * wallAngle : wallSign * wallAngle]}>
          <Panel
            width={W}
            height={H}
            position={[0, wallY, 0]}
            rotation={[0, sign > 0 ? Math.PI / 2 : -Math.PI / 2, 0]}
            texture={faceTextures[sign > 0 ? rightSlot : leftSlot] ?? fallbackTexture}
            artworkSettings={faceArtworkSettings[sign > 0 ? rightSlot : leftSlot]}
            innerTexture={faceTextures[faceArtworkKey(sign > 0 ? rightSlot : leftSlot, 'inner')]}
            innerArtworkSettings={faceArtworkSettings[faceArtworkKey(sign > 0 ? rightSlot : leftSlot, 'inner')]}
            color={color}
            showEdges={showEdges}
          />
        </group>
      ))}
    </group>
  )
}

function RigidModel({
  rigid,
  fold,
  lidOpen,
  showEdges,
  faceArtworkUrls,
  faceArtworkSettings,
}: {
  rigid: RigidBoxDieline
  fold: number
  lidOpen: number
  showEdges: boolean
  faceArtworkUrls: FaceArtworkUrls
  faceArtworkSettings: FaceArtworkSettingsBySlot
}) {
  const faceTextures = useArtworkTextures(faceArtworkUrls)
  const texture = useMemo(
    () => makePanelTexture('BOARD GAME', `${rigid.lid.lengthMm} x ${rigid.lid.widthMm} x ${rigid.lid.heightMm} mm`, ['#173a7a', '#2f80ed', '#7dd3fc']),
    [rigid],
  )
  useEffect(() => () => texture?.dispose(), [texture])
  const wallFold = clamp01(fold)
  const lidY = rigid.lid.heightMm + lidOpen * Math.max(45, rigid.lid.heightMm * 1.15)
  return (
    <group>
      <RigidTray
        L={rigid.base.lengthMm}
        W={rigid.base.widthMm}
        H={rigid.base.heightMm}
        y={0}
        faceTextures={faceTextures}
        faceArtworkSettings={faceArtworkSettings}
        prefix="base"
        color="#dbeafe"
        showEdges={showEdges}
        wallFold={wallFold}
      />
      <RigidTray
        L={rigid.lid.lengthMm}
        W={rigid.lid.widthMm}
        H={rigid.lid.heightMm}
        y={lidY}
        faceTextures={faceTextures}
        faceArtworkSettings={faceArtworkSettings}
        prefix="lid"
        fallbackTexture={texture}
        color="#2f80ed"
        showEdges={showEdges}
        wallFold={wallFold}
        flipWalls
      />
    </group>
  )
}

function CardModel({
  card,
  fold,
  showEdges,
  faceArtworkUrls,
  faceArtworkSettings,
}: {
  card: CardDieline
  fold: number
  showEdges: boolean
  faceArtworkUrls: FaceArtworkUrls
  faceArtworkSettings: FaceArtworkSettingsBySlot
}) {
  const faceTextures = useArtworkTextures(faceArtworkUrls)
  const texture = useMemo(
    () => makePanelTexture('CARD', `${card.widthMm} x ${card.heightMm} mm R${card.radiusMm}`, ['#173a7a', '#2f80ed', '#7dd3fc']),
    [card],
  )
  useEffect(() => () => texture?.dispose(), [texture])
  const frontTexture = useMemo(
    () =>
      faceTextures.front
        ? deriveArtworkTexture(
            faceTextures.front,
            card.widthMm,
            card.heightMm,
            faceArtworkSettings.front ?? DEFAULT_FACE_ARTWORK_SETTINGS,
          )
        : texture,
    [card.heightMm, card.widthMm, faceArtworkSettings.front, faceTextures.front, texture],
  )
  const backTexture = useMemo(
    () =>
      faceTextures.back
        ? deriveArtworkTexture(
            faceTextures.back,
            card.widthMm,
            card.heightMm,
            faceArtworkSettings.back ?? DEFAULT_FACE_ARTWORK_SETTINGS,
          )
        : null,
    [card.heightMm, card.widthMm, faceArtworkSettings.back, faceTextures.back],
  )
  useEffect(
    () => () => {
      if (frontTexture && frontTexture !== texture && frontTexture !== faceTextures.front) frontTexture.dispose()
      if (backTexture && backTexture !== faceTextures.back) backTexture.dispose()
    },
    [backTexture, faceTextures.back, faceTextures.front, frontTexture, texture],
  )
  const shape = useMemo(() => {
    const w = card.widthMm
    const h = card.heightMm
    const r = card.radiusMm
    const result = new THREE.Shape()
    result.moveTo(-w / 2 + r, -h / 2)
    result.lineTo(w / 2 - r, -h / 2)
    result.quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + r)
    result.lineTo(w / 2, h / 2 - r)
    result.quadraticCurveTo(w / 2, h / 2, w / 2 - r, h / 2)
    result.lineTo(-w / 2 + r, h / 2)
    result.quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - r)
    result.lineTo(-w / 2, -h / 2 + r)
    result.quadraticCurveTo(-w / 2, -h / 2, -w / 2 + r, -h / 2)
    return result
  }, [card])
  const spread = fold * 18
  return (
    <group rotation={[-0.35, 0, 0]}>
      {[-1, 0, 1].map((index) => (
        <group key={index} position={[index * spread * 0.55, index * spread * 0.28, index * 1.4]} rotation={[0, 0, index * fold * 0.16]}>
          <mesh castShadow receiveShadow>
            <extrudeGeometry args={[shape, { depth: 0.45, bevelEnabled: false }]} />
            <meshStandardMaterial color="#f7f1e5" roughness={0.8} />
            {showEdges ? <Edges color="#334155" threshold={15} /> : null}
          </mesh>
          <mesh position={[0, 0, 0.52]}>
            <shapeGeometry args={[shape]} />
            <meshStandardMaterial color="#ffffff" map={frontTexture ?? undefined} roughness={0.62} />
          </mesh>
          {backTexture ? (
            <mesh position={[0, 0, -0.07]} rotation={[0, Math.PI, 0]}>
              <shapeGeometry args={[shape]} />
              <meshStandardMaterial color="#ffffff" map={backTexture} roughness={0.62} />
            </mesh>
          ) : null}
        </group>
      ))}
    </group>
  )
}

function V2ModelScene({
  spec,
  fold,
  lid,
  showEdges,
  xray,
  faceArtworkUrls,
  faceArtworkSettings,
}: {
  spec: Dieline3dSpec
  fold: number
  lid: number
  showEdges: boolean
  xray: boolean
  faceArtworkUrls: FaceArtworkUrls
  faceArtworkSettings: FaceArtworkSettingsBySlot
}) {
  const faceTextures = useArtworkTextures(faceArtworkUrls)
  const artwork =
    faceTextures.front ?? faceTextures.cover ?? faceTextures.lid_top ?? null
  const artworkSettings =
    faceArtworkSettings.front ?? faceArtworkSettings.cover ?? faceArtworkSettings.lid_top
  const backArtwork =
    faceTextures.back ?? faceTextures.back_cover ?? faceTextures.base_front ?? null
  const backSettings =
    faceArtworkSettings.back ?? faceArtworkSettings.back_cover ?? faceArtworkSettings.base_front
  const leftArtwork = faceTextures.left ?? faceTextures.lid_left ?? faceTextures.base_left ?? null
  const leftSettings =
    faceArtworkSettings.left ?? faceArtworkSettings.lid_left ?? faceArtworkSettings.base_left
  const rightArtwork =
    faceTextures.right ?? faceTextures.lid_right ?? faceTextures.base_right ?? null
  const rightSettings =
    faceArtworkSettings.right ?? faceArtworkSettings.lid_right ?? faceArtworkSettings.base_right
  const topArtwork = faceTextures.top ?? faceTextures.lid_top ?? null
  const topSettings = faceArtworkSettings.top ?? faceArtworkSettings.lid_top
  const bottomArtwork = faceTextures.bottom ?? faceTextures.base_bottom ?? null
  const bottomSettings = faceArtworkSettings.bottom ?? faceArtworkSettings.base_bottom
  const spineArtwork = faceTextures.spine ?? null
  const innerArtwork = faceTextures.inner ?? null
  const frontInnerArtwork =
    faceTextures[faceArtworkKey('front', 'inner')] ??
    faceTextures[faceArtworkKey('cover', 'inner')] ??
    innerArtwork
  const frontInnerSettings =
    faceArtworkSettings[faceArtworkKey('front', 'inner')] ??
    faceArtworkSettings[faceArtworkKey('cover', 'inner')] ??
    faceArtworkSettings.inner
  const backInnerArtwork =
    faceTextures[faceArtworkKey('back', 'inner')] ??
    faceTextures[faceArtworkKey('back_cover', 'inner')] ??
    null
  const backInnerSettings =
    faceArtworkSettings[faceArtworkKey('back', 'inner')] ??
    faceArtworkSettings[faceArtworkKey('back_cover', 'inner')]
  const leftInnerArtwork = faceTextures[faceArtworkKey('left', 'inner')] ?? null
  const leftInnerSettings = faceArtworkSettings[faceArtworkKey('left', 'inner')]
  const rightInnerArtwork = faceTextures[faceArtworkKey('right', 'inner')] ?? null
  const rightInnerSettings = faceArtworkSettings[faceArtworkKey('right', 'inner')]
  const topInnerArtwork = faceTextures[faceArtworkKey('top', 'inner')] ?? null
  const topInnerSettings = faceArtworkSettings[faceArtworkKey('top', 'inner')]
  const bottomInnerArtwork = faceTextures[faceArtworkKey('bottom', 'inner')] ?? null
  const bottomInnerSettings = faceArtworkSettings[faceArtworkKey('bottom', 'inner')]
  const op = xray ? 0.52 : 1
  const wallFold = deg(clamp01(fold / 0.55) * 90)
  const topFold = deg(clamp01((fold - 0.55) / 0.45) * 90)
  const openRatio = clamp01(lid)

  if (spec.kind === 'drawer') {
    const { lengthMm: L, widthMm: W, heightMm: H, boardThicknessMm: t, clearanceMm: cl } = spec
    const sL = L + 2 * t + cl
    const sW = W + 2 * t + cl
    const sH = H + 2 * t + cl
    const slideZ = openRatio * L * 0.72
    return (
      <group>
        {/* 外套筒 */}
        <Panel width={sW} height={sL} position={[0, 0, 0]} rotation={[-Math.PI / 2, 0, 0]} texture={bottomArtwork} artworkSettings={bottomSettings} innerTexture={bottomInnerArtwork} innerArtworkSettings={bottomInnerSettings} color="#1e3a8a" opacity={op * 0.85} showEdges={showEdges} />
        <Panel width={sW} height={sL} position={[0, sH, 0]} rotation={[-Math.PI / 2, 0, 0]} texture={topArtwork ?? artwork} artworkSettings={topSettings ?? artworkSettings} innerTexture={topInnerArtwork ?? frontInnerArtwork} innerArtworkSettings={topInnerSettings ?? frontInnerSettings} color="#2563eb" opacity={op * 0.85} showEdges={showEdges} />
        <Panel width={sH} height={sL} position={[-sW / 2, sH / 2, 0]} rotation={[-Math.PI / 2, Math.PI / 2, 0]} texture={leftArtwork} artworkSettings={leftSettings} innerTexture={leftInnerArtwork} innerArtworkSettings={leftInnerSettings} color="#1d4ed8" opacity={op * 0.85} showEdges={showEdges} />
        <Panel width={sH} height={sL} position={[sW / 2, sH / 2, 0]} rotation={[-Math.PI / 2, -Math.PI / 2, 0]} texture={rightArtwork} artworkSettings={rightSettings} innerTexture={rightInnerArtwork} innerArtworkSettings={rightInnerSettings} color="#1d4ed8" opacity={op * 0.85} showEdges={showEdges} />
        {/* 内抽屉 */}
        <group position={[0, t, slideZ]}>
          <Panel width={W} height={L} position={[0, 0, 0]} rotation={[-Math.PI / 2, 0, 0]} color="#e2e8f0" opacity={op} showEdges={showEdges} />
          <Panel width={W} height={H} position={[0, H / 2, L / 2]} texture={artwork} artworkSettings={artworkSettings} innerTexture={frontInnerArtwork} innerArtworkSettings={frontInnerSettings} color="#cbd5e1" opacity={op} showEdges={showEdges} />
          <Panel width={W} height={H} position={[0, H / 2, -L / 2]} rotation={[0, Math.PI, 0]} texture={backArtwork} artworkSettings={backSettings} innerTexture={backInnerArtwork} innerArtworkSettings={backInnerSettings} color="#cbd5e1" opacity={op} showEdges={showEdges} />
          <Panel width={H} height={L} position={[-W / 2, H / 2, 0]} rotation={[-Math.PI / 2, Math.PI / 2, 0]} color="#cbd5e1" opacity={op} showEdges={showEdges} />
          <Panel width={H} height={L} position={[W / 2, H / 2, 0]} rotation={[-Math.PI / 2, -Math.PI / 2, 0]} color="#cbd5e1" opacity={op} showEdges={showEdges} />
        </group>
      </group>
    )
  }

  if (spec.kind === 'book_box') {
    const { lengthMm: L, widthMm: W, heightMm: H, boardThicknessMm: t, flapMm, hasMagnet } = spec
    const spineH = H + 2 * t
    const coverW = W + 2 * t + 3
    const coverL = L + 2 * t + 2
    const lidAngle = deg(openRatio * 125)
    const flapAngle = deg((1 - openRatio) * 90)
    return (
      <group>
        {/* 底层板 + 内盒 */}
        <Panel width={coverW} height={coverL} position={[0, 0, 0]} rotation={[-Math.PI / 2, 0, 0]} texture={backArtwork} artworkSettings={backSettings} innerTexture={backInnerArtwork} innerArtworkSettings={backInnerSettings} color="#1e293b" opacity={op} showEdges={showEdges} />
        <group position={[0, t, 0]}>
          <Panel width={W} height={H} position={[0, H / 2, L / 2]} color="#f8fafc" opacity={op} showEdges={showEdges} />
          <Panel width={W} height={H} position={[0, H / 2, -L / 2]} color="#f8fafc" opacity={op} showEdges={showEdges} />
          <Panel width={L} height={H} position={[W / 2, H / 2, 0]} rotation={[0, Math.PI / 2, 0]} color="#f1f5f9" opacity={op} showEdges={showEdges} />
          <Panel width={L} height={H} position={[-W / 2, H / 2, 0]} rotation={[0, Math.PI / 2, 0]} color="#f1f5f9" opacity={op} showEdges={showEdges} />
        </group>
        {/* 书脊 + 翻盖 + 磁吸舌 */}
        <group position={[-coverW / 2, spineH / 2, 0]}>
          <Panel width={spineH} height={coverL} position={[0, 0, 0]} rotation={[-Math.PI / 2, Math.PI / 2, 0]} texture={spineArtwork} artworkSettings={faceArtworkSettings.spine} innerTexture={faceTextures[faceArtworkKey('spine', 'inner')]} innerArtworkSettings={faceArtworkSettings[faceArtworkKey('spine', 'inner')]} color="#0f172a" opacity={op} showEdges={showEdges} />
          <group position={[0, spineH / 2, 0]} rotation={[0, 0, lidAngle]}>
            <Panel width={coverW} height={coverL} position={[coverW / 2, 0, 0]} rotation={[-Math.PI / 2, 0, 0]} texture={artwork} artworkSettings={artworkSettings} innerTexture={frontInnerArtwork} innerArtworkSettings={frontInnerSettings} color="#2563eb" opacity={op} showEdges={showEdges} />
            <group position={[coverW, 0, 0]} rotation={[0, 0, -flapAngle]}>
              <Panel width={flapMm} height={coverL} position={[flapMm / 2, 0, 0]} rotation={[-Math.PI / 2, 0, 0]} texture={innerArtwork} artworkSettings={faceArtworkSettings.inner} color={hasMagnet ? '#1d4ed8' : '#3b82f6'} opacity={op} showEdges={showEdges} />
            </group>
          </group>
        </group>
      </group>
    )
  }

  if (spec.kind === 'fefco_0201') {
    const { lengthMm: L, widthMm: W, heightMm: H } = spec
    const flapH = W / 2
    return (
      <group>
        {/* 四壁围绕 L x W */}
        <group position={[0, H / 2, 0]}>
          <Panel width={L} height={H} position={[0, 0, W / 2]} texture={artwork} artworkSettings={artworkSettings} innerTexture={frontInnerArtwork} innerArtworkSettings={frontInnerSettings} color="#b45309" opacity={op} showEdges={showEdges} />
          <Panel width={L} height={H} position={[0, 0, -W / 2]} rotation={[0, Math.PI, 0]} texture={backArtwork} artworkSettings={backSettings} innerTexture={backInnerArtwork} innerArtworkSettings={backInnerSettings} color="#b45309" opacity={op} showEdges={showEdges} />
          <Panel width={W} height={H} position={[-L / 2, 0, 0]} rotation={[0, -Math.PI / 2, 0]} texture={leftArtwork} artworkSettings={leftSettings} innerTexture={leftInnerArtwork} innerArtworkSettings={leftInnerSettings} color="#d97706" opacity={op} showEdges={showEdges} />
          <Panel width={W} height={H} position={[L / 2, 0, 0]} rotation={[0, Math.PI / 2, 0]} texture={rightArtwork} artworkSettings={rightSettings} innerTexture={rightInnerArtwork} innerArtworkSettings={rightInnerSettings} color="#d97706" opacity={op} showEdges={showEdges} />
          {/* 顶底摇盖 */}
          <group position={[0, H / 2, W / 2]} rotation={[-topFold, 0, 0]}>
            <Panel width={L} height={flapH} position={[0, flapH / 2, 0]} color="#d97706" opacity={op} showEdges={showEdges} />
          </group>
          <group position={[0, H / 2, -W / 2]} rotation={[topFold, 0, 0]}>
            <Panel width={L} height={flapH} position={[0, flapH / 2, 0]} color="#d97706" opacity={op} showEdges={showEdges} />
          </group>
          <group position={[0, -H / 2, W / 2]} rotation={[wallFold, 0, 0]}>
            <Panel width={L} height={flapH} position={[0, -flapH / 2, 0]} color="#92400e" opacity={op} showEdges={showEdges} />
          </group>
          <group position={[0, -H / 2, -W / 2]} rotation={[-wallFold, 0, 0]}>
            <Panel width={L} height={flapH} position={[0, -flapH / 2, 0]} color="#92400e" opacity={op} showEdges={showEdges} />
          </group>
        </group>
      </group>
    )
  }

  if (spec.kind === 'board') {
    const { widthMm: W, heightMm: H, foldType } = spec
    const cols = foldType === 'flat' ? 1 : foldType === 'six_fold' ? 3 : 2
    const rows = foldType === 'quad_fold' || foldType === 'six_fold' ? 2 : 1
    const pw = W / cols
    const ph = H / rows
    const angle = deg(fold * 172)
    return (
      <group position={[0, 6, 0]}>
        {Array.from({ length: rows }).map((_, r) =>
          Array.from({ length: cols }).map((__, c) => {
            const x = (c - (cols - 1) / 2) * pw
            const z = (r - (rows - 1) / 2) * ph
            const foldRotZ = cols > 1 && c === cols - 1 ? angle : cols > 2 && c === 0 ? -angle : 0
            const foldRotX = rows > 1 && r === 1 ? -angle * 0.45 : 0
            return (
              <group key={`${r}-${c}`} position={[x, r * 1.2, z]} rotation={[foldRotX, 0, foldRotZ]}>
                <Panel width={pw - 1.5} height={ph - 1.5} position={[0, 0, 0]} rotation={[-Math.PI / 2, 0, 0]} texture={artwork} artworkSettings={artworkSettings} color="#334155" opacity={op} showEdges={showEdges} />
              </group>
            )
          }),
        )}
      </group>
    )
  }

  if (spec.kind === 'punchboard') {
    const { sheetWidthMm: sw, sheetHeightMm: sh, marginMm: m, tokenShape, tokenSizeMm: sz, gapMm: g, cols, rows } = spec
    const step = sz + g
    return (
      <group position={[0, 4, 0]}>
        <Panel width={sw} height={sh} position={[0, 0, 0]} rotation={[-Math.PI / 2, 0, 0]} color="#475569" opacity={op} showEdges={showEdges} />
        {Array.from({ length: Math.min(rows, 10) }).map((_, r) =>
          Array.from({ length: Math.min(cols, 12) }).map((__, c) => {
            const px = -sw / 2 + m + sz / 2 + c * step
            const pz = -sh / 2 + m + sz / 2 + r * step
            return (
              <mesh key={`${r}-${c}`} position={[px, 1.2, pz]}>
                {tokenShape === 'circle' ? (
                  <cylinderGeometry args={[sz / 2 - 0.5, sz / 2 - 0.5, 2, 24]} />
                ) : tokenShape === 'hex' ? (
                  <cylinderGeometry args={[sz / Math.sqrt(3), sz / Math.sqrt(3), 2, 6]} />
                ) : (
                  <boxGeometry args={[sz - 0.8, 2, sz - 0.8]} />
                )}
                <meshStandardMaterial color="#38bdf8" roughness={0.6} transparent={xray} opacity={op} />
              </mesh>
            )
          }),
        )}
      </group>
    )
  }

  if (spec.kind === 'card_divider') {
    const { widthMm: W, bodyHeightMm: bh, tabHeightMm: th, tabWidthMm: tw, tabPosition } = spec
    const tx = tabPosition === 'left' ? -W / 2 + tw / 2 : tabPosition === 'right' ? W / 2 - tw / 2 : 0
    return (
      <group position={[0, bh / 2, 0]}>
        <Panel width={W} height={bh} position={[0, 0, 0]} texture={artwork} artworkSettings={artworkSettings} color="#0284c7" opacity={op} showEdges={showEdges} />
        <Panel width={tw} height={th} position={[tx, bh / 2 + th / 2, 0]} color="#38bdf8" opacity={op} showEdges={showEdges} />
      </group>
    )
  }

  if (spec.kind === 'leaflet') {
    const { panelWidthMm: pw, panelHeightMm: ph, foldType } = spec
    if (foldType === 'cross_fold') {
      const a = deg(fold * 150)
      return (
        <group position={[0, ph / 2, 0]}>
          <Panel width={pw} height={ph} position={[-pw / 2, ph / 2, 0]} texture={artwork} artworkSettings={artworkSettings} color="#e2e8f0" opacity={op} showEdges={showEdges} />
          <group position={[0, ph / 2, 0]} rotation={[0, -a, 0]}>
            <Panel width={pw} height={ph} position={[pw / 2, 0, 0]} color="#f8fafc" opacity={op} showEdges={showEdges} />
          </group>
          <group position={[-pw / 2, 0, 0]} rotation={[a, 0, 0]}>
            <Panel width={pw} height={ph} position={[0, -ph / 2, 0]} color="#f1f5f9" opacity={op} showEdges={showEdges} />
          </group>
        </group>
      )
    }
    const count = foldType === 'tri_roll' || foldType === 'tri_z' || foldType === 'gate_fold' ? 3 : 2
    const a = deg(fold * 135)
    return (
      <group position={[0, ph / 2, 0]}>
        <Panel width={pw} height={ph} position={[0, 0, 0]} texture={artwork} artworkSettings={artworkSettings} color="#e2e8f0" opacity={op} showEdges={showEdges} />
        <group position={[pw / 2, 0, 0]} rotation={[0, -a, 0]}>
          <Panel width={pw} height={ph} position={[pw / 2, 0, 0]} color="#f8fafc" opacity={op} showEdges={showEdges} />
        </group>
        {count === 3 && (
          <group position={[-pw / 2, 0, 0]} rotation={[0, foldType === 'tri_z' ? -a : a, 0]}>
            <Panel width={foldType === 'gate_fold' ? pw / 2 : pw} height={ph} position={[-(foldType === 'gate_fold' ? pw / 4 : pw / 2), 0, 0]} color="#f1f5f9" opacity={op} showEdges={showEdges} />
          </group>
        )}
      </group>
    )
  }

  if (spec.kind === 'belly_band') {
    const { boxLengthMm: L, boxWidthMm: W, boxHeightMm: H, bandWidthMm: bw } = spec
    return (
      <group position={[0, H / 2, 0]}>
        {/* 虚化盒体参考 */}
        <mesh>
          <boxGeometry args={[L, H, W]} />
          <meshStandardMaterial color="#e2e8f0" transparent opacity={0.35} />
          {showEdges ? <Edges color="#94a3b8" /> : null}
        </mesh>
        {/* 环绕腰封 */}
        <Panel width={bw} height={W + 1} position={[0, H / 2 + 0.6, 0]} rotation={[-Math.PI / 2, 0, 0]} texture={artwork} artworkSettings={artworkSettings} color="#e11d48" opacity={op} showEdges={showEdges} />
        <Panel width={bw} height={W + 1} position={[0, -H / 2 - 0.6, 0]} rotation={[-Math.PI / 2, 0, 0]} texture={bottomArtwork} artworkSettings={bottomSettings} color="#be123c" opacity={op} showEdges={showEdges} />
        <Panel width={bw} height={H + 1} position={[0, 0, W / 2 + 0.6]} texture={artwork} artworkSettings={artworkSettings} color="#e11d48" opacity={op} showEdges={showEdges} />
        <Panel width={bw} height={H + 1} position={[0, 0, -W / 2 - 0.6]} rotation={[0, Math.PI, 0]} texture={backArtwork} artworkSettings={backSettings} color="#be123c" opacity={op} showEdges={showEdges} />
      </group>
    )
  }

  if (spec.kind === 'packaging_extra') {
    const { shape, lengthMm: L, widthMm: W, heightMm: H, lidDepthMm = 35 } = spec
    const lift = openRatio * Math.max(25, H * 0.45)
    const foldedH = Math.max(8, H * (0.25 + 0.75 * clamp01(fold)))
    if (shape === 'hex' || shape === 'octagon' || shape === 'tube') {
      const segments = shape === 'hex' ? 6 : shape === 'octagon' ? 8 : 48
      return (
        <group>
          <mesh position={[0, foldedH / 2, 0]} rotation={[0, shape === 'hex' ? Math.PI / 6 : Math.PI / 8, 0]}>
            <cylinderGeometry args={[L / 2, L / 2, foldedH, segments]} />
            <meshStandardMaterial color="#2563eb" roughness={0.65} transparent={xray} opacity={op} />
            {showEdges ? <Edges color="#1e3a8a" /> : null}
          </mesh>
          <mesh position={[0, foldedH + lidDepthMm / 2 + lift, 0]} rotation={[0, shape === 'hex' ? Math.PI / 6 : Math.PI / 8, 0]}>
            <cylinderGeometry args={[L / 2 + 2, L / 2 + 2, lidDepthMm, segments]} />
            <meshStandardMaterial color="#0f766e" roughness={0.65} transparent={xray} opacity={op} />
            {showEdges ? <Edges color="#134e4a" /> : null}
          </mesh>
        </group>
      )
    }
    if (shape === 'triangle') {
      return (
        <group position={[0, W / 2, 0]} rotation={[0, Math.PI / 2, 0]}>
          <mesh rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[L / Math.sqrt(3), L / Math.sqrt(3), H, 3]} />
            <meshStandardMaterial color="#7c3aed" roughness={0.65} transparent={xray} opacity={op} />
            {showEdges ? <Edges color="#4c1d95" /> : null}
          </mesh>
        </group>
      )
    }
    const bodyH = shape === 'gable' ? H * 0.72 : foldedH
    const roofH = shape === 'gable' ? H * 0.28 : 0
    return (
      <group>
        <mesh position={[0, bodyH / 2, 0]}>
          <boxGeometry args={[W, bodyH, L]} />
          <meshStandardMaterial color={shape === 'fefco_0427' ? '#b45309' : '#2563eb'} roughness={0.7} transparent={xray} opacity={op} />
          {showEdges ? <Edges color="#1e3a8a" /> : null}
        </mesh>
        {shape !== 'sleeve' && shape !== 'gable' ? (
          <group position={[0, bodyH + lift, 0]}>
            <Panel width={W + 3} height={L + 3} position={[0, 0, 0]} rotation={[-Math.PI / 2, 0, 0]} texture={topArtwork ?? artwork} artworkSettings={topSettings ?? artworkSettings} color="#0f766e" opacity={op} showEdges={showEdges} />
            {shape === 'telescopic' || shape === 'tray_sleeve' ? (
              <>
                <Panel width={W + 3} height={lidDepthMm} position={[0, -lidDepthMm / 2, (L + 3) / 2]} texture={faceTextures.lid_front ?? artwork} artworkSettings={faceArtworkSettings.lid_front ?? artworkSettings} color="#115e59" opacity={op} showEdges={showEdges} />
                <Panel width={W + 3} height={lidDepthMm} position={[0, -lidDepthMm / 2, -(L + 3) / 2]} rotation={[0, Math.PI, 0]} texture={faceTextures.lid_back ?? backArtwork} artworkSettings={faceArtworkSettings.lid_back ?? backSettings} color="#115e59" opacity={op} showEdges={showEdges} />
                <Panel width={L + 3} height={lidDepthMm} position={[(W + 3) / 2, -lidDepthMm / 2, 0]} rotation={[0, Math.PI / 2, 0]} texture={rightArtwork} artworkSettings={rightSettings} color="#134e4a" opacity={op} showEdges={showEdges} />
                <Panel width={L + 3} height={lidDepthMm} position={[-(W + 3) / 2, -lidDepthMm / 2, 0]} rotation={[0, -Math.PI / 2, 0]} texture={leftArtwork} artworkSettings={leftSettings} color="#134e4a" opacity={op} showEdges={showEdges} />
              </>
            ) : null}
          </group>
        ) : null}
        {shape === 'gable' ? (
          <group position={[0, bodyH, 0]}>
            <Panel width={W} height={Math.hypot(W / 2, roofH)} position={[-W / 4, roofH / 2, 0]} rotation={[0, Math.PI / 2, Math.atan2(W / 2, roofH)]} color="#0f766e" opacity={op} showEdges={showEdges} />
            <Panel width={W} height={Math.hypot(W / 2, roofH)} position={[W / 4, roofH / 2, 0]} rotation={[0, Math.PI / 2, -Math.atan2(W / 2, roofH)]} color="#115e59" opacity={op} showEdges={showEdges} />
            <Panel width={L * 0.62} height={18} position={[0, roofH + 8, 0]} color="#134e4a" opacity={op} showEdges={showEdges} />
          </group>
        ) : null}
        {shape === 'sleeve' || shape === 'tray_sleeve' ? (
          <mesh position={[0, bodyH / 2, openRatio * L * 0.35]}>
            <boxGeometry args={[W + 5, Math.min(bodyH, H), L + 5]} />
            <meshStandardMaterial color="#e11d48" roughness={0.65} transparent opacity={xray ? 0.35 : 0.72} />
            {showEdges ? <Edges color="#881337" /> : null}
          </mesh>
        ) : null}
      </group>
    )
  }

  if (spec.kind === 'boardgame_accessory') {
    const { shape, widthMm: W, heightMm: H, depthMm: D, cols, rows } = spec
    if (shape === 'standee') {
      return (
        <group>
          <mesh position={[0, 4, 0]}>
            <boxGeometry args={[W * 1.15, 8, 30]} />
            <meshStandardMaterial color="#334155" roughness={0.7} transparent={xray} opacity={op} />
            {showEdges ? <Edges color="#0f172a" /> : null}
          </mesh>
          <Panel width={W} height={H} position={[0, H / 2 + 6, 0]} texture={artwork} artworkSettings={artworkSettings} color="#7c3aed" opacity={op} showEdges={showEdges} />
          <Panel width={W * 0.5} height={12} position={[0, 8, 0]} color="#5b21b6" opacity={op} showEdges={showEdges} />
        </group>
      )
    }
    if (shape === 'paper_insert') {
      const wallH = Math.max(12, D * (0.25 + 0.75 * clamp01(fold)))
      return (
        <group>
          <mesh position={[0, 2, 0]}>
            <boxGeometry args={[W, 4, H]} />
            <meshStandardMaterial color="#e2e8f0" roughness={0.75} transparent={xray} opacity={op} />
            {showEdges ? <Edges color="#64748b" /> : null}
          </mesh>
          <Panel width={W} height={wallH} position={[0, wallH / 2, H / 2]} texture={artwork} artworkSettings={artworkSettings} color="#0f766e" opacity={op} showEdges={showEdges} />
          <Panel width={W} height={wallH} position={[0, wallH / 2, -H / 2]} rotation={[0, Math.PI, 0]} texture={backArtwork} artworkSettings={backSettings} color="#115e59" opacity={op} showEdges={showEdges} />
          <Panel width={H} height={wallH} position={[-W / 2, wallH / 2, 0]} rotation={[0, -Math.PI / 2, 0]} texture={leftArtwork} artworkSettings={leftSettings} color="#134e4a" opacity={op} showEdges={showEdges} />
          <Panel width={H} height={wallH} position={[W / 2, wallH / 2, 0]} rotation={[0, Math.PI / 2, 0]} texture={rightArtwork} artworkSettings={rightSettings} color="#134e4a" opacity={op} showEdges={showEdges} />
          {Array.from({ length: Math.max(0, cols - 1) }).map((_, index) => (
            <Panel key={`col-${index}`} width={H} height={wallH * 0.82} position={[-W / 2 + (W * (index + 1)) / cols, wallH * 0.41, 0]} rotation={[0, Math.PI / 2, 0]} color="#99f6e4" opacity={op * 0.9} showEdges={showEdges} />
          ))}
          {Array.from({ length: Math.max(0, rows - 1) }).map((_, index) => (
            <Panel key={`row-${index}`} width={W} height={wallH * 0.82} position={[0, wallH * 0.41, -H / 2 + (H * (index + 1)) / rows]} color="#5eead4" opacity={op * 0.9} showEdges={showEdges} />
          ))}
        </group>
      )
    }
    if (shape === 'game_tiles' || shape === 'token_sheet') {
      const shownCols = Math.min(cols, 8)
      const shownRows = Math.min(rows, 6)
      const cellW = W / Math.max(1, cols)
      const cellH = H / Math.max(1, rows)
      return (
        <group>
          <Panel width={W} height={H} position={[0, 0, 0]} rotation={[-Math.PI / 2, 0, 0]} color="#475569" opacity={op} showEdges={showEdges} />
          {Array.from({ length: shownRows }).map((_, row) =>
            Array.from({ length: shownCols }).map((__, col) => {
              const x = -W / 2 + cellW * (col + 0.5)
              const z = -H / 2 + cellH * (row + 0.5)
              return shape === 'token_sheet' ? (
                <mesh key={`${row}-${col}`} position={[x, 3, z]}>
                  <cylinderGeometry args={[Math.min(cellW, cellH) * 0.38, Math.min(cellW, cellH) * 0.38, 5, 28]} />
                  <meshStandardMaterial color="#f59e0b" roughness={0.65} transparent={xray} opacity={op} />
                  {showEdges ? <Edges color="#92400e" /> : null}
                </mesh>
              ) : (
                <mesh key={`${row}-${col}`} position={[x, 3, z]}>
                  <boxGeometry args={[cellW * 0.82, 6, cellH * 0.82]} />
                  <meshStandardMaterial color="#0ea5e9" roughness={0.65} transparent={xray} opacity={op} />
                  {showEdges ? <Edges color="#075985" /> : null}
                </mesh>
              )
            }),
          )}
        </group>
      )
    }
    if (shape === 'game_map') {
      const panelW = W / Math.max(1, cols)
      const panelH = H / Math.max(1, rows)
      const angle = deg(fold * 145)
      return (
        <group position={[0, 4, 0]}>
          {Array.from({ length: rows }).map((_, row) =>
            Array.from({ length: cols }).map((__, col) => (
              <group
                key={`${row}-${col}`}
                position={[(col - (cols - 1) / 2) * panelW, row * 1.5, (row - (rows - 1) / 2) * panelH]}
                rotation={[rows > 1 && row === rows - 1 ? -angle * 0.35 : 0, 0, cols > 1 && col === cols - 1 ? angle * 0.45 : 0]}
              >
                <Panel width={panelW - 2} height={panelH - 2} position={[0, 0, 0]} rotation={[-Math.PI / 2, 0, 0]} texture={artwork} artworkSettings={artworkSettings} color="#15803d" opacity={op} showEdges={showEdges} />
              </group>
            )),
          )}
        </group>
      )
    }
    if (shape === 'score_pad') {
      const stackH = Math.max(8, D)
      return (
        <group>
          <mesh position={[0, stackH / 2, 0]}>
            <boxGeometry args={[W, stackH, H]} />
            <meshStandardMaterial color="#f8fafc" roughness={0.8} transparent={xray} opacity={op} />
            {showEdges ? <Edges color="#94a3b8" /> : null}
          </mesh>
          <group position={[0, stackH + openRatio * 35, -H / 2]} rotation={[-deg(openRatio * 55), 0, 0]}>
            <Panel width={W} height={H} position={[0, 0, H / 2]} rotation={[-Math.PI / 2, 0, 0]} texture={artwork} artworkSettings={artworkSettings} color="#e11d48" opacity={op} showEdges={showEdges} />
          </group>
          <mesh position={[0, stackH + 1, -H / 2 + 7]}>
            <boxGeometry args={[W, 2, 14]} />
            <meshStandardMaterial color="#881337" roughness={0.7} transparent={xray} opacity={op} />
          </mesh>
        </group>
      )
    }
    // player_board / standee_base
    return (
      <group>
        <mesh position={[0, Math.max(2, D) / 2, 0]}>
          <boxGeometry args={[W, Math.max(3, D * 2), H]} />
          <meshStandardMaterial color={shape === 'standee_base' ? '#334155' : '#2563eb'} roughness={0.65} transparent={xray} opacity={op} />
          {showEdges ? <Edges color="#1e3a8a" /> : null}
        </mesh>
        <Panel width={W - 4} height={H - 4} position={[0, Math.max(3, D * 2) + 0.6, 0]} rotation={[-Math.PI / 2, 0, 0]} texture={artwork} artworkSettings={artworkSettings} color={shape === 'standee_base' ? '#475569' : '#3b82f6'} opacity={op} showEdges={showEdges} />
        {shape === 'standee_base' ? (
          <mesh position={[0, Math.max(3, D * 2) + 1.2, 0]}>
            <boxGeometry args={[W * 0.52, 1.4, Math.max(3, D + 0.4)]} />
            <meshStandardMaterial color="#020617" roughness={0.8} />
          </mesh>
        ) : null}
      </group>
    )
  }

  if (spec.kind === 'publishing_extra') {
    const { shape, widthMm: W, heightMm: H, spineMm, panels } = spec
    if (shape === 'accordion_manual') {
      const shown = Math.min(panels, 10)
      const angle = deg(25 + fold * 95)
      return (
        <group position={[0, H / 2, 0]}>
          {Array.from({ length: shown }).map((_, index) => (
            <group key={index} position={[(index - (shown - 1) / 2) * W * 0.72, 0, (index % 2 === 0 ? -1 : 1) * W * 0.18]} rotation={[0, index % 2 === 0 ? angle : -angle, 0]}>
              <Panel width={W} height={H} position={[0, 0, 0]} texture={artwork} artworkSettings={artworkSettings} color={index % 2 === 0 ? '#0ea5e9' : '#38bdf8'} opacity={op} showEdges={showEdges} />
            </group>
          ))}
        </group>
      )
    }
    if (shape === 'single_sheet_manual') {
      return (
        <group position={[0, 4, 0]}>
          <Panel width={W} height={H} position={[0, 0, 0]} rotation={[-Math.PI / 2, 0, 0]} texture={artwork} artworkSettings={artworkSettings} color="#f8fafc" opacity={op} showEdges={showEdges} />
          <group position={[0, 2 + openRatio * 30, -H / 2]} rotation={[-deg(openRatio * 45), 0, 0]}>
            <Panel width={W} height={H} position={[0, 0, H / 2]} rotation={[-Math.PI / 2, 0, 0]} color="#e0f2fe" opacity={op * 0.92} showEdges={showEdges} />
          </group>
        </group>
      )
    }
    const bookH = Math.max(10, spineMm)
    const coverLift = openRatio * 70
    return (
      <group>
        <mesh position={[0, bookH / 2, 0]}>
          <boxGeometry args={[W, bookH, H]} />
          <meshStandardMaterial color={shape === 'hardcover_case' ? '#7c2d12' : '#f8fafc'} roughness={0.72} transparent={xray} opacity={op} />
          {showEdges ? <Edges color="#475569" /> : null}
        </mesh>
        <group position={[-W / 2, bookH + 1, 0]} rotation={[0, 0, deg(openRatio * 105)]}>
          <Panel width={W} height={H} position={[W / 2, 0, 0]} rotation={[-Math.PI / 2, 0, 0]} texture={artwork} artworkSettings={artworkSettings} color={shape === 'dust_jacket' ? '#e11d48' : '#2563eb'} opacity={op} showEdges={showEdges} />
          {shape === 'dust_jacket' || shape === 'booklet_cover' ? (
            <Panel width={W * 0.42} height={H} position={[W + W * 0.21, -2, 0]} rotation={[-Math.PI / 2, 0, 0]} color="#f43f5e" opacity={op} showEdges={showEdges} />
          ) : null}
        </group>
        {shape === 'spiral_book' ? (
          <group position={[-W / 2 - 3, bookH / 2, 0]}>
            {Array.from({ length: Math.min(panels, 24) }).map((_, index) => {
              const count = Math.min(panels, 24)
              const z = count === 1 ? 0 : -H / 2 + 14 + (index * (H - 28)) / (count - 1)
              return (
                <mesh key={index} position={[0, 0, z]} rotation={[Math.PI / 2, 0, 0]}>
                  <torusGeometry args={[7, 1.3, 8, 20]} />
                  <meshStandardMaterial color="#334155" roughness={0.45} transparent={xray} opacity={op} />
                </mesh>
              )
            })}
          </group>
        ) : (
          <mesh position={[-W / 2 - spineMm / 2, bookH / 2 + coverLift * 0.02, 0]}>
            <boxGeometry args={[spineMm, bookH + 2, H]} />
            <meshStandardMaterial color={shape === 'hardcover_case' ? '#991b1b' : '#1d4ed8'} roughness={0.68} transparent={xray} opacity={op} />
            {showEdges ? <Edges color="#172554" /> : null}
          </mesh>
        )}
      </group>
    )
  }

  if (spec.kind === 'commercial_extra') {
    const { shape, widthMm: W, heightMm: H, columns, rows } = spec
    if (shape === 'envelope') {
      return (
        <group>
          <Panel width={W} height={H} position={[0, H / 2, 0]} texture={artwork} artworkSettings={artworkSettings} color="#f8fafc" opacity={op} showEdges={showEdges} />
          <group position={[0, H, 2]} rotation={[-deg(20 + openRatio * 125), 0, 0]}>
            <Panel width={W} height={H * 0.42} position={[0, H * 0.21, 0]} color="#e0f2fe" opacity={op} showEdges={showEdges} />
          </group>
          <Panel width={W} height={H * 0.72} position={[0, H * 0.36, 4]} color="#bae6fd" opacity={op * 0.9} showEdges={showEdges} />
        </group>
      )
    }
    if (shape === 'sticker_sheet' || shape === 'wrapping_paper') {
      const cols = Math.min(columns, 8)
      const rowCount = Math.min(rows, 8)
      const cellW = W / Math.max(1, columns)
      const cellH = H / Math.max(1, rows)
      return (
        <group position={[0, 3, 0]}>
          <Panel width={W} height={H} position={[0, 0, 0]} rotation={[-Math.PI / 2, 0, 0]} texture={artwork} artworkSettings={artworkSettings} color="#f8fafc" opacity={op} showEdges={showEdges} />
          {Array.from({ length: cols * rowCount }).map((_, index) => {
            const col = index % cols
            const row = Math.floor(index / cols)
            return (
              <mesh key={index} position={[-W / 2 + cellW * (col + 0.5), 2 + openRatio * ((index % 5) + 1) * 2, -H / 2 + cellH * (row + 0.5)]}>
                <cylinderGeometry args={[Math.min(cellW, cellH) * 0.34, Math.min(cellW, cellH) * 0.34, 1.6, shape === 'sticker_sheet' ? 28 : 4]} />
                <meshStandardMaterial color={(col + row) % 2 === 0 ? '#0ea5e9' : '#f59e0b'} roughness={0.65} transparent={xray} opacity={op} />
                {showEdges ? <Edges color="#334155" /> : null}
              </mesh>
            )
          })}
        </group>
      )
    }
    return (
      <group position={[0, 3, 0]}>
        <Panel width={W} height={H} position={[0, 0, 0]} rotation={[-Math.PI / 2, 0, 0]} texture={artwork} artworkSettings={artworkSettings} color="#ffffff" opacity={op} showEdges={showEdges} />
        <group position={[0, 2 + openRatio * 24, -H / 2]} rotation={[-deg(openRatio * 55), 0, 0]}>
          <Panel width={W} height={H} position={[0, 0, H / 2]} rotation={[-Math.PI / 2, 0, 0]} color={shape === 'label' ? '#fef3c7' : '#dbeafe'} opacity={op * 0.94} showEdges={showEdges} />
        </group>
      </group>
    )
  }

  // hang_tag
  const { widthMm: W, heightMm: H, holeDiameterMm: hd, holeOffsetTopMm: ht, folded } = spec
  const foldAngle = folded ? deg(fold * 165) : 0
  return (
    <group position={[0, H / 2, 0]}>
      <Panel width={W} height={H} position={[0, 0, 0]} texture={artwork} artworkSettings={artworkSettings} color="#f59e0b" opacity={op} showEdges={showEdges} />
      <mesh position={[0, H / 2 - ht, 0.5]} rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[hd / 2, hd / 2, 1.2, 20]} />
        <meshStandardMaterial color="#1e293b" />
      </mesh>
      {folded && (
        <group position={[W / 2, 0, 0]} rotation={[0, -foldAngle, 0]}>
          <Panel width={W} height={H} position={[W / 2, 0, 0]} color="#fbbf24" opacity={op} showEdges={showEdges} />
        </group>
      )}
    </group>
  )
}

export function BoxScene({
  dieline,
  card,
  rigid,
  v2Preview,
  fold,
  lid,
  showDimensions,
  showEdges,
  xray = false,
  autoRotate,
  faceArtworkUrls,
  faceArtworkSettings,
  onCanvasReady,
}: {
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
  let L = dieline?.lengthMm ?? rigid?.lid.lengthMm ?? card?.widthMm ?? 120
  let W = dieline?.widthMm ?? rigid?.lid.widthMm ?? card?.heightMm ?? 80
  let H = dieline?.heightMm ?? rigid?.lid.heightMm ?? 12
  if (v2Preview) {
    if ('lengthMm' in v2Preview) {
      L = v2Preview.lengthMm
      W = v2Preview.widthMm
      H = v2Preview.heightMm
    } else if (v2Preview.kind === 'board') {
      L = v2Preview.widthMm
      W = v2Preview.heightMm
      H = 20
    } else if (v2Preview.kind === 'punchboard') {
      L = v2Preview.sheetWidthMm
      W = v2Preview.sheetHeightMm
      H = 12
    } else if (v2Preview.kind === 'card_divider') {
      L = v2Preview.widthMm
      W = 12
      H = v2Preview.bodyHeightMm + v2Preview.tabHeightMm
    } else if (v2Preview.kind === 'leaflet') {
      L = v2Preview.panelWidthMm
      W = 16
      H = v2Preview.panelHeightMm
    } else if (v2Preview.kind === 'belly_band') {
      L = v2Preview.boxLengthMm
      W = v2Preview.boxWidthMm
      H = v2Preview.boxHeightMm
    } else if (v2Preview.kind === 'boardgame_accessory') {
      L = v2Preview.widthMm
      W = v2Preview.shape === 'standee' ? 40 : v2Preview.heightMm
      H = v2Preview.shape === 'standee' ? v2Preview.heightMm : Math.max(18, v2Preview.depthMm)
    } else if (v2Preview.kind === 'publishing_extra') {
      L = v2Preview.widthMm
      W = v2Preview.heightMm
      H = Math.max(24, v2Preview.spineMm)
    } else if (v2Preview.kind === 'commercial_extra') {
      L = v2Preview.widthMm
      W = v2Preview.heightMm
      H = 30
    } else if (v2Preview.kind === 'hang_tag') {
      L = v2Preview.widthMm
      W = 12
      H = v2Preview.heightMm
    }
  }
  const maxDim = Math.max(L, W, H)
  const distance = Math.max(2.2, maxDim * 0.026)
  const gap = Math.max(18, maxDim * 0.18)

  return (
    <Canvas
      key={v2Preview?.kind === 'packaging_extra' || v2Preview?.kind === 'boardgame_accessory' || v2Preview?.kind === 'publishing_extra' || v2Preview?.kind === 'commercial_extra' ? v2Preview.shape : v2Preview?.kind ?? dieline?.boxType ?? (rigid ? 'rigid' : 'card')}
      shadows
      dpr={[1, 1.75]}
      camera={{ position: [distance, distance * 0.72, distance * 1.15], fov: 42, near: 0.05, far: 100 }}
      gl={{ antialias: true, preserveDrawingBuffer: true }}
      onCreated={({ gl }) => onCanvasReady(gl.domElement)}
    >
      <color attach="background" args={['#eef4ff']} />
      <hemisphereLight args={['#ffffff', '#b8c7dd', 2.1]} />
      <directionalLight position={[3, 5, 4]} intensity={3} castShadow shadow-mapSize={[2048, 2048]} />
      <directionalLight position={[-4, 2, -3]} intensity={1} color="#dbeafe" />

      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -H * 0.005 - 0.012, 0]} receiveShadow>
        <circleGeometry args={[distance * 1.05, 80]} />
        <shadowMaterial opacity={0.18} />
      </mesh>
      <gridHelper
        args={[distance * 2, 24, '#9db7d9', '#cbd9ec']}
        position={[0, -H * 0.005 - 0.01, 0]}
      />

      <group scale={0.01} position={[0, -H * 0.005, 0]}>
        {v2Preview ? (
          <V2ModelScene
            spec={v2Preview}
            fold={fold}
            lid={lid}
            showEdges={showEdges}
            xray={xray}
            faceArtworkUrls={faceArtworkUrls} faceArtworkSettings={faceArtworkSettings}
          />
        ) : dieline ? (
          <BoxModel dieline={dieline} fold={fold} lid={lid} showEdges={showEdges} faceArtworkUrls={faceArtworkUrls} faceArtworkSettings={faceArtworkSettings} />
        ) : rigid ? (
          <RigidModel rigid={rigid} fold={fold} lidOpen={lid} showEdges={showEdges} faceArtworkUrls={faceArtworkUrls} faceArtworkSettings={faceArtworkSettings} />
        ) : card ? (
          <group position={[0, H * 0.5 + 28, 0]}>
            <CardModel card={card} fold={fold} showEdges={showEdges} faceArtworkUrls={faceArtworkUrls} faceArtworkSettings={faceArtworkSettings} />
          </group>
        ) : null}
        {showDimensions ? (
          <group>
            <Dimension
              from={[-L / 2, -gap * 0.45, W / 2 + gap]}
              to={[L / 2, -gap * 0.45, W / 2 + gap]}
              label={`${L} mm`}
              labelPosition={[0, -gap * 0.45 - 10, W / 2 + gap]}
            />
            <Dimension
              from={[L / 2 + gap, -gap * 0.45, -W / 2]}
              to={[L / 2 + gap, -gap * 0.45, W / 2]}
              label={`${W} mm`}
              labelPosition={[L / 2 + gap + 10, -gap * 0.45 - 10, 0]}
            />
            <Dimension
              from={[-L / 2 - gap, 0, W / 2 + gap * 0.35]}
              to={[-L / 2 - gap, H, W / 2 + gap * 0.35]}
              label={`${H} mm`}
              labelPosition={[-L / 2 - gap - 10, H / 2, W / 2 + gap * 0.35]}
            />
          </group>
        ) : null}
      </group>

      <OrbitControls
        target={[0, H * 0.002, 0]}
        enableDamping
        dampingFactor={0.08}
        minDistance={1.2}
        maxDistance={9}
        autoRotate={autoRotate}
        autoRotateSpeed={1.4}
      />
    </Canvas>
  )
}
