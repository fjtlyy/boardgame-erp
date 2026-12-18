'use client'

import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
  Star,
  Trash2,
  Upload,
} from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { DieMatchHint } from '@/components/die-match-hint'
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
  type BoxType,
  type TuckStyle,
} from '@/lib/box-dieline'
import {
  applyMaterialToParams,
  BUILTIN_MATERIALS,
  MAX_CUSTOM_MATERIALS,
  toggleFavoriteTemplate,
  type DielineMaterial,
  type MaterialByTemplate,
} from '@/lib/dieline/materials'
import {
  applyCalibrationToAllTemplates,
  applyCalibrationToParams,
  BUILTIN_CALIBRATION_PROFILE,
  CALIBRATION_PARAMETERS,
  CALIBRATION_STATUS_LABELS,
  calibrationProfileWarnings,
  captureCurrentTemplateCalibration,
  DIELINE_CALIBRATION_STORAGE_KEY,
  exportCalibrationProfileJson,
  importCalibrationProfileJson,
  MAX_CALIBRATION_PROFILES,
  parseCalibrationProfiles,
  type CalibrationParameterKey,
  type CalibrationStatus,
  type DielineCalibrationProfile,
} from '@/lib/dieline/calibration'
import {
  countUploadedArtworkSides,
  DEFAULT_FACE_ARTWORK_SETTINGS,
  FACE_ARTWORK_LABELS,
  FACE_ARTWORK_SIDE_LABELS,
  faceArtworkKey,
  faceArtworkSlotsForTemplate,
  formatFaceArtworkLabel,
  primaryFaceArtworkSlot,
  type FaceArtworkFit,
  type FaceArtworkKey,
  type FaceArtworkNames,
  type FaceArtworkSettings,
  type FaceArtworkSettingsBySlot,
  type FaceArtworkSide,
  type FaceArtworkSlot,
  type FaceArtworkUrls,
} from '@/lib/dieline/face-artwork'
import { dielineDocToPdf, dielinePdfPreflight } from '@/lib/dieline/pdf-v2'
import { exportDielineProjectPack } from '@/lib/dieline/project-export'
import {
  DIELINE_PROJECTS_STORAGE_KEY,
  changedProjects,
  duplicateDielineProject,
  exportDielineProjectJson,
  importDielineProjectJson,
  MAX_DIELINE_PROJECTS,
  MAX_PROJECT_COMPONENTS,
  mergeDatabaseProjects,
  moveProjectComponent,
  parseDielineProjects,
  projectComponentSummary,
  isLoadableArtworkMime,
  orderArtworkFilesForComponent,
  suggestOrderComponentId,
  type OrderArtworkFileLike,
  type DielineProject,
  type DielineProjectComponent,
  type DielineProjectOrder,
} from '@/lib/dieline/projects'
import {
  DEFAULT_TEMPLATE_PARAMS,
  defaultParamsByTemplate,
  duplicatePreset,
  exportPresetCollectionJson,
  exportPresetJson,
  filterAndSortPresets,
  importPresetCollectionJson,
  mergePresetCollections,
  renamePreset,
  uniquePresetName,
  LEGACY_TOOL_STATE_STORAGE_KEY,
  MAX_USER_PRESETS,
  parseSavedToolState,
  parseUserPresets,
  presetParamsForTemplate,
  sanitizeTemplateParams,
  TOOL_STATE_STORAGE_KEY,
  USER_PRESETS_STORAGE_KEY,
  type DielineParamsByTemplate,
  type DielineParamValue,
  type DielineUserPreset,
} from '@/lib/dieline/presets'
import {
  dielineDocToDxfZip,
  dielineDocToSvgZip,
  sheetToDxf,
  sheetToSvg,
} from '@/lib/dieline/svg-dxf'
import {
  boxDielineToDocument,
  cardDielineToDocument,
  rigidBoxToDocument,
} from '@/lib/dieline/templates-legacy'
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
  buildAutoBottomDieline,
  buildFefco0427Dieline,
  buildGableDieline,
  buildHexBoxDieline,
  buildOctagonBoxDieline,
  buildSleeveDieline,
  buildTelescopicDieline,
  buildTraySleeveDieline,
  buildTriangleBoxDieline,
  buildTubeBoxDieline,
} from '@/lib/dieline/templates-packaging-extra'
import {
  buildGameMapDieline,
  buildGameTilesDieline,
  buildPaperInsertDieline,
  buildPlayerBoardDieline,
  buildScorePadDieline,
  buildStandeeBaseDieline,
  buildStandeeDieline,
  buildTokenSheetDieline,
  type AccessoryTokenShape,
  type GameMapFoldType,
  type ScorePadGlueEdge,
} from '@/lib/dieline/templates-accessories-extra'
import {
  buildBusinessCardDieline,
  buildEnvelopeDieline,
  buildFlyerDieline,
  buildLabelDieline,
  buildPostcardDieline,
  buildStickerSheetDieline,
  buildWrappingPaperDieline,
  type StickerShape,
} from '@/lib/dieline/templates-commercial-extra'
import {
  buildAccordionManualDieline,
  buildBookletCoverDieline,
  buildDustJacketDieline,
  buildHardcoverCaseDieline,
  buildPerfectBoundDieline,
  buildSingleSheetManualDieline,
  buildSpiralBookDieline,
} from '@/lib/dieline/templates-publishing-extra'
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

import { BoxView } from './box-view'
import { Dieline2dViewer } from './dieline-2d-viewer'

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
  { key: 'nick', label: '桥位 NICK' },
  { key: 'guide', label: '辅助线 GUIDE' },
  { key: 'dimensions', label: '尺寸标注' },
]

