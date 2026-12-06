'use client'

import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react'
import { Canvas, useFrame } from '@react-three/fiber'
import { Edges, Line, OrbitControls } from '@react-three/drei'

import type { BoxPlacement, PalletPlan } from '@/lib/pack-calc'

const MM = 0.01

type Vec3 = [number, number, number]

const LabelLayerContext = createContext<RefObject<HTMLDivElement | null> | null>(null)

type WorldAnchor = {
  matrixWorld: { elements: ArrayLike<number> }
  updateWorldMatrix: (updateParents: boolean, updateChildren: boolean) => void
}

function projectToLayer(
  world: { elements: ArrayLike<number> },
  view: { elements: ArrayLike<number> },
  proj: { elements: ArrayLike<number> },
  width: number,
  height: number,
) {
  const e = world.elements
  const wx = e[12]
  const wy = e[13]
  const wz = e[14]
  const v = view.elements
  const cx = v[0] * wx + v[4] * wy + v[8] * wz + v[12]
  const cy = v[1] * wx + v[5] * wy + v[9] * wz + v[13]
  const cz = v[2] * wx + v[6] * wy + v[10] * wz + v[14]
  const cw = v[3] * wx + v[7] * wy + v[11] * wz + v[15]
  const p = proj.elements
  const px = p[0] * cx + p[4] * cy + p[8] * cz + p[12] * cw
  const py = p[1] * cx + p[5] * cy + p[9] * cz + p[13] * cw
  const pw = p[3] * cx + p[7] * cy + p[11] * cz + p[15] * cw
  if (pw <= 0) return null
  const ndcX = px / pw
  const ndcY = py / pw
  return {
    x: (ndcX * 0.5 + 0.5) * width,
    y: (1 - (ndcY * 0.5 + 0.5)) * height,
  }
}

function DimLine({
  a,
  b,
  label,
  tick,
  tone,
}: {
  a: Vec3
  b: Vec3
  label: string
  tick: Vec3
  tone: 'product' | 'carton' | 'pallet'
}) {
  const mid: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
  const color = tone === 'product' ? '#0369a1' : tone === 'carton' ? '#92400e' : '#1f2937'
  const toneClass =
    tone === 'product'
      ? 'bg-sky-50 text-sky-950 ring-sky-200'
      : tone === 'carton'
        ? 'bg-amber-50 text-amber-950 ring-amber-200'
        : 'bg-white text-neutral-900 ring-black/10'
  const layer = useContext(LabelLayerContext)
  const anchor = useRef<WorldAnchor>(null)
  const elRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const root = layer?.current
    if (!root) return
    const el = document.createElement('div')
    el.className = `absolute left-0 top-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-medium shadow-sm ring-1 ${toneClass}`
    el.textContent = label
    root.appendChild(el)
    elRef.current = el
    return () => {
      el.remove()
      elRef.current = null
    }
  }, [label, layer, toneClass])

  useFrame(({ camera, size }) => {
    const el = elRef.current
    const obj = anchor.current
    if (!el || !obj) return
    obj.updateWorldMatrix(true, false)
    const point = projectToLayer(obj.matrixWorld, camera.matrixWorldInverse, camera.projectionMatrix, size.width, size.height)
    if (!point) {
      el.style.visibility = 'hidden'
      return
    }
    el.style.visibility = 'visible'
    el.style.transform = `translate(-50%, -50%) translate(${point.x}px, ${point.y}px)`
  })

  return (
    <group>
      <object3D ref={anchor} position={mid} />
      <Line points={[a, b]} color={color} lineWidth={1} />
      <Line
        points={[
          [a[0] - tick[0], a[1] - tick[1], a[2] - tick[2]],
          [a[0] + tick[0], a[1] + tick[1], a[2] + tick[2]],
        ]}
        color={color}
        lineWidth={1}
      />
      <Line
        points={[
          [b[0] - tick[0], b[1] - tick[1], b[2] - tick[2]],
          [b[0] + tick[0], b[1] + tick[1], b[2] + tick[2]],
        ]}
        color={color}
        lineWidth={1}
      />
    </group>
  )
}

