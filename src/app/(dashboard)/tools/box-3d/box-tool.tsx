'use client'

import { startTransition, useEffect, useMemo, useRef, useState } from 'react'
import {
  BookmarkPlus,
  Box,
  Download,
  FileText,
  ImageUp,
  Layers,
  Play,
  RotateCcw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react'

import { Badge } from '@/components/ui/badge'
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
} from '@/lib/box-dieline'
import { dielineDocToPdf } from '@/lib/dieline/pdf-v2'
import {
  exportPresetJson,
  importPresetJson,
  parseSavedToolState,
  parseUserPresets,
  TOOL_STATE_STORAGE_KEY,
  USER_PRESETS_STORAGE_KEY,
  type DielineUserPreset,
} from '@/lib/dieline/presets'
import { sheetToDxf, sheetToSvg } from '@/lib/dieline/svg-dxf'
import {
  buildBoardDieline,
  buildCardDividerDieline,
  buildPunchboardDieline,
  type BoardFoldType,
  type TokenShape,
} from '@/lib/dieline/templates-boardgame'
import {
  buildBookBoxDieline,
  buildDrawerDieline,
  buildFefco0201Dieline,
} from '@/lib/dieline/templates-packaging'
import {
  buildBellyBandDieline,
  buildHangTagDieline,
  buildLeafletDieline,
  type LeafletFoldType,
} from '@/lib/dieline/templates-print'
import {
  DEFAULT_LAYER_OPTIONS,
  DIELINE_CATALOG,
  DIELINE_CATEGORIES,
  type DielineCategory,
  type DielineDocument,
  type DielineLayerOptions,
  type PdfExportMode,
  type V2TemplateId,
} from '@/lib/dieline/types'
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
      <Label className="text-xs">{label}</Label>
      <Input
        type="number"
        min={min}
        max={max}
        step={step}
        value={Number.isFinite(value) ? value : ''}
        onChange={(event) =>
          onChange(event.target.value === '' ? Number.NaN : Number(event.target.value))
        }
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

const FLUTE_PRESETS = [
  { label: 'E 楞 (1.8mm)', val: 1.8 },
  { label: 'B 楞 (3.0mm)', val: 3.0 },
  { label: 'C 楞 (4.0mm)', val: 4.0 },
  { label: 'BC 双瓦楞 (6.5mm)', val: 6.5 },
]

const LAYER_LABELS: Array<{ key: keyof DielineLayerOptions; label: string }> = [
  { key: 'cut', label: '刀切 CUT' },
  { key: 'crease', label: '压痕 CREASE' },
  { key: 'bleed', label: '出血 BLEED' },
  { key: 'safe', label: '安全区 SAFE' },
  { key: 'glue', label: '粘口 GLUE' },
  { key: 'dimensions', label: '尺寸标注' },
]

