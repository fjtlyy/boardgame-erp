'use client'

import { useEffect, useMemo, useState } from 'react'
import { Canvas } from '@react-three/fiber'
import { Edges, Line, OrbitControls } from '@react-three/drei'
import * as THREE from 'three'

import { BOX_TYPE_LABELS, type BoxDieline, type CardDieline, type RigidBoxDieline } from '@/lib/box-dieline'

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

function useArtworkTexture(url: string | null) {
  const [loaded, setLoaded] = useState<{ url: string; texture: THREE.Texture } | null>(null)
  useEffect(() => {
    if (!url) return
    let cancelled = false
    const loader = new THREE.TextureLoader()
    loader.load(url, (texture: THREE.Texture) => {
      if (cancelled) {
        texture.dispose()
        return
      }
      texture.colorSpace = THREE.SRGBColorSpace
      texture.anisotropy = 8
      setLoaded({ url, texture })
    })
    return () => {
      cancelled = true
    }
  }, [url])
  useEffect(() => () => loaded?.texture.dispose(), [loaded])
  return loaded?.url === url ? loaded.texture : null
}

function Panel({
  width,
  height,
  position = [0, 0, 0],
  rotation = [0, 0, 0],
  texture,
  color = '#2f80ed',
  showEdges,
  opacity = 1,
}: {
  width: number
  height: number
  position?: Vec3
  rotation?: Vec3
  texture?: THREE.Texture | null
  color?: string
  showEdges: boolean
  opacity?: number
}) {
  const materials = useMemo(() => {
    const edge = new THREE.MeshStandardMaterial({ color: '#d8c7aa', roughness: 0.92 })
    const outside = new THREE.MeshStandardMaterial({
      color: texture ? '#ffffff' : color,
      map: texture ?? undefined,
      roughness: 0.62,
      transparent: opacity < 1,
      opacity,
    })
    const inside = new THREE.MeshStandardMaterial({
      color: '#f7f1e5',
      roughness: 0.95,
      transparent: opacity < 1,
      opacity,
    })
    return [edge, edge, edge, edge, outside, inside]
  }, [color, opacity, texture])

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
  artworkUrl,
}: {
  dieline: BoxDieline
  fold: number
  lid: number
  showEdges: boolean
  artworkUrl: string | null
}) {
  const { lengthMm: L, widthMm: W, heightMm: H } = dieline
  const artwork = useArtworkTexture(artworkUrl)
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
  const frontTexture = artwork ?? textures.front
  const topTexture = artwork ?? textures.top
  const isMailer = dieline.boxType === 'mailer'

  return (
    <group>
      {/* Bottom / base */}
      <mesh position={[0, 0, 0]} castShadow receiveShadow>
        <boxGeometry args={[L, 0.65, W]} />
        <meshStandardMaterial color="#e9ddc9" roughness={0.92} />
        {showEdges ? <Edges color="#334155" threshold={15} /> : null}
      </mesh>

      {/* Front wall + glue flap */}
      <group position={[0, 0, W / 2]} rotation={[wallAngle, 0, 0]}>
        <Panel width={L} height={H} position={[0, H / 2, 0]} texture={frontTexture} showEdges={showEdges} />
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
          texture={textures.back}
          showEdges={showEdges}
        />
        <group position={[0, H, 0]} rotation={[lidAngle, 0, 0]}>
          <Panel
            width={L}
            height={W}
            position={[0, W / 2, 0]}
            rotation={[0, Math.PI, 0]}
            texture={topTexture}
            showEdges={showEdges}
          />
          {isMailer ? (
            <>
              <group position={[-L / 2, W / 2, 0]} rotation={[0, deg(flapFold * 90), 0]}>
                <Panel
                  width={H}
                  height={W}
                  position={[-H / 2, 0, 0]}
                  texture={textures.side}
                  showEdges={showEdges}
                />
              </group>
              <group position={[L / 2, W / 2, 0]} rotation={[0, deg(-flapFold * 90), 0]}>
                <Panel
                  width={H}
                  height={W}
                  position={[H / 2, 0, 0]}
                  texture={textures.side}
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
            texture={textures.side}
            showEdges={showEdges}
          />
          {!isMailer ? (
            <group position={[0, H, 0]} rotation={[0, 0, deg(sign > 0 ? flapFold * 90 : -flapFold * 90)]}>
              <Panel
                width={Math.max(18, W - 4)}
                height={dieline.dustFlapMm}
                position={[0, dieline.dustFlapMm / 2, 0]}
                rotation={[0, sign > 0 ? Math.PI / 2 : -Math.PI / 2, 0]}
                texture={textures.side}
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
  texture,
  color,
  showEdges,
  wallFold,
  flipWalls = false,
}: {
  L: number
  W: number
  H: number
  y: number
  texture: THREE.Texture | null
  color: string
  showEdges: boolean
  wallFold: number
  flipWalls?: boolean
}) {
  const wallAngle = deg((1 - wallFold) * 90)
  const wallY = flipWalls ? -H / 2 : H / 2
  const wallSign = flipWalls ? -1 : 1
  return (
    <group position={[0, y, 0]}>
      <mesh castShadow receiveShadow>
        <boxGeometry args={[L, 1.6, W]} />
        <meshStandardMaterial color={texture ? '#ffffff' : color} map={texture ?? undefined} roughness={0.62} />
        {showEdges ? <Edges color="#334155" threshold={15} /> : null}
      </mesh>
      <group position={[0, 0, W / 2]} rotation={[wallSign * wallAngle, 0, 0]}>
        <Panel width={L} height={H} position={[0, wallY, 0]} texture={texture} color={color} showEdges={showEdges} />
      </group>
      <group position={[0, 0, -W / 2]} rotation={[-wallSign * wallAngle, 0, 0]}>
        <Panel width={L} height={H} position={[0, wallY, 0]} rotation={[0, Math.PI, 0]} texture={texture} color={color} showEdges={showEdges} />
      </group>
      {([1, -1] as const).map((sign) => (
        <group key={sign} position={[sign * L / 2, 0, 0]} rotation={[0, 0, sign > 0 ? -wallSign * wallAngle : wallSign * wallAngle]}>
          <Panel
            width={W}
            height={H}
            position={[0, wallY, 0]}
            rotation={[0, sign > 0 ? Math.PI / 2 : -Math.PI / 2, 0]}
            texture={texture}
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
  artworkUrl,
}: {
  rigid: RigidBoxDieline
  fold: number
  lidOpen: number
  showEdges: boolean
  artworkUrl: string | null
}) {
  const artwork = useArtworkTexture(artworkUrl)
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
        texture={null}
        color="#dbeafe"
        showEdges={showEdges}
        wallFold={wallFold}
      />
      <RigidTray
        L={rigid.lid.lengthMm}
        W={rigid.lid.widthMm}
        H={rigid.lid.heightMm}
        y={lidY}
        texture={artwork ?? texture}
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
  artworkUrl,
}: {
  card: CardDieline
  fold: number
  showEdges: boolean
  artworkUrl: string | null
}) {
  const artwork = useArtworkTexture(artworkUrl)
  const texture = useMemo(
    () => makePanelTexture('CARD', `${card.widthMm} x ${card.heightMm} mm R${card.radiusMm}`, ['#173a7a', '#2f80ed', '#7dd3fc']),
    [card],
  )
  useEffect(() => () => texture?.dispose(), [texture])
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
            <meshStandardMaterial color="#ffffff" map={(artwork ?? texture) ?? undefined} roughness={0.62} />
          </mesh>
        </group>
      ))}
    </group>
  )
}


export function BoxScene({
  dieline,
  card,
  rigid,
  fold,
  lid,
  showDimensions,
  showEdges,
  autoRotate,
  artworkUrl,
  onCanvasReady,
}: {
  dieline: BoxDieline | null
  card: CardDieline | null
  rigid: RigidBoxDieline | null
  fold: number
  lid: number
  showDimensions: boolean
  showEdges: boolean
  autoRotate: boolean
  artworkUrl: string | null
  onCanvasReady: (canvas: HTMLCanvasElement | null) => void
}) {
  const L = dieline?.lengthMm ?? rigid?.lid.lengthMm ?? card?.widthMm ?? 120
  const W = dieline?.widthMm ?? rigid?.lid.widthMm ?? card?.heightMm ?? 80
  const H = dieline?.heightMm ?? rigid?.lid.heightMm ?? 12
  const maxDim = Math.max(L, W, H)
  const distance = Math.max(2.2, maxDim * 0.026)
  const gap = Math.max(18, maxDim * 0.18)

  return (
    <Canvas
      key={`${dieline?.boxType ?? (rigid ? 'rigid' : 'card')}-${L}-${W}-${H}`}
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
        {dieline ? (
          <BoxModel dieline={dieline} fold={fold} lid={lid} showEdges={showEdges} artworkUrl={artworkUrl} />
        ) : rigid ? (
          <RigidModel rigid={rigid} fold={fold} lidOpen={lid} showEdges={showEdges} artworkUrl={artworkUrl} />
        ) : card ? (
          <group position={[0, H * 0.5 + 28, 0]}>
            <CardModel card={card} fold={fold} showEdges={showEdges} artworkUrl={artworkUrl} />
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