type ExtraField = { key: string; label: string; min: number; max: number; step?: number }
const EXTRA_PACKAGING_FIELDS: Partial<Record<V2TemplateId, ExtraField[]>> = {
  auto_bottom: [
    { key: 'lengthMm', label: '长 L (mm)', min: 40, max: 500 },
    { key: 'widthMm', label: '宽 W (mm)', min: 30, max: 400 },
    { key: 'heightMm', label: '高 H (mm)', min: 30, max: 400 },
    { key: 'thicknessMm', label: '纸厚 (mm)', min: 0.2, max: 1.2, step: 0.05 },
    { key: 'glueFlapMm', label: '粘口 (mm)', min: 8, max: 30 },
    { key: 'tongueMm', label: '插舌 (mm)', min: 12, max: 60 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
  ],
  telescopic: [
    { key: 'lengthMm', label: '地盒长 L', min: 50, max: 600 },
    { key: 'widthMm', label: '地盒宽 W', min: 40, max: 500 },
    { key: 'heightMm', label: '总高 H', min: 25, max: 300 },
    { key: 'lidDepthMm', label: '全盖深度', min: 15, max: 300 },
    { key: 'boardThicknessMm', label: '灰板厚', min: 1, max: 3.5, step: 0.5 },
    { key: 'clearanceMm', label: '套合间隙', min: 0.3, max: 3, step: 0.1 },
    { key: 'turnInMm', label: '包边 (mm)', min: 8, max: 30 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
  ],
  fefco_0427: [
    { key: 'lengthMm', label: '内长 L', min: 80, max: 800 },
    { key: 'widthMm', label: '内宽 W', min: 60, max: 600 },
    { key: 'heightMm', label: '内高 H', min: 25, max: 300 },
    { key: 'fluteThicknessMm', label: '瓦楞厚', min: 1.5, max: 8, step: 0.1 },
    { key: 'tuckMm', label: '插舌 (mm)', min: 20, max: 80 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
  ],
  gable: [
    { key: 'lengthMm', label: '长 L (mm)', min: 60, max: 500 },
    { key: 'widthMm', label: '宽 W (mm)', min: 40, max: 400 },
    { key: 'heightMm', label: '盒身高 H', min: 50, max: 500 },
    { key: 'handleHeightMm', label: '手提高度', min: 30, max: 120 },
    { key: 'thicknessMm', label: '纸厚 (mm)', min: 0.25, max: 1.5, step: 0.05 },
    { key: 'glueFlapMm', label: '粘口 (mm)', min: 8, max: 30 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
  ],
  sleeve: [
    { key: 'lengthMm', label: '套合长 L', min: 40, max: 600 },
    { key: 'widthMm', label: '套合宽 W', min: 30, max: 500 },
    { key: 'heightMm', label: '套筒高 H', min: 20, max: 400 },
    { key: 'thicknessMm', label: '纸厚 (mm)', min: 0.2, max: 2, step: 0.05 },
    { key: 'glueFlapMm', label: '粘口 (mm)', min: 8, max: 35 },
    { key: 'clearanceMm', label: '套合间隙', min: 0, max: 5, step: 0.1 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
  ],
  tray_sleeve: [
    { key: 'lengthMm', label: '内托长 L', min: 50, max: 600 },
    { key: 'widthMm', label: '内托宽 W', min: 40, max: 500 },
    { key: 'heightMm', label: '内托高 H', min: 20, max: 250 },
    { key: 'boardThicknessMm', label: '灰板厚', min: 1, max: 3.5, step: 0.5 },
    { key: 'clearanceMm', label: '套合间隙', min: 0.5, max: 5, step: 0.1 },
    { key: 'turnInMm', label: '包边 (mm)', min: 8, max: 30 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
  ],
  hex_box: [
    { key: 'sideMm', label: '单边长', min: 25, max: 250 },
    { key: 'heightMm', label: '盒身高 H', min: 30, max: 500 },
    { key: 'lidHeightMm', label: '盖高', min: 15, max: 200 },
    { key: 'thicknessMm', label: '纸厚 (mm)', min: 0.25, max: 2, step: 0.05 },
    { key: 'glueFlapMm', label: '粘口 (mm)', min: 8, max: 30 },
    { key: 'clearanceMm', label: '套合间隙', min: 0, max: 5, step: 0.1 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
  ],
  octagon_box: [
    { key: 'sideMm', label: '单边长', min: 25, max: 250 },
    { key: 'heightMm', label: '盒身高 H', min: 30, max: 500 },
    { key: 'lidHeightMm', label: '盖高', min: 15, max: 200 },
    { key: 'thicknessMm', label: '纸厚 (mm)', min: 0.25, max: 2, step: 0.05 },
    { key: 'glueFlapMm', label: '粘口 (mm)', min: 8, max: 30 },
    { key: 'clearanceMm', label: '套合间隙', min: 0, max: 5, step: 0.1 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
  ],
  tube_box: [
    { key: 'diameterMm', label: '直径 D', min: 40, max: 400 },
    { key: 'heightMm', label: '筒身高 H', min: 40, max: 700 },
    { key: 'lidHeightMm', label: '盖高', min: 15, max: 250 },
    { key: 'overlapMm', label: '搭接 (mm)', min: 8, max: 40 },
    { key: 'thicknessMm', label: '材料厚', min: 0.3, max: 3, step: 0.1 },
    { key: 'clearanceMm', label: '套合间隙', min: 0, max: 5, step: 0.1 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
  ],
  triangle_box: [
    { key: 'sideMm', label: '三角边长', min: 40, max: 400 },
    { key: 'lengthMm', label: '盒长 L', min: 60, max: 800 },
    { key: 'thicknessMm', label: '纸厚 (mm)', min: 0.25, max: 2, step: 0.05 },
    { key: 'glueFlapMm', label: '粘口 (mm)', min: 8, max: 30 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
  ],
}

const ACCESSORY_FIELDS: Partial<Record<V2TemplateId, ExtraField[]>> = {
  player_board: [
    { key: 'widthMm', label: '面板宽 W', min: 80, max: 500 },
    { key: 'heightMm', label: '面板高 H', min: 60, max: 400 },
    { key: 'boardThicknessMm', label: '灰板厚', min: 1, max: 3.5, step: 0.5 },
    { key: 'wrapMm', label: '包边 (mm)', min: 8, max: 25 },
    { key: 'radiusMm', label: '圆角 R', min: 0, max: 20, step: 0.5 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
    { key: 'safeMm', label: '安全区', min: 2, max: 15, step: 0.5 },
  ],
  standee: [
    { key: 'widthMm', label: '立牌宽 W', min: 25, max: 180 },
    { key: 'heightMm', label: '立牌高 H', min: 35, max: 260 },
    { key: 'tabWidthMm', label: '插脚宽', min: 12, max: 120 },
    { key: 'tabHeightMm', label: '插脚高', min: 5, max: 25 },
    { key: 'thicknessMm', label: '板厚 (mm)', min: 1, max: 3.5, step: 0.5 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
    { key: 'safeMm', label: '安全区', min: 2, max: 15, step: 0.5 },
  ],
  standee_base: [
    { key: 'lengthMm', label: '底座长 L', min: 30, max: 180 },
    { key: 'widthMm', label: '底座宽 W', min: 18, max: 100 },
    { key: 'slotLengthMm', label: '插槽长', min: 12, max: 140 },
    { key: 'boardThicknessMm', label: '立牌板厚', min: 1, max: 3.5, step: 0.5 },
    { key: 'clearanceMm', label: '插槽间隙', min: 0, max: 1.5, step: 0.1 },
    { key: 'radiusMm', label: '圆角 R', min: 0, max: 20, step: 0.5 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
  ],
  game_tiles: [
    { key: 'sheetWidthMm', label: '板材宽 W', min: 100, max: 700 },
    { key: 'sheetHeightMm', label: '板材高 H', min: 100, max: 700 },
    { key: 'tileWidthMm', label: '拼块宽', min: 25, max: 250 },
    { key: 'tileHeightMm', label: '拼块高', min: 25, max: 250 },
    { key: 'marginMm', label: '板边距', min: 5, max: 30 },
    { key: 'gapMm', label: '拼块间距', min: 0, max: 20, step: 0.5 },
    { key: 'radiusMm', label: '圆角 R', min: 0, max: 20, step: 0.5 },
    { key: 'boardThicknessMm', label: '灰板厚', min: 1, max: 3.5, step: 0.5 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
  ],
  token_sheet: [
    { key: 'sheetWidthMm', label: '纸张宽 W', min: 100, max: 700 },
    { key: 'sheetHeightMm', label: '纸张高 H', min: 100, max: 700 },
    { key: 'tokenSizeMm', label: '筹码尺寸', min: 10, max: 120 },
    { key: 'targetQuantity', label: '目标数量', min: 1, max: 500 },
    { key: 'marginMm', label: '纸边距', min: 5, max: 30 },
    { key: 'gapMm', label: '筹码间距', min: 0, max: 20, step: 0.5 },
    { key: 'thicknessMm', label: '纸厚 (mm)', min: 0.25, max: 2, step: 0.05 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
  ],
  paper_insert: [
    { key: 'lengthMm', label: '内托长 L', min: 60, max: 600 },
    { key: 'widthMm', label: '内托宽 W', min: 50, max: 500 },
    { key: 'heightMm', label: '内托高 H', min: 15, max: 180 },
    { key: 'dividerCols', label: '分隔列数', min: 1, max: 8 },
    { key: 'dividerRows', label: '分隔行数', min: 1, max: 8 },
    { key: 'glueFlapMm', label: '粘口 (mm)', min: 8, max: 30 },
    { key: 'thicknessMm', label: '纸厚 (mm)', min: 0.25, max: 2, step: 0.05 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
  ],
  game_map: [
    { key: 'widthMm', label: '展开宽 W', min: 120, max: 1200 },
    { key: 'heightMm', label: '展开高 H', min: 100, max: 900 },
    { key: 'paperThicknessMm', label: '纸厚 (mm)', min: 0.08, max: 0.8, step: 0.01 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
    { key: 'safeMm', label: '安全区', min: 2, max: 20, step: 0.5 },
  ],
  score_pad: [
    { key: 'widthMm', label: '页面宽 W', min: 60, max: 350 },
    { key: 'heightMm', label: '页面高 H', min: 80, max: 450 },
    { key: 'pages', label: '页数', min: 10, max: 300 },
    { key: 'glueWidthMm', label: '胶装边宽', min: 6, max: 30 },
    { key: 'tearOffsetMm', label: '撕线位置', min: 8, max: 60 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
    { key: 'safeMm', label: '安全区', min: 2, max: 20, step: 0.5 },
  ],
}

type AccessorySelect = { key: string; label: string; options: Array<{ value: string; label: string }> }
const ACCESSORY_SELECTS: Partial<Record<V2TemplateId, AccessorySelect>> = {
  token_sheet: {
    key: 'tokenShape', label: '筹码形状',
    options: [
      { value: 'circle', label: '圆形' },
      { value: 'square', label: '方形' },
      { value: 'hex', label: '六边形' },
    ],
  },
  game_map: {
    key: 'foldType', label: '地图折法',
    options: [
      { value: 'flat', label: '平板无折' },
      { value: 'bi_fold', label: '对折' },
      { value: 'quad_fold', label: '四折' },
      { value: 'six_fold', label: '六折' },
      { value: 'accordion', label: '风琴三折' },
    ],
  },
  score_pad: {
    key: 'glueEdge', label: '胶装边',
    options: [
      { value: 'top', label: '顶部胶装' },
      { value: 'left', label: '左侧胶装' },
    ],
  },
}

const PUBLISHING_FIELDS: Partial<Record<V2TemplateId, ExtraField[]>> = {
  perfect_bound: [
    { key: 'pageWidthMm', label: '页面宽 W', min: 80, max: 350 },
    { key: 'pageHeightMm', label: '页面高 H', min: 100, max: 450 },
    { key: 'pages', label: '页数', min: 24, max: 800 },
    { key: 'paperThicknessMm', label: '内页纸厚', min: 0.06, max: 0.35, step: 0.01 },
    { key: 'spineWidthMm', label: '书脊宽 (0自动)', min: 0, max: 80, step: 0.5 },
    { key: 'hingeMm', label: '铰链压痕距', min: 3, max: 15, step: 0.5 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
    { key: 'safeMm', label: '安全区', min: 3, max: 20, step: 0.5 },
  ],
  hardcover_case: [
    { key: 'trimWidthMm', label: '书芯宽 W', min: 80, max: 350 },
    { key: 'trimHeightMm', label: '书芯高 H', min: 100, max: 450 },
    { key: 'spineWidthMm', label: '书脊宽', min: 6, max: 90, step: 0.5 },
    { key: 'boardThicknessMm', label: '灰板厚', min: 1.5, max: 4, step: 0.5 },
    { key: 'squareMm', label: '飘口 (mm)', min: 0, max: 8, step: 0.5 },
    { key: 'hingeGapMm', label: '铰链槽宽', min: 4, max: 14, step: 0.5 },
    { key: 'turnInMm', label: '包边 (mm)', min: 10, max: 25 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
  ],
  dust_jacket: [
    { key: 'bookWidthMm', label: '书宽 W', min: 80, max: 350 },
    { key: 'bookHeightMm', label: '书高 H', min: 100, max: 450 },
    { key: 'spineWidthMm', label: '书脊宽', min: 6, max: 90, step: 0.5 },
    { key: 'flapWidthMm', label: '勒口宽', min: 30, max: 160 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
    { key: 'safeMm', label: '安全区', min: 3, max: 20, step: 0.5 },
  ],
  spiral_book: [
    { key: 'pageWidthMm', label: '页面宽 W', min: 80, max: 400 },
    { key: 'pageHeightMm', label: '页面高 H', min: 100, max: 500 },
    { key: 'pages', label: '页数', min: 8, max: 500 },
    { key: 'holePitchMm', label: '孔距 (mm)', min: 6, max: 30, step: 0.1 },
    { key: 'holeDiameterMm', label: '孔径 (mm)', min: 3, max: 10, step: 0.5 },
    { key: 'holeMarginMm', label: '孔边距', min: 6, max: 25, step: 0.5 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
    { key: 'safeMm', label: '安全区', min: 5, max: 25, step: 0.5 },
  ],
  accordion_manual: [
    { key: 'panelWidthMm', label: '单面宽 W', min: 50, max: 300 },
    { key: 'panelHeightMm', label: '单面高 H', min: 70, max: 450 },
    { key: 'panels', label: '面数', min: 3, max: 16 },
    { key: 'paperThicknessMm', label: '纸厚 (mm)', min: 0.08, max: 0.5, step: 0.01 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
    { key: 'safeMm', label: '安全区', min: 2, max: 15, step: 0.5 },
  ],
  single_sheet_manual: [
    { key: 'widthMm', label: '单张宽 W', min: 100, max: 900 },
    { key: 'heightMm', label: '单张高 H', min: 100, max: 700 },
    { key: 'columns', label: '版面列数', min: 1, max: 6 },
    { key: 'rows', label: '版面行数', min: 1, max: 6 },
    { key: 'paperThicknessMm', label: '纸厚 (mm)', min: 0.08, max: 0.5, step: 0.01 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
    { key: 'safeMm', label: '安全区', min: 2, max: 20, step: 0.5 },
  ],
  booklet_cover: [
    { key: 'pageWidthMm', label: '页面宽 W', min: 80, max: 350 },
    { key: 'pageHeightMm', label: '页面高 H', min: 100, max: 450 },
    { key: 'flapWidthMm', label: '勒口宽', min: 30, max: 160 },
    { key: 'pages', label: '页数 (4倍数)', min: 8, max: 128, step: 4 },
    { key: 'paperThicknessMm', label: '纸厚 (mm)', min: 0.08, max: 0.4, step: 0.01 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
    { key: 'safeMm', label: '安全区', min: 3, max: 20, step: 0.5 },
  ],
}

const COMMERCIAL_FIELDS: Partial<Record<V2TemplateId, ExtraField[]>> = {
  label: [
    { key: 'widthMm', label: '标签宽 W', min: 15, max: 300 },
    { key: 'heightMm', label: '标签高 H', min: 10, max: 300 },
    { key: 'radiusMm', label: '圆角 (mm)', min: 0, max: 30, step: 0.5 },
    { key: 'peelTabMm', label: '易撕边', min: 0, max: 20, step: 0.5 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 6, step: 0.5 },
    { key: 'safeMm', label: '安全区', min: 1.5, max: 12, step: 0.5 },
  ],
  sticker_sheet: [
    { key: 'sheetWidthMm', label: '版面宽 W', min: 80, max: 700 },
    { key: 'sheetHeightMm', label: '版面高 H', min: 80, max: 1000 },
    { key: 'stickerWidthMm', label: '单枚宽', min: 12, max: 250 },
    { key: 'stickerHeightMm', label: '单枚高', min: 12, max: 250 },
    { key: 'marginMm', label: '边距 (mm)', min: 4, max: 40 },
    { key: 'gapMm', label: '间距 (mm)', min: 2, max: 30, step: 0.5 },
    { key: 'radiusMm', label: '圆角 (mm)', min: 0, max: 30, step: 0.5 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 6, step: 0.5 },
    { key: 'safeMm', label: '安全区', min: 1.5, max: 12, step: 0.5 },
  ],
  envelope: [
    { key: 'widthMm', label: '信封宽 W', min: 90, max: 450 },
    { key: 'heightMm', label: '信封高 H', min: 60, max: 350 },
    { key: 'flapHeightMm', label: '封舌高', min: 25, max: 100 },
    { key: 'sideFlapMm', label: '侧舌宽', min: 10, max: 45 },
    { key: 'bottomFlapMm', label: '底舌高', min: 20, max: 90 },
    { key: 'windowWidthMm', label: '窗宽 (0无)', min: 0, max: 400 },
    { key: 'windowHeightMm', label: '窗高 (0无)', min: 0, max: 300 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
    { key: 'safeMm', label: '安全区', min: 3, max: 20, step: 0.5 },
  ],
  business_card: [
    { key: 'widthMm', label: '名片宽 W', min: 50, max: 120 },
    { key: 'heightMm', label: '名片高 H', min: 30, max: 100 },
    { key: 'radiusMm', label: '圆角 (mm)', min: 0, max: 12, step: 0.5 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 6, step: 0.5 },
    { key: 'safeMm', label: '安全区', min: 2, max: 10, step: 0.5 },
  ],
  flyer: [
    { key: 'widthMm', label: '宣传单宽 W', min: 80, max: 600 },
    { key: 'heightMm', label: '宣传单高 H', min: 100, max: 900 },
    { key: 'columns', label: '版面列数', min: 1, max: 6 },
    { key: 'paperThicknessMm', label: '纸厚 (mm)', min: 0.08, max: 0.5, step: 0.01 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
    { key: 'safeMm', label: '安全区', min: 3, max: 25, step: 0.5 },
  ],
  postcard: [
    { key: 'widthMm', label: '明信片宽 W', min: 90, max: 250 },
    { key: 'heightMm', label: '明信片高 H', min: 60, max: 200 },
    { key: 'radiusMm', label: '圆角 (mm)', min: 0, max: 15, step: 0.5 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 8, step: 0.5 },
    { key: 'safeMm', label: '安全区', min: 3, max: 15, step: 0.5 },
  ],
  wrapping_paper: [
    { key: 'widthMm', label: '包装纸宽 W', min: 200, max: 1200 },
    { key: 'heightMm', label: '包装纸高 H', min: 200, max: 1500 },
    { key: 'repeatWidthMm', label: '循环宽', min: 25, max: 1200 },
    { key: 'repeatHeightMm', label: '循环高', min: 25, max: 1500 },
    { key: 'paperThicknessMm', label: '纸厚 (mm)', min: 0.05, max: 0.3, step: 0.01 },
    { key: 'bleedMm', label: '出血 (mm)', min: 0, max: 10, step: 0.5 },
    { key: 'safeMm', label: '安全区', min: 3, max: 30, step: 0.5 },
  ],
}

export function BoxTool() {
  const [category, setCategory] = useState<'all' | 'favorites' | DielineCategory>('all')
  const [search, setSearch] = useState('')
  const [template, setTemplate] = useState<V2TemplateId>('tuck_end')
  const [paramsByTemplate, setParamsByTemplate] =
    useState<DielineParamsByTemplate>(defaultParamsByTemplate)
  const [rigidPart, setRigidPart] = useState<'lid' | 'base'>('lid')

  const params = paramsByTemplate[template]
  const numParam = useCallback(
    (key: string, fallback = 0) =>
      typeof params[key] === 'number' ? (params[key] as number) : fallback,
    [params],
  )
  const strParam = useCallback(
    (key: string, fallback: string) =>
      typeof params[key] === 'string' ? (params[key] as string) : fallback,
    [params],
  )
  const boolParam = (key: string, fallback = false) =>
    typeof params[key] === 'boolean' ? (params[key] as boolean) : fallback
  function setParam(key: string, value: DielineParamValue) {
    setParamsByTemplate((prev) => ({
      ...prev,
      [template]: { ...prev[template], [key]: value },
    }))
  }
  const setNumParam = (key: string) => (value: number) => setParam(key, value)

  // Aliases keep each template's fields bound to its own parameter bucket.
  const lengthMm = numParam('lengthMm')
  const widthMm = numParam('widthMm')
  const heightMm = numParam('heightMm')
  const thicknessMm = numParam('thicknessMm')
  const setLengthMm = setNumParam('lengthMm')
  const setWidthMm = setNumParam('widthMm')
  const setHeightMm = setNumParam('heightMm')
  const setThicknessMm = setNumParam('thicknessMm')

  const rigidLengthMm = numParam('lengthMm')
  const rigidWidthMm = numParam('widthMm')
  const rigidHeightMm = numParam('heightMm')
  const setRigidLengthMm = setNumParam('lengthMm')
  const setRigidWidthMm = setNumParam('widthMm')
  const setRigidHeightMm = setNumParam('heightMm')
  const boardThicknessMm = numParam('boardThicknessMm', 2)
  const setBoardThicknessMm = setNumParam('boardThicknessMm')
  const turnInMm = template === 'board' ? numParam('wrapMm', 15) : numParam('turnInMm', 15)
  const setTurnInMm = setNumParam(template === 'board' ? 'wrapMm' : 'turnInMm')
  const rigidBleedMm = numParam('bleedMm', 3)
  const setRigidBleedMm = setNumParam('bleedMm')

  const cardWidthMm = numParam('widthMm')
  const cardHeightMm = numParam('heightMm')
  const cardRadiusMm = numParam('radiusMm')
  const cardBleedMm = numParam('bleedMm', 3)
  const cardSafeMm = numParam('safeMm', 3)
  const setCardWidthMm = setNumParam('widthMm')
  const setCardHeightMm = setNumParam('heightMm')
  const setCardRadiusMm = setNumParam('radiusMm')
  const setCardBleedMm = setNumParam('bleedMm')
  const setCardSafeMm = setNumParam('safeMm')

  const v2L = numParam('lengthMm')
  const v2W = numParam('widthMm')
  const v2H = numParam('heightMm')
  const v2Clearance = numParam('clearanceMm', 1.5)
  const v2Flap = numParam('flapWidthMm', 45)
  const v2HasMagnet = boolParam('hasMagnet', true)
  const v2ThumbNotch = boolParam('thumbNotch', true)
  const fluteThicknessMm = numParam('fluteThicknessMm', 3)
  const glueFlapMm = numParam('overlapMm', 35)
  const slotWidthMm = numParam('slotWidthMm', 6)
  const setV2L = setNumParam('lengthMm')
  const setV2W = setNumParam('widthMm')
  const setV2H = setNumParam('heightMm')
  const setV2Clearance = setNumParam('clearanceMm')
  const setV2Flap = setNumParam('flapWidthMm')
  const setV2HasMagnet = (value: boolean) => setParam('hasMagnet', value)
  const setV2ThumbNotch = (value: boolean) => setParam('thumbNotch', value)
  const setFluteThicknessMm = setNumParam('fluteThicknessMm')
  const setGlueFlapMm = setNumParam('overlapMm')
  const setSlotWidthMm = setNumParam('slotWidthMm')

  const boardW = numParam('widthMm')
  const boardH = numParam('heightMm')
  const boardFold = strParam('foldType', 'quad_fold') as BoardFoldType
  const boardCoreGapMm = numParam('coreGapMm', 3)
  const punchW = numParam('sheetWidthMm')
  const punchH = numParam('sheetHeightMm')
  const punchMargin = numParam('marginMm', 12)
  const tokenShape = strParam('tokenShape', 'circle') as TokenShape
  const tokenSize = numParam('tokenSizeMm')
  const tokenGap = numParam('gapMm', 3)
  const nickCount = numParam('nickCount', 2)
  const divW = numParam('widthMm')
  const divH = numParam('bodyHeightMm')
  const divTabH = numParam('tabHeightMm', 12)
  const divTabW = numParam('tabWidthMm', 30)
  const divTabPos = strParam('tabPosition', 'left') as 'left' | 'center' | 'right'
  const setBoardW = setNumParam('widthMm')
  const setBoardH = setNumParam('heightMm')
  const setBoardFold = (value: BoardFoldType) => setParam('foldType', value)
  const setBoardCoreGapMm = setNumParam('coreGapMm')
  const setPunchW = setNumParam('sheetWidthMm')
  const setPunchH = setNumParam('sheetHeightMm')
  const setPunchMargin = setNumParam('marginMm')
  const setTokenShape = (value: TokenShape) => setParam('tokenShape', value)
  const setTokenSize = setNumParam('tokenSizeMm')
  const setTokenGap = setNumParam('gapMm')
  const setNickCount = setNumParam('nickCount')
  const setDivW = setNumParam('widthMm')
  const setDivH = setNumParam('bodyHeightMm')
  const setDivTabH = setNumParam('tabHeightMm')
  const setDivTabW = setNumParam('tabWidthMm')
  const setDivTabPos = (value: 'left' | 'center' | 'right') => setParam('tabPosition', value)

  const leafW = numParam('pageWidthMm')
  const leafH = numParam('pageHeightMm')
  const leafFold = strParam('foldType', 'tri_roll') as LeafletFoldType
  const leafPages = numParam('pages', 12)
  const paperT = numParam('paperThicknessMm', 0.12)
  const bandW = numParam('bandWidthMm')
  const bandOverlap = numParam('overlapMm', 20)
  const tagW = numParam('widthMm')
  const tagH = numParam('heightMm')
  const tagHoleD = numParam('holeDiameterMm', 4)
  const tagHoleTop = numParam('holeOffsetMm', 10)
  const tagFolded = boolParam('folded')
  const setLeafW = setNumParam('pageWidthMm')
  const setLeafH = setNumParam('pageHeightMm')
  const setLeafFold = (value: LeafletFoldType) => setParam('foldType', value)
  const setLeafPages = setNumParam('pages')
  const setPaperT = setNumParam('paperThicknessMm')
  const setBandW = setNumParam('bandWidthMm')
  const setBandOverlap = setNumParam('overlapMm')
  const setTagW = setNumParam('widthMm')
  const setTagH = setNumParam('heightMm')
  const setTagHoleD = setNumParam('holeDiameterMm')
  const setTagHoleTop = setNumParam('holeOffsetMm')
  const setTagFolded = (value: boolean) => setParam('folded', value)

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
  const [faceArtworkUrls, setFaceArtworkUrls] = useState<FaceArtworkUrls>({})
  const [faceArtworkNames, setFaceArtworkNames] = useState<FaceArtworkNames>({})
  const [faceArtworkSettings, setFaceArtworkSettings] =
    useState<FaceArtworkSettingsBySlot>({})
  const [selectedFaceSlot, setSelectedFaceSlot] =
    useState<FaceArtworkSlot>('front')
  const [activeFaceSide, setActiveFaceSide] = useState<FaceArtworkSide>('outer')

  const [favorites, setFavorites] = useState<V2TemplateId[]>([])
  const [customMaterials, setCustomMaterials] = useState<DielineMaterial[]>([])
  const [materialByTemplate, setMaterialByTemplate] = useState<MaterialByTemplate>({})
  const [materialMsg, setMaterialMsg] = useState<string | null>(null)
  const [customMaterialName, setCustomMaterialName] = useState('')
  const [customMaterialCategory, setCustomMaterialCategory] = useState('自定义')
  const [customMaterialGsm, setCustomMaterialGsm] = useState(300)
  const [customMaterialThickness, setCustomMaterialThickness] = useState(0.4)
  const [projects, setProjects] = useState<DielineProject[]>([])
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null)
  const [projectName, setProjectName] = useState('')
  const [projectNotes, setProjectNotes] = useState('')
  const [componentName, setComponentName] = useState('')
  const [componentGameName, setComponentGameName] = useState('')
  const [componentQuantity, setComponentQuantity] = useState(1)
  const [componentNotes, setComponentNotes] = useState('')
  const [projectMsg, setProjectMsg] = useState<string | null>(null)
  const [projectExporting, setProjectExporting] = useState(false)
  const [projectDbStatus, setProjectDbStatus] = useState('正在连接 ERP 数据库…')
  const [projectDbMigrated, setProjectDbMigrated] = useState(false)
  const [projectDbAdmin, setProjectDbAdmin] = useState(false)
  const [projectSyncing, setProjectSyncing] = useState(false)
  const [projectOrderSearch, setProjectOrderSearch] = useState('')
  const [projectOrderResults, setProjectOrderResults] = useState<DielineProjectOrder[]>([])
  const [pendingProjectOrder, setPendingProjectOrder] = useState<DielineProjectOrder | null>(null)
  const [projectOrderSearching, setProjectOrderSearching] = useState(false)
  const [orderArtworkFiles, setOrderArtworkFiles] = useState<
    Array<OrderArtworkFileLike & { sizeBytes: number; productName: string | null; componentLabel: string | null }>
  >([])
  const [orderArtworkSource, setOrderArtworkSource] = useState('')
  const [orderArtworkLoading, setOrderArtworkLoading] = useState(false)
  const [calibrationProfiles, setCalibrationProfiles] = useState<DielineCalibrationProfile[]>([])
  const [activeCalibrationId, setActiveCalibrationId] = useState(BUILTIN_CALIBRATION_PROFILE.id)
  const [calibrationMsg, setCalibrationMsg] = useState<string | null>(null)
  const [presets, setPresets] = useState<DielineUserPreset[]>([])
  const [presetName, setPresetName] = useState('')
  const [presetMsg, setPresetMsg] = useState<string | null>(null)
  const [presetSearch, setPresetSearch] = useState('')
  const [presetSort, setPresetSort] = useState<'updated' | 'name' | 'template'>('updated')
  const [renamingPresetId, setRenamingPresetId] = useState<string | null>(null)
  const [renamingPresetName, setRenamingPresetName] = useState('')

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const animationRef = useRef<number | null>(null)
  const presetImportRef = useRef<HTMLInputElement>(null)
  const projectImportRef = useRef<HTMLInputElement>(null)
  const calibrationImportRef = useRef<HTMLInputElement>(null)
  const hydratedRef = useRef(false)
  const projectsRef = useRef<DielineProject[]>([])
  const projectSyncQueueRef = useRef<Promise<void>>(Promise.resolve())

  useEffect(() => {
    try {
      const loadedPresets = parseUserPresets(localStorage.getItem(USER_PRESETS_STORAGE_KEY))
      const loadedProjects = parseDielineProjects(
        localStorage.getItem(DIELINE_PROJECTS_STORAGE_KEY),
      )
      const loadedCalibrationProfiles = parseCalibrationProfiles(
        localStorage.getItem(DIELINE_CALIBRATION_STORAGE_KEY),
      )
      const loadedCalibrationId =
        localStorage.getItem(`${DIELINE_CALIBRATION_STORAGE_KEY}-active`) ??
        BUILTIN_CALIBRATION_PROFILE.id
      const saved =
        parseSavedToolState(localStorage.getItem(TOOL_STATE_STORAGE_KEY)) ??
        parseSavedToolState(localStorage.getItem(LEGACY_TOOL_STATE_STORAGE_KEY))
      startTransition(() => {
        setPresets(loadedPresets)
        setCalibrationProfiles(loadedCalibrationProfiles)
        setActiveCalibrationId(
          loadedCalibrationProfiles.some((profile) => profile.id === loadedCalibrationId)
            ? loadedCalibrationId
            : BUILTIN_CALIBRATION_PROFILE.id,
        )
        setProjects(loadedProjects)
        if (loadedProjects[0]) {
          setActiveProjectId(loadedProjects[0].id)
          setProjectName(loadedProjects[0].name)
          setProjectNotes(loadedProjects[0].notes)
        }
        if (saved) {
          setTemplate(saved.templateId)
          setParamsByTemplate(saved.paramsByTemplate)
          setLayers(saved.layers)
          setPdfMode(saved.pdfMode)
          setCategory(saved.category)
          setSearch(saved.search)
          setFavorites(saved.favorites)
          setCustomMaterials(saved.customMaterials)
          setMaterialByTemplate(saved.materialByTemplate)
        }
      })
    } catch {
      /* 忽略 */
    } finally {
      hydratedRef.current = true
    }
  }, [])

  // AI 总控刀线生成跳转预填：?template=card&widthMm=63&heightMm=88…（覆盖本地保存状态一次）
  useEffect(() => {
    try {
      const sp = new URLSearchParams(window.location.search)
      const t = sp.get('template')
      if (!t || !DIELINE_CATALOG.some((c) => c.id === t)) return
      const raw: Record<string, number | string | boolean> = {}
      sp.forEach((v, k) => {
        if (k === 'template') return
        const n = Number(v)
        raw[k] = v !== '' && Number.isFinite(n) ? n : v
      })
      const tid = t as V2TemplateId
      startTransition(() => {
        setTemplate(tid)
        setParamsByTemplate((prev) => ({
          ...prev,
          [tid]: sanitizeTemplateParams(tid, { ...prev[tid], ...raw }),
        }))
      })
    } catch {
      /* URL 参数不合法则忽略 */
    }
    // 仅挂载时读一次
  }, [])

  useEffect(() => {
    projectsRef.current = projects
  }, [projects])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const response = await fetch('/api/dieline-projects', { cache: 'no-store' })
        const data = (await response.json()) as {
          ok?: boolean
          projects?: DielineProject[]
          migrated?: boolean
          isAdmin?: boolean
          error?: string
        }
        if (cancelled) return
        if (!response.ok || !data.ok) throw new Error(data.error || '数据库项目读取失败')
        setProjectDbAdmin(Boolean(data.isAdmin))
        setProjectDbMigrated(Boolean(data.migrated))
        if (!data.migrated) {
          setProjectDbStatus('数据库迁移 0041 尚未部署，当前仅浏览器本地保存')
          return
        }
        const merged = mergeDatabaseProjects(projectsRef.current, data.projects ?? [])
        projectsRef.current = merged
        setProjects(merged)
        try {
          localStorage.setItem(DIELINE_PROJECTS_STORAGE_KEY, JSON.stringify(merged))
        } catch {
          /* 忽略 */
        }
        const localOnly = merged.filter((project) => !project.dbRevision).length
        setProjectDbStatus(
          `已连接 ERP 数据库：${data.projects?.length ?? 0} 个数据库项目${localOnly ? `，${localOnly} 个本地项目待上传` : ''}`,
        )
      } catch (error) {
        if (!cancelled) {
          setProjectDbStatus(
            `ERP 数据库暂不可用，继续本地保存：${error instanceof Error ? error.message : '读取失败'}`,
          )
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!hydratedRef.current) return
    try {
      localStorage.setItem(
        TOOL_STATE_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: 3,
          templateId: template,
          paramsByTemplate,
          layers,
          pdfMode,
          category,
          search,
          favorites,
          customMaterials,
          materialByTemplate,
        }),
      )
    } catch {
      /* 忽略 */
    }
  }, [template, paramsByTemplate, layers, pdfMode, category, search, favorites, customMaterials, materialByTemplate])

  const filteredCatalog = useMemo(() => {
    const q = search.trim().toLowerCase()
    return DIELINE_CATALOG.filter((item) => {
      if (category === 'favorites' && !favorites.includes(item.id)) return false
      if (category !== 'all' && category !== 'favorites' && item.category !== category) return false
      if (!q) return true
      return (
        item.nameZh.toLowerCase().includes(q) ||
        item.nameEn.toLowerCase().includes(q) ||
        item.summary.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q)
      )
    })
  }, [category, search, favorites])

  const currentCatalog = DIELINE_CATALOG.find((c) => c.id === template) ?? DIELINE_CATALOG[0]
  const isLegacyCarton = template === 'tuck_end' || template === 'lock_bottom' || template === 'mailer'

  const result = useMemo<{
    dieline: ReturnType<typeof buildBoxDieline> | null
    card: ReturnType<typeof buildCardDieline> | null
    rigid: ReturnType<typeof buildRigidBoxDieline> | null
    v2Doc: DielineDocument | null
    error: string
  }>(() => {
    try {
      if (template === 'card') {
        const card = buildCardDieline({
            widthMm: cardWidthMm,
            heightMm: cardHeightMm,
            radiusMm: cardRadiusMm,
            bleedMm: cardBleedMm,
            safeMm: cardSafeMm,
          })
        return {
          dieline: null,
          rigid: null,
          v2Doc: cardDielineToDocument(card),
          card,
          error: '',
        }
      }
      if (template === 'rigid') {
        const rigid = buildRigidBoxDieline({
            lengthMm: rigidLengthMm,
            widthMm: rigidWidthMm,
            heightMm: rigidHeightMm,
            boardThicknessMm,
            turnInMm,
            bleedMm: rigidBleedMm,
            clearanceMm: numParam('clearanceMm', 0.5),
          })
        return {
          dieline: null,
          card: null,
          v2Doc: rigidBoxToDocument(rigid),
          rigid,
          error: '',
        }
      }
      if (isLegacyCarton) {
        const dieline = buildBoxDieline({
            boxType: template as BoxType,
            lengthMm,
            widthMm,
            heightMm,
            thicknessMm,
            glueFlapMm: numParam('glueFlapMm', 15),
            tongueMm: numParam('tongueMm', 16),
            tuckStyle: strParam('tuckStyle', 'reverse') as TuckStyle,
          })
        return {
          card: null,
          rigid: null,
          v2Doc: boxDielineToDocument(dieline),
          dieline,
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
      } else if (template === 'auto_bottom') {
        v2Doc = buildAutoBottomDieline({
          lengthMm: numParam('lengthMm'), widthMm: numParam('widthMm'), heightMm: numParam('heightMm'),
          thicknessMm: numParam('thicknessMm'), glueFlapMm: numParam('glueFlapMm'),
          tongueMm: numParam('tongueMm'), bleedMm: numParam('bleedMm'),
        })
      } else if (template === 'telescopic') {
        v2Doc = buildTelescopicDieline({
          lengthMm: numParam('lengthMm'), widthMm: numParam('widthMm'), heightMm: numParam('heightMm'),
          lidDepthMm: numParam('lidDepthMm'), boardThicknessMm: numParam('boardThicknessMm'),
          clearanceMm: numParam('clearanceMm'), turnInMm: numParam('turnInMm'), bleedMm: numParam('bleedMm'),
        })
      } else if (template === 'fefco_0427') {
        v2Doc = buildFefco0427Dieline({
          lengthMm: numParam('lengthMm'), widthMm: numParam('widthMm'), heightMm: numParam('heightMm'),
          fluteThicknessMm: numParam('fluteThicknessMm'), tuckMm: numParam('tuckMm'), bleedMm: numParam('bleedMm'),
        })
      } else if (template === 'gable') {
        v2Doc = buildGableDieline({
          lengthMm: numParam('lengthMm'), widthMm: numParam('widthMm'), heightMm: numParam('heightMm'),
          handleHeightMm: numParam('handleHeightMm'), thicknessMm: numParam('thicknessMm'),
          glueFlapMm: numParam('glueFlapMm'), bleedMm: numParam('bleedMm'),
        })
      } else if (template === 'sleeve') {
        v2Doc = buildSleeveDieline({
          lengthMm: numParam('lengthMm'), widthMm: numParam('widthMm'), heightMm: numParam('heightMm'),
          thicknessMm: numParam('thicknessMm'), glueFlapMm: numParam('glueFlapMm'),
          clearanceMm: numParam('clearanceMm'), bleedMm: numParam('bleedMm'),
        })
      } else if (template === 'tray_sleeve') {
        v2Doc = buildTraySleeveDieline({
          lengthMm: numParam('lengthMm'), widthMm: numParam('widthMm'), heightMm: numParam('heightMm'),
          boardThicknessMm: numParam('boardThicknessMm'), clearanceMm: numParam('clearanceMm'),
          turnInMm: numParam('turnInMm'), bleedMm: numParam('bleedMm'),
        })
      } else if (template === 'hex_box' || template === 'octagon_box') {
        const build = template === 'hex_box' ? buildHexBoxDieline : buildOctagonBoxDieline
        v2Doc = build({
          sideMm: numParam('sideMm'), heightMm: numParam('heightMm'), lidHeightMm: numParam('lidHeightMm'),
          thicknessMm: numParam('thicknessMm'), glueFlapMm: numParam('glueFlapMm'),
          clearanceMm: numParam('clearanceMm'), bleedMm: numParam('bleedMm'),
        })
      } else if (template === 'tube_box') {
        v2Doc = buildTubeBoxDieline({
          diameterMm: numParam('diameterMm'), heightMm: numParam('heightMm'), lidHeightMm: numParam('lidHeightMm'),
          overlapMm: numParam('overlapMm'), thicknessMm: numParam('thicknessMm'),
          clearanceMm: numParam('clearanceMm'), bleedMm: numParam('bleedMm'),
        })
      } else if (template === 'triangle_box') {
        v2Doc = buildTriangleBoxDieline({
          sideMm: numParam('sideMm'), lengthMm: numParam('lengthMm'), thicknessMm: numParam('thicknessMm'),
          glueFlapMm: numParam('glueFlapMm'), bleedMm: numParam('bleedMm'),
        })
      } else if (template === 'player_board') {
        v2Doc = buildPlayerBoardDieline({
          widthMm: numParam('widthMm'), heightMm: numParam('heightMm'),
          boardThicknessMm: numParam('boardThicknessMm'), wrapMm: numParam('wrapMm'),
          radiusMm: numParam('radiusMm'), bleedMm: numParam('bleedMm'), safeMm: numParam('safeMm'),
        })
      } else if (template === 'standee') {
        v2Doc = buildStandeeDieline({
          widthMm: numParam('widthMm'), heightMm: numParam('heightMm'),
          tabWidthMm: numParam('tabWidthMm'), tabHeightMm: numParam('tabHeightMm'),
          thicknessMm: numParam('thicknessMm'), bleedMm: numParam('bleedMm'), safeMm: numParam('safeMm'),
        })
      } else if (template === 'standee_base') {
        v2Doc = buildStandeeBaseDieline({
          lengthMm: numParam('lengthMm'), widthMm: numParam('widthMm'),
          slotLengthMm: numParam('slotLengthMm'), boardThicknessMm: numParam('boardThicknessMm'),
          clearanceMm: numParam('clearanceMm'), radiusMm: numParam('radiusMm'), bleedMm: numParam('bleedMm'),
        })
      } else if (template === 'game_tiles') {
        v2Doc = buildGameTilesDieline({
          sheetWidthMm: numParam('sheetWidthMm'), sheetHeightMm: numParam('sheetHeightMm'),
          tileWidthMm: numParam('tileWidthMm'), tileHeightMm: numParam('tileHeightMm'),
          marginMm: numParam('marginMm'), gapMm: numParam('gapMm'), radiusMm: numParam('radiusMm'),
          bleedMm: numParam('bleedMm'), boardThicknessMm: numParam('boardThicknessMm'),
        })
      } else if (template === 'token_sheet') {
        v2Doc = buildTokenSheetDieline({
          sheetWidthMm: numParam('sheetWidthMm'), sheetHeightMm: numParam('sheetHeightMm'),
          tokenShape: strParam('tokenShape', 'circle') as AccessoryTokenShape,
          tokenSizeMm: numParam('tokenSizeMm'), targetQuantity: numParam('targetQuantity'),
          marginMm: numParam('marginMm'), gapMm: numParam('gapMm'),
          bleedMm: numParam('bleedMm'), thicknessMm: numParam('thicknessMm'),
        })
      } else if (template === 'paper_insert') {
        v2Doc = buildPaperInsertDieline({
          lengthMm: numParam('lengthMm'), widthMm: numParam('widthMm'), heightMm: numParam('heightMm'),
          dividerCols: numParam('dividerCols'), dividerRows: numParam('dividerRows'),
          glueFlapMm: numParam('glueFlapMm'), thicknessMm: numParam('thicknessMm'), bleedMm: numParam('bleedMm'),
        })
      } else if (template === 'game_map') {
        v2Doc = buildGameMapDieline({
          widthMm: numParam('widthMm'), heightMm: numParam('heightMm'),
          foldType: strParam('foldType', 'quad_fold') as GameMapFoldType,
          bleedMm: numParam('bleedMm'), safeMm: numParam('safeMm'),
          paperThicknessMm: numParam('paperThicknessMm'),
        })
      } else if (template === 'score_pad') {
        v2Doc = buildScorePadDieline({
          widthMm: numParam('widthMm'), heightMm: numParam('heightMm'), pages: numParam('pages'),
          glueEdge: strParam('glueEdge', 'top') as ScorePadGlueEdge,
          glueWidthMm: numParam('glueWidthMm'), tearOffsetMm: numParam('tearOffsetMm'),
          bleedMm: numParam('bleedMm'), safeMm: numParam('safeMm'),
        })
      } else if (template === 'perfect_bound') {
        v2Doc = buildPerfectBoundDieline({
          pageWidthMm: numParam('pageWidthMm'), pageHeightMm: numParam('pageHeightMm'),
          pages: numParam('pages'), paperThicknessMm: numParam('paperThicknessMm'),
          spineWidthMm: numParam('spineWidthMm'), hingeMm: numParam('hingeMm'),
          bleedMm: numParam('bleedMm'), safeMm: numParam('safeMm'),
        })
      } else if (template === 'hardcover_case') {
        v2Doc = buildHardcoverCaseDieline({
          trimWidthMm: numParam('trimWidthMm'), trimHeightMm: numParam('trimHeightMm'),
          spineWidthMm: numParam('spineWidthMm'), boardThicknessMm: numParam('boardThicknessMm'),
          squareMm: numParam('squareMm'), hingeGapMm: numParam('hingeGapMm'),
          turnInMm: numParam('turnInMm'), bleedMm: numParam('bleedMm'),
        })
      } else if (template === 'dust_jacket') {
        v2Doc = buildDustJacketDieline({
          bookWidthMm: numParam('bookWidthMm'), bookHeightMm: numParam('bookHeightMm'),
          spineWidthMm: numParam('spineWidthMm'), flapWidthMm: numParam('flapWidthMm'),
          bleedMm: numParam('bleedMm'), safeMm: numParam('safeMm'),
        })
      } else if (template === 'spiral_book') {
        v2Doc = buildSpiralBookDieline({
          pageWidthMm: numParam('pageWidthMm'), pageHeightMm: numParam('pageHeightMm'),
          pages: numParam('pages'), holePitchMm: numParam('holePitchMm'),
          holeDiameterMm: numParam('holeDiameterMm'), holeMarginMm: numParam('holeMarginMm'),
          bleedMm: numParam('bleedMm'), safeMm: numParam('safeMm'),
        })
      } else if (template === 'accordion_manual') {
        v2Doc = buildAccordionManualDieline({
          panelWidthMm: numParam('panelWidthMm'), panelHeightMm: numParam('panelHeightMm'),
          panels: numParam('panels'), bleedMm: numParam('bleedMm'), safeMm: numParam('safeMm'),
          paperThicknessMm: numParam('paperThicknessMm'),
        })
      } else if (template === 'single_sheet_manual') {
        v2Doc = buildSingleSheetManualDieline({
          widthMm: numParam('widthMm'), heightMm: numParam('heightMm'),
          columns: numParam('columns'), rows: numParam('rows'),
          bleedMm: numParam('bleedMm'), safeMm: numParam('safeMm'),
          paperThicknessMm: numParam('paperThicknessMm'),
        })
      } else if (template === 'booklet_cover') {
        v2Doc = buildBookletCoverDieline({
          pageWidthMm: numParam('pageWidthMm'), pageHeightMm: numParam('pageHeightMm'),
          flapWidthMm: numParam('flapWidthMm'), pages: numParam('pages'),
          paperThicknessMm: numParam('paperThicknessMm'),
          bleedMm: numParam('bleedMm'), safeMm: numParam('safeMm'),
        })
      } else if (template === 'label') {
        v2Doc = buildLabelDieline({
          widthMm: numParam('widthMm'), heightMm: numParam('heightMm'),
          radiusMm: numParam('radiusMm'), bleedMm: numParam('bleedMm'),
          safeMm: numParam('safeMm'), peelTabMm: numParam('peelTabMm'),
        })
      } else if (template === 'sticker_sheet') {
        v2Doc = buildStickerSheetDieline({
          sheetWidthMm: numParam('sheetWidthMm'), sheetHeightMm: numParam('sheetHeightMm'),
          stickerWidthMm: numParam('stickerWidthMm'), stickerHeightMm: numParam('stickerHeightMm'),
          shape: strParam('stickerShape', 'circle') as StickerShape,
          marginMm: numParam('marginMm'), gapMm: numParam('gapMm'),
          radiusMm: numParam('radiusMm'), bleedMm: numParam('bleedMm'), safeMm: numParam('safeMm'),
        })
      } else if (template === 'envelope') {
        v2Doc = buildEnvelopeDieline({
          widthMm: numParam('widthMm'), heightMm: numParam('heightMm'),
          flapHeightMm: numParam('flapHeightMm'), sideFlapMm: numParam('sideFlapMm'),
          bottomFlapMm: numParam('bottomFlapMm'), windowWidthMm: numParam('windowWidthMm'),
          windowHeightMm: numParam('windowHeightMm'), bleedMm: numParam('bleedMm'), safeMm: numParam('safeMm'),
        })
      } else if (template === 'business_card') {
        v2Doc = buildBusinessCardDieline({
          widthMm: numParam('widthMm'), heightMm: numParam('heightMm'),
          radiusMm: numParam('radiusMm'), bleedMm: numParam('bleedMm'), safeMm: numParam('safeMm'),
        })
      } else if (template === 'flyer') {
        v2Doc = buildFlyerDieline({
          widthMm: numParam('widthMm'), heightMm: numParam('heightMm'),
          columns: numParam('columns'), bleedMm: numParam('bleedMm'),
          safeMm: numParam('safeMm'), paperThicknessMm: numParam('paperThicknessMm'),
        })
      } else if (template === 'postcard') {
        v2Doc = buildPostcardDieline({
          widthMm: numParam('widthMm'), heightMm: numParam('heightMm'),
          radiusMm: numParam('radiusMm'), bleedMm: numParam('bleedMm'), safeMm: numParam('safeMm'),
        })
      } else if (template === 'wrapping_paper') {
        v2Doc = buildWrappingPaperDieline({
          widthMm: numParam('widthMm'), heightMm: numParam('heightMm'),
          repeatWidthMm: numParam('repeatWidthMm'), repeatHeightMm: numParam('repeatHeightMm'),
          bleedMm: numParam('bleedMm'), safeMm: numParam('safeMm'),
          paperThicknessMm: numParam('paperThicknessMm'),
        })
      } else if (template === 'board') {
        v2Doc = buildBoardDieline({
          widthMm: boardW,
          heightMm: boardH,
          foldType: boardFold,
          boardThicknessMm,
          wrapMm: turnInMm,
          bleedMm: rigidBleedMm,
          coreGapMm: boardCoreGapMm,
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
    boardCoreGapMm,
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
    numParam,
    strParam,
  ])

  const { dieline, card, rigid, v2Doc } = result
  const activeSheetIdx = v2Doc ? Math.min(sheetIndex, Math.max(0, v2Doc.sheets.length - 1)) : 0

  const svg = useMemo(
    () => (v2Doc ? sheetToSvg(v2Doc, activeSheetIdx, layers) : ''),
    [v2Doc, activeSheetIdx, layers],
  )
  const preflight = useMemo(
    () => (v2Doc ? dielinePdfPreflight(v2Doc, pdfMode, layers) : []),
    [v2Doc, pdfMode, layers],
  )

  const fileBase = v2Doc?.fileBase ?? 'dieline'
  const warnings = v2Doc?.warnings ?? []
  const hasPreview = Boolean(v2Doc)
  const faceSlots = faceArtworkSlotsForTemplate(template)
  const primaryFaceSlot = primaryFaceArtworkSlot(template)
  const effectiveFaceSlot = faceSlots.includes(selectedFaceSlot)
    ? selectedFaceSlot
    : primaryFaceSlot
  const effectiveFaceKey = faceArtworkKey(effectiveFaceSlot, activeFaceSide)
  const artworkSideCounts = countUploadedArtworkSides(faceArtworkUrls, faceSlots)
  const artworkUrl =
    faceArtworkUrls[primaryFaceSlot] ??
    faceSlots.map((slot) => faceArtworkUrls[slot]).find(Boolean) ??
    null
  const selectedFaceSettings =
    faceArtworkSettings[effectiveFaceKey] ?? DEFAULT_FACE_ARTWORK_SETTINGS

  useEffect(
    () => () => {
      if (animationRef.current) cancelAnimationFrame(animationRef.current)
    },
    [],
  )

  function revokeUrlIfUnused(
    urls: FaceArtworkUrls,
    targetUrl: string | undefined,
    omitKey: FaceArtworkKey,
  ) {
    if (!targetUrl) return
    const stillUsed = Object.entries(urls).some(([k, v]) => k !== omitKey && v === targetUrl)
    if (!stillUsed) URL.revokeObjectURL(targetUrl)
  }

  function setFaceArtwork(
    slot: FaceArtworkSlot,
    file: File,
    side: FaceArtworkSide = activeFaceSide,
  ) {
    const key = faceArtworkKey(slot, side)
    const previous = faceArtworkUrls[key]
    revokeUrlIfUnused(faceArtworkUrls, previous, key)
    const nextUrl = URL.createObjectURL(file)
    setFaceArtworkUrls((current) => ({
      ...current,
      [key]: nextUrl,
    }))
    setFaceArtworkNames((current) => ({ ...current, [key]: file.name }))
    setSelectedFaceSlot(slot)
  }

  function clearFaceArtwork(
    slot: FaceArtworkSlot,
    side: FaceArtworkSide = activeFaceSide,
  ) {
    const key = faceArtworkKey(slot, side)
    const previous = faceArtworkUrls[key]
    revokeUrlIfUnused(faceArtworkUrls, previous, key)
    setFaceArtworkUrls((current) => {
      const next = { ...current }
      delete next[key]
      return next
    })
    setFaceArtworkNames((current) => {
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  function clearSideFaceArtwork(side: FaceArtworkSide) {
    const nextUrls: FaceArtworkUrls = { ...faceArtworkUrls }
    const nextNames: FaceArtworkNames = { ...faceArtworkNames }
    const removedUrls: string[] = []
    faceSlots.forEach((slot) => {
      const key = faceArtworkKey(slot, side)
      if (nextUrls[key]) {
        removedUrls.push(nextUrls[key] as string)
        delete nextUrls[key]
      }
      delete nextNames[key]
    })
    const remaining = new Set(Object.values(nextUrls))
    new Set(removedUrls).forEach((u) => {
      if (!remaining.has(u)) URL.revokeObjectURL(u)
    })
    setFaceArtworkUrls(nextUrls)
    setFaceArtworkNames(nextNames)
  }

  function clearAllFaceArtwork() {
    new Set(Object.values(faceArtworkUrls)).forEach((url) => {
      if (url) URL.revokeObjectURL(url)
    })
    setFaceArtworkUrls({})
    setFaceArtworkNames({})
  }

  function copyPrimaryArtworkToAllFaces() {
    const sourceKey = faceArtworkKey(primaryFaceSlot, activeFaceSide)
    const sourceUrl = faceArtworkUrls[sourceKey]
    if (!sourceUrl) return
    const nextUrls: FaceArtworkUrls = { ...faceArtworkUrls }
    const nextNames: FaceArtworkNames = { ...faceArtworkNames }
    faceSlots.forEach((slot) => {
      const key = faceArtworkKey(slot, activeFaceSide)
      if (slot === primaryFaceSlot || nextUrls[key]) return
      nextUrls[key] = sourceUrl
      nextNames[key] =
        faceArtworkNames[sourceKey] ??
        `主面${FACE_ARTWORK_SIDE_LABELS[activeFaceSide]}图稿`
    })
    setFaceArtworkUrls(nextUrls)
    setFaceArtworkNames(nextNames)
  }

  function updateFaceSettings(patch: Partial<FaceArtworkSettings>) {
    setFaceArtworkSettings((current) => ({
      ...current,
      [effectiveFaceKey]: {
        ...(current[effectiveFaceKey] ?? DEFAULT_FACE_ARTWORK_SETTINGS),
        ...patch,
      },
    }))
  }

  function handleArtworkFile(file: File) {
    setFaceArtwork(primaryFaceSlot, file, 'outer')
  }

  function clearArtwork() {
    clearFaceArtwork(primaryFaceSlot, 'outer')
  }

  function switchTemplate(id: V2TemplateId) {
    setTemplate(id)
    setSheetIndex(0)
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
    setParamsByTemplate((prev) => ({
      ...prev,
      [template]: { ...DEFAULT_TEMPLATE_PARAMS[template] },
    }))
    setSheetIndex(0)
    setRigidPart('lid')
    setFold(1)
    setLid(0)
    setXray(false)
    setLayers(DEFAULT_LAYER_OPTIONS)
    setPdfMode('annotated')
    setShowDimensions(true)
    setShowEdges(true)
    setAutoRotate(false)
    clearAllFaceArtwork()
  }

  function downloadPdf() {
    if (!v2Doc) return
    if (
      pdfMode === 'production' &&
      activeCalibration.status !== 'production_approved' &&
      !window.confirm(
        `当前校准档案「${activeCalibration.name}」状态为“${CALIBRATION_STATUS_LABELS[activeCalibration.status]}”，尚未生产批准。仍要下载生产版 PDF 吗？`,
      )
    ) {
      return
    }
    downloadBlob(
      dielineDocToPdf(v2Doc, { mode: pdfMode, layers }),
      `${fileBase}-${pdfMode}-1to1.pdf`,
    )
  }

  function downloadSvg() {
    if (!v2Doc) return
    if (v2Doc.sheets.length > 1) {
      downloadBlob(dielineDocToSvgZip(v2Doc, layers), `${fileBase}-all-parts-svg.zip`)
    } else {
      downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), `${fileBase}.svg`)
    }
  }

  function downloadDxf() {
    if (!v2Doc) return
    if (v2Doc.sheets.length > 1) {
      downloadBlob(dielineDocToDxfZip(v2Doc, layers), `${fileBase}-all-parts-dxf.zip`)
    } else {
      downloadBlob(
        new Blob([sheetToDxf(v2Doc, activeSheetIdx, layers)], { type: 'application/dxf' }),
        `${fileBase}.dxf`,
      )
    }
  }

  const allMaterials = useMemo(
    () => [...BUILTIN_MATERIALS, ...customMaterials],
    [customMaterials],
  )
  const selectedMaterial =
    allMaterials.find((material) => material.id === materialByTemplate[template]) ?? null

  function toggleFavorite(templateId: V2TemplateId) {
    setFavorites((prev) => toggleFavoriteTemplate(prev, templateId))
  }

  function applyMaterial(materialId: string) {
    const material = allMaterials.find((item) => item.id === materialId)
    if (!material) return
    const applied = applyMaterialToParams(params, material)
    setMaterialByTemplate((prev) => ({ ...prev, [template]: material.id }))
    if (applied.compatible) {
      setParamsByTemplate((prev) => ({ ...prev, [template]: applied.params }))
      setMaterialMsg(
        `已选用「${material.name}」，建议厚度 ${material.thicknessMm}mm 已填入，可手动修改`,
      )
    } else {
      setMaterialMsg(
        `已记录「${material.name}」，但当前模板没有兼容的厚度参数，未改动结构参数`,
      )
    }
  }

  function addCustomMaterial() {
    const name = customMaterialName.trim()
    if (!name) {
      setMaterialMsg('请先填写自定义材料名称')
      return
    }
    if (customMaterials.length >= MAX_CUSTOM_MATERIALS) {
      setMaterialMsg(`自定义材料已达上限 ${MAX_CUSTOM_MATERIALS} 个`)
      return
    }
    if (!(customMaterialThickness >= 0.03 && customMaterialThickness <= 12)) {
      setMaterialMsg('材料厚度须在 0.03–12mm 之间')
      return
    }
    const material: DielineMaterial = {
      id: `custom-${Date.now()}`,
      name,
      category: customMaterialCategory.trim() || '自定义',
      gsm: customMaterialGsm > 0 ? customMaterialGsm : undefined,
      thicknessMm: customMaterialThickness,
      note: '自定义材料，厚度为建议值',
      custom: true,
    }
    setCustomMaterials((prev) => [...prev, material])
    setCustomMaterialName('')
    setMaterialMsg(`已保存自定义材料「${name}」`)
  }

  function deleteCustomMaterial(material: DielineMaterial) {
    if (!window.confirm(`确定删除自定义材料「${material.name}」吗？`)) return
    setCustomMaterials((prev) => prev.filter((item) => item.id !== material.id))
    setMaterialByTemplate((prev) =>
      Object.fromEntries(Object.entries(prev).filter(([, id]) => id !== material.id)),
    )
    setMaterialMsg(`已删除自定义材料「${material.name}」`)
  }

  const activeCalibration =
    calibrationProfiles.find((profile) => profile.id === activeCalibrationId) ??
    BUILTIN_CALIBRATION_PROFILE
  const calibrationWarnings = calibrationProfileWarnings(activeCalibration)
  const isBuiltinCalibration = activeCalibration.id === BUILTIN_CALIBRATION_PROFILE.id

  function persistCalibration(
    next: DielineCalibrationProfile[],
    nextActiveId = activeCalibrationId,
  ) {
    setCalibrationProfiles(next)
    setActiveCalibrationId(nextActiveId)
    try {
      localStorage.setItem(DIELINE_CALIBRATION_STORAGE_KEY, JSON.stringify(next))
      localStorage.setItem(`${DIELINE_CALIBRATION_STORAGE_KEY}-active`, nextActiveId)
    } catch {
      setCalibrationMsg('校准档案已保存在当前会话（浏览器本地存储受限）')
    }
  }

  function createCalibrationProfile(source = activeCalibration) {
    if (calibrationProfiles.length >= MAX_CALIBRATION_PROFILES) {
      setCalibrationMsg(`校准档案已达上限 ${MAX_CALIBRATION_PROFILES} 个，请先删除旧档案`)
      return
    }
    const now = new Date().toISOString()
    const profile: DielineCalibrationProfile = {
      ...source,
      id: `calibration-${Date.now()}`,
      name:
        source.id === BUILTIN_CALIBRATION_PROFILE.id
          ? '新工厂校准档案'
          : `${source.name} 副本`,
      status: 'preview',
      confirmedBy: '',
      confirmedAt: '',
      values: { ...source.values },
      templateOverrides: Object.fromEntries(
        Object.entries(source.templateOverrides).map(([key, values]) => [
          key,
          { ...values },
        ]),
      ),
      createdAt: now,
      updatedAt: now,
    }
    persistCalibration([profile, ...calibrationProfiles], profile.id)
    setCalibrationMsg(`已创建校准档案「${profile.name}」，请填写工厂实测值`)
  }

  function updateCalibration(patch: Partial<DielineCalibrationProfile>) {
    if (isBuiltinCalibration) return
    const updated = {
      ...activeCalibration,
      ...patch,
      updatedAt: new Date().toISOString(),
    }
    persistCalibration(
      calibrationProfiles.map((profile) =>
        profile.id === updated.id ? updated : profile,
      ),
      updated.id,
    )
  }

  function updateCalibrationValue(key: CalibrationParameterKey, value: number) {
    if (isBuiltinCalibration) return
    updateCalibration({
      values: { ...activeCalibration.values, [key]: value },
    })
  }

  function deleteCalibrationProfile() {
    if (isBuiltinCalibration) return
    if (!window.confirm(`确定删除校准档案「${activeCalibration.name}」吗？`)) return
    const next = calibrationProfiles.filter((profile) => profile.id !== activeCalibration.id)
    persistCalibration(next, next[0]?.id ?? BUILTIN_CALIBRATION_PROFILE.id)
    setCalibrationMsg(`已删除校准档案「${activeCalibration.name}」`)
  }

  function applyCalibrationCurrent() {
    const result = applyCalibrationToParams(activeCalibration, template, params)
    setParamsByTemplate((previous) => ({ ...previous, [template]: result.params }))
    setCalibrationMsg(
      result.appliedKeys.length
        ? `已把「${activeCalibration.name}」应用到${currentCatalog.nameZh}：${result.appliedKeys.length} 项参数`
        : `当前模板没有可应用的校准参数`,
    )
  }

  function applyCalibrationAll() {
    if (
      !window.confirm(
        `确定把「${activeCalibration.name}」应用到全部 46 个模板的兼容工艺参数吗？现有同名参数会被覆盖。`,
      )
    ) {
      return
    }
    const result = applyCalibrationToAllTemplates(activeCalibration, paramsByTemplate)
    setParamsByTemplate(result.paramsByTemplate)
    setCalibrationMsg(
      `已应用到 ${result.changedTemplateCount} 个模板，共 ${result.appliedParameterCount} 项参数`,
    )
  }

  function captureCalibrationCurrent() {
    if (isBuiltinCalibration) {
      setCalibrationMsg('内置预览档案只读，请先复制为工厂校准档案')
      return
    }
    const updated = captureCurrentTemplateCalibration(
      activeCalibration,
      template,
      params,
      new Date().toISOString(),
    )
    persistCalibration(
      calibrationProfiles.map((profile) =>
        profile.id === updated.id ? updated : profile,
      ),
      updated.id,
    )
    setCalibrationMsg(
      `已把${currentCatalog.nameZh}当前工艺参数存为该模板的校准覆盖值`,
    )
  }


  const activeProject = projects.find((project) => project.id === activeProjectId) ?? null
  const activeProjectSummary = activeProject ? projectComponentSummary(activeProject) : null

  function writeProjectsLocal(next: DielineProject[]) {
    projectsRef.current = next
    setProjects(next)
    try {
      localStorage.setItem(DIELINE_PROJECTS_STORAGE_KEY, JSON.stringify(next))
    } catch {
      setProjectMsg('项目已保存在当前会话（浏览器本地存储受限）')
    }
  }

  async function syncProjectToDatabase(project: DielineProject): Promise<boolean> {
    if (!projectDbMigrated) return false
    setProjectSyncing(true)
    try {
      const response = await fetch('/api/dieline-projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project }),
      })
      const data = (await response.json()) as {
        ok?: boolean
        project?: DielineProject
        error?: string
      }
      if (!response.ok || !data.ok || !data.project) {
        throw new Error(data.error || '数据库保存失败')
      }
      const saved = data.project
      const next = projectsRef.current.map((item) =>
        item.id === saved.id
          ? {
              ...item,
              dbRevision: saved.dbRevision,
              dbUpdatedAt: saved.dbUpdatedAt,
              updatedByName: saved.updatedByName,
              order: saved.order,
            }
          : item,
      )
      writeProjectsLocal(next)
      setProjectDbStatus(`已保存到 ERP 数据库：${saved.name}（版本 ${saved.dbRevision}）`)
      return true
    } catch (error) {
      setProjectDbStatus(
        `数据库保存失败，已保留本地副本：${error instanceof Error ? error.message : '未知错误'}`,
      )
      return false
    } finally {
      setProjectSyncing(false)
    }
  }

  function queueProjectSync(project: DielineProject) {
    projectSyncQueueRef.current = projectSyncQueueRef.current.then(async () => {
      const latest = projectsRef.current.find((item) => item.id === project.id) ?? project
      await syncProjectToDatabase(latest)
    })
  }

  function persistProjects(next: DielineProject[], sync = true) {
    const changed = sync ? changedProjects(projectsRef.current, next) : []
    writeProjectsLocal(next)
    for (const project of changed) queueProjectSync(project)
  }

  async function refreshProjectsFromDatabase() {
    setProjectSyncing(true)
    try {
      const response = await fetch('/api/dieline-projects', { cache: 'no-store' })
      const data = (await response.json()) as {
        ok?: boolean
        projects?: DielineProject[]
        migrated?: boolean
        isAdmin?: boolean
        error?: string
      }
      if (!response.ok || !data.ok) throw new Error(data.error || '数据库项目读取失败')
      setProjectDbAdmin(Boolean(data.isAdmin))
      setProjectDbMigrated(Boolean(data.migrated))
      if (!data.migrated) {
        setProjectDbStatus('数据库迁移 0041 尚未部署，当前仅浏览器本地保存')
        return
      }
      const merged = mergeDatabaseProjects(projectsRef.current, data.projects ?? [])
      writeProjectsLocal(merged)
      setProjectDbStatus(`已从 ERP 数据库刷新：${data.projects?.length ?? 0} 个项目`)
    } catch (error) {
      setProjectDbStatus(
        `数据库刷新失败：${error instanceof Error ? error.message : '读取失败'}`,
      )
    } finally {
      setProjectSyncing(false)
    }
  }

  async function uploadLocalProjects() {
    const localOnly = projectsRef.current.filter((project) => !project.dbRevision)
    if (!localOnly.length) {
      setProjectDbStatus('没有待上传的本地项目')
      return
    }
    let uploaded = 0
    for (const project of localOnly) {
      if (await syncProjectToDatabase(project)) uploaded += 1
    }
    setProjectDbStatus(`本地项目上传完成：成功 ${uploaded}/${localOnly.length} 个`)
  }

  function createProject(initialComponents: DielineProjectComponent[] = []): DielineProject | null {
    if (projects.length >= MAX_DIELINE_PROJECTS) {
      setProjectMsg(`项目已达上限 ${MAX_DIELINE_PROJECTS} 个，请先删除旧项目`)
      return null
    }
    const now = new Date().toISOString()
    const project: DielineProject = {
      schemaVersion: 1,
      id: `project-${Date.now()}`,
      name: projectName.trim() || '未命名桌游项目',
      notes: projectNotes.trim(),
      components: initialComponents,
      order: pendingProjectOrder ?? undefined,
      createdAt: now,
      updatedAt: now,
    }
    persistProjects([project, ...projects])
    setActiveProjectId(project.id)
    setProjectName(project.name)
    setProjectNotes(project.notes)
    setProjectMsg(`已创建项目「${project.name}」`)
    return project
  }

  async function searchProjectOrders() {
    setProjectOrderSearching(true)
    try {
      const response = await fetch(
        `/api/dieline-projects?orders=${encodeURIComponent(projectOrderSearch.trim())}`,
        { cache: 'no-store' },
      )
      const data = (await response.json()) as {
        ok?: boolean
        orders?: DielineProjectOrder[]
        error?: string
      }
      if (!response.ok || !data.ok) throw new Error(data.error || '订单搜索失败')
      setProjectOrderResults(data.orders ?? [])
      setProjectMsg(
        data.orders?.length
          ? `找到 ${data.orders.length} 个订单，请选择关联`
          : '没有找到匹配订单',
      )
    } catch (error) {
      setProjectMsg(error instanceof Error ? error.message : '订单搜索失败')
    } finally {
      setProjectOrderSearching(false)
    }
  }

  function linkProjectOrder(order: DielineProjectOrder | null) {
    setProjectOrderResults([])
    if (!activeProject) {
      setPendingProjectOrder(order)
      setProjectMsg(order ? `新项目将关联订单 ${order.code}` : '已取消新项目订单关联')
      return
    }
    const updated: DielineProject = {
      ...activeProject,
      order: order ?? undefined,
      updatedAt: new Date().toISOString(),
    }
    persistProjects(projects.map((project) => (project.id === updated.id ? updated : project)))
    setProjectMsg(
      order
        ? `项目已关联订单 ${order.code}，正在同步数据库`
        : '项目已解除订单关联，正在同步数据库',
    )
  }

  function saveProjectDetails() {
    if (!activeProject) {
      createProject()
      return
    }
    const updated: DielineProject = {
      ...activeProject,
      name: projectName.trim() || activeProject.name,
      notes: projectNotes.trim(),
      updatedAt: new Date().toISOString(),
    }
    persistProjects(projects.map((project) => (project.id === updated.id ? updated : project)))
    setProjectName(updated.name)
    setProjectNotes(updated.notes)
    setProjectMsg(`已保存项目「${updated.name}」`)
  }

  function loadProject(project: DielineProject) {
    setActiveProjectId(project.id)
    setProjectName(project.name)
    setProjectNotes(project.notes)
    setProjectMsg(`已打开项目「${project.name}」，共 ${project.components.length} 个部件`)
  }

  async function deleteProject(project: DielineProject) {
    if (!window.confirm(`确定删除项目「${project.name}」及其 ${project.components.length} 个部件吗？`)) return
    if (project.dbRevision) {
      if (!projectDbAdmin) {
        setProjectMsg('数据库项目仅管理员可删除；当前账号未删除本地副本')
        return
      }
      const response = await fetch(
        `/api/dieline-projects?id=${encodeURIComponent(project.id)}`,
        { method: 'DELETE' },
      )
      const data = (await response.json()) as { ok?: boolean; error?: string }
      if (!response.ok || !data.ok) {
        setProjectMsg(data.error || '数据库项目删除失败，本地副本已保留')
        return
      }
    }
    const next = projects.filter((item) => item.id !== project.id)
    persistProjects(next, false)
    if (activeProjectId === project.id) {
      setActiveProjectId(next[0]?.id ?? null)
      setProjectName(next[0]?.name ?? '')
      setProjectNotes(next[0]?.notes ?? '')
    }
    setProjectMsg(`已删除项目「${project.name}」`)
  }

  function duplicateProject(project: DielineProject) {
    if (projects.length >= MAX_DIELINE_PROJECTS) {
      setProjectMsg(`项目已达上限 ${MAX_DIELINE_PROJECTS} 个，请先删除旧项目`)
      return
    }
    const copy = duplicateDielineProject(
      project,
      `project-${Date.now()}`,
      new Date().toISOString(),
    )
    persistProjects([copy, ...projects])
    loadProject(copy)
  }


  async function exportProjectPack() {
    if (!activeProject) return
    if (
      activeCalibration.status !== 'production_approved' &&
      !window.confirm(
        `当前校准档案「${activeCalibration.name}」尚未生产批准。整项目包会记录该状态，仍要导出吗？`,
      )
    ) {
      return
    }
    setProjectExporting(true)
    setProjectMsg(`正在生成整项目导出包（${activeProject.components.length} 个部件）…`)
    try {
      const result = await exportDielineProjectPack(activeProject, {
        layers,
        materialNames: Object.fromEntries(
          allMaterials.map((material) => [material.id, material.name]),
        ),
        calibrationProfile: activeCalibration,
      })
      downloadBlob(result.blob, result.fileName)
      setProjectMsg(
        `整项目导出包已生成：${result.componentCount} 个部件、${result.fileCount} 个文件`,
      )
    } catch (error) {
      setProjectMsg(error instanceof Error ? error.message : '整项目导出失败')
    } finally {
      setProjectExporting(false)
    }
  }

  function setComponentOrderScope(component: DielineProjectComponent, orderComponentId: string) {
    if (!activeProject) return
    const updated: DielineProject = {
      ...activeProject,
      components: activeProject.components.map((item) =>
        item.id === component.id
          ? { ...item, orderComponentId: orderComponentId || undefined }
          : item,
      ),
      updatedAt: new Date().toISOString(),
    }
    persistProjects(projects.map((project) => (project.id === updated.id ? updated : project)))
  }

  async function saveProjectExportToOrderComponents() {
    if (!activeProject?.order) {
      setProjectMsg('请先把项目关联到订单，再保存导出文件')
      return
    }
    const mappings = activeProject.components.map((component) => ({
      component,
      orderComponentId: suggestOrderComponentId(component, activeProject.order),
    }))
    const unmapped = mappings.filter((item) => !item.orderComponentId)
    if (unmapped.length) {
      setProjectMsg(
        `以下部件尚未对应订单部件，请先在部件行选择：${unmapped.map((item) => item.component.name).join('、')}`,
      )
      return
    }
    if (
      activeCalibration.status !== 'production_approved' &&
      !window.confirm(
        `当前校准档案「${activeCalibration.name}」尚未生产批准。导出文件仍会存入订单部件，继续吗？`,
      )
    ) {
      return
    }
    if (
      !window.confirm(
        `将把 ${activeProject.components.length} 个部件的标注 PDF、生产 PDF、SVG、DXF 和 component.json 分别存入订单 ${activeProject.order.code} 对应游戏/部件的“刀模”类别。同名文件会形成新版本，内容相同不重复。继续吗？`,
      )
    ) {
      return
    }
    setProjectExporting(true)
    try {
      const result = await exportDielineProjectPack(activeProject, {
        layers,
        materialNames: Object.fromEntries(
          allMaterials.map((material) => [material.id, material.name]),
        ),
        calibrationProfile: activeCalibration,
      })
      let saved = 0
      let duplicates = 0
      for (const mapping of mappings) {
        const files = result.componentFiles.filter(
          (file) => file.componentId === mapping.component.id,
        )
        for (let start = 0; start < files.length; start += 20) {
          const form = new FormData()
          form.set('category', 'die')
          form.set('componentId', mapping.orderComponentId!)
          form.set(
            'note',
            `HaoChi 刀线项目「${activeProject.name}」导出；校准档案 ${activeCalibration.name}（${activeCalibration.status}）`,
          )
          for (const file of files.slice(start, start + 20)) {
            const prefix = [mapping.component.gameName, mapping.component.name]
              .filter(Boolean)
              .join('-')
              .replace(/[\\/:*?"<>|]/g, '-')
            const fileName = `${prefix}-${file.fileName}`
            const type = file.fileName.endsWith('.pdf')
              ? 'application/pdf'
              : file.fileName.endsWith('.svg')
                ? 'image/svg+xml'
                : file.fileName.endsWith('.dxf')
                  ? 'application/dxf'
                  : 'application/json'
            form.append('files', new File([file.content as BlobPart], fileName, { type }))
          }
          const response = await fetch(`/api/orders/${activeProject.order.id}/files`, {
            method: 'POST',
            body: form,
          })
          const data = (await response.json()) as {
            ok?: boolean
            results?: Array<{ duplicate: boolean }>
            error?: string
          }
          if (!response.ok || !data.ok) {
            throw new Error(
              `部件「${mapping.component.name}」保存失败：${data.error || '上传失败'}（此前已保存 ${saved} 个文件）`,
            )
          }
          saved += data.results?.length ?? 0
          duplicates += data.results?.filter((item) => item.duplicate).length ?? 0
        }
      }
      setProjectMsg(
        `已存入订单 ${activeProject.order.code} 对应部件：${saved} 个文件${duplicates ? `，其中 ${duplicates} 个与当前版相同未刷版本` : ''}`,
      )
    } catch (error) {
      setProjectMsg(error instanceof Error ? error.message : '保存到订单部件失败')
    } finally {
      setProjectExporting(false)
    }
  }

  function currentComponentSnapshot(id: string): DielineProjectComponent {
    return {
      id,
      name: componentName.trim() || currentCatalog.nameZh,
      gameName: componentGameName.trim(),
      templateId: template,
      params: { ...params },
      materialId: materialByTemplate[template],
      quantity: Math.max(1, Math.floor(componentQuantity) || 1),
      notes: componentNotes.trim(),
      updatedAt: new Date().toISOString(),
    }
  }

  function addCurrentComponent() {
    const component = currentComponentSnapshot(`component-${Date.now()}`)
    if (!activeProject) {
      const project = createProject([component])
      if (project) setProjectMsg(`已创建项目并加入部件「${component.name}」`)
      return
    }
    if (activeProject.components.length >= MAX_PROJECT_COMPONENTS) {
      setProjectMsg(`单个项目部件已达上限 ${MAX_PROJECT_COMPONENTS} 个`)
      return
    }
    const updated: DielineProject = {
      ...activeProject,
      components: [...activeProject.components, component],
      updatedAt: new Date().toISOString(),
    }
    persistProjects(projects.map((project) => (project.id === updated.id ? updated : project)))
    setProjectMsg(`已把「${component.name}」加入项目「${updated.name}」`)
  }

  function loadProjectComponent(component: DielineProjectComponent) {
    setTemplate(component.templateId)
    setSheetIndex(0)
    setParamsByTemplate((prev) => ({
      ...prev,
      [component.templateId]: { ...component.params },
    }))
    if (component.materialId) {
      setMaterialByTemplate((prev) => ({
        ...prev,
        [component.templateId]: component.materialId,
      }))
    }
    setComponentName(component.name)
    setComponentGameName(component.gameName)
    setComponentQuantity(component.quantity)
    setComponentNotes(component.notes)
    setProjectMsg(`已载入部件「${component.name}」到编辑器`)
  }

  async function applyOrderArtworkFile(
    file: OrderArtworkFileLike,
    slot: FaceArtworkSlot,
  ) {
    if (!isLoadableArtworkMime(file.mimeType)) {
      setProjectMsg(`图稿「${file.fileName}」是 ${file.mimeType}，当前 2D/3D 预览只支持 PNG/JPG/WebP/SVG/GIF/BMP`)
      return
    }
    setOrderArtworkLoading(true)
    try {
      const response = await fetch(`/api/order-files/${file.id}/download`, {
        cache: 'no-store',
      })
      if (!response.ok) throw new Error('读取订单图稿失败')
      const blob = await response.blob()
      setFaceArtwork(
        slot,
        new File([blob], file.fileName, { type: file.mimeType }),
        activeFaceSide,
      )
      setProjectMsg(
        `已从订单部件读取图稿「${file.fileName}」v${file.version}，用于 2D 叠加和 3D ${formatFaceArtworkLabel(slot, activeFaceSide)}`,
      )
    } catch (error) {
      setProjectMsg(error instanceof Error ? error.message : '读取订单图稿失败')
    } finally {
      setOrderArtworkLoading(false)
    }
  }

  async function loadArtworkFromOrderComponent(component: DielineProjectComponent) {
    if (!activeProject?.order) {
      setProjectMsg('请先把项目关联到订单')
      return
    }
    const orderComponentId = suggestOrderComponentId(component, activeProject.order)
    if (!orderComponentId) {
      setProjectMsg(`部件「${component.name}」尚未对应订单部件，请先选择`)
      return
    }
    loadProjectComponent(component)
    setOrderArtworkLoading(true)
    try {
      const response = await fetch(
        `/api/orders/${activeProject.order.id}/files?current=1`,
        { cache: 'no-store' },
      )
      const data = (await response.json()) as {
        ok?: boolean
        files?: Array<
          OrderArtworkFileLike & {
            sizeBytes: number
            productName: string | null
            componentLabel: string | null
          }
        >
        error?: string
      }
      if (!response.ok || !data.ok) throw new Error(data.error || '读取订单文件失败')
      const files = orderArtworkFilesForComponent(data.files ?? [], orderComponentId)
      setOrderArtworkFiles(files)
      const scope = activeProject.order.scopes.find(
        (item) => item.componentId === orderComponentId,
      )
      setOrderArtworkSource(
        `${scope?.productName ?? component.gameName ?? '未命名游戏'} / ${scope?.label ?? component.name}`,
      )
      if (files.length === 0) {
        setProjectMsg('该订单部件当前没有“图稿”类别文件')
        return
      }
      const loadable = files.filter((file) => isLoadableArtworkMime(file.mimeType))
      if (loadable.length === 1) {
        await applyOrderArtworkFile(
          loadable[0],
          primaryFaceArtworkSlot(component.templateId),
        )
      } else {
        setProjectMsg(
          `该订单部件有 ${files.length} 个当前版图稿，请在下方选择要载入的文件`,
        )
      }
    } catch (error) {
      setProjectMsg(error instanceof Error ? error.message : '读取订单图稿失败')
    } finally {
      setOrderArtworkLoading(false)
    }
  }

  function updateProjectComponent(component: DielineProjectComponent) {
    if (!activeProject) return
    const snapshot = {
      ...currentComponentSnapshot(component.id),
      name: componentName.trim() || component.name,
      gameName: componentGameName.trim(),
      quantity: Math.max(1, Math.floor(componentQuantity) || 1),
      notes: componentNotes.trim(),
    }
    const updated: DielineProject = {
      ...activeProject,
      components: activeProject.components.map((item) =>
        item.id === component.id ? snapshot : item,
      ),
      updatedAt: new Date().toISOString(),
    }
    persistProjects(projects.map((project) => (project.id === updated.id ? updated : project)))
    setProjectMsg(`已用当前编辑器参数更新部件「${snapshot.name}」`)
  }

  function removeProjectComponent(component: DielineProjectComponent) {
    if (!activeProject) return
    if (!window.confirm(`确定从项目中移除部件「${component.name}」吗？`)) return
    const updated: DielineProject = {
      ...activeProject,
      components: activeProject.components.filter((item) => item.id !== component.id),
      updatedAt: new Date().toISOString(),
    }
    persistProjects(projects.map((project) => (project.id === updated.id ? updated : project)))
    setProjectMsg(`已移除部件「${component.name}」`)
  }

  function moveComponent(component: DielineProjectComponent, direction: -1 | 1) {
    if (!activeProject) return
    const updated: DielineProject = {
      ...activeProject,
      components: moveProjectComponent(activeProject.components, component.id, direction),
      updatedAt: new Date().toISOString(),
    }
    persistProjects(projects.map((project) => (project.id === updated.id ? updated : project)))
  }


  function persistPresets(next: DielineUserPreset[]) {
    setPresets(next)
    try {
      localStorage.setItem(USER_PRESETS_STORAGE_KEY, JSON.stringify(next))
    } catch {
      setPresetMsg('预设已保存在当前会话（本地存储受限）')
    }
  }

  function duplicateUserPreset(preset: DielineUserPreset) {
    if (presets.length >= MAX_USER_PRESETS) {
      setPresetMsg(`预设已达上限 ${MAX_USER_PRESETS} 个，请先删除旧预设`)
      return
    }
    const copy = duplicatePreset(
      preset,
      presets,
      new Date().toISOString().slice(0, 10),
      `${preset.templateId}-${Date.now()}`,
    )
    persistPresets([copy, ...presets])
    setPresetMsg(`已复制预设「${preset.name}」为「${copy.name}」`)
  }

  function startRenamePreset(preset: DielineUserPreset) {
    setRenamingPresetId(preset.id)
    setRenamingPresetName(preset.name)
  }

  function confirmRenamePreset(preset: DielineUserPreset) {
    if (!renamingPresetName.trim()) {
      setPresetMsg('预设名称不能为空')
      return
    }
    const renamed = renamePreset(
      preset,
      renamingPresetName,
      presets,
      new Date().toISOString().slice(0, 10),
    )
    persistPresets(presets.map((item) => (item.id === preset.id ? renamed : item)))
    setRenamingPresetId(null)
    setPresetMsg(`预设已重命名为「${renamed.name}」`)
  }

  function updatePresetFromCurrent(preset: DielineUserPreset) {
    if (preset.templateId !== template) {
      setPresetMsg('只能用当前模板参数更新同模板预设，请先加载该预设')
      return
    }
    if (!window.confirm(`确定用当前参数覆盖预设「${preset.name}」吗？`)) return
    const updated = {
      ...preset,
      params: { ...params },
      updatedAt: new Date().toISOString().slice(0, 10),
    }
    persistPresets(presets.map((item) => (item.id === preset.id ? updated : item)))
    setPresetMsg(`已用当前参数更新预设「${preset.name}」`)
  }

  function saveUserPreset() {
    if (presets.length >= MAX_USER_PRESETS) {
      setPresetMsg(`预设已达上限 ${MAX_USER_PRESETS} 个，请先删除旧预设`)
      return
    }
    const name = uniquePresetName(presetName.trim() || `${currentCatalog.nameZh} 预设`, presets)
    const nextPreset: DielineUserPreset = {
      schemaVersion: 2,
      id: `${template}-${Date.now()}`,
      name,
      templateId: template,
      params: { ...params },
      updatedAt: new Date().toISOString().slice(0, 10),
    }
    const updated = [nextPreset, ...presets]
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
    setSheetIndex(0)
    setParamsByTemplate((prev) => ({
      ...prev,
      [preset.templateId]: presetParamsForTemplate(preset),
    }))
    setPresetMsg(`已加载预设「${preset.name}」`)
  }

  function deletePreset(id: string) {
    const preset = presets.find((item) => item.id === id)
    if (preset && !window.confirm(`确定删除预设「${preset.name}」吗？`)) return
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
                placeholder="搜索盒型/配件（如：顺插、反插、纸卡盒、STE、RTE）…"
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
              <Button
                type="button"
                size="sm"
                variant={category === 'favorites' ? 'default' : 'outline'}
                onClick={() => setCategory('favorites')}
              >
                <Star className="size-3.5" /> 收藏（{favorites.length}）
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
                const favorite = favorites.includes(item.id)
                return (
                  <div
                    key={item.id}
                    className={`relative rounded-lg border transition ${
                      active
                        ? 'border-primary bg-primary/5 ring-1 ring-primary'
                        : 'hover:border-primary/40'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => switchTemplate(item.id)}
                      className="w-full p-2.5 pr-9 text-left"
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
                    <button
                      type="button"
                      aria-label={favorite ? `取消收藏${item.nameZh}` : `收藏${item.nameZh}`}
                      title={favorite ? '取消收藏' : '收藏模板'}
                      onClick={() => toggleFavorite(item.id)}
                      className="absolute right-1.5 top-1.5 rounded-md p-1 text-muted-foreground transition hover:bg-muted hover:text-amber-500"
                    >
                      <Star className={`size-4 ${favorite ? 'fill-amber-400 text-amber-500' : ''}`} />
                    </button>
                  </div>
                )
              })}
            </div>
            {category === 'favorites' && filteredCatalog.length === 0 ? (
              <p className="rounded-lg bg-muted/60 p-3 text-xs text-muted-foreground">
                还没有收藏模板。点击任意模板右上角的星标即可收藏，刷新页面仍保留。
              </p>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center justify-between text-base">
              <span>材料库</span>
              <span className="text-xs font-normal text-muted-foreground">
                {allMaterials.length} 种 · 厚度为建议值
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-col gap-2 sm:flex-row">
              <select
                aria-label="选择材料"
                value={selectedMaterial?.id ?? ''}
                onChange={(event) => applyMaterial(event.target.value)}
                className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-sm"
              >
                <option value="">为当前模板选择材料…</option>
                {allMaterials.map((material) => (
                  <option key={material.id} value={material.id}>
                    {material.category} · {material.name} · {material.thicknessMm}mm
                  </option>
                ))}
              </select>
              {selectedMaterial?.custom ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => deleteCustomMaterial(selectedMaterial)}
                >
                  <Trash2 className="size-3.5" /> 删除自定义
                </Button>
              ) : null}
            </div>
            {selectedMaterial ? (
              <p className="rounded-lg bg-muted/60 p-2.5 text-xs leading-5 text-muted-foreground">
                当前材料：{selectedMaterial.name}
                {selectedMaterial.gsm ? ` · ${selectedMaterial.gsm}g` : ''} · 建议厚度{' '}
                {selectedMaterial.thicknessMm}mm。{selectedMaterial.note}。填入后仍可在结构参数中手动修改。
              </p>
            ) : (
              <p className="text-xs leading-5 text-muted-foreground">
                选材料后会把建议厚度填入当前模板兼容的厚度参数；每个模板分别记录，刷新页面仍保留。
              </p>
            )}
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
              <Input
                value={customMaterialName}
                onChange={(event) => setCustomMaterialName(event.target.value)}
                placeholder="自定义材料名"
              />
              <Input
                value={customMaterialCategory}
                onChange={(event) => setCustomMaterialCategory(event.target.value)}
                placeholder="分类"
              />
              <NumberField
                label="克重 g"
                value={customMaterialGsm}
                onChange={setCustomMaterialGsm}
                min={0}
                max={2000}
              />
              <NumberField
                label="厚度 mm"
                value={customMaterialThickness}
                onChange={setCustomMaterialThickness}
                min={0.03}
                max={12}
                step={0.01}
              />
            </div>
            <Button type="button" size="sm" variant="outline" onClick={addCustomMaterial}>
              <BookmarkPlus className="size-3.5" /> 保存自定义材料
            </Button>
            {materialMsg ? <p className="text-xs text-muted-foreground">{materialMsg}</p> : null}
          </CardContent>
        </Card>


        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center justify-between text-base">
              <span>项目级保存</span>
              <span className="text-xs font-normal text-muted-foreground">
                {projects.length} 个项目 · ERP 数据库 + 本地副本
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto]">
              <Input
                value={projectName}
                onChange={(event) => setProjectName(event.target.value)}
                placeholder="项目名称（如：游戏 A 全套部件）"
              />
              <Button type="button" size="sm" onClick={saveProjectDetails}>
                {activeProject ? '保存项目' : '新建项目'}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setActiveProjectId(null)
                  setProjectName('')
                  setProjectNotes('')
                  setProjectMsg('已切换到新项目草稿')
                }}
              >
                新草稿
              </Button>
            </div>
            <Input
              value={projectNotes}
              onChange={(event) => setProjectNotes(event.target.value)}
              placeholder="项目备注（客户/版本/工艺说明）"
            />
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>{projectDbStatus}</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={projectSyncing}
                onClick={refreshProjectsFromDatabase}
              >
                从数据库刷新
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={projectSyncing || !projectDbMigrated}
                onClick={uploadLocalProjects}
              >
                上传本地项目
              </Button>
            </div>
            <div className="space-y-2 rounded-md border p-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-medium">关联订单</span>
                {(activeProject?.order ?? pendingProjectOrder) ? (
                  <>
                    <span>
                      {(activeProject?.order ?? pendingProjectOrder)?.code} ·{' '}
                      {(activeProject?.order ?? pendingProjectOrder)?.customerName} ·{' '}
                      {(activeProject?.order ?? pendingProjectOrder)?.title}
                    </span>
                    <a
                      className="text-primary underline"
                      href={`/orders/${(activeProject?.order ?? pendingProjectOrder)?.id}`}
                    >
                      打开订单
                    </a>
                    <Button type="button" size="sm" variant="ghost" onClick={() => linkProjectOrder(null)}>
                      解除关联
                    </Button>
                  </>
                ) : (
                  <span className="text-muted-foreground">尚未关联</span>
                )}
              </div>
              <div className="flex gap-2">
                <Input
                  value={projectOrderSearch}
                  onChange={(event) => setProjectOrderSearch(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void searchProjectOrders()
                  }}
                  placeholder="搜索订单号 / 客户 / 游戏 / PO"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={projectOrderSearching}
                  onClick={searchProjectOrders}
                >
                  {projectOrderSearching ? '搜索中…' : '搜索订单'}
                </Button>
              </div>
              {projectOrderResults.length > 0 ? (
                <div className="max-h-40 space-y-1 overflow-y-auto">
                  {projectOrderResults.map((order) => (
                    <button
                      key={order.id}
                      type="button"
                      className="block w-full rounded border px-2 py-1.5 text-left text-xs hover:bg-muted"
                      onClick={() => linkProjectOrder(order)}
                    >
                      <span className="font-medium">{order.code}</span> · {order.customerName} ·{' '}
                      {order.title} · {order.status}
                      {order.games.length ? ` · 游戏：${order.games.join('、')}` : ''}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            {projects.length > 0 ? (
              <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
                {projects.map((project) => (
                  <Button
                    key={project.id}
                    type="button"
                    size="sm"
                    variant={project.id === activeProjectId ? 'default' : 'outline'}
                    onClick={() => loadProject(project)}
                  >
                    {project.name}（{project.components.length}）{project.dbRevision ? ` · DB v${project.dbRevision}` : ' · 本地'}{project.order ? ` · ${project.order.code}` : ''}
                  </Button>
                ))}
              </div>
            ) : (
              <p className="text-xs leading-5 text-muted-foreground">
                一个项目可保存盒、卡牌、棋板、说明书等多个部件；每个部件独立保存模板、参数、材料和数量。
              </p>
            )}
            {activeProject && activeProjectSummary ? (
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>
                  当前项目：{activeProjectSummary.componentCount} 个部件 · 总数量{' '}
                  {activeProjectSummary.totalQuantity} · {activeProjectSummary.templateCount} 种模板 ·{' '}
                  {activeProjectSummary.gameCount} 个游戏
                </span>
                <Button type="button" size="sm" variant="outline" onClick={() => duplicateProject(activeProject)}>
                  复制项目
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    downloadBlob(
                      new Blob([exportDielineProjectJson(activeProject)], {
                        type: 'application/json',
                      }),
                      `${activeProject.id}.json`,
                    )
                  }
                >
                  <Download className="size-3.5" /> 导出 JSON
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={projectExporting || activeProject.components.length === 0}
                  onClick={exportProjectPack}
                >
                  <Download className="size-3.5" />
                  {projectExporting ? '正在生成导出包…' : '导出整项目包 ZIP'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={projectExporting || !activeProject.order || activeProject.components.length === 0}
                  onClick={saveProjectExportToOrderComponents}
                >
                  保存导出到订单部件
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => deleteProject(activeProject)}>
                  <Trash2 className="size-3.5" /> 删除项目
                </Button>
              </div>
            ) : null}
            <input
              ref={projectImportRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={async (event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (!file) return
                const result = importDielineProjectJson(await file.text())
                if (!result.ok) {
                  setProjectMsg(result.error)
                  return
                }
                if (projects.length >= MAX_DIELINE_PROJECTS) {
                  setProjectMsg(`项目已达上限 ${MAX_DIELINE_PROJECTS} 个，请先删除旧项目`)
                  return
                }
                const importedBase = {
                  ...result.project,
                  dbRevision: undefined,
                  dbUpdatedAt: undefined,
                  updatedByName: undefined,
                }
                const imported = projects.some((project) => project.id === importedBase.id)
                  ? { ...importedBase, id: `project-${Date.now()}` }
                  : importedBase
                persistProjects([imported, ...projects])
                loadProject(imported)
              }}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => projectImportRef.current?.click()}
            >
              <Upload className="size-3.5" /> 导入项目 JSON
            </Button>

            <div className="border-t pt-3">
              <p className="mb-2 text-xs font-medium text-muted-foreground">
                把当前模板作为部件加入项目
              </p>
              <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                <Input
                  value={componentName}
                  onChange={(event) => setComponentName(event.target.value)}
                  placeholder={`部件名（默认 ${currentCatalog.nameZh}）`}
                />
                <>
                  <Input
                    value={componentGameName}
                    onChange={(event) => setComponentGameName(event.target.value)}
                    placeholder="游戏名（区分 A/B）"
                    list="dieline-project-order-games"
                  />
                  <datalist id="dieline-project-order-games">
                    {(activeProject?.order?.games ?? []).map((game) => (
                      <option key={game} value={game} />
                    ))}
                  </datalist>
                </>
                <NumberField
                  label="数量"
                  value={componentQuantity}
                  onChange={setComponentQuantity}
                  min={1}
                  max={100000}
                />
                <Input
                  value={componentNotes}
                  onChange={(event) => setComponentNotes(event.target.value)}
                  placeholder="部件备注"
                />
              </div>
              <Button type="button" size="sm" className="mt-2" onClick={addCurrentComponent}>
                <BookmarkPlus className="size-3.5" /> 加入当前部件
              </Button>
            </div>

            {activeProject && activeProject.components.length > 0 ? (
              <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
                {activeProject.components.map((component, index) => {
                  const catalog = DIELINE_CATALOG.find((item) => item.id === component.templateId)
                  const material = allMaterials.find((item) => item.id === component.materialId)
                  return (
                    <div key={component.id} className="rounded-lg border p-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">
                            {index + 1}. {component.name}
                            {component.gameName ? ` · ${component.gameName}` : ''}
                          </p>
                          <p className="truncate text-[11px] text-muted-foreground">
                            {catalog?.nameZh ?? component.templateId} · 数量 {component.quantity}
                            {material ? ` · ${material.name}` : ''}{typeof component.params.dieModel === 'string' && component.params.dieModel ? ` · 刀模 ${component.params.dieModel}` : ''}
                            {component.notes ? ` · ${component.notes}` : ''}
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          <Button type="button" size="sm" variant="outline" onClick={() => loadProjectComponent(component)}>
                            载入
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={orderArtworkLoading || !activeProject.order}
                            onClick={() => loadArtworkFromOrderComponent(component)}
                          >
                            读取订单图稿
                          </Button>
                          <Button type="button" size="sm" variant="outline" onClick={() => updateProjectComponent(component)}>
                            用当前参数更新
                          </Button>
                          <Button type="button" size="sm" variant="outline" disabled={index === 0} onClick={() => moveComponent(component, -1)}>
                            上移
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={index === activeProject.components.length - 1}
                            onClick={() => moveComponent(component, 1)}
                          >
                            下移
                          </Button>
                          <Button type="button" size="sm" variant="outline" onClick={() => removeProjectComponent(component)}>
                            移除
                          </Button>
                        </div>
                      </div>
                      {activeProject.order ? (
                        <label className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          订单部件
                          <select
                            className="h-8 min-w-56 rounded-md border bg-background px-2 text-xs text-foreground"
                            value={suggestOrderComponentId(component, activeProject.order) ?? ''}
                            onChange={(event) => setComponentOrderScope(component, event.target.value)}
                          >
                            <option value="">请选择对应游戏/部件</option>
                            {activeProject.order.scopes.map((scope) => (
                              <option key={scope.componentId} value={scope.componentId}>
                                {scope.productName ?? '未命名游戏'} / {scope.label}
                              </option>
                            ))}
                          </select>
                          {!suggestOrderComponentId(component, activeProject.order) ? (
                            <span className="text-destructive">未自动匹配</span>
                          ) : null}
                        </label>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            ) : null}
            {orderArtworkFiles.length > 0 ? (
              <div className="space-y-2 rounded-md border p-2">
                <p className="text-xs font-medium">订单部件图稿：{orderArtworkSource}</p>
                {orderArtworkFiles.map((file) => (
                  <div key={file.id} className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="min-w-0 flex-1 truncate">
                      {file.fileName} · v{file.version} · {(file.sizeBytes / 1024).toFixed(1)} KB
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={orderArtworkLoading || !isLoadableArtworkMime(file.mimeType)}
                      onClick={() => applyOrderArtworkFile(file, primaryFaceSlot)}
                    >
                      载入主面/2D
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={orderArtworkLoading || !isLoadableArtworkMime(file.mimeType)}
                      onClick={() => applyOrderArtworkFile(file, effectiveFaceSlot)}
                    >
                      载入当前面
                    </Button>
                    {!isLoadableArtworkMime(file.mimeType) ? (
                      <span className="text-muted-foreground">预览不支持此格式</span>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}
            {projectMsg ? <p className="text-xs text-muted-foreground">{projectMsg}</p> : null}
            <p className="text-[11px] leading-5 text-muted-foreground">
              项目保存在 ERP 数据库并保留浏览器本地副本；关联订单后，每个部件需对应订单游戏/部件，导出文件可分别存入订单文件“刀模”类别并形成版本链。
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">每面 3D 图稿（外面 / 内面）</CardTitle>
            <div className="inline-flex overflow-hidden rounded-full border">
              {(['outer', 'inner'] as const).map((side) => {
                const count = side === 'outer' ? artworkSideCounts.outer : artworkSideCounts.inner
                const active = activeFaceSide === side
                return (
                  <button
                    key={side}
                    type="button"
                    onClick={() => setActiveFaceSide(side)}
                    className={`px-3 py-1 text-xs ${
                      active
                        ? 'bg-primary font-semibold text-primary-foreground'
                        : 'text-muted-foreground hover:bg-muted'
                    }`}
                  >
                    {FACE_ARTWORK_SIDE_LABELS[side]}
                    {count > 0 ? ` (${count})` : ''}
                  </button>
                )
              })}
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-xs text-muted-foreground">
              当前模板有 {faceSlots.length} 个可贴图面，可分别设置<strong>外面</strong>与<strong>内面</strong>（旋转盒身或展开折页即可看到内面图稿）。主面外面图稿同时用于 2D 叠加检查；图稿只用于屏幕预览，不写入 PDF/SVG/DXF。
            </p>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {faceSlots.map((slot) => {
                const key = faceArtworkKey(slot, activeFaceSide)
                const url = faceArtworkUrls[key]
                const hasOuter = Boolean(faceArtworkUrls[faceArtworkKey(slot, 'outer')])
                const hasInner = Boolean(faceArtworkUrls[faceArtworkKey(slot, 'inner')])
                const selected = effectiveFaceSlot === slot
                return (
                  <div
                    key={slot}
                    className={`rounded-lg border p-2 ${selected ? 'border-primary bg-primary/5' : ''}`}
                  >
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 text-left"
                      onClick={() => setSelectedFaceSlot(slot)}
                    >
                      {url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={url} alt="" className="h-12 w-12 rounded object-cover" />
                      ) : (
                        <span className="flex h-12 w-12 items-center justify-center rounded bg-muted text-xs text-muted-foreground">
                          无图
                        </span>
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1 text-sm font-medium">
                          <span className="truncate">
                            {FACE_ARTWORK_LABELS[slot]}
                            {slot === primaryFaceSlot ? '（主面）' : ''}
                          </span>
                          {hasOuter ? (
                            <span className="shrink-0 rounded bg-emerald-500/15 px-1 text-[10px] text-emerald-700">
                              外✓
                            </span>
                          ) : null}
                          {hasInner ? (
                            <span className="shrink-0 rounded bg-sky-500/15 px-1 text-[10px] text-sky-700">
                              内✓
                            </span>
                          ) : null}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {FACE_ARTWORK_SIDE_LABELS[activeFaceSide]}：{faceArtworkNames[key] ?? '尚未上传'}
                        </span>
                      </span>
                    </button>
                    <div className="mt-2 flex gap-2">
                      <label className="inline-flex h-8 cursor-pointer items-center rounded-md border px-2 text-xs hover:bg-muted">
                        {url ? `更换${FACE_ARTWORK_SIDE_LABELS[activeFaceSide]}` : `上传${FACE_ARTWORK_SIDE_LABELS[activeFaceSide]}`}
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          className="hidden"
                          onChange={(event) => {
                            const file = event.target.files?.[0]
                            event.target.value = ''
                            if (file) setFaceArtwork(slot, file, activeFaceSide)
                          }}
                        />
                      </label>
                      {url ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-8 px-2 text-xs"
                          onClick={() => clearFaceArtwork(slot, activeFaceSide)}
                        >
                          移除
                        </Button>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>
            <div className="grid gap-2 rounded-lg bg-muted/50 p-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">
                  {formatFaceArtworkLabel(effectiveFaceSlot, activeFaceSide)}贴图方式
                </span>
                <select
                  value={selectedFaceSettings.fit}
                  onChange={(event) =>
                    updateFaceSettings({ fit: event.target.value as FaceArtworkFit })
                  }
                  className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                >
                  <option value="cover">覆盖裁切</option>
                  <option value="contain">完整放入</option>
                  <option value="stretch">拉伸填满</option>
                </select>
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">旋转</span>
                <select
                  value={selectedFaceSettings.rotation}
                  onChange={(event) =>
                    updateFaceSettings({
                      rotation: Number(event.target.value) as FaceArtworkSettings['rotation'],
                    })
                  }
                  className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                >
                  <option value={0}>0°</option>
                  <option value={90}>90°</option>
                  <option value={180}>180°</option>
                  <option value={270}>270°</option>
                </select>
              </label>
              <label className="flex items-center gap-2 pt-5 text-sm">
                <input
                  type="checkbox"
                  checked={selectedFaceSettings.flipX}
                  onChange={(event) => updateFaceSettings({ flipX: event.target.checked })}
                />
                水平翻转
              </label>
              <label className="flex items-center gap-2 pt-5 text-sm">
                <input
                  type="checkbox"
                  checked={selectedFaceSettings.flipY}
                  onChange={(event) => updateFaceSettings({ flipY: event.target.checked })}
                />
                垂直翻转
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!faceArtworkUrls[faceArtworkKey(primaryFaceSlot, activeFaceSide)]}
                onClick={copyPrimaryArtworkToAllFaces}
              >
                主面{FACE_ARTWORK_SIDE_LABELS[activeFaceSide]}复制到未设置面
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={
                  (activeFaceSide === 'outer'
                    ? artworkSideCounts.outer
                    : artworkSideCounts.inner) === 0
                }
                onClick={() => clearSideFaceArtwork(activeFaceSide)}
              >
                清除{FACE_ARTWORK_SIDE_LABELS[activeFaceSide]}图稿
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={Object.keys(faceArtworkUrls).length === 0}
                onClick={clearAllFaceArtwork}
              >
                清除全部面图稿
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">工厂校准参数</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-xs text-muted-foreground">
              把粘口、插舌、套合间隙、包边、出血、安全边距、铰链、模切间距等工艺值保存成工厂档案；可应用到当前模板或全部模板。状态未到“生产已批准”时，生产版 PDF 和整项目包会先提醒。
            </p>
            <div className="grid gap-2 md:grid-cols-2">
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">当前档案</span>
                <select value={activeCalibration.id} onChange={(event) => persistCalibration(calibrationProfiles, event.target.value)} className="h-9 w-full rounded-md border bg-background px-2 text-sm">
                  <option value={BUILTIN_CALIBRATION_PROFILE.id}>{BUILTIN_CALIBRATION_PROFILE.name}（只读）</option>
                  {calibrationProfiles.map((profile) => (
                    <option key={profile.id} value={profile.id}>{profile.name} · {CALIBRATION_STATUS_LABELS[profile.status]}</option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">批准状态</span>
                <select value={activeCalibration.status} disabled={isBuiltinCalibration} onChange={(event) => updateCalibration({ status: event.target.value as CalibrationStatus })} className="h-9 w-full rounded-md border bg-background px-2 text-sm disabled:opacity-60">
                  {Object.entries(CALIBRATION_STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label className="space-y-1 text-xs"><span className="text-muted-foreground">档案名称</span><input value={activeCalibration.name} disabled={isBuiltinCalibration} onChange={(event) => updateCalibration({ name: event.target.value })} className="h-9 w-full rounded-md border bg-background px-2 text-sm disabled:opacity-60" /></label>
              <label className="space-y-1 text-xs"><span className="text-muted-foreground">工厂 / 印厂名称</span><input value={activeCalibration.factoryName} disabled={isBuiltinCalibration} onChange={(event) => updateCalibration({ factoryName: event.target.value })} placeholder="例如：深圳纸盒厂 A" className="h-9 w-full rounded-md border bg-background px-2 text-sm disabled:opacity-60" /></label>
              <label className="space-y-1 text-xs"><span className="text-muted-foreground">确认人</span><input value={activeCalibration.confirmedBy} disabled={isBuiltinCalibration} onChange={(event) => updateCalibration({ confirmedBy: event.target.value })} className="h-9 w-full rounded-md border bg-background px-2 text-sm disabled:opacity-60" /></label>
              <label className="space-y-1 text-xs"><span className="text-muted-foreground">确认日期</span><input type="date" value={activeCalibration.confirmedAt.slice(0, 10)} disabled={isBuiltinCalibration} onChange={(event) => updateCalibration({ confirmedAt: event.target.value })} className="h-9 w-full rounded-md border bg-background px-2 text-sm disabled:opacity-60" /></label>
            </div>
            <label className="block space-y-1 text-xs"><span className="text-muted-foreground">校准备注</span><textarea value={activeCalibration.notes} disabled={isBuiltinCalibration} onChange={(event) => updateCalibration({ notes: event.target.value })} rows={2} className="w-full rounded-md border bg-background px-2 py-2 text-sm disabled:opacity-60" /></label>
            {calibrationWarnings.map((warning) => <p key={warning} className="text-xs text-amber-700 dark:text-amber-300">{warning}</p>)}
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {CALIBRATION_PARAMETERS.map((definition) => (
                <label key={definition.key} className="space-y-1 text-xs">
                  <span className="text-muted-foreground">{definition.label}（{definition.unit}）</span>
                  <input type="number" min={definition.min} max={definition.max} step={definition.step} disabled={isBuiltinCalibration} value={activeCalibration.values[definition.key] ?? definition.defaultValue} onChange={(event) => updateCalibrationValue(definition.key, Number(event.target.value))} className="h-9 w-full rounded-md border bg-background px-2 text-sm disabled:opacity-60" />
                  <span className="block text-[11px] text-muted-foreground">{definition.note}</span>
                </label>
              ))}
            </div>
            {Object.keys(activeCalibration.templateOverrides).length ? (
              <p className="text-xs text-muted-foreground">已保存模板专属覆盖：{Object.keys(activeCalibration.templateOverrides).map((id) => DIELINE_CATALOG.find((item) => item.id === id)?.nameZh ?? id).join('、')}</p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => createCalibrationProfile()}>复制为工厂档案</Button>
              <Button type="button" size="sm" onClick={applyCalibrationCurrent}>应用到当前模板</Button>
              <Button type="button" size="sm" variant="outline" onClick={applyCalibrationAll}>应用到全部模板</Button>
              <Button type="button" size="sm" variant="outline" disabled={isBuiltinCalibration} onClick={captureCalibrationCurrent}>把当前模板参数存入档案</Button>
              <Button type="button" size="sm" variant="outline" onClick={() => downloadBlob(new Blob([exportCalibrationProfileJson(activeCalibration)], { type: 'application/json;charset=utf-8' }), `${activeCalibration.name}-calibration.json`)}>导出档案 JSON</Button>
              <Button type="button" size="sm" variant="outline" onClick={() => calibrationImportRef.current?.click()}>导入档案 JSON</Button>
              <input ref={calibrationImportRef} type="file" accept="application/json,.json" className="hidden" onChange={async (event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (!file) return
                const result = importCalibrationProfileJson(await file.text())
                if (!result.ok) { setCalibrationMsg(result.error); return }
                if (calibrationProfiles.length >= MAX_CALIBRATION_PROFILES) { setCalibrationMsg(`校准档案已达上限 ${MAX_CALIBRATION_PROFILES} 个`); return }
                const now = new Date().toISOString()
                const imported = { ...result.profile, id: `calibration-${Date.now()}`, createdAt: result.profile.createdAt || now, updatedAt: now }
                persistCalibration([imported, ...calibrationProfiles], imported.id)
                setCalibrationMsg(`已导入校准档案「${imported.name}」`)
              }} />
              {!isBuiltinCalibration ? <Button type="button" size="sm" variant="ghost" onClick={deleteCalibrationProfile}>删除档案</Button> : null}
            </div>
            {calibrationMsg ? <p className="text-xs text-muted-foreground">{calibrationMsg}</p> : null}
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
              <div className="space-y-3">
                {template === 'tuck_end' ? (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-muted-foreground">卡牌盒常用规格：</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setLengthMm(66)
                        setWidthMm(22.5)
                        setHeightMm(91)
                        setThicknessMm(0.4)
                        setParam('glueFlapMm', 14)
                        setParam('tongueMm', 17.6)
                        setParam('tuckStyle', 'reverse')
                      }}
                    >
                      66×91×22.5 反插卡牌盒
                    </Button>
                    <span className="text-muted-foreground">
                      成品 66（正面宽）×91（高）×22.5（盒深），展开 191×171.2mm
                    </span>
                  </div>
                ) : null}
                {template === 'tuck_end' ? (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-muted-foreground">开口方式：</span>
                    <Button type="button" size="sm" variant={strParam('tuckStyle', 'reverse') === 'straight' ? 'default' : 'outline'} onClick={() => setParam('tuckStyle', 'straight')}>
                      顺插（开口同侧）
                    </Button>
                    <Button type="button" size="sm" variant={strParam('tuckStyle', 'reverse') !== 'straight' ? 'default' : 'outline'} onClick={() => setParam('tuckStyle', 'reverse')}>
                      反插（开口异侧）
                    </Button>
                    <span className="text-muted-foreground">
                      {strParam('tuckStyle', 'reverse') === 'straight'
                        ? '上下盖都连背面，拇指扣都在正面'
                        : '上盖连背面、下盖连正面'}
                    </span>
                  </div>
                ) : null}
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                  <NumberField label="正面宽 L (mm)" value={lengthMm} onChange={setLengthMm} min={30} max={600} />
                  <NumberField label="盒深 W (mm)" value={widthMm} onChange={setWidthMm} min={15} max={500} step={0.5} />
                  <NumberField label="盒高 H (mm)" value={heightMm} onChange={setHeightMm} min={15} max={400} />
                  <NumberField label="纸厚 (mm)" value={thicknessMm} onChange={setThicknessMm} min={0.1} max={3} step={0.05} />
                  {template !== 'mailer' ? (
                    <>
                      <NumberField label="粘口 (mm)" value={numParam('glueFlapMm', 15)} onChange={setNumParam('glueFlapMm')} min={8} max={40} step={0.1} />
                      <NumberField label="插舌 (mm)" value={numParam('tongueMm', 16)} onChange={setNumParam('tongueMm')} min={8} max={60} step={0.1} />
                    </>
                  ) : null}
                </div>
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
                  <Button type="button" size="sm" variant={rigidPart === 'lid' ? 'default' : 'outline'} onClick={() => { setRigidPart('lid'); setSheetIndex(0) }}>天盖包纸</Button>
                  <Button type="button" size="sm" variant={rigidPart === 'base' ? 'default' : 'outline'} onClick={() => { setRigidPart('base'); setSheetIndex(1) }}>地盒包纸</Button>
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
                        setParam('dieModel', '')
                      }}
                    >
                      {preset.label}
                    </Button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
                  <NumberField label="卡宽 (mm)" value={cardWidthMm} onChange={(value) => { setCardWidthMm(value); setParam('dieModel', '') }} min={25} max={250} />
                  <NumberField label="卡高 (mm)" value={cardHeightMm} onChange={(value) => { setCardHeightMm(value); setParam('dieModel', '') }} min={25} max={350} />
                  <NumberField label="圆角 R" value={cardRadiusMm} onChange={(value) => { setCardRadiusMm(value); setParam('dieModel', '') }} min={0} max={20} step={0.5} />
                  <NumberField label="出血 (mm)" value={cardBleedMm} onChange={setCardBleedMm} min={0} max={10} step={0.5} />
                  <NumberField label="安全区" value={cardSafeMm} onChange={setCardSafeMm} min={1} max={15} step={0.5} />
                </div>
                <DieMatchHint
                  sizeText={`${cardWidthMm}x${cardHeightMm}`}
                  currentRadiusMm={cardRadiusMm}
                  onApplyDie={(die, swapped) => {
                    setCardWidthMm(swapped ? die.heightMm : die.widthMm)
                    setCardHeightMm(swapped ? die.widthMm : die.heightMm)
                    if (die.cornerRadiusMm != null) setCardRadiusMm(die.cornerRadiusMm)
                    setParam('dieModel', die.model)
                  }}
                />
                {strParam('dieModel', '') ? (
                  <p className="text-xs text-muted-foreground">
                    已记录采用现有刀模：{strParam('dieModel', '')}（保存到项目部件后随参数保留）
                  </p>
                ) : null}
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

            {EXTRA_PACKAGING_FIELDS[template] ? (
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                {EXTRA_PACKAGING_FIELDS[template]?.map((field) => (
                  <NumberField
                    key={field.key}
                    label={field.label}
                    value={numParam(field.key)}
                    onChange={setNumParam(field.key)}
                    min={field.min}
                    max={field.max}
                    step={field.step}
                  />
                ))}
              </div>
            ) : null}

            {ACCESSORY_FIELDS[template] ? (
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                {ACCESSORY_SELECTS[template] ? (
                  <div className="space-y-1.5">
                    <Label className="text-xs">{ACCESSORY_SELECTS[template]?.label}</Label>
                    <Select
                      value={strParam(ACCESSORY_SELECTS[template]?.key ?? '', ACCESSORY_SELECTS[template]?.options[0]?.value ?? '')}
                      onValueChange={(value) => setParam(ACCESSORY_SELECTS[template]?.key ?? '', value)}
                    >
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {ACCESSORY_SELECTS[template]?.options.map((option) => (
                          <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ) : null}
                {ACCESSORY_FIELDS[template]?.map((field) => (
                  <NumberField
                    key={field.key}
                    label={field.label}
                    value={numParam(field.key)}
                    onChange={setNumParam(field.key)}
                    min={field.min}
                    max={field.max}
                    step={field.step}
                  />
                ))}
              </div>
            ) : null}

            {PUBLISHING_FIELDS[template] ? (
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                {PUBLISHING_FIELDS[template]?.map((field) => (
                  <NumberField
                    key={field.key}
                    label={field.label}
                    value={numParam(field.key)}
                    onChange={setNumParam(field.key)}
                    min={field.min}
                    max={field.max}
                    step={field.step}
                  />
                ))}
              </div>
            ) : null}

            {COMMERCIAL_FIELDS[template] ? (
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                {COMMERCIAL_FIELDS[template]?.map((field) => (
                  <NumberField
                    key={field.key}
                    label={field.label}
                    value={numParam(field.key)}
                    onChange={setNumParam(field.key)}
                    min={field.min}
                    max={field.max}
                    step={field.step}
                  />
                ))}
                {template === 'sticker_sheet' && (
                  <label className="flex flex-col gap-1 text-xs font-medium text-slate-600">
                    贴纸形状
                    <select
                      value={strParam('stickerShape', 'circle')}
                      onChange={(event) => setParam('stickerShape', event.target.value)}
                      className="h-9 rounded-md border border-slate-200 bg-white px-2 text-sm text-slate-900"
                    >
                      <option value="circle">圆形</option>
                      <option value="square">方形</option>
                      <option value="rounded">圆角方形</option>
                      <option value="hex">六边形</option>
                    </select>
                  </label>
                )}
              </div>
            ) : null}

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
                <NumberField label="灰板中缝" value={boardCoreGapMm} onChange={setBoardCoreGapMm} min={0} max={8} step={0.5} />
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
                <NumberField label="出血 (mm)" value={cardBleedMm} onChange={setCardBleedMm} min={0} max={6} step={0.5} />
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
                      <SelectItem value="cross_fold">十字折</SelectItem>
                      <SelectItem value="saddle_booklet">骑马钉书册</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {leafFold === 'saddle_booklet' && (
                  <NumberField label="页数 (4倍数)" value={leafPages} onChange={setLeafPages} min={4} max={64} step={4} />
                )}
                <NumberField label="纸厚 (mm)" value={paperT} onChange={setPaperT} min={0.08} max={0.35} step={0.01} />
                <NumberField label="出血 (mm)" value={cardBleedMm} onChange={setCardBleedMm} min={0} max={6} step={0.5} />
                <NumberField label="安全区" value={cardSafeMm} onChange={setCardSafeMm} min={2} max={15} step={0.5} />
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
                <NumberField label="出血 (mm)" value={cardBleedMm} onChange={setCardBleedMm} min={0} max={6} step={0.5} />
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
                  <NumberField label="安全区" value={cardSafeMm} onChange={setCardSafeMm} min={2} max={15} step={0.5} />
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
              <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-muted-foreground">PDF 模式：</span>
                  <Button type="button" size="sm" variant={pdfMode === 'annotated' ? 'default' : 'outline'} onClick={() => setPdfMode('annotated')}>
                    标注说明版（含公司信息+100mm标尺）
                  </Button>
                  <Button type="button" size="sm" variant={pdfMode === 'production' ? 'default' : 'outline'} onClick={() => setPdfMode('production')}>
                    纯生产刀线版（专色 1:1）
                  </Button>
              </div>
              {preflight.length > 0 && (
                <div className="space-y-1 rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground">
                  <p className="font-medium text-foreground">导出前检查</p>
                  {preflight.map((line) => (
                    <p key={line}>{line}</p>
                  ))}
                  <p>SVG/DXF 多部件时自动打包全部部件 ZIP；PDF 全部部件分页。</p>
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
                  onClick={downloadSvg}
                >
                  <Download className="mr-1.5 size-4" />
                  {v2Doc && v2Doc.sheets.length > 1 ? 'SVG 全部部件 ZIP' : 'SVG'}
                </Button>
                <Button type="button" variant="outline" disabled={!hasPreview} onClick={downloadDxf}>
                  <Download className="mr-1.5 size-4" />
                  {v2Doc && v2Doc.sheets.length > 1 ? 'DXF 全部部件 ZIP' : 'DXF'}
                </Button>
                <Button type="button" variant="ghost" onClick={reset}>
                  <RotateCcw className="mr-1.5 size-4" />
                  重置当前模板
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
                  e.target.value = ''
                  if (!file) return
                  void file.text().then((raw) => {
                    const res = importPresetCollectionJson(raw)
                    if (!res.ok) {
                      setPresetMsg(res.error)
                      return
                    }
                    const merged = mergePresetCollections(
                      presets,
                      res.presets,
                      new Date().toISOString().slice(0, 10),
                      (preset, index) => `${preset.templateId}-import-${Date.now()}-${index}`,
                    )
                    if (!merged.imported.length) {
                      setPresetMsg(`预设已达上限 ${MAX_USER_PRESETS} 个，未导入新预设`)
                      return
                    }
                    persistPresets(merged.presets)
                    if (merged.imported.length === 1) applyPreset(merged.imported[0])
                    setPresetMsg(
                      `已导入 ${merged.imported.length} 个预设${merged.skipped ? `，因上限跳过 ${merged.skipped} 个` : ''}；重名预设已自动改名`,
                    )
                  })
                }}
              />
              <Button type="button" size="sm" variant="outline" onClick={() => presetImportRef.current?.click()}>
                <Upload className="mr-1 size-3.5" /> 导入预设/集合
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
            <div className="flex flex-wrap gap-2">
              <Input
                value={presetSearch}
                onChange={(e) => setPresetSearch(e.target.value)}
                placeholder="搜索预设名称或模板"
                className="min-w-48 flex-1"
              />
              <select
                value={presetSort}
                onChange={(e) => setPresetSort(e.target.value as typeof presetSort)}
                className="h-10 rounded-md border bg-background px-2 text-sm"
              >
                <option value="updated">按更新时间</option>
                <option value="name">按名称</option>
                <option value="template">按模板</option>
              </select>
              <Button
                type="button"
                variant="outline"
                disabled={!presets.length}
                onClick={() =>
                  downloadBlob(
                    new Blob([exportPresetCollectionJson(presets)], {
                      type: 'application/json',
                    }),
                    'haochi-dieline-presets.json',
                  )
                }
              >
                导出全部预设
              </Button>
            </div>
            {presetMsg && <p className="text-xs text-muted-foreground">{presetMsg}</p>}
            {presets.length > 0 && (
              <div className="max-h-64 space-y-1.5 overflow-y-auto">
                {filterAndSortPresets(presets, presetSearch, presetSort).map((p) => (
                  <div key={p.id} className="flex flex-wrap items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs">
                    {renamingPresetId === p.id ? (
                      <>
                        <Input
                          value={renamingPresetName}
                          onChange={(e) => setRenamingPresetName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') confirmRenamePreset(p)
                            if (e.key === 'Escape') setRenamingPresetId(null)
                          }}
                          className="h-8 min-w-48 flex-1"
                          autoFocus
                        />
                        <Button type="button" size="sm" className="h-8" onClick={() => confirmRenamePreset(p)}>
                          保存名称
                        </Button>
                        <Button type="button" size="sm" variant="ghost" className="h-8" onClick={() => setRenamingPresetId(null)}>
                          取消
                        </Button>
                      </>
                    ) : (
                      <>
                        <button type="button" onClick={() => applyPreset(p)} className="min-w-40 flex-1 text-left">
                          <span className="font-medium">{p.name}</span>
                          <span className="ml-2 text-muted-foreground">
                            {DIELINE_CATALOG.find((item) => item.id === p.templateId)?.nameZh ?? p.templateId} · {p.updatedAt}
                          </span>
                        </button>
                        <Button type="button" size="sm" variant="ghost" className="h-7 px-2" onClick={() => startRenamePreset(p)}>
                          重命名
                        </Button>
                        <Button type="button" size="sm" variant="ghost" className="h-7 px-2" onClick={() => duplicateUserPreset(p)}>
                          复制
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2"
                          disabled={p.templateId !== template}
                          title={p.templateId === template ? '用当前参数覆盖此预设' : '先加载此预设后再更新'}
                          onClick={() => updatePresetFromCurrent(p)}
                        >
                          更新
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="size-7"
                          title="导出 JSON"
                          onClick={() => downloadBlob(new Blob([exportPresetJson(p)], { type: 'application/json' }), `${p.name}.json`)}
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
                      </>
                    )}
                  </div>
                ))}
                {!filterAndSortPresets(presets, presetSearch, presetSort).length ? (
                  <p className="py-3 text-center text-xs text-muted-foreground">没有匹配的预设</p>
                ) : null}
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
                      if (f) handleArtworkFile(f)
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
              faceArtworkUrls={faceArtworkUrls}
              faceArtworkSettings={faceArtworkSettings}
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
            {v2Doc && svg ? (
              <Dieline2dViewer
                key={`${template}:${activeSheetIdx}`}
                svg={svg}
                sheetWidthMm={v2Doc.sheets[activeSheetIdx].widthMm}
                sheetHeightMm={v2Doc.sheets[activeSheetIdx].heightMm}
                sheetKey={`${template}:${activeSheetIdx}:${v2Doc.sheets[activeSheetIdx].partCode}`}
                artworkUrl={artworkUrl}
                onArtworkFile={handleArtworkFile}
                onClearArtwork={clearArtwork}
              />
            ) : (
              <p className="py-12 text-center text-sm text-muted-foreground">请修正左侧参数以生成刀线</p>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