function BoxDimensions({
  origin,
  size,
  tone,
  gap,
}: {
  origin: Vec3
  size: Vec3
  tone: 'product' | 'carton' | 'pallet'
  gap: number
}) {
  const [x, y, z] = origin
  const [l, h, w] = size
  const tick = Math.max(gap * 0.28, 8)
  const mm = (n: number) => `${Math.round(n)} mm`
  return (
    <group>
      <DimLine
        key="len"
        a={[x, y - gap, z - gap]}
        b={[x + l, y - gap, z - gap]}
        label={mm(l)}
        tick={[0, 0, tick]}
        tone={tone}
      />
      <DimLine
        key="wid"
        a={[x - gap, y - gap, z]}
        b={[x - gap, y - gap, z + w]}
        label={mm(w)}
        tick={[tick, 0, 0]}
        tone={tone}
      />
      <DimLine
        key="hei"
        a={[x - gap, y, z - gap]}
        b={[x - gap, y + h, z - gap]}
        label={mm(h)}
        tick={[0, 0, tick]}
        tone={tone}
      />
    </group>
  )
}

function ProductDimensions({
  origin,
  size,
}: {
  origin: Vec3
  size: Vec3
}) {
  const [x, y, z] = origin
  const [l, h, w] = size
  const gap = Math.max(Math.max(l, h, w) * 0.22, 28)
  const tick = Math.max(gap * 0.22, 6)
  const mm = (n: number) => `${Math.round(n)} mm`
  return (
    <group>
      <DimLine key="len" a={[x, y + h + gap, z]} b={[x + l, y + h + gap, z]} label={mm(l)} tick={[0, tick, 0]} tone="product" />
      <DimLine key="wid" a={[x, y + h + gap, z]} b={[x, y + h + gap, z + w]} label={mm(w)} tick={[0, tick, 0]} tone="product" />
      <DimLine key="hei" a={[x, y, z]} b={[x, y + h, z]} label={mm(h)} tick={[0, 0, -tick]} tone="product" />
    </group>
  )
}

type InstanceHandle = {
  instanceMatrix: { needsUpdate: boolean; array: Float32Array }
}

function writeMatrix(
  array: Float32Array,
  index: number,
  x: number,
  y: number,
  z: number,
  sx: number,
  sy: number,
  sz: number,
) {
  const offset = index * 16
  array[offset] = sx
  array[offset + 1] = 0
  array[offset + 2] = 0
  array[offset + 3] = 0
  array[offset + 4] = 0
  array[offset + 5] = sy
  array[offset + 6] = 0
  array[offset + 7] = 0
  array[offset + 8] = 0
  array[offset + 9] = 0
  array[offset + 10] = sz
  array[offset + 11] = 0
  array[offset + 12] = x
  array[offset + 13] = y
  array[offset + 14] = z
  array[offset + 15] = 1
}

function PackedBoxes({
  placements,
  color,
}: {
  placements: BoxPlacement[]
  color: string
}) {
  const solid = useRef<InstanceHandle>(null)
  useLayoutEffect(() => {
    const mesh = solid.current
    if (!mesh) return
    placements.forEach((box, index) => {
      writeMatrix(
        mesh.instanceMatrix.array,
        index,
        box.x + box.l / 2,
        box.y + box.h / 2,
        box.z + box.w / 2,
        box.l,
        box.h,
        box.w,
      )
    })
    mesh.instanceMatrix.needsUpdate = true
  }, [placements])

  const count = placements.length
  if (count === 0) return null
  return (
    <group key={count}>
      <instancedMesh ref={solid} args={[undefined, undefined, count]}>
        <boxGeometry args={[1, 1, 1]} />
        <meshStandardMaterial color={color} roughness={0.55} metalness={0.03} />
      </instancedMesh>
    </group>
  )
}

function PalletBase({ length, width, thickness }: { length: number; width: number; thickness: number }) {
  const deck = Math.max(thickness * 0.28, 12)
  const foot = Math.max(thickness - deck, 8)
  const footW = Math.min(Math.max(width * 0.1, 40), 120)
  return (
    <group>
      <mesh position={[length / 2, foot + deck / 2, width / 2]}>
        <boxGeometry args={[length, deck, width]} />
        <meshStandardMaterial color="#c4894f" roughness={0.74} />
      </mesh>
      {[0.12, 0.5, 0.88].map((t) => (
        <mesh key={t} position={[length / 2, foot / 2, width * t]}>
          <boxGeometry args={[length * 0.98, foot, footW]} />
          <meshStandardMaterial color="#8d5a32" roughness={0.82} />
        </mesh>
      ))}
    </group>
  )
}

