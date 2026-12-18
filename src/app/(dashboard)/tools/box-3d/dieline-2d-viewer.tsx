'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ImageUp, Maximize2, Minus, Plus, RotateCcw, Trash2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  artworkPlacementForFit,
  centerViewportAtScale,
  CSS_PX_PER_MM,
  effectiveArtworkDpi,
  fitViewport,
  injectArtworkIntoSvg,
  zoomViewportAtPoint,
  type ArtworkFitMode,
  type ArtworkPlacement,
  type DielineViewportTransform,
} from '@/lib/dieline/viewport'

type Props = {
  svg: string
  sheetWidthMm: number
  sheetHeightMm: number
  sheetKey: string
  artworkUrl: string | null
  onArtworkFile: (file: File) => void
  onClearArtwork: () => void
}

// sheetToSvg uses a fixed 36mm side pad, 56mm top pad and 40mm bottom pad.
const SVG_PAD_X_MM = 36
const SVG_PAD_TOP_MM = 56
const SVG_PAD_BOTTOM_MM = 40

export function Dieline2dViewer({
  svg,
  sheetWidthMm,
  sheetHeightMm,
  sheetKey,
  artworkUrl,
  onArtworkFile,
  onClearArtwork,
}: Props) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const pointersRef = useRef(new Map<number, { x: number; y: number }>())
  const pinchRef = useRef<{ distance: number; centerX: number; centerY: number } | null>(null)
  const fittedKeyRef = useRef('')
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 520 })
  const [transform, setTransform] = useState<DielineViewportTransform>({
    scale: 1,
    offsetX: 0,
    offsetY: 0,
  })
  const [showGrid, setShowGrid] = useState(true)
  const [cursorMm, setCursorMm] = useState<{ x: number; y: number } | null>(null)
  const [artworkVisible, setArtworkVisible] = useState(true)
  const [artworkFit, setArtworkFit] = useState<ArtworkFitMode>('cover')
  const [loadedImage, setLoadedImage] = useState<{
    url: string
    width: number
    height: number
  } | null>(null)
  const [customPlacement, setCustomPlacement] = useState<ArtworkPlacement | null>(null)
  const [rotationDeg, setRotationDeg] = useState<ArtworkPlacement['rotationDeg']>(0)
  const [opacity, setOpacity] = useState(0.85)

  const contentWidthMm = sheetWidthMm + SVG_PAD_X_MM * 2
  const contentHeightMm = sheetHeightMm + SVG_PAD_TOP_MM + SVG_PAD_BOTTOM_MM

  const fit = useCallback(() => {
    if (!viewportSize.width) return
    setTransform(
      fitViewport(contentWidthMm, contentHeightMm, viewportSize.width, viewportSize.height),
    )
  }, [contentHeightMm, contentWidthMm, viewportSize])

  useEffect(() => {
    const element = viewportRef.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      setViewportSize({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!viewportSize.width) return
    const key = `${sheetKey}:${contentWidthMm}x${contentHeightMm}`
    if (fittedKeyRef.current === key) return
    fittedKeyRef.current = key
    fit()
  }, [contentHeightMm, contentWidthMm, fit, sheetKey, viewportSize.width])

  useEffect(() => {
    if (!artworkUrl) return
    const image = new Image()
    image.onload = () =>
      setLoadedImage({
        url: artworkUrl,
        width: image.naturalWidth,
        height: image.naturalHeight,
      })
    image.onerror = () => setLoadedImage(null)
    image.src = artworkUrl
  }, [artworkUrl])

  const imageSize = useMemo(
    () =>
      loadedImage && loadedImage.url === artworkUrl
        ? { width: loadedImage.width, height: loadedImage.height }
        : null,
    [artworkUrl, loadedImage],
  )
  const placement = useMemo<ArtworkPlacement>(() => {
    if (artworkFit === 'custom' && customPlacement) {
      return { ...customPlacement, rotationDeg, opacity }
    }
    return artworkPlacementForFit(
      artworkFit === 'custom' ? 'cover' : artworkFit,
      sheetWidthMm,
      sheetHeightMm,
      imageSize?.width ?? 0,
      imageSize?.height ?? 0,
      { xMm: 0, yMm: 0, widthMm: sheetWidthMm, heightMm: sheetHeightMm, rotationDeg, opacity },
    )
  }, [
    artworkFit,
    customPlacement,
    imageSize,
    opacity,
    rotationDeg,
    sheetHeightMm,
    sheetWidthMm,
  ])

  useEffect(() => {
    const element = viewportRef.current
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const rect = element.getBoundingClientRect()
      const factor = Math.exp(-event.deltaY * 0.0015)
      setTransform((previous) =>
        zoomViewportAtPoint(
          previous,
          event.clientX - rect.left,
          event.clientY - rect.top,
          previous.scale * factor,
        ),
      )
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [])

  const previewSvg = useMemo(
    () =>
      artworkUrl && artworkVisible
        ? injectArtworkIntoSvg(svg, artworkUrl, placement)
        : svg,
    [artworkUrl, artworkVisible, placement, svg],
  )

  const dpi = imageSize
    ? effectiveArtworkDpi(imageSize.width, imageSize.height, placement)
    : 0
  const zoomPercent = Math.round((transform.scale / CSS_PX_PER_MM) * 100)

  function zoomBy(factor: number) {
    setTransform((previous) =>
      zoomViewportAtPoint(
        previous,
        viewportSize.width / 2,
        viewportSize.height / 2,
        previous.scale * factor,
      ),
    )
  }

  function actualSize() {
    setTransform(
      centerViewportAtScale(
        contentWidthMm,
        contentHeightMm,
        viewportSize.width,
        viewportSize.height,
        CSS_PX_PER_MM,
      ),
    )
  }

  function updatePlacement(patch: Partial<ArtworkPlacement>) {
    if (patch.rotationDeg !== undefined) setRotationDeg(patch.rotationDeg)
    if (patch.opacity !== undefined) setOpacity(patch.opacity)
    setArtworkFit('custom')
    setCustomPlacement({ ...placement, ...patch })
  }

  function pointerPosition(event: {
    clientX: number
    clientY: number
    currentTarget: HTMLDivElement
  }) {
    const rect = event.currentTarget.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }

  function updateCursor(point: { x: number; y: number }) {
    setCursorMm({
      x: (point.x - transform.offsetX) / transform.scale - SVG_PAD_X_MM,
      y: (point.y - transform.offsetY) / transform.scale - SVG_PAD_TOP_MM,
    })
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <Button type="button" size="sm" variant="outline" onClick={() => zoomBy(1 / 1.25)}>
          <Minus className="size-3.5" /> 缩小
        </Button>
        <span className="min-w-16 text-center text-xs text-muted-foreground">
          {zoomPercent}% · {transform.scale.toFixed(2)} px/mm
        </span>
        <Button type="button" size="sm" variant="outline" onClick={() => zoomBy(1.25)}>
          <Plus className="size-3.5" /> 放大
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={fit}>
          <Maximize2 className="size-3.5" /> 适应窗口
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={actualSize}>
          实际尺寸 100%
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={fit}>
          <RotateCcw className="size-3.5" /> 复位
        </Button>
        <label className="ml-1 flex items-center gap-1.5 text-xs">
          <input
            type="checkbox"
            checked={showGrid}
            onChange={(event) => setShowGrid(event.target.checked)}
          />
          10mm 网格
        </label>
        <span className="ml-auto text-xs text-muted-foreground">
          {cursorMm
            ? `坐标 X ${cursorMm.x.toFixed(1)}mm · Y ${cursorMm.y.toFixed(1)}mm`
            : '滚轮缩放 · 拖动平移 · 双指捏合'}
        </span>
      </div>

      <div
        ref={viewportRef}
        className="relative h-[520px] touch-none select-none overflow-hidden rounded-lg border bg-white"
        style={{
          cursor: 'grab',
          backgroundImage: showGrid
            ? 'linear-gradient(to right, rgba(148,163,184,.22) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,.22) 1px, transparent 1px)'
            : undefined,
          backgroundSize: showGrid
            ? `${10 * transform.scale}px ${10 * transform.scale}px`
            : undefined,
          backgroundPosition: showGrid
            ? `${transform.offsetX + SVG_PAD_X_MM * transform.scale}px ${transform.offsetY + SVG_PAD_TOP_MM * transform.scale}px`
            : undefined,
        }}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId)
          pointersRef.current.set(event.pointerId, pointerPosition(event))
          pinchRef.current = null
        }}
        onPointerMove={(event) => {
          const point = pointerPosition(event)
          updateCursor(point)
          const previous = pointersRef.current.get(event.pointerId)
          if (!previous) return
          pointersRef.current.set(event.pointerId, point)
          const points = [...pointersRef.current.values()]
          if (points.length === 1) {
            setTransform((current) => ({
              ...current,
              offsetX: current.offsetX + point.x - previous.x,
              offsetY: current.offsetY + point.y - previous.y,
            }))
            return
          }
          if (points.length >= 2) {
            const [a, b] = points
            const distance = Math.hypot(b.x - a.x, b.y - a.y)
            const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
            const pinch = pinchRef.current
            if (pinch && pinch.distance > 0) {
              setTransform((current) => {
                const zoomed = zoomViewportAtPoint(
                  current,
                  center.x,
                  center.y,
                  current.scale * (distance / pinch.distance),
                )
                return {
                  ...zoomed,
                  offsetX: zoomed.offsetX + center.x - pinch.centerX,
                  offsetY: zoomed.offsetY + center.y - pinch.centerY,
                }
              })
            }
            pinchRef.current = { distance, centerX: center.x, centerY: center.y }
          }
        }}
        onPointerUp={(event) => {
          pointersRef.current.delete(event.pointerId)
          pinchRef.current = null
        }}
        onPointerCancel={(event) => {
          pointersRef.current.delete(event.pointerId)
          pinchRef.current = null
        }}
        onPointerLeave={() => setCursorMm(null)}
        onDoubleClick={(event) => {
          const point = pointerPosition(event)
          setTransform((previous) =>
            zoomViewportAtPoint(previous, point.x, point.y, previous.scale * 1.6),
          )
        }}
      >
        <div
          className="absolute left-0 top-0 origin-top-left [&>svg]:block [&>svg]:h-full [&>svg]:w-full"
          style={{
            width: contentWidthMm * transform.scale,
            height: contentHeightMm * transform.scale,
            transform: `translate(${transform.offsetX}px, ${transform.offsetY}px)`,
          }}
          dangerouslySetInnerHTML={{ __html: previewSvg }}
        />
      </div>

      <div className="rounded-lg border p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">图稿叠加检查</span>
          <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium hover:bg-muted">
            <ImageUp className="size-3.5" /> {artworkUrl ? '更换图稿' : '上传图稿'}
            <input
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0]
                if (file) onArtworkFile(file)
                event.target.value = ''
              }}
            />
          </label>
          {artworkUrl ? (
            <>
              <label className="flex items-center gap-1.5 text-xs">
                <input
                  type="checkbox"
                  checked={artworkVisible}
                  onChange={(event) => setArtworkVisible(event.target.checked)}
                />
                显示图稿
              </label>
              <Button type="button" size="sm" variant="outline" onClick={onClearArtwork}>
                <Trash2 className="size-3.5" /> 移除
              </Button>
              <span
                className={`text-xs ${dpi >= 300 ? 'text-emerald-700' : dpi >= 150 ? 'text-amber-700' : 'text-destructive'}`}
              >
                {imageSize
                  ? `${imageSize.width}×${imageSize.height}px · 有效分辨率约 ${Math.round(dpi)} DPI${dpi < 150 ? '（偏低）' : dpi < 300 ? '（建议确认）' : ''}`
                  : '正在读取图稿尺寸…'}
              </span>
            </>
          ) : (
            <span className="text-xs text-muted-foreground">
              上传 PNG/JPG/WebP 后，可在刀线、出血和安全线下检查位置；图稿只用于预览，不写入导出文件。
            </span>
          )}
        </div>

        {artworkUrl ? (
          <div className="mt-3 space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ['cover', '覆盖整张片材'],
                  ['contain', '完整放入'],
                  ['stretch', '拉伸到片材'],
                  ['custom', '自定义'],
                ] as Array<[ArtworkFitMode, string]>
              ).map(([mode, label]) => (
                <Button
                  key={mode}
                  type="button"
                  size="sm"
                  variant={artworkFit === mode ? 'default' : 'outline'}
                  onClick={() => {
                    if (mode === 'custom') setCustomPlacement(placement)
                    setArtworkFit(mode)
                  }}
                >
                  {label}
                </Button>
              ))}
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  updatePlacement({
                    rotationDeg: ((placement.rotationDeg + 90) % 360) as ArtworkPlacement['rotationDeg'],
                  })
                }
              >
                旋转 90°（当前 {placement.rotationDeg}°）
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
              {(
                [
                  ['xMm', 'X 偏移 mm'],
                  ['yMm', 'Y 偏移 mm'],
                  ['widthMm', '图稿宽 mm'],
                  ['heightMm', '图稿高 mm'],
                ] as Array<[keyof ArtworkPlacement, string]>
              ).map(([key, label]) => (
                <label key={key} className="space-y-1 text-xs">
                  <span>{label}</span>
                  <Input
                    type="number"
                    step="0.1"
                    value={Number(placement[key]).toFixed(1)}
                    onChange={(event) =>
                      updatePlacement({ [key]: Number(event.target.value) || 0 })
                    }
                  />
                </label>
              ))}
              <label className="space-y-1 text-xs">
                <span>不透明度 {Math.round(placement.opacity * 100)}%</span>
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={placement.opacity}
                  onChange={(event) => setOpacity(Number(event.target.value))}
                  className="w-full"
                />
              </label>
            </div>
            <p className="text-[11px] leading-5 text-muted-foreground">
              坐标以当前片材左上角为原点。图稿位于出血、刀线、压线和安全线下方；切换片材时会按新片材重新适配。实际尺寸按浏览器 CSS 96 DPI 近似，生产仍以 1:1 PDF 的 100mm 校准尺为准。
            </p>
          </div>
        ) : null}
      </div>
    </div>
  )
}
