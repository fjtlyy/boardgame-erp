'use client'

import { useEffect, useRef } from 'react'

import type { MindmapTheme, MindmapTransform } from '@/lib/order-mindmap'

type MindmapBackdropProps = {
  theme: MindmapTheme
  transformRef: React.RefObject<MindmapTransform | null>
  pointerRef: React.RefObject<{ nx: number; ny: number }>
}

type Particle3D = {
  x: number
  y: number
  z: number
  size: number
  phase: number
  speed: number
  hueShift: number
  isBubble: boolean
}

const PARTICLE_COUNT = 115
const MAX_DEPTH = 900
const FOV = 420

function createSeededRandom(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 4294967296
  }
}

function createInitialParticles(seed: number): Particle3D[] {
  const rand = createSeededRandom(seed)
  const list: Particle3D[] = []
  for (let i = 0; i < PARTICLE_COUNT; i++) {
    list.push({
      x: (rand() - 0.5) * 2400,
      y: (rand() - 0.5) * 1500,
      z: 40 + rand() * (MAX_DEPTH - 40),
      size: 0.9 + rand() * 2.4,
      phase: rand() * Math.PI * 2,
      speed: 0.45 + rand() * 0.95,
      hueShift: rand(),
      isBubble: rand() > 0.78,
    })
  }
  return list
}

/**
 * 3D 深空 / 3D 深海视差背景：
 * CSS 体积氛围层 + HTML5 2D Canvas 3D 透视粒子投影层。
 * 全程基于 ref 驱动，零 React 重渲染，支持离屏/切后台自动暂停与无障碍降级。
 */
