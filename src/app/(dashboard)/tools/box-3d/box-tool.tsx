'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Box, Download, FileText, ImageUp, Play, RotateCcw } from 'lucide-react'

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
  DIELINE_TEMPLATE_LABELS,
  buildBoxDieline,
  buildCardDieline,
  buildRigidBoxDieline,
  cardToDxf,
  cardToSvg,
  dielineToDxf,
  dielineToSvg,
  rigidPartToDxf,
  rigidPartToSvg,
  type BoxType,
  type DielineTemplate,
} from '@/lib/box-dieline'
import { boxDielineToPdf, cardToPdf, rigidBoxToPdf } from '@/lib/dieline-pdf'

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

const CARD_PRESETS = [
  { label: 'Poker 63×88', width: 63, height: 88, radius: 3 },
  { label: 'Bridge 57×87', width: 57, height: 87, radius: 3 },
  { label: 'Tarot 70×120', width: 70, height: 120, radius: 3 },
  { label: 'Mini 45×68', width: 45, height: 68, radius: 2.5 },
]

export function BoxTool() {
  const [template, setTemplate] = useState<DielineTemplate>('tuck_end')
  const [lengthMm, setLengthMm] = useState(120)
  const [widthMm, setWidthMm] = useState(80)
  const [heightMm, setHeightMm] = useState(40)
  const [thicknessMm, setThicknessMm] = useState(0.5)

  const [rigidLengthMm, setRigidLengthMm] = useState(150)
  const [rigidWidthMm, setRigidWidthMm] = useState(100)
  const [rigidHeightMm, setRigidHeightMm] = useState(50)
  const [boardThicknessMm, setBoardThicknessMm] = useState(2)
  const [turnInMm, setTurnInMm] = useState(15)
  const [rigidBleedMm, setRigidBleedMm] = useState(3)
  const [rigidPart, setRigidPart] = useState<'lid' | 'base'>('lid')

  const [cardWidthMm, setCardWidthMm] = useState(63)
  const [cardHeightMm, setCardHeightMm] = useState(88)
  const [cardRadiusMm, setCardRadiusMm] = useState(3)
  const [cardBleedMm, setCardBleedMm] = useState(3)
  const [cardSafeMm, setCardSafeMm] = useState(3)

  const [fold, setFold] = useState(1)
  const [lid, setLid] = useState(0)
  const [showDimensions, setShowDimensions] = useState(true)
  const [showEdges, setShowEdges] = useState(true)
  const [autoRotate, setAutoRotate] = useState(false)
  const [artworkUrl, setArtworkUrl] = useState<string | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const animationRef = useRef<number | null>(null)

  const isBox = template !== 'rigid' && template !== 'card'
  const boxType = isBox ? (template as BoxType) : 'tuck_end'

  const result = useMemo(() => {
    try {
      if (template === 'card') {
        return {
          dieline: null,
          rigid: null,
          card: buildCardDieline({
            widthMm: cardWidthMm,
            heightMm: cardHeightMm,
            radiusMm: cardRadiusMm,
            bleedMm: cardBleedMm,
            safeMm: cardSafeMm,
          }),
          error: '',
        }
      }
      if (template === 'rigid') {
        return {
          dieline: null,
          card: null,
          rigid: buildRigidBoxDieline({
            lengthMm: rigidLengthMm,
            widthMm: rigidWidthMm,
            heightMm: rigidHeightMm,
            boardThicknessMm,
            turnInMm,
            bleedMm: rigidBleedMm,
          }),
          error: '',
        }
      }
      return {
        card: null,
        rigid: null,
        dieline: buildBoxDieline({ boxType, lengthMm, widthMm, heightMm, thicknessMm }),
        error: '',
      }
    } catch (error) {
      return {
        dieline: null,
        card: null,
        rigid: null,
        error: error instanceof Error ? error.message : '尺寸参数不正确',
      }
    }
  }, [
    template,
    boxType,
    lengthMm,
    widthMm,
    heightMm,
    thicknessMm,
    rigidLengthMm,
    rigidWidthMm,
    rigidHeightMm,
    boardThicknessMm,
    turnInMm,
    rigidBleedMm,
    cardWidthMm,
    cardHeightMm,
    cardRadiusMm,
    cardBleedMm,
    cardSafeMm,
  ])

  const { dieline, card, rigid } = result
  const activeRigidPart = rigid ? rigid[rigidPart] : null
  const svg = useMemo(() => {
    if (dieline) return dielineToSvg(dieline)
    if (card) return cardToSvg(card)
    if (rigid && activeRigidPart) return rigidPartToSvg(rigid, activeRigidPart)
    return ''
  }, [dieline, card, rigid, activeRigidPart])
  const svgUrl = useMemo(
    () => (svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` : ''),
    [svg],
  )
  const fileBase = dieline
    ? `${dieline.boxType}-${dieline.lengthMm}x${dieline.widthMm}x${dieline.heightMm}-dieline`
    : card
      ? `card-${card.widthMm}x${card.heightMm}-R${card.radiusMm}-dieline`
      : rigid
        ? `rigid-box-${rigid.lid.lengthMm}x${rigid.lid.widthMm}x${rigid.lid.heightMm}-dieline`
        : 'dieline'
  const warnings = dieline?.warnings ?? card?.warnings ?? rigid?.warnings ?? []
  const hasPreview = Boolean(dieline || card || rigid)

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
    setTemplate('tuck_end')
    setLengthMm(120)
    setWidthMm(80)
    setHeightMm(40)
    setThicknessMm(0.5)
    setRigidLengthMm(150)
    setRigidWidthMm(100)
    setRigidHeightMm(50)
    setBoardThicknessMm(2)
    setTurnInMm(15)
    setRigidBleedMm(3)
    setRigidPart('lid')
    setCardWidthMm(63)
    setCardHeightMm(88)
    setCardRadiusMm(3)
    setCardBleedMm(3)
    setCardSafeMm(3)
    setFold(1)
    setLid(0)
    setShowDimensions(true)
    setShowEdges(true)
    setAutoRotate(false)
  }

  function downloadPdf() {
    if (dieline) downloadBlob(boxDielineToPdf(dieline), `${fileBase}-1to1.pdf`)
    else if (card) downloadBlob(cardToPdf(card), `${fileBase}-1to1.pdf`)
    else if (rigid) downloadBlob(rigidBoxToPdf(rigid), `${fileBase}-1to1.pdf`)
  }

  function downloadDxf() {
    const dxf = dieline
      ? dielineToDxf(dieline)
      : card
        ? cardToDxf(card)
        : rigid && activeRigidPart
          ? rigidPartToDxf(activeRigidPart)
          : ''
    if (dxf) {
      const suffix = rigid ? `-${rigidPart}` : ''
      downloadBlob(new Blob([dxf], { type: 'application/dxf' }), `${fileBase}${suffix}.dxf`)
    }
  }

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(360px,0.9fr)_minmax(520px,1.1fr)]">
      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Box className="size-5" />
              模板与尺寸
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-5">
            <p className="rounded-lg bg-muted/60 p-3 text-sm leading-6 text-muted-foreground">
              选择白卡盒、天地盒或卡牌，系统同步生成带尺寸标注的刀线图、3D 预览和固定公司信息的
              1:1 矢量 PDF。当前为报价预览模板，生产前需工厂确认。
            </p>

            <div className="space-y-1.5">
              <Label>模板</Label>
              <Select value={template} onValueChange={(value) => setTemplate(value as DielineTemplate)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(DIELINE_TEMPLATE_LABELS) as DielineTemplate[]).map((type) => (
                    <SelectItem key={type} value={type}>
                      {DIELINE_TEMPLATE_LABELS[type]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {isBox ? (
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <NumberField label="长 L (mm)" value={lengthMm} onChange={setLengthMm} min={30} max={600} />
                <NumberField label="宽 W (mm)" value={widthMm} onChange={setWidthMm} min={20} max={500} />
                <NumberField label="高 H (mm)" value={heightMm} onChange={setHeightMm} min={15} max={400} />
                <NumberField label="纸厚 (mm)" value={thicknessMm} onChange={setThicknessMm} min={0.1} max={3} step={0.05} />
              </div>
            ) : null}

            {template === 'rigid' ? (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                  <NumberField label="天盖长 L (mm)" value={rigidLengthMm} onChange={setRigidLengthMm} min={40} max={500} />
                  <NumberField label="天盖宽 W (mm)" value={rigidWidthMm} onChange={setRigidWidthMm} min={40} max={400} />
                  <NumberField label="天盖高 H (mm)" value={rigidHeightMm} onChange={setRigidHeightMm} min={15} max={200} />
                  <NumberField label="包边 (mm)" value={turnInMm} onChange={setTurnInMm} min={8} max={30} />
                  <NumberField label="出血 (mm)" value={rigidBleedMm} onChange={setRigidBleedMm} min={0} max={10} step={0.5} />
                </div>
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="text-muted-foreground">灰板厚度（自动算地盒）</span>
                  {[1.5, 2, 2.5].map((value) => (
                    <Button
                      key={value}
                      type="button"
                      size="sm"
                      variant={boardThicknessMm === value ? 'default' : 'outline'}
                      onClick={() => setBoardThicknessMm(value)}
                    >
                      {value.toFixed(1)}mm
                    </Button>
                  ))}
                </div>
                <div className="flex gap-2">
                  <Button type="button" size="sm" variant={rigidPart === 'lid' ? 'default' : 'outline'} onClick={() => setRigidPart('lid')}>
                    天盖刀线
                  </Button>
                  <Button type="button" size="sm" variant={rigidPart === 'base' ? 'default' : 'outline'} onClick={() => setRigidPart('base')}>
                    地盒刀线
                  </Button>
                </div>
              </div>
            ) : null}

            {template === 'card' ? (
              <div className="space-y-4">
                <div className="flex flex-wrap gap-2">
                  {CARD_PRESETS.map((preset) => (
                    <Button
                      key={preset.label}
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setCardWidthMm(preset.width)
                        setCardHeightMm(preset.height)
                        setCardRadiusMm(preset.radius)
                      }}
                    >
                      {preset.label}
                    </Button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
                  <NumberField label="宽 W (mm)" value={cardWidthMm} onChange={setCardWidthMm} min={20} max={300} step={0.5} />
                  <NumberField label="高 H (mm)" value={cardHeightMm} onChange={setCardHeightMm} min={20} max={350} step={0.5} />
                  <NumberField label="圆角 R (mm)" value={cardRadiusMm} onChange={setCardRadiusMm} min={0} max={30} step={0.5} />
                  <NumberField label="出血 (mm)" value={cardBleedMm} onChange={setCardBleedMm} min={0} max={15} step={0.5} />
                  <NumberField label="安全边距 (mm)" value={cardSafeMm} onChange={setCardSafeMm} min={0} max={15} step={0.5} />
                </div>
              </div>
            ) : null}

            {result.error ? (
              <p className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                {result.error}
              </p>
            ) : null}

            {dieline ? (
              <div className="grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
                <div className="rounded-lg border p-3">
                  <div className="text-muted-foreground">展开包络</div>
                  <div className="mt-1 font-semibold">{dieline.envelopeWidthMm} × {dieline.envelopeHeightMm} mm</div>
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

            {rigid && activeRigidPart ? (
              <div className="grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
                <div className="rounded-lg border p-3">
                  <div className="text-muted-foreground">天盖外径</div>
                  <div className="mt-1 font-semibold">{rigid.lid.lengthMm} × {rigid.lid.widthMm} × {rigid.lid.heightMm} mm</div>
                </div>
                <div className="rounded-lg border p-3">
                  <div className="text-muted-foreground">地盒外径（自动）</div>
                  <div className="mt-1 font-semibold">{rigid.base.lengthMm} × {rigid.base.widthMm} × {rigid.base.heightMm} mm</div>
                </div>
                <div className="rounded-lg border p-3">
                  <div className="text-muted-foreground">当前展开</div>
                  <div className="mt-1 font-semibold">{activeRigidPart.envelopeWidthMm} × {activeRigidPart.envelopeHeightMm} mm</div>
                </div>
                <div className="rounded-lg border p-3">
                  <div className="text-muted-foreground">滑动间隙</div>
                  <div className="mt-1 font-semibold">每边 {rigid.clearancePerSideMm} mm</div>
                </div>
              </div>
            ) : null}

            {card ? (
              <div className="grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
                <div className="rounded-lg border p-3">
                  <div className="text-muted-foreground">裁切尺寸</div>
                  <div className="mt-1 font-semibold">{card.widthMm} × {card.heightMm} R{card.radiusMm}</div>
                </div>
                <div className="rounded-lg border p-3">
                  <div className="text-muted-foreground">出血尺寸</div>
                  <div className="mt-1 font-semibold">{card.bleedWidthMm} × {card.bleedHeightMm} R{card.bleedRadiusMm}</div>
                </div>
                <div className="rounded-lg border p-3">
                  <div className="text-muted-foreground">安全区</div>
                  <div className="mt-1 font-semibold">{card.safeWidthMm} × {card.safeHeightMm} R{card.safeRadiusMm}</div>
                </div>
                <div className="rounded-lg border p-3">
                  <div className="text-muted-foreground">出血 / 安全</div>
                  <div className="mt-1 font-semibold">{card.bleedMm} / {card.safeMm} mm</div>
                </div>
              </div>
            ) : null}

            <div className="space-y-4">
              <div className="grid grid-cols-[84px_1fr_48px] items-center gap-3 text-sm">
                <span>{template === 'card' ? '卡牌展开' : '折叠成盒'}</span>
                <input type="range" min={0} max={100} value={Math.round(fold * 100)} onChange={(event) => setFold(Number(event.target.value) / 100)} className="w-full accent-blue-600" />
                <strong>{Math.round(fold * 100)}%</strong>
              </div>
              {template !== 'card' ? (
                <div className="grid grid-cols-[84px_1fr_48px] items-center gap-3 text-sm">
                  <span>{template === 'rigid' ? '抬起天盖' : '打开盒盖'}</span>
                  <input type="range" min={0} max={100} value={Math.round(lid * 100)} onChange={(event) => setLid(Number(event.target.value) / 100)} className="w-full accent-blue-600" />
                  <strong>{Math.round(lid * 100)}%</strong>
                </div>
              ) : null}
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
                播放动画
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
            {hasPreview ? (
              <>
                {/* Generated locally from validated numeric geometry; no user HTML is injected. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={svgUrl} alt={`${DIELINE_TEMPLATE_LABELS[template]}刀线图`} className="w-full rounded-lg border bg-white" />
                <div className="space-y-1 text-sm text-amber-700">
                  {warnings.map((warning) => (
                    <p key={warning}>⚠ {warning}</p>
                  ))}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" onClick={downloadPdf}>
                    <FileText className="mr-2 size-4" />
                    下载 1:1 PDF{rigid ? '（天盖+地盒）' : ''}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => downloadBlob(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), `${fileBase}${rigid ? `-${rigidPart}` : ''}.svg`)}
                  >
                    <Download className="mr-2 size-4" />
                    下载 SVG
                  </Button>
                  <Button type="button" variant="outline" onClick={downloadDxf}>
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
                <p className="text-sm text-muted-foreground">
                  PDF 公司信息固定不变，带 100mm 校准尺；打印时选 100% / 实际大小，不要缩放。
                </p>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">修正尺寸后，这里会生成刀线图。</p>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="space-y-3 xl:sticky xl:top-6 xl:self-start">
        {hasPreview ? (
          <BoxView
            dieline={dieline}
            card={card}
            rigid={rigid}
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
          拖动旋转，滚轮缩放。天地盒可抬起天盖，卡牌可展开成扇形；图稿上传后贴到正面。
        </p>
      </div>
    </div>
  )
}