function Stage({
  length,
  height,
  width,
  children,
}: {
  length: number
  height: number
  width: number
  children: ReactNode
}) {
  const target = useMemo<Vec3>(() => [(length / 2) * MM, (height / 2) * MM, (width / 2) * MM], [length, height, width])
  const position = useMemo<Vec3>(() => {
    const radius = Math.hypot(length, height, width) * 0.5 * MM
    const dist = Math.max(radius * 3.15, 1.5)
    return [target[0] + dist * 0.9, target[1] + dist * 0.58, target[2] + dist]
  }, [length, height, width, target])
  const layer = useRef<HTMLDivElement>(null)

  return (
    <LabelLayerContext.Provider value={layer}>
      <div className="relative h-full w-full">
        <Canvas
          key={`${length}-${height}-${width}`}
          camera={{ position, fov: 32, near: 0.05, far: 400 }}
          dpr={[1, 1.75]}
          gl={{ antialias: true }}
        >
          <color attach="background" args={['#f4f0e8']} />
          <ambientLight intensity={0.72} />
          <directionalLight position={[4, 7, 5]} intensity={1.25} />
          <directionalLight position={[-5, 3, -3]} intensity={0.38} />
          <group scale={MM}>{children}</group>
          <OrbitControls target={target} enableDamping dampingFactor={0.08} />
        </Canvas>
        <div ref={layer} className="pointer-events-none absolute inset-0 overflow-hidden" />
      </div>
    </LabelLayerContext.Provider>
  )
}

export function CartonScene({
  productL,
  productW,
  productH,
  nL,
  nW,
  nH,
  outerL,
  outerW,
  outerH,
  wall,
}: {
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
}) {
  const products = useMemo(() => {
    const boxes: BoxPlacement[] = []
    for (let y = 0; y < nH; y++) {
      for (let z = 0; z < nW; z++) {
        for (let x = 0; x < nL; x++) {
          boxes.push({
            x: wall + x * productL + 1.2,
            y: wall + y * productH + 1.2,
            z: wall + z * productW + 1.2,
            l: Math.max(productL - 2.4, 1),
            h: Math.max(productH - 2.4, 1),
            w: Math.max(productW - 2.4, 1),
          })
        }
      }
    }
    return boxes
  }, [nL, nW, nH, productL, productW, productH, wall])

  const gap = Math.max(Math.max(outerL, outerW, outerH) * 0.07, 28)

  return (
    <Stage length={outerL + gap} height={outerH + gap} width={outerW + gap}>
      <PackedBoxes placements={products} color="#8eb4f0" />
      <mesh position={[outerL / 2, outerH / 2, outerW / 2]}>
        <boxGeometry args={[outerL, outerH, outerW]} />
        <meshStandardMaterial color="#e7d3b5" transparent opacity={0.16} depthWrite={false} side={2} />
        <Edges color="#7c5a34" threshold={15} />
      </mesh>
      <ProductDimensions origin={[wall, wall, wall]} size={[productL, productH, productW]} />
      <BoxDimensions origin={[0, 0, 0]} size={[outerL, outerH, outerW]} tone="carton" gap={gap} />
    </Stage>
  )
}

export function PalletScene({ plan }: { plan: PalletPlan }) {
  const cartons = useMemo(() => {
    const boxes: BoxPlacement[] = []
    for (let layer = 0; layer < plan.layers; layer++) {
      const count = layer === plan.layers - 1 ? plan.topCount : plan.layer.length
      for (const box of plan.layer.slice(0, count)) {
        boxes.push({
          ...box,
          x: box.x + 2,
          y: plan.palletThickness + layer * plan.cartonH + 2,
          z: box.z + 2,
          l: Math.max(box.l - 4, 1),
          h: Math.max(box.h - 4, 1),
          w: Math.max(box.w - 4, 1),
        })
      }
    }
    return boxes
  }, [plan])

  const gap = Math.max(Math.max(plan.palletL, plan.palletW, plan.totalHeight) * 0.06, 36)

  return (
    <Stage length={plan.palletL + gap} height={plan.totalHeight + gap} width={plan.palletW + gap}>
      <PalletBase length={plan.palletL} width={plan.palletW} thickness={plan.palletThickness} />
      <PackedBoxes placements={cartons} color="#e4c48a" />
      <BoxDimensions
        origin={[0, 0, 0]}
        size={[plan.palletL, plan.totalHeight, plan.palletW]}
        tone="pallet"
        gap={gap}
      />
    </Stage>
  )
}