export function MindmapBackdrop({ theme, transformRef, pointerRef }: MindmapBackdropProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const themeRef = useRef<MindmapTheme>(theme)

  useEffect(() => {
    themeRef.current = theme
  }, [theme])

  useEffect(() => {
    const container = containerRef.current
    const canvas = canvasRef.current
    if (!container || !canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const particles = createInitialParticles(20261219)
    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

    let width = Math.max(1, container.clientWidth)
    let height = Math.max(1, container.clientHeight)
    let dpr = Math.min(2, window.devicePixelRatio || 1)
    let isVisible = true
    let isDocumentVisible = typeof document === 'undefined' ? true : !document.hidden
    let rafId = 0
    let lastTime = performance.now()
    let smoothPx = 0
    let smoothPy = 0

    const resize = () => {
      width = Math.max(1, container.clientWidth)
      height = Math.max(1, container.clientHeight)
      dpr = Math.min(2, window.devicePixelRatio || 1)
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      canvas.style.width = `${width}px`
      canvas.style.height = `${height}px`
    }
    resize()

    const drawGrid = (
      mode: MindmapTheme,
      parallaxX: number,
      parallaxY: number,
      timeSec: number,
    ) => {
      const horizonY = height * 0.54 + parallaxY * 0.08
      const centerX = width * 0.5 + parallaxX * 0.1
      ctx.save()
      ctx.lineWidth = 1
      const lineColor =
        mode === 'ocean' ? 'rgba(56, 189, 248, 0.065)' : 'rgba(129, 140, 248, 0.06)'
      ctx.strokeStyle = lineColor

      // 透视射线
      const rays = 10
      for (let i = -rays; i <= rays; i++) {
        const bottomX = centerX + i * (width / 7)
        ctx.beginPath()
        ctx.moveTo(centerX + i * 26, horizonY - height * 0.65)
        ctx.lineTo(bottomX, height + 20)
        ctx.stroke()
      }

      // 透视横线（带极轻微深度推进感）
      const rows = 8
      const drift = reducedMotion ? 0 : (timeSec * 0.12) % 1
      for (let r = 0; r < rows; r++) {
        const t = (r + drift) / rows
        const y = horizonY + Math.pow(t, 1.85) * (height * 0.52)
        if (y > height + 2) continue
        ctx.globalAlpha = 0.25 + t * 0.65
        ctx.beginPath()
        ctx.moveTo(0, y)
        ctx.lineTo(width, y)
        ctx.stroke()
      }
      ctx.restore()
    }

    const renderFrame = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000))
      lastTime = now
      const timeSec = now * 0.001
      const mode = themeRef.current

      const t = transformRef.current
      const ptr = pointerRef.current
      const targetPx = (t ? t.tx * 0.14 : 0) + ptr.nx * 36
      const targetPy = (t ? t.ty * 0.14 : 0) + ptr.ny * 26
      smoothPx += (targetPx - smoothPx) * (reducedMotion ? 1 : 0.08)
      smoothPy += (targetPy - smoothPy) * (reducedMotion ? 1 : 0.08)

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, width, height)

      drawGrid(mode, smoothPx, smoothPy, timeSec)

      const cx = width * 0.5
      const cy = height * 0.5
      const projectedBright: Array<{ x: number; y: number; alpha: number }> = []

      for (const p of particles) {
        if (!reducedMotion) {
          if (mode === 'space') {
            p.z -= dt * 38 * p.speed
            if (p.z < 36) {
              p.z = MAX_DEPTH
            }
          } else {
            p.y -= dt * (p.isBubble ? 26 : 14) * p.speed
            if (p.y < -760) {
              p.y = 760
            }
          }
        }

        const depthRatio = 1 - p.z / MAX_DEPTH
        const persp = FOV / (FOV + p.z)
        const swayX =
          mode === 'ocean' && !reducedMotion
            ? Math.sin(timeSec * 0.9 + p.phase) * 14
            : 0
        const sx = cx + (p.x + swayX + smoothPx * (1.2 - depthRatio * 0.5)) * persp
        const sy = cy + (p.y + smoothPy * (1.2 - depthRatio * 0.5)) * persp

        if (sx < -40 || sx > width + 40 || sy < -40 || sy > height + 40) continue

        const radius = Math.max(0.55, p.size * persp * 2.15)
        const twinkle = reducedMotion
          ? 0.85
          : 0.58 + 0.42 * Math.sin(timeSec * (1.5 + p.speed) + p.phase)
        const alpha = Math.min(0.95, Math.max(0.12, (0.2 + depthRatio * 0.8) * twinkle))

        if (mode === 'space') {
          let fill = `rgba(226, 232, 240, ${alpha})`
          if (p.hueShift < 0.28) fill = `rgba(125, 211, 252, ${alpha})`
          else if (p.hueShift > 0.82) fill = `rgba(253, 230, 138, ${alpha})`

          ctx.fillStyle = fill
          ctx.beginPath()
          ctx.arc(sx, sy, radius, 0, Math.PI * 2)
          ctx.fill()

          if (radius > 1.75) {
            ctx.fillStyle =
              p.hueShift > 0.82
                ? `rgba(251, 191, 36, ${alpha * 0.22})`
                : `rgba(96, 165, 250, ${alpha * 0.24})`
            ctx.beginPath()
            ctx.arc(sx, sy, radius * 3.1, 0, Math.PI * 2)
            ctx.fill()
            projectedBright.push({ x: sx, y: sy, alpha })
          }
        } else {
          if (p.isBubble) {
            ctx.strokeStyle = `rgba(186, 230, 253, ${alpha * 0.58})`
            ctx.lineWidth = 1
            ctx.beginPath()
            ctx.arc(sx, sy, radius * 1.45, 0, Math.PI * 2)
            ctx.stroke()
            ctx.fillStyle = `rgba(224, 242, 254, ${alpha * 0.22})`
            ctx.beginPath()
            ctx.arc(sx - radius * 0.35, sy - radius * 0.35, radius * 0.42, 0, Math.PI * 2)
            ctx.fill()
          } else {
            const bioColor =
              p.hueShift > 0.5
                ? `rgba(45, 212, 191, ${alpha * 0.82})`
                : `rgba(56, 189, 248, ${alpha * 0.82})`
            ctx.fillStyle = bioColor
            ctx.beginPath()
            ctx.arc(sx, sy, radius, 0, Math.PI * 2)
            ctx.fill()
            if (radius > 1.55) {
              ctx.fillStyle = `rgba(45, 212, 191, ${alpha * 0.18})`
              ctx.beginPath()
              ctx.arc(sx, sy, radius * 3.2, 0, Math.PI * 2)
              ctx.fill()
            }
          }
        }
      }

      // 深空模式：近景亮星微弱星座连线
      if (mode === 'space' && projectedBright.length > 1) {
        ctx.save()
        ctx.lineWidth = 0.7
        const maxConnect = Math.min(projectedBright.length, 24)
        for (let i = 0; i < maxConnect; i++) {
          for (let j = i + 1; j < maxConnect; j++) {
            const a = projectedBright[i]
            const b = projectedBright[j]
            const dist = Math.hypot(a.x - b.x, a.y - b.y)
            if (dist < 135) {
              ctx.strokeStyle = `rgba(148, 163, 184, ${(1 - dist / 135) * 0.14})`
              ctx.beginPath()
              ctx.moveTo(a.x, a.y)
              ctx.lineTo(b.x, b.y)
              ctx.stroke()
            }
          }
        }
        ctx.restore()
      }
    }

    const tick = (now: number) => {
      if (!isVisible || !isDocumentVisible) {
        rafId = 0
        return
      }
      renderFrame(now)
      if (!reducedMotion) {
        rafId = requestAnimationFrame(tick)
      }
    }

    const startLoop = () => {
      if (rafId || !isVisible || !isDocumentVisible) return
      lastTime = performance.now()
      if (reducedMotion) {
        renderFrame(lastTime)
      } else {
        rafId = requestAnimationFrame(tick)
      }
    }

    const stopLoop = () => {
      if (rafId) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
    }

    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            resize()
            if (reducedMotion) renderFrame(performance.now())
          })
        : null
    ro?.observe(container)

    const io =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver((entries) => {
            isVisible = entries[0]?.isIntersecting ?? true
            if (isVisible) startLoop()
            else stopLoop()
          })
        : null
    io?.observe(container)

    const onVisibility = () => {
      isDocumentVisible = !document.hidden
      if (isDocumentVisible) startLoop()
      else stopLoop()
    }
    document.addEventListener('visibilitychange', onVisibility)

    startLoop()

    return () => {
      stopLoop()
      ro?.disconnect()
      io?.disconnect()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [transformRef, pointerRef])

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden select-none"
    >
      {/* 1. CSS 体积氛围层（3D 深空 / 3D 深海） */}
      <div
        className="absolute inset-0 transition-opacity duration-500"
        style={{
          background:
            theme === 'ocean'
              ? 'radial-gradient(ellipse 90% 60% at 50% -10%, rgba(14, 165, 233, 0.24), transparent 65%), radial-gradient(circle at 18% 82%, rgba(20, 184, 166, 0.16), transparent 52%), radial-gradient(circle at 84% 72%, rgba(37, 99, 235, 0.16), transparent 55%), linear-gradient(170deg, #020b16 0%, #041c2f 52%, #062b44 100%)'
              : 'radial-gradient(ellipse 78% 55% at 22% 18%, rgba(79, 70, 229, 0.22), transparent 62%), radial-gradient(ellipse 70% 55% at 82% 78%, rgba(14, 165, 233, 0.18), transparent 60%), radial-gradient(circle at 55% 45%, rgba(139, 92, 246, 0.11), transparent 58%), linear-gradient(160deg, #030714 0%, #071128 54%, #0c1736 100%)',
        }}
      />

      {/* 深海丁达尔光柱 */}
      {theme === 'ocean' ? (
        <div
          className="absolute -inset-x-10 -top-12 h-[72%] opacity-35"
          style={{
            background:
              'conic-gradient(from 160deg at 35% 0%, transparent 0deg, rgba(56, 189, 248, 0.22) 14deg, transparent 28deg, rgba(45, 212, 191, 0.16) 44deg, transparent 58deg, rgba(125, 211, 252, 0.14) 76deg, transparent 92deg)',
            filter: 'blur(18px)',
          }}
        />
      ) : null}

      {/* 2. Canvas 3D 透视星空 / 生物荧光层 */}
      <canvas ref={canvasRef} className="absolute inset-0 block h-full w-full" />

      {/* 3. 四角暗角聚焦层，进一步衬托前景玻璃卡片 */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 50% 50%, transparent 56%, rgba(2, 6, 23, 0.56) 100%)',
        }}
      />
    </div>
  )
}
