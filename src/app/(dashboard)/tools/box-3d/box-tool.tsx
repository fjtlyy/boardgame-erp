'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Box, Download, ImageUp, Play, RotateCcw } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  BOX_TYPE_LABELS,
  buildBoxDieline,
  dielineToDxf,
  dielineToSvg,
  type BoxType,
} from '@/lib/box-dieline'

import { BoxView } from './box-view'

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}

function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
}: {
  label: string
  value: number
  onChange: (value: number) => void
  min: number
  max: number
  step?: number
}) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <Input
        type="number"
        min={min}
        max={max}
        step={step}
        value={Number.isFinite(value) ? value : ''}
        onChange={(event) => onChange(event.target.value === '' ? Number.NaN : Number(event.target.value))}
      />
    </div>
  )
}

export function BoxTool() {
  const [boxType, setBoxType] = useState<BoxType>('tuck_end')
  const [lengthMm, setLengthMm] = useState(120)
  const [widthMm, setWidthMm] = useState(80)
  const [heightMm, setHeightMm] = useState(40)
  const [thicknessMm, setThicknessMm] = useState(0.5)
  const [fold, setFold] = useState(1)
  const [lid, setLid] = useState(0)
  const [showDimensions, setShowDimensions] = useState(true)
  const [showEdges, setShowEdges] = useState(true)
  const [autoRotate, setAutoRotate] = useState(false)
  const [artworkUrl, setArtworkUrl] = useState<string | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const animationRef = useRef<number | null>(null)

  const result = useMemo(() => {
    try {
      return {
        dieline: buildBoxDieline({ boxType, lengthMm, widthMm, heightMm, thicknessMm }),
        error: '',
      }
    } catch (error) {
      return {
        dieline: null,
        error: error instanceof Error ? error.message : '尺寸参数不正确',
      }
    }
  }, [boxType, lengthMm, widthMm, heightMm, thicknessMm])

  const dieline = result.dieline
  const svg = useMemo(() => (dieline ? dielineToSvg(dieline) : ''), [dieline])
  const svgUrl = useMemo(
    () => (svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` : ''),
    [svg],
  )
  const fileBase = dieline
    ? `${dieline.boxType}-${dieline.lengthMm}x${dieline.widthMm}x${dieline.heightMm}-dieline`
    : 'box-dieline'

  useEffect(
    () => () => {
      if (animationRef.current) cancelAnimationFrame(animationRef.current)
      if (artworkUrl) URL.revokeObjectURL(artworkUrl)
    },
    [artworkUrl],
  )

  function playFoldAnimation() {
    if (animationRef.current) cancelAnimationFrame(animationRef.current)
    setLid(0)
    const start = performance.now()
    const duration = 2600
    const tick = (now: number) => {
      const progress = Math.max(0, Math.min(1, (now - start) / duration))
      const eased = progress < 0.5 ? 2 * progress * progress : 1 - Math.pow(-2 * progress + 2, 2) / 2
      setFold(eased)
      if (progress < 1) animationRef.current = requestAnimationFrame(tick)
    }
    animationRef.current = requestAnimationFrame(tick)
  }

  function reset() {
    setBoxType('tuck_end')
    setLengthMm(120)
    setWidthMm(80)
    setHeightMm(40)
    setThicknessMm(0.5)
    setFold(1)
    setLid(0)
    setShowDimensions(true)
    setShowEdges(true)
    setAutoRotate(false)
  }

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(360px,0.9fr)_minmax(520px,1.1fr)]">
      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Box className="size-5" />
              盒型与尺寸
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-5">
            <p className="rounded-lg bg-muted/60 p-3 text-sm leading-6 text-muted-foreground">
              先选盒型并填写成品长、宽、高，系统会同步生成带尺寸标注的刀线图和 3D 实物预览。
              当前是报价预览模板，粘口、插舌、防尘翼等参数生产前需工厂确认。
            </p>

            <div className="space-y-1.5">
              <Label>盒型</Label>
              <Select value={boxType} onValueChange={(value) => setBoxType(value as BoxType)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(BOX_TYPE_LABELS) as BoxType[]).map((type) => (
                    <SelectItem key={type} value={type}>
                      {BOX_TYPE_LABELS[type]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <NumberField label="长 L (mm)" value={lengthMm} onChange={setLengthMm} min={30} max={600} />
              <NumberField label="宽 W (mm)" value={widthMm} onChange={setWidthMm} min={20} max={500} />
              <NumberField label="高 H (mm)" value={heightMm} onChange={setHeightMm} min={15} max={400} />
              <NumberField
                label="纸厚 (mm)"
                value={thicknessMm}
                onChange={setThicknessMm}
                min={0.1}
                max={3}
                step={0.05}
              />
            </div>

            {result.error ? (
              <p className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                {result.error}
              </p>
            ) : null}

            {dieline ? (
              <div className="grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
                <div className="rounded-lg border p-3">
                  <div className="text-muted-foreground">展开包络</div>
                  <div className="mt-1 font-semibold">
                    {dieline.envelopeWidthMm} × {dieline.envelopeHeightMm} mm
                  </div>
                </div>
                <div className="rounded-lg border p-3">
                  <div className="text-muted-foreground">单盒净面积</div>
                  <div className="mt-1 font-semibold">{dieline.netAreaM2.toFixed(4)} m²</div>
                </div>
                <div className="rounded-lg border p-3">
                  <div className="text-muted-foreground">面板数量</div>
                  <div className="mt-1 font-semibold">{dieline.panels.length} 个</div>
                </div>
                <div className="rounded-lg border p-3">
                  <div className="text-muted-foreground">插舌</div>
                  <div className="mt-1 font-semibold">{dieline.tongueMm} mm</div>
                </div>
              </div>
            ) : null}

            <div className="space-y-4">
              <div className="grid grid-cols-[84px_1fr_48px] items-center gap-3 text-sm">
                <span>折叠成盒</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(fold * 100)}
                  onChange={(event) => setFold(Number(event.target.value) / 100)}
                  className="w-full accent-blue-600"
                />
                <strong>{Math.round(fold * 100)}%</strong>
              </div>
              <div className="grid grid-cols-[84px_1fr_48px] items-center gap-3 text-sm">
                <span>打开盒盖</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(lid * 100)}
                  onChange={(event) => setLid(Number(event.target.value) / 100)}
                  className="w-full accent-blue-600"
                />
                <strong>{Math.round(lid * 100)}%</strong>
              </div>
            </div>

            <div className="flex flex-wrap gap-4 text-sm">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={showDimensions} onChange={(e) => setShowDimensions(e.target.checked)} />
                尺寸标注
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={showEdges} onChange={(e) => setShowEdges(e.target.checked)} />
                刀线/压线边
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={autoRotate} onChange={(e) => setAutoRotate(e.target.checked)} />
                自动旋转
              </label>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={playFoldAnimation}>
                <Play className="mr-2 size-4" />
                播放折叠动画
              </Button>
              <Button type="button" variant="outline" onClick={reset}>
                <RotateCcw className="mr-2 size-4" />
                重置示例
              </Button>
              <Button type="button" variant="outline" asChild>
                <label className="cursor-pointer">
                  <ImageUp className="mr-2 size-4" />
                  上传正面图稿
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(event) => {
                      const file = event.target.files?.[0]
                      if (!file) return
                      if (artworkUrl) URL.revokeObjectURL(artworkUrl)
                      setArtworkUrl(URL.createObjectURL(file))
                    }}
                  />
                </label>
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>自动刀线图</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {dieline ? (
              <>
                {/* Generated locally from validated numeric geometry; no user HTML is injected. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={svgUrl}
                  alt={`${BOX_TYPE_LABELS[dieline.boxType]}刀线图`}
                  className="w-full rounded-lg border bg-white"
                />
                <div className="space-y-1 text-sm text-amber-700">
                  {dieline.warnings.map((warning) => (
                    <p key={warning}>⚠ {warning}</p>
                  ))}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => downloadBlob(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), `${fileBase}.svg`)}
                  >
                    <Download className="mr-2 size-4" />
                    下载 SVG
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() =>
                      downloadBlob(new Blob([dielineToDxf(dieline)], { type: 'application/dxf' }), `${fileBase}.dxf`)
                    }
                  >
                    <Download className="mr-2 size-4" />
                    下载 DXF
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      const canvas = canvasRef.current
                      if (!canvas) return
                      canvas.toBlob((blob) => {
                        if (blob) downloadBlob(blob, `${fileBase}-3d.png`)
                      }, 'image/png')
                    }}
                  >
                    <Download className="mr-2 size-4" />
                    导出 3D PNG
                  </Button>
                </div>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">修正尺寸后，这里会生成刀线图。</p>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="space-y-3 xl:sticky xl:top-6 xl:self-start">
        {dieline ? (
          <BoxView
            dieline={dieline}
            fold={fold}
            lid={lid}
            showDimensions={showDimensions}
            showEdges={showEdges}
            autoRotate={autoRotate}
            artworkUrl={artworkUrl}
            onCanvasReady={(canvas) => {
              canvasRef.current = canvas
            }}
          />
        ) : (
          <div className="flex h-[560px] items-center justify-center rounded-xl border bg-muted/40 text-sm text-muted-foreground">
            尺寸修正后显示 3D 预览
          </div>
        )}
        <p className="text-sm text-muted-foreground">
          拖动旋转，滚轮缩放。3D 模型与左侧刀线共用同一份面板尺寸；图稿上传后贴到正面和盒盖。
        </p>
      </div>
    </div>
  )
}