export function BoxTool() {
  const [category, setCategory] = useState<'all' | DielineCategory>('all')
  const [search, setSearch] = useState('')
  const [template, setTemplate] = useState<V2TemplateId>('tuck_end')

  // Legacy 5 模板参数（保持原默认值零变化）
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

  // V2 包装参数（drawer / book_box / fefco_0201）
  const [v2L, setV2L] = useState(180)
  const [v2W, setV2W] = useState(130)
  const [v2H, setV2H] = useState(45)
  const [v2Clearance, setV2Clearance] = useState(1.5)
  const [v2Flap, setV2Flap] = useState(45)
  const [v2HasMagnet, setV2HasMagnet] = useState(true)
  const [v2ThumbNotch, setV2ThumbNotch] = useState(true)
  const [fluteThicknessMm, setFluteThicknessMm] = useState(3)
  const [glueFlapMm, setGlueFlapMm] = useState(35)
  const [slotWidthMm, setSlotWidthMm] = useState(6)

  // V2 桌游配件参数（board / punchboard / card_divider）
  const [boardW, setBoardW] = useState(420)
  const [boardH, setBoardH] = useState(420)
  const [boardFold, setBoardFold] = useState<BoardFoldType>('quad_fold')
  const [punchW, setPunchW] = useState(280)
  const [punchH, setPunchH] = useState(200)
  const [punchMargin, setPunchMargin] = useState(12)
  const [tokenShape, setTokenShape] = useState<TokenShape>('circle')
  const [tokenSize, setTokenSize] = useState(25)
  const [tokenGap, setTokenGap] = useState(3)
  const [nickCount, setNickCount] = useState(2)
  const [divW, setDivW] = useState(66)
  const [divH, setDivH] = useState(93)
  const [divTabH, setDivTabH] = useState(12)
  const [divTabW, setDivTabW] = useState(30)
  const [divTabPos, setDivTabPos] = useState<'left' | 'center' | 'right'>('left')

  // V2 书刊/商业印刷参数（leaflet / belly_band / hang_tag）
  const [leafW, setLeafW] = useState(120)
  const [leafH, setLeafH] = useState(170)
  const [leafFold, setLeafFold] = useState<LeafletFoldType>('tri_roll')
  const [leafPages, setLeafPages] = useState(12)
  const [paperT, setPaperT] = useState(0.12)
  const [bandW, setBandW] = useState(50)
  const [bandOverlap, setBandOverlap] = useState(20)
  const [tagW, setTagW] = useState(50)
  const [tagH, setTagH] = useState(90)
  const [tagHoleD, setTagHoleD] = useState(4)
  const [tagHoleTop, setTagHoleTop] = useState(10)
  const [tagFolded, setTagFolded] = useState(false)

  // 视图、图层、PDF 模式与预设
  const [sheetIndex, setSheetIndex] = useState(0)
  const [layers, setLayers] = useState<DielineLayerOptions>(DEFAULT_LAYER_OPTIONS)
  const [pdfMode, setPdfMode] = useState<PdfExportMode>('annotated')
  const [fold, setFold] = useState(1)
  const [lid, setLid] = useState(0)
  const [showDimensions, setShowDimensions] = useState(true)
  const [showEdges, setShowEdges] = useState(true)
  const [xray, setXray] = useState(false)
  const [autoRotate, setAutoRotate] = useState(false)
  const [artworkUrl, setArtworkUrl] = useState<string | null>(null)

  const [presets, setPresets] = useState<DielineUserPreset[]>([])
  const [presetName, setPresetName] = useState('')
  const [presetMsg, setPresetMsg] = useState<string | null>(null)

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const animationRef = useRef<number | null>(null)
  const presetImportRef = useRef<HTMLInputElement>(null)
  const hydratedRef = useRef(false)

  useEffect(() => {
    try {
      const loadedPresets = parseUserPresets(localStorage.getItem(USER_PRESETS_STORAGE_KEY))
      const saved = parseSavedToolState(localStorage.getItem(TOOL_STATE_STORAGE_KEY))
      startTransition(() => {
        setPresets(loadedPresets)
        if (saved) {
          setTemplate(saved.templateId)
        }
      })
    } catch {
      /* 忽略 */
    } finally {
      hydratedRef.current = true
    }
  }, [])

  useEffect(() => {
    if (!hydratedRef.current) return
    try {
      localStorage.setItem(
        TOOL_STATE_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: 2,
          templateId: template,
          params: { lengthMm, widthMm, heightMm, thicknessMm },
        }),
      )
    } catch {
      /* 忽略 */
    }
  }, [template, lengthMm, widthMm, heightMm, thicknessMm])

  const filteredCatalog = useMemo(() => {
    const q = search.trim().toLowerCase()
    return DIELINE_CATALOG.filter((item) => {
      if (category !== 'all' && item.category !== category) return false
      if (!q) return true
      return (
        item.nameZh.toLowerCase().includes(q) ||
        item.nameEn.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q)
      )
    })
  }, [category, search])

  const currentCatalog = DIELINE_CATALOG.find((c) => c.id === template) ?? DIELINE_CATALOG[0]
  const isLegacyCarton = template === 'tuck_end' || template === 'lock_bottom' || template === 'mailer'
  const isLegacy = isLegacyCarton || template === 'rigid' || template === 'card'

  const result = useMemo<{
    dieline: ReturnType<typeof buildBoxDieline> | null
    card: ReturnType<typeof buildCardDieline> | null
    rigid: ReturnType<typeof buildRigidBoxDieline> | null
    v2Doc: DielineDocument | null
    error: string
  }>(() => {
    try {
      if (template === 'card') {
        return {
          dieline: null,
          rigid: null,
          v2Doc: null,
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
          v2Doc: null,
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
      if (isLegacyCarton) {
        return {
          card: null,
          rigid: null,
          v2Doc: null,
          dieline: buildBoxDieline({
            boxType: template as BoxType,
            lengthMm,
            widthMm,
            heightMm,
            thicknessMm,
          }),
          error: '',
        }
      }

      let v2Doc: DielineDocument | null = null
      if (template === 'drawer') {
        v2Doc = buildDrawerDieline({
          lengthMm: v2L,
          widthMm: v2W,
          heightMm: v2H,
          boardThicknessMm,
          clearanceMm: v2Clearance,
          turnInMm,
          bleedMm: rigidBleedMm,
          thumbNotch: v2ThumbNotch,
        })
      } else if (template === 'book_box') {
        v2Doc = buildBookBoxDieline({
          lengthMm: v2L,
          widthMm: v2W,
          heightMm: v2H,
          boardThicknessMm,
          flapMm: v2Flap,
          turnInMm,
          bleedMm: rigidBleedMm,
          hasMagnet: v2HasMagnet,
        })
      } else if (template === 'fefco_0201') {
        v2Doc = buildFefco0201Dieline({
          lengthMm: v2L,
          widthMm: v2W,
          heightMm: v2H,
          fluteThicknessMm,
          glueFlapMm,
          slotWidthMm,
          bleedMm: rigidBleedMm,
        })
      } else if (template === 'board') {
        v2Doc = buildBoardDieline({
          widthMm: boardW,
          heightMm: boardH,
          foldType: boardFold,
          boardThicknessMm,
          wrapMm: turnInMm,
          bleedMm: rigidBleedMm,
        })
      } else if (template === 'punchboard') {
        v2Doc = buildPunchboardDieline({
          sheetWidthMm: punchW,
          sheetHeightMm: punchH,
          boardThicknessMm,
          marginMm: punchMargin,
          tokenShape,
          tokenSizeMm: tokenSize,
          gapMm: tokenGap,
          bleedMm: cardBleedMm,
          nickCount,
        })
      } else if (template === 'card_divider') {
        v2Doc = buildCardDividerDieline({
          widthMm: divW,
          bodyHeightMm: divH,
          tabHeightMm: divTabH,
          tabWidthMm: divTabW,
          tabPosition: divTabPos,
          radiusMm: cardRadiusMm,
          bleedMm: cardBleedMm,
          safeMm: cardSafeMm,
        })
      } else if (template === 'leaflet') {
        v2Doc = buildLeafletDieline({
          panelWidthMm: leafW,
          panelHeightMm: leafH,
          foldType: leafFold,
          pages: leafPages,
          paperThicknessMm: paperT,
          bleedMm: cardBleedMm,
          safeMm: cardSafeMm,
        })
      } else if (template === 'belly_band') {
        v2Doc = buildBellyBandDieline({
          boxLengthMm: rigidLengthMm,
          boxWidthMm: rigidWidthMm,
          boxHeightMm: rigidHeightMm,
          bandWidthMm: bandW,
          paperThicknessMm: paperT,
          overlapMm: bandOverlap,
          bleedMm: cardBleedMm,
        })
      } else if (template === 'hang_tag') {
        v2Doc = buildHangTagDieline({
          widthMm: tagW,
          heightMm: tagH,
          radiusMm: cardRadiusMm,
          holeDiameterMm: tagHoleD,
          holeOffsetTopMm: tagHoleTop,
          folded: tagFolded,
          bleedMm: cardBleedMm,
          safeMm: cardSafeMm,
        })
      }
      return { dieline: null, card: null, rigid: null, v2Doc, error: '' }
    } catch (error) {
      return {
        dieline: null,
        card: null,
        rigid: null,
        v2Doc: null,
        error: error instanceof Error ? error.message : '尺寸参数不正确',
      }
    }
  }, [
    template,
    isLegacyCarton,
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
    v2L,
    v2W,
    v2H,
    v2Clearance,
    v2Flap,
    v2HasMagnet,
    v2ThumbNotch,
    fluteThicknessMm,
    glueFlapMm,
    slotWidthMm,
    boardW,
    boardH,
    boardFold,
    punchW,
    punchH,
    punchMargin,
    tokenShape,
    tokenSize,
    tokenGap,
    nickCount,
    divW,
    divH,
    divTabH,
    divTabW,
    divTabPos,
    leafW,
    leafH,
    leafFold,
    leafPages,
    paperT,
    bandW,
    bandOverlap,
    tagW,
    tagH,
    tagHoleD,
    tagHoleTop,
    tagFolded,
  ])

  const { dieline, card, rigid, v2Doc } = result
  const activeSheetIdx = v2Doc ? Math.min(sheetIndex, Math.max(0, v2Doc.sheets.length - 1)) : 0
  const activeRigidPart = rigid ? rigid[rigidPart] : null

  const svg = useMemo(() => {
    if (v2Doc) return sheetToSvg(v2Doc, activeSheetIdx, layers)
    if (dieline) return dielineToSvg(dieline)
    if (card) return cardToSvg(card)
    if (rigid && activeRigidPart) return rigidPartToSvg(rigid, activeRigidPart)
    return ''
  }, [v2Doc, activeSheetIdx, layers, dieline, card, rigid, activeRigidPart])

  const svgUrl = useMemo(
    () => (svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` : ''),
    [svg],
  )

  const fileBase = v2Doc
    ? v2Doc.fileBase
    : dieline
      ? `${dieline.boxType}-${dieline.lengthMm}x${dieline.widthMm}x${dieline.heightMm}-dieline`
      : card
        ? `card-${card.widthMm}x${card.heightMm}-R${card.radiusMm}-dieline`
        : rigid
          ? `rigid-box-${rigid.lid.lengthMm}x${rigid.lid.widthMm}x${rigid.lid.heightMm}-dieline`
          : 'dieline'

  const warnings = v2Doc?.warnings ?? dieline?.warnings ?? card?.warnings ?? rigid?.warnings ?? []
  const hasPreview = Boolean(v2Doc || dieline || card || rigid)

  useEffect(
    () => () => {
      if (animationRef.current) cancelAnimationFrame(animationRef.current)
      if (artworkUrl) URL.revokeObjectURL(artworkUrl)
    },
    [artworkUrl],
  )

  function switchTemplate(id: V2TemplateId) {
    setTemplate(id)
    setSheetIndex(0)
    if (id === 'fefco_0201') {
      setV2L(300)
      setV2W(220)
      setV2H(180)
    } else if (id === 'drawer') {
      setV2L(140)
      setV2W(100)
      setV2H(40)
    } else if (id === 'book_box') {
      setV2L(180)
      setV2W(130)
      setV2H(45)
    }
  }

  function playFoldAnimation() {
    if (animationRef.current) cancelAnimationFrame(animationRef.current)
    setLid(0)
    const start = performance.now()
    const duration = 2400
    const tick = (now: number) => {
      const progress = Math.max(0, Math.min(1, (now - start) / duration))
      const eased =
        progress < 0.5 ? 2 * progress * progress : 1 - Math.pow(-2 * progress + 2, 2) / 2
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
    setXray(false)
    setLayers(DEFAULT_LAYER_OPTIONS)
    setPdfMode('annotated')
    setShowDimensions(true)
    setShowEdges(true)
    setAutoRotate(false)
  }

  function downloadPdf() {
    if (v2Doc) {
      downloadBlob(
        dielineDocToPdf(v2Doc, { mode: pdfMode, layers }),
        `${fileBase}-${pdfMode}-1to1.pdf`,
      )
    } else if (dieline) {
      downloadBlob(boxDielineToPdf(dieline), `${fileBase}-1to1.pdf`)
    } else if (card) {
      downloadBlob(cardToPdf(card), `${fileBase}-1to1.pdf`)
    } else if (rigid) {
      downloadBlob(rigidBoxToPdf(rigid), `${fileBase}-1to1.pdf`)
    }
  }

  function downloadDxf() {
    const dxf = v2Doc
      ? sheetToDxf(v2Doc, activeSheetIdx)
      : dieline
        ? dielineToDxf(dieline)
        : card
          ? cardToDxf(card)
          : rigid && activeRigidPart
            ? rigidPartToDxf(activeRigidPart)
            : ''
    if (dxf) {
      const suffix = rigid ? `-${rigidPart}` : v2Doc ? `-${v2Doc.sheets[activeSheetIdx]?.partCode.toLowerCase() ?? 'p1'}` : ''
      downloadBlob(new Blob([dxf], { type: 'application/dxf' }), `${fileBase}${suffix}.dxf`)
    }
  }

  function saveUserPreset() {
    const name = presetName.trim() || `${currentCatalog.nameZh} 预设`
    const params: Record<string, number | string | boolean> = {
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
      v2L,
      v2W,
      v2H,
      v2Clearance,
      v2Flap,
      v2HasMagnet,
      v2ThumbNotch,
      fluteThicknessMm,
      glueFlapMm,
      slotWidthMm,
      boardW,
      boardH,
      boardFold,
      punchW,
      punchH,
      punchMargin,
      tokenShape,
      tokenSize,
      tokenGap,
      nickCount,
      divW,
      divH,
      divTabH,
      divTabW,
      divTabPos,
      leafW,
      leafH,
      leafFold,
      leafPages,
      paperT,
      bandW,
      bandOverlap,
      tagW,
      tagH,
      tagHoleD,
      tagHoleTop,
      tagFolded,
    }
    const nextPreset: DielineUserPreset = {
      schemaVersion: 2,
      id: `${template}-${Date.now()}`,
      name,
      templateId: template,
      params,
      updatedAt: new Date().toISOString().slice(0, 10),
    }
    const updated = [nextPreset, ...presets].slice(0, 50)
    setPresets(updated)
    setPresetName('')
    setPresetMsg(`已保存预设「${name}」`)
    try {
      localStorage.setItem(USER_PRESETS_STORAGE_KEY, JSON.stringify(updated))
    } catch {
      setPresetMsg('预设已保存至当前会话（本地存储受限）')
    }
  }

  function applyPreset(preset: DielineUserPreset) {
    setTemplate(preset.templateId)
    const p = preset.params
    const num = (k: string, fn: (v: number) => void) => {
      if (typeof p[k] === 'number' && Number.isFinite(p[k])) fn(p[k] as number)
    }
    const bool = (k: string, fn: (v: boolean) => void) => {
      if (typeof p[k] === 'boolean') fn(p[k] as boolean)
    }
    num('lengthMm', setLengthMm)
    num('widthMm', setWidthMm)
    num('heightMm', setHeightMm)
    num('thicknessMm', setThicknessMm)
    num('rigidLengthMm', setRigidLengthMm)
    num('rigidWidthMm', setRigidWidthMm)
    num('rigidHeightMm', setRigidHeightMm)
    num('boardThicknessMm', setBoardThicknessMm)
    num('turnInMm', setTurnInMm)
    num('rigidBleedMm', setRigidBleedMm)
    num('cardWidthMm', setCardWidthMm)
    num('cardHeightMm', setCardHeightMm)
    num('cardRadiusMm', setCardRadiusMm)
    num('cardBleedMm', setCardBleedMm)
    num('cardSafeMm', setCardSafeMm)
    num('v2L', setV2L)
    num('v2W', setV2W)
    num('v2H', setV2H)
    num('v2Clearance', setV2Clearance)
    num('v2Flap', setV2Flap)
    bool('v2HasMagnet', setV2HasMagnet)
    bool('v2ThumbNotch', setV2ThumbNotch)
    num('fluteThicknessMm', setFluteThicknessMm)
    num('glueFlapMm', setGlueFlapMm)
    num('slotWidthMm', setSlotWidthMm)
    num('boardW', setBoardW)
    num('boardH', setBoardH)
    if (typeof p.boardFold === 'string') setBoardFold(p.boardFold as BoardFoldType)
    num('punchW', setPunchW)
    num('punchH', setPunchH)
    num('punchMargin', setPunchMargin)
    if (typeof p.tokenShape === 'string') setTokenShape(p.tokenShape as TokenShape)
    num('tokenSize', setTokenSize)
    num('tokenGap', setTokenGap)
    num('nickCount', setNickCount)
    num('divW', setDivW)
    num('divH', setDivH)
    num('divTabH', setDivTabH)
    num('divTabW', setDivTabW)
    if (typeof p.divTabPos === 'string') setDivTabPos(p.divTabPos as 'left' | 'center' | 'right')
    num('leafW', setLeafW)
    num('leafH', setLeafH)
    if (typeof p.leafFold === 'string') setLeafFold(p.leafFold as LeafletFoldType)
    num('leafPages', setLeafPages)
    num('paperT', setPaperT)
    num('bandW', setBandW)
    num('bandOverlap', setBandOverlap)
    num('tagW', setTagW)
    num('tagH', setTagH)
    num('tagHoleD', setTagHoleD)
    num('tagHoleTop', setTagHoleTop)
    bool('tagFolded', setTagFolded)
    setPresetMsg(`已加载预设「${preset.name}」`)
  }

  function deletePreset(id: string) {
    const updated = presets.filter((p) => p.id !== id)
    setPresets(updated)
    try {
      localStorage.setItem(USER_PRESETS_STORAGE_KEY, JSON.stringify(updated))
    } catch {
      /* 忽略 */
    }
  }

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(380px,0.92fr)_minmax(520px,1.08fr)]">
      {/* 左栏：分类模板库 + 参数面板 + 预设 + 导出 */}
      <div className="space-y-6">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center justify-between gap-2 text-base">
              <span className="flex items-center gap-2">
                <Box className="size-5" />
                五大分类模板库（{DIELINE_CATALOG.length} 套）
              </span>
              <Badge variant="secondary">{currentCatalog.id}</Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索盒型/配件（如：书型盒、0201、筹码、腰封）…"
                className="pl-8"
              />
            </div>

            <div className="flex flex-wrap gap-1.5">
              <Button
                type="button"
                size="sm"
                variant={category === 'all' ? 'default' : 'outline'}
                onClick={() => setCategory('all')}
              >
                全部
              </Button>
              {DIELINE_CATEGORIES.map((c) => (
                <Button
                  key={c.id}
                  type="button"
                  size="sm"
                  variant={category === c.id ? 'default' : 'outline'}
                  onClick={() => setCategory(c.id)}
                >
                  {c.label}
                </Button>
              ))}
            </div>

            <div className="grid max-h-60 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
              {filteredCatalog.map((item) => {
                const active = template === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => switchTemplate(item.id)}
                    className={`rounded-lg border p-2.5 text-left transition ${
                      active
                        ? 'border-primary bg-primary/5 ring-1 ring-primary'
                        : 'hover:border-primary/40'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-sm font-medium">{item.nameZh}</span>
                      {item.multiPart && (
                        <Badge variant="outline" className="text-[10px]">
                          多部件
                        </Badge>
                      )}
                    </div>
                    <p className="truncate text-[11px] text-muted-foreground">{item.nameEn}</p>
                    <p className="mt-1 truncate text-[11px] text-muted-foreground">
                      {item.defaultSize}
                    </p>
                  </button>
                )
              })}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center justify-between text-base">
              <span>{currentCatalog.nameZh} · 结构参数</span>
              <span className="text-xs font-normal text-muted-foreground">单位: mm</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="rounded-lg bg-muted/60 p-2.5 text-xs leading-5 text-muted-foreground">
              {currentCatalog.summary}。工艺提示：{currentCatalog.factoryNote}。
            </p>

            {isLegacyCarton ? (
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <NumberField label="长 L (mm)" value={lengthMm} onChange={setLengthMm} min={30} max={600} />
                <NumberField label="宽 W (mm)" value={widthMm} onChange={setWidthMm} min={20} max={500} />
                <NumberField label="高 H (mm)" value={heightMm} onChange={setHeightMm} min={15} max={400} />
                <NumberField label="纸厚 (mm)" value={thicknessMm} onChange={setThicknessMm} min={0.1} max={3} step={0.05} />
              </div>
            ) : null}

            {template === 'rigid' ? (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                  <NumberField label="天盖长 L (mm)" value={rigidLengthMm} onChange={setRigidLengthMm} min={40} max={500} />
                  <NumberField label="天盖宽 W (mm)" value={rigidWidthMm} onChange={setRigidWidthMm} min={40} max={400} />
                  <NumberField label="天盖高 H (mm)" value={rigidHeightMm} onChange={setRigidHeightMm} min={15} max={200} />
                  <NumberField label="包边 (mm)" value={turnInMm} onChange={setTurnInMm} min={8} max={30} />
                  <NumberField label="出血 (mm)" value={rigidBleedMm} onChange={setRigidBleedMm} min={0} max={10} step={0.5} />
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-muted-foreground">灰板厚度（自动算地盒）：</span>
                  {[1.5, 2, 2.5].map((v) => (
                    <Button key={v} type="button" size="sm" variant={boardThicknessMm === v ? 'default' : 'outline'} onClick={() => setBoardThicknessMm(v)}>
                      {v.toFixed(1)}mm
                    </Button>
                  ))}
                </div>
                <div className="flex gap-2">
                  <Button type="button" size="sm" variant={rigidPart === 'lid' ? 'default' : 'outline'} onClick={() => setRigidPart('lid')}>天盖刀线</Button>
                  <Button type="button" size="sm" variant={rigidPart === 'base' ? 'default' : 'outline'} onClick={() => setRigidPart('base')}>地盒刀线</Button>
                </div>
              </div>
            ) : null}

            {template === 'card' ? (
              <div className="space-y-3">
                <div className="flex flex-wrap gap-1.5">
                  {CARD_PRESETS.map((preset) => (
                    <Button
                      key={preset.label}
                      type="button"
                      size="sm"
                      variant={cardWidthMm === preset.width && cardHeightMm === preset.height ? 'default' : 'outline'}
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
                  <NumberField label="卡宽 (mm)" value={cardWidthMm} onChange={setCardWidthMm} min={25} max={250} />
                  <NumberField label="卡高 (mm)" value={cardHeightMm} onChange={setCardHeightMm} min={25} max={350} />
                  <NumberField label="圆角 R" value={cardRadiusMm} onChange={setCardRadiusMm} min={0} max={20} step={0.5} />
                  <NumberField label="出血 (mm)" value={cardBleedMm} onChange={setCardBleedMm} min={0} max={10} step={0.5} />
                  <NumberField label="安全区" value={cardSafeMm} onChange={setCardSafeMm} min={1} max={15} step={0.5} />
                </div>
              </div>
            ) : null}

            {(template === 'drawer' || template === 'book_box' || template === 'fefco_0201') && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                  <NumberField label="内长 L (mm)" value={v2L} onChange={setV2L} min={40} max={1200} />
                  <NumberField label="内宽 W (mm)" value={v2W} onChange={setV2W} min={30} max={900} />
                  <NumberField label="内高 H (mm)" value={v2H} onChange={setV2H} min={15} max={900} />
                  {template === 'drawer' && (
                    <>
                      <NumberField label="抽拉间隙" value={v2Clearance} onChange={setV2Clearance} min={0.5} max={5} step={0.1} />
                      <NumberField label="包边 (mm)" value={turnInMm} onChange={setTurnInMm} min={8} max={25} />
                    </>
                  )}
                  {template === 'book_box' && (
                    <>
                      <NumberField label="翻盖舌长" value={v2Flap} onChange={setV2Flap} min={25} max={90} />
                      <NumberField label="包边 (mm)" value={turnInMm} onChange={setTurnInMm} min={10} max={25} />
                    </>
                  )}
                  {template === 'fefco_0201' && (
                    <>
                      <NumberField label="粘合搭口" value={glueFlapMm} onChange={setGlueFlapMm} min={25} max={50} />
                      <NumberField label="开槽宽" value={slotWidthMm} onChange={setSlotWidthMm} min={4} max={10} step={0.5} />
                    </>
                  )}
                  <NumberField label="出血 (mm)" value={rigidBleedMm} onChange={setRigidBleedMm} min={0} max={10} step={0.5} />
                </div>
                {template === 'fefco_0201' ? (
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="text-muted-foreground">瓦楞厚度：</span>
                    {FLUTE_PRESETS.map((f) => (
                      <Button key={f.label} type="button" size="sm" variant={fluteThicknessMm === f.val ? 'default' : 'outline'} onClick={() => setFluteThicknessMm(f.val)}>
                        {f.label}
                      </Button>
                    ))}
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    <span className="text-muted-foreground">灰板厚：</span>
                    {[1.5, 2, 2.5].map((v) => (
                      <Button key={v} type="button" size="sm" variant={boardThicknessMm === v ? 'default' : 'outline'} onClick={() => setBoardThicknessMm(v)}>
                        {v.toFixed(1)}mm
                      </Button>
                    ))}
                    {template === 'drawer' && (
                      <label className="flex items-center gap-1.5">
                        <input type="checkbox" checked={v2ThumbNotch} onChange={(e) => setV2ThumbNotch(e.target.checked)} />
                        拇指扣
                      </label>
                    )}
                    {template === 'book_box' && (
                      <label className="flex items-center gap-1.5">
                        <input type="checkbox" checked={v2HasMagnet} onChange={(e) => setV2HasMagnet(e.target.checked)} />
                        含磁铁定位圆
                      </label>
                    )}
                  </div>
                )}
              </div>
            )}

            {template === 'board' && (
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                <NumberField label="展开宽 W" value={boardW} onChange={setBoardW} min={120} max={1000} />
                <NumberField label="展开高 H" value={boardH} onChange={setBoardH} min={120} max={1000} />
                <div className="space-y-1.5">
                  <Label className="text-xs">折叠方式</Label>
                  <Select value={boardFold} onValueChange={(v) => setBoardFold(v as BoardFoldType)}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="flat">平板无折</SelectItem>
                      <SelectItem value="bi_fold">对折 (2折)</SelectItem>
                      <SelectItem value="quad_fold">四折 (4块)</SelectItem>
                      <SelectItem value="six_fold">六折 (6块)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <NumberField label="灰板厚 (mm)" value={boardThicknessMm} onChange={setBoardThicknessMm} min={1.5} max={3} step={0.5} />
                <NumberField label="包边 (mm)" value={turnInMm} onChange={setTurnInMm} min={12} max={25} />
                <NumberField label="出血 (mm)" value={rigidBleedMm} onChange={setRigidBleedMm} min={0} max={10} />
              </div>
            )}

            {template === 'punchboard' && (
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <NumberField label="板材宽 W" value={punchW} onChange={setPunchW} min={100} max={600} />
                <NumberField label="板材高 H" value={punchH} onChange={setPunchH} min={100} max={600} />
                <div className="space-y-1.5">
                  <Label className="text-xs">筹码形状</Label>
                  <Select value={tokenShape} onValueChange={(v) => setTokenShape(v as TokenShape)}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="circle">圆形</SelectItem>
                      <SelectItem value="square">方形</SelectItem>
                      <SelectItem value="hex">六边形（蜂窝）</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <NumberField label="直径/边长" value={tokenSize} onChange={setTokenSize} min={12} max={120} />
                <NumberField label="刀距 (0共刀)" value={tokenGap} onChange={setTokenGap} min={0} max={15} step={0.5} />
                <NumberField label="板边距" value={punchMargin} onChange={setPunchMargin} min={8} max={30} />
                <NumberField label="桥位数/枚" value={nickCount} onChange={setNickCount} min={0} max={4} />
                <NumberField label="板厚 (mm)" value={boardThicknessMm} onChange={setBoardThicknessMm} min={1} max={3} step={0.5} />
              </div>
            )}

            {template === 'card_divider' && (
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <NumberField label="分隔片宽" value={divW} onChange={setDivW} min={50} max={150} />
                <NumberField label="主体高" value={divH} onChange={setDivH} min={70} max={180} />
                <NumberField label="凸耳高" value={divTabH} onChange={setDivTabH} min={8} max={30} />
                <NumberField label="凸耳宽" value={divTabW} onChange={setDivTabW} min={18} max={divW} />
                <div className="space-y-1.5">
                  <Label className="text-xs">凸耳位置</Label>
                  <Select value={divTabPos} onValueChange={(v) => setDivTabPos(v as 'left' | 'center' | 'right')}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="left">居左</SelectItem>
                      <SelectItem value="center">居中</SelectItem>
                      <SelectItem value="right">居右</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <NumberField label="圆角 R" value={cardRadiusMm} onChange={setCardRadiusMm} min={0} max={8} step={0.5} />
                <NumberField label="出血 (mm)" value={cardBleedMm} onChange={setCardBleedMm} min={0} max={6} step={0.5} />
                <NumberField label="安全区" value={cardSafeMm} onChange={setCardSafeMm} min={2} max={8} step={0.5} />
              </div>
            )}

            {template === 'leaflet' && (
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                <NumberField label="单页宽 W" value={leafW} onChange={setLeafW} min={60} max={300} />
                <NumberField label="单页高 H" value={leafH} onChange={setLeafH} min={80} max={420} />
                <div className="space-y-1.5">
                  <Label className="text-xs">折页 / 装订</Label>
                  <Select value={leafFold} onValueChange={(v) => setLeafFold(v as LeafletFoldType)}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="bi_fold">对折</SelectItem>
                      <SelectItem value="tri_roll">荷包三折</SelectItem>
                      <SelectItem value="tri_z">风琴三折</SelectItem>
                      <SelectItem value="gate_fold">对开门折</SelectItem>
                      <SelectItem value="saddle_booklet">骑马钉书册</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {leafFold === 'saddle_booklet' && (
                  <NumberField label="页数 (4倍数)" value={leafPages} onChange={setLeafPages} min={4} max={64} step={4} />
                )}
                <NumberField label="纸厚 (mm)" value={paperT} onChange={setPaperT} min={0.08} max={0.35} step={0.01} />
                <NumberField label="出血 (mm)" value={cardBleedMm} onChange={setCardBleedMm} min={0} max={6} step={0.5} />
              </div>
            )}

            {template === 'belly_band' && (
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                <NumberField label="适配盒长 L" value={rigidLengthMm} onChange={setRigidLengthMm} min={40} max={400} />
                <NumberField label="适配盒宽 W" value={rigidWidthMm} onChange={setRigidWidthMm} min={40} max={400} />
                <NumberField label="适配盒高 H" value={rigidHeightMm} onChange={setRigidHeightMm} min={15} max={200} />
                <NumberField label="腰封带宽" value={bandW} onChange={setBandW} min={20} max={180} />
                <NumberField label="粘口搭接" value={bandOverlap} onChange={setBandOverlap} min={10} max={35} />
                <NumberField label="纸厚 (mm)" value={paperT} onChange={setPaperT} min={0.15} max={1} step={0.05} />
              </div>
            )}

            {template === 'hang_tag' && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                  <NumberField label="吊牌宽 W" value={tagW} onChange={setTagW} min={25} max={200} />
                  <NumberField label="吊牌高 H" value={tagH} onChange={setTagH} min={40} max={260} />
                  <NumberField label="圆角 R" value={cardRadiusMm} onChange={setCardRadiusMm} min={0} max={15} step={0.5} />
                  <NumberField label="挂孔直径" value={tagHoleD} onChange={setTagHoleD} min={2} max={12} step={0.5} />
                  <NumberField label="孔距顶边" value={tagHoleTop} onChange={setTagHoleTop} min={6} max={120} />
                  <NumberField label="出血 (mm)" value={cardBleedMm} onChange={setCardBleedMm} min={0} max={6} step={0.5} />
                </div>
                <label className="flex items-center gap-2 text-xs">
                  <input type="checkbox" checked={tagFolded} onChange={(e) => setTagFolded(e.target.checked)} />
                  对折吊牌（双面板含压痕）
                </label>
              </div>
            )}

            {result.error ? (
              <p className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
                {result.error}
              </p>
            ) : null}

            {v2Doc && (
              <div className="grid grid-cols-2 gap-2 rounded-lg border bg-muted/30 p-3 text-xs">
                {v2Doc.meta.map((m) => (
                  <div key={m.label}>
                    <span className="text-muted-foreground">{m.label}：</span>
                    <span className="font-medium">{m.value}</span>
                  </div>
                ))}
              </div>
            )}

            {warnings.length > 0 && (
              <div className="space-y-1 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300">
                {warnings.map((w) => (
                  <p key={w}>⚠ {w}</p>
                ))}
              </div>
            )}

            {/* 导出与模式区 */}
            <div className="space-y-2 border-t pt-3">
              {!isLegacy && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-muted-foreground">PDF 模式：</span>
                  <Button type="button" size="sm" variant={pdfMode === 'annotated' ? 'default' : 'outline'} onClick={() => setPdfMode('annotated')}>
                    标注说明版（含公司信息+100mm标尺）
                  </Button>
                  <Button type="button" size="sm" variant={pdfMode === 'production' ? 'default' : 'outline'} onClick={() => setPdfMode('production')}>
                    纯生产刀线版（专色 1:1）
                  </Button>
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <Button type="button" disabled={!hasPreview} onClick={downloadPdf}>
                  <FileText className="mr-1.5 size-4" />
                  导出 1:1 矢量 PDF
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!svg}
                  onClick={() => downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), `${fileBase}.svg`)}
                >
                  <Download className="mr-1.5 size-4" />
                  SVG
                </Button>
                <Button type="button" variant="outline" disabled={!hasPreview} onClick={downloadDxf}>
                  <Download className="mr-1.5 size-4" />
                  DXF
                </Button>
                <Button type="button" variant="ghost" onClick={reset}>
                  <RotateCcw className="mr-1.5 size-4" />
                  重置
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* 自定义参数预设管理 */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center justify-between text-base">
              <span className="flex items-center gap-2">
                <BookmarkPlus className="size-4" />
                自定义参数模板（JSON 导入/导出）
              </span>
              <input
                ref={presetImportRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (!file) return
                  void file.text().then((raw) => {
                    const res = importPresetJson(raw)
                    if (!res.ok) {
                      setPresetMsg(res.error)
                      return
                    }
                    const next = [res.preset, ...presets.filter((p) => p.id !== res.preset.id)].slice(0, 50)
                    setPresets(next)
                    try {
                      localStorage.setItem(USER_PRESETS_STORAGE_KEY, JSON.stringify(next))
                    } catch { /* 忽略 */ }
                    applyPreset(res.preset)
                  })
                  e.target.value = ''
                }}
              />
              <Button type="button" size="sm" variant="outline" onClick={() => presetImportRef.current?.click()}>
                <Upload className="mr-1 size-3.5" /> 导入 JSON
              </Button>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex gap-2">
              <Input
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
                placeholder="给当前参数起个名字（如：A客户常规双插盒）"
              />
              <Button type="button" onClick={saveUserPreset}>
                保存预设
              </Button>
            </div>
            {presetMsg && <p className="text-xs text-muted-foreground">{presetMsg}</p>}
            {presets.length > 0 && (
              <div className="max-h-40 space-y-1.5 overflow-y-auto">
                {presets.map((p) => (
                  <div key={p.id} className="flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs">
                    <button type="button" onClick={() => applyPreset(p)} className="min-w-0 flex-1 text-left">
                      <span className="font-medium">{p.name}</span>
                      <span className="ml-2 text-muted-foreground">{p.templateId} · {p.updatedAt}</span>
                    </button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="size-7"
                      title="导出 JSON"
                      onClick={() => downloadBlob(new Blob([exportPresetJson(p)], { type: 'application/json' }), `${p.id}.json`)}
                    >
                      <Download className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="size-7 text-destructive"
                      title="删除预设"
                      onClick={() => deletePreset(p.id)}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* 右栏：3D 成型预览 + 2D 刀线图层实时预览 */}
      <div className="space-y-6">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex flex-wrap items-center justify-between gap-2 text-base">
              <span>3D 实物成型预览</span>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" onClick={playFoldAnimation}>
                  <Play className="mr-1 size-3.5" /> 播放折叠
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const canvas = canvasRef.current
                    if (!canvas) return
                    const link = document.createElement('a')
                    link.href = canvas.toDataURL('image/png')
                    link.download = `${fileBase}-3d.png`
                    link.click()
                  }}
                >
                  <Download className="mr-1 size-3.5" /> 3D PNG
                </Button>
                <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium hover:bg-muted">
                  <ImageUp className="size-3.5" /> 贴图
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0]
                      if (!f) return
                      if (artworkUrl) URL.revokeObjectURL(artworkUrl)
                      setArtworkUrl(URL.createObjectURL(f))
                      e.target.value = ''
                    }}
                  />
                </label>
              </div>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <BoxView
              dieline={dieline}
              card={card}
              rigid={rigid}
              v2Preview={v2Doc?.preview3d ?? null}
              fold={fold}
              lid={lid}
              showDimensions={showDimensions}
              showEdges={showEdges}
              xray={xray}
              autoRotate={autoRotate}
              artworkUrl={artworkUrl}
              onCanvasReady={(c) => {
                canvasRef.current = c
              }}
            />
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs">
                <span>展开 ↔ 成型（{Math.round(fold * 100)}%）</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={fold}
                  onChange={(e) => setFold(Number(e.target.value))}
                  className="w-full"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span>开盖 / 抽拉（{Math.round(lid * 100)}%）</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={lid}
                  onChange={(e) => setLid(Number(e.target.value))}
                  className="w-full"
                />
              </label>
            </div>
            <div className="flex flex-wrap gap-4 text-xs">
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={showDimensions} onChange={(e) => setShowDimensions(e.target.checked)} />
                尺寸标尺
              </label>
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={showEdges} onChange={(e) => setShowEdges(e.target.checked)} />
                折边线条
              </label>
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={xray} onChange={(e) => setXray(e.target.checked)} />
                半透明透视
              </label>
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={autoRotate} onChange={(e) => setAutoRotate(e.target.checked)} />
                自动旋转
              </label>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex flex-wrap items-center justify-between gap-2 text-base">
              <span className="flex items-center gap-2">
                <Layers className="size-4" />
                2D 刀线实时预览（1:1 mm）
              </span>
              {v2Doc && v2Doc.sheets.length > 1 && (
                <div className="flex gap-1.5">
                  {v2Doc.sheets.map((s, idx) => (
                    <Button
                      key={s.partCode}
                      type="button"
                      size="sm"
                      variant={activeSheetIdx === idx ? 'default' : 'outline'}
                      onClick={() => setSheetIndex(idx)}
                    >
                      {s.partName}
                    </Button>
                  ))}
                </div>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {!isLegacy && (
              <div className="flex flex-wrap gap-3 text-xs">
                {LAYER_LABELS.map((item) => (
                  <label key={item.key} className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={layers[item.key]}
                      onChange={(e) =>
                        setLayers((prev) => ({ ...prev, [item.key]: e.target.checked }))
                      }
                    />
                    {item.label}
                  </label>
                ))}
              </div>
            )}
            <div className="overflow-auto rounded-lg border bg-white p-3">
              {svgUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={svgUrl} alt="2D 刀线预览" className="mx-auto max-h-[420px] w-auto" />
              ) : (
                <p className="py-12 text-center text-sm text-muted-foreground">请修正左侧参数以生成刀线</p>
              )}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
