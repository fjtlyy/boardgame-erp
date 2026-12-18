import { z } from 'zod'

import {
  BUILTIN_MATERIALS,
  sanitizeCustomMaterials,
  sanitizeFavoriteTemplates,
  sanitizeMaterialByTemplate,
  type DielineMaterial,
  type MaterialByTemplate,
} from './materials'

import {
  DEFAULT_LAYER_OPTIONS,
  type DielineCategory,
  type DielineLayerOptions,
  type PdfExportMode,
  type V2TemplateId,
} from './types'

export const USER_PRESETS_STORAGE_KEY = 'haochi-dieline-user-presets-v2'
export const TOOL_STATE_STORAGE_KEY = 'haochi-dieline-tool-state-v3'
export const LEGACY_TOOL_STATE_STORAGE_KEY = 'haochi-dieline-tool-state-v2'
export const MAX_USER_PRESETS = 50
export const MAX_PRESET_IMPORT_BYTES = 64 * 1024

const VALID_TEMPLATES = [
  'tuck_end',
  'lock_bottom',
  'mailer',
  'rigid',
  'card',
  'drawer',
  'book_box',
  'fefco_0201',
  'board',
  'punchboard',
  'card_divider',
  'leaflet',
  'belly_band',
  'hang_tag',
  'auto_bottom',
  'telescopic',
  'fefco_0427',
  'gable',
  'sleeve',
  'tray_sleeve',
  'hex_box',
  'octagon_box',
  'tube_box',
  'triangle_box',
  'player_board',
  'standee',
  'standee_base',
  'game_tiles',
  'token_sheet',
  'paper_insert',
  'game_map',
  'score_pad',
  'perfect_bound',
  'hardcover_case',
  'dust_jacket',
  'spiral_book',
  'accordion_manual',
  'single_sheet_manual',
  'booklet_cover',
  'label',
  'sticker_sheet',
  'envelope',
  'business_card',
  'flyer',
  'postcard',
  'wrapping_paper',
] as const

export type DielineParamValue = number | string | boolean
export type DielineTemplateParams = Record<string, DielineParamValue>
export type DielineParamsByTemplate = Record<V2TemplateId, DielineTemplateParams>

export const DEFAULT_TEMPLATE_PARAMS: DielineParamsByTemplate = {
  tuck_end: { lengthMm: 120, widthMm: 80, heightMm: 40, thicknessMm: 0.5, glueFlapMm: 15, tongueMm: 16, tuckStyle: 'reverse' },
  lock_bottom: { lengthMm: 120, widthMm: 80, heightMm: 40, thicknessMm: 0.5, glueFlapMm: 15, tongueMm: 16 },
  mailer: { lengthMm: 120, widthMm: 80, heightMm: 40, thicknessMm: 0.5, glueFlapMm: 0, tongueMm: 22 },
  rigid: {
    lengthMm: 150,
    widthMm: 100,
    heightMm: 50,
    boardThicknessMm: 2,
    turnInMm: 15,
    bleedMm: 3,
    clearanceMm: 0.5,
  },
  card: { widthMm: 63, heightMm: 88, radiusMm: 3, bleedMm: 3, safeMm: 3 },
  drawer: {
    lengthMm: 140,
    widthMm: 100,
    heightMm: 40,
    boardThicknessMm: 2,
    turnInMm: 15,
    bleedMm: 3,
    clearanceMm: 1.5,
    thumbNotch: true,
  },
  book_box: {
    lengthMm: 180,
    widthMm: 130,
    heightMm: 45,
    boardThicknessMm: 2,
    turnInMm: 15,
    bleedMm: 3,
    flapWidthMm: 45,
    hasMagnet: true,
  },
  fefco_0201: {
    lengthMm: 300,
    widthMm: 220,
    heightMm: 180,
    fluteThicknessMm: 3,
    overlapMm: 35,
    slotWidthMm: 6,
  },
  card_divider: {
    widthMm: 66,
    bodyHeightMm: 93,
    tabHeightMm: 12,
    tabWidthMm: 30,
    tabPosition: 'left',
    radiusMm: 3,
    bleedMm: 3,
    safeMm: 3,
  },
  board: {
    widthMm: 420,
    heightMm: 420,
    foldType: 'quad_fold',
    boardThicknessMm: 2,
    wrapMm: 15,
    bleedMm: 3,
    coreGapMm: 3,
  },
  punchboard: {
    sheetWidthMm: 280,
    sheetHeightMm: 200,
    boardThicknessMm: 2,
    marginMm: 12,
    tokenShape: 'circle',
    tokenSizeMm: 25,
    gapMm: 3,
    nickCount: 2,
    bleedMm: 3,
  },
  leaflet: {
    pageWidthMm: 120,
    pageHeightMm: 170,
    foldType: 'tri_roll',
    pages: 12,
    paperThicknessMm: 0.12,
    bleedMm: 3,
    safeMm: 3,
  },
  belly_band: {
    lengthMm: 150,
    widthMm: 100,
    heightMm: 50,
    bandWidthMm: 50,
    overlapMm: 20,
    paperThicknessMm: 0.3,
    bleedMm: 3,
  },
  hang_tag: {
    widthMm: 50,
    heightMm: 90,
    radiusMm: 4,
    holeDiameterMm: 4,
    holeOffsetMm: 10,
    folded: false,
    bleedMm: 3,
    safeMm: 3,
  },
  auto_bottom: { lengthMm: 120, widthMm: 80, heightMm: 60, thicknessMm: 0.5, glueFlapMm: 15, tongueMm: 28, bleedMm: 3 },
  telescopic: { lengthMm: 180, widthMm: 130, heightMm: 70, lidDepthMm: 55, boardThicknessMm: 2, clearanceMm: 0.8, turnInMm: 15, bleedMm: 3 },
  fefco_0427: { lengthMm: 240, widthMm: 170, heightMm: 55, fluteThicknessMm: 3, tuckMm: 35, bleedMm: 3 },
  gable: { lengthMm: 180, widthMm: 120, heightMm: 160, handleHeightMm: 55, thicknessMm: 0.6, glueFlapMm: 15, bleedMm: 3 },
  sleeve: { lengthMm: 150, widthMm: 100, heightMm: 60, thicknessMm: 0.5, glueFlapMm: 15, clearanceMm: 1, bleedMm: 3 },
  tray_sleeve: { lengthMm: 180, widthMm: 130, heightMm: 50, boardThicknessMm: 2, clearanceMm: 1.5, turnInMm: 15, bleedMm: 3 },
  hex_box: { sideMm: 60, heightMm: 90, lidHeightMm: 35, thicknessMm: 0.6, glueFlapMm: 12, clearanceMm: 1, bleedMm: 3 },
  octagon_box: { sideMm: 45, heightMm: 90, lidHeightMm: 35, thicknessMm: 0.6, glueFlapMm: 12, clearanceMm: 1, bleedMm: 3 },
  tube_box: { diameterMm: 90, heightMm: 180, lidHeightMm: 35, overlapMm: 15, thicknessMm: 0.8, clearanceMm: 1, bleedMm: 3 },
  triangle_box: { sideMm: 90, lengthMm: 220, thicknessMm: 0.6, glueFlapMm: 12, bleedMm: 3 },
  player_board: { widthMm: 220, heightMm: 160, boardThicknessMm: 2, wrapMm: 15, radiusMm: 5, bleedMm: 3, safeMm: 5 },
  standee: { widthMm: 55, heightMm: 90, tabWidthMm: 28, tabHeightMm: 10, thicknessMm: 2, bleedMm: 3, safeMm: 3 },
  standee_base: { lengthMm: 55, widthMm: 28, slotLengthMm: 28, boardThicknessMm: 2, clearanceMm: 0.4, radiusMm: 6, bleedMm: 3 },
  game_tiles: { sheetWidthMm: 280, sheetHeightMm: 200, tileWidthMm: 60, tileHeightMm: 60, marginMm: 10, gapMm: 4, radiusMm: 4, bleedMm: 3, boardThicknessMm: 2 },
  token_sheet: { sheetWidthMm: 280, sheetHeightMm: 200, tokenShape: 'circle', tokenSizeMm: 25, targetQuantity: 40, marginMm: 10, gapMm: 4, bleedMm: 3, thicknessMm: 0.8 },
  paper_insert: { lengthMm: 280, widthMm: 200, heightMm: 45, dividerCols: 2, dividerRows: 2, glueFlapMm: 12, thicknessMm: 0.6, bleedMm: 3 },
  game_map: { widthMm: 560, heightMm: 420, foldType: 'quad_fold', bleedMm: 3, safeMm: 5, paperThicknessMm: 0.25 },
  score_pad: { widthMm: 140, heightMm: 200, pages: 50, glueEdge: 'top', glueWidthMm: 12, tearOffsetMm: 18, bleedMm: 3, safeMm: 5 },
  perfect_bound: { pageWidthMm: 170, pageHeightMm: 240, pages: 96, paperThicknessMm: 0.12, spineWidthMm: 0, hingeMm: 7, bleedMm: 3, safeMm: 5 },
  hardcover_case: { trimWidthMm: 170, trimHeightMm: 240, spineWidthMm: 18, boardThicknessMm: 2.5, squareMm: 3, hingeGapMm: 7, turnInMm: 15, bleedMm: 3 },
  dust_jacket: { bookWidthMm: 170, bookHeightMm: 240, spineWidthMm: 20, flapWidthMm: 80, bleedMm: 3, safeMm: 5 },
  spiral_book: { pageWidthMm: 210, pageHeightMm: 297, pages: 64, holePitchMm: 12.7, holeDiameterMm: 5, holeMarginMm: 10, bleedMm: 3, safeMm: 8 },
  accordion_manual: { panelWidthMm: 100, panelHeightMm: 180, panels: 6, bleedMm: 3, safeMm: 4, paperThicknessMm: 0.18 },
  single_sheet_manual: { widthMm: 420, heightMm: 297, columns: 2, rows: 2, bleedMm: 3, safeMm: 5, paperThicknessMm: 0.15 },
  booklet_cover: { pageWidthMm: 170, pageHeightMm: 240, flapWidthMm: 70, pages: 32, paperThicknessMm: 0.15, bleedMm: 3, safeMm: 5 },
  label: { widthMm: 80, heightMm: 50, radiusMm: 3, bleedMm: 2, safeMm: 3, peelTabMm: 8 },
  sticker_sheet: { sheetWidthMm: 210, sheetHeightMm: 297, stickerWidthMm: 45, stickerHeightMm: 45, stickerShape: 'circle', marginMm: 10, gapMm: 5, radiusMm: 4, bleedMm: 2, safeMm: 3 },
  envelope: { widthMm: 220, heightMm: 110, flapHeightMm: 45, sideFlapMm: 18, bottomFlapMm: 35, windowWidthMm: 0, windowHeightMm: 0, bleedMm: 3, safeMm: 5 },
  business_card: { widthMm: 90, heightMm: 54, radiusMm: 2, bleedMm: 3, safeMm: 4 },
  flyer: { widthMm: 210, heightMm: 297, columns: 2, bleedMm: 3, safeMm: 6, paperThicknessMm: 0.15 },
  postcard: { widthMm: 148, heightMm: 105, radiusMm: 3, bleedMm: 3, safeMm: 5 },
  wrapping_paper: { widthMm: 700, heightMm: 500, repeatWidthMm: 100, repeatHeightMm: 100, bleedMm: 3, safeMm: 6, paperThicknessMm: 0.1 },
}

const ENUM_PARAMS: Record<string, readonly string[]> = {
  tabPosition: ['left', 'center', 'right'],
  foldType: ['flat', 'quad_fold', 'six_fold', 'bi_fold', 'tri_roll', 'tri_z', 'gate_fold', 'cross_fold', 'saddle_booklet', 'accordion'],
  tokenShape: ['circle', 'square', 'hex'],
  glueEdge: ['top', 'left'],
  stickerShape: ['circle', 'square', 'rounded', 'hex'],
}

function isValidParamValue(key: string, value: unknown, fallback: DielineParamValue): value is DielineParamValue {
  if (typeof fallback === 'number') {
    return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 10000
  }
  if (typeof fallback === 'boolean') return typeof value === 'boolean'
  if (typeof value !== 'string' || value.length > 40) return false
  const allowed = ENUM_PARAMS[key]
  return allowed ? allowed.includes(value) : true
}

export function sanitizeTemplateParams(
  templateId: V2TemplateId,
  params: Record<string, unknown> | null | undefined,
): DielineTemplateParams {
  const defaults = DEFAULT_TEMPLATE_PARAMS[templateId]
  const out: DielineTemplateParams = { ...defaults }
  if (!params) return out
  for (const [key, fallback] of Object.entries(defaults)) {
    const value = params[key]
    if (isValidParamValue(key, value, fallback)) out[key] = value
  }
  return out
}

export function defaultParamsByTemplate(): DielineParamsByTemplate {
  return Object.fromEntries(
    VALID_TEMPLATES.map((templateId) => [templateId, { ...DEFAULT_TEMPLATE_PARAMS[templateId] }]),
  ) as DielineParamsByTemplate
}

function sanitizeParamsByTemplate(value: unknown): DielineParamsByTemplate {
  const source =
    value && typeof value === 'object' ? (value as Record<string, Record<string, unknown>>) : {}
  return Object.fromEntries(
    VALID_TEMPLATES.map((templateId) => [
      templateId,
      sanitizeTemplateParams(templateId, source[templateId]),
    ]),
  ) as DielineParamsByTemplate
}

const ParamRecordSchema = z
  .record(z.string().max(60), z.union([z.number().finite(), z.string().max(80), z.boolean()]))
  .refine((params) => Object.keys(params).length <= 80, '参数数量过多')

export const DielinePresetSchema = z.object({
  schemaVersion: z.literal(2),
  id: z.string().min(1).max(80),
  name: z.string().trim().min(1).max(80),
  templateId: z.enum(VALID_TEMPLATES),
  params: ParamRecordSchema,
  updatedAt: z.string().max(40),
})

export type DielineUserPreset = z.infer<typeof DielinePresetSchema>

export function parseUserPresets(raw: string | null): DielineUserPreset[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const out: DielineUserPreset[] = []
    for (const item of parsed.slice(0, MAX_USER_PRESETS)) {
      const check = DielinePresetSchema.safeParse(item)
      if (check.success) out.push(check.data)
    }
    return out
  } catch {
    return []
  }
}

export function exportPresetJson(preset: DielineUserPreset): string {
  return JSON.stringify(preset, null, 2)
}

export function importPresetJson(
  raw: string,
): { ok: true; preset: DielineUserPreset } | { ok: false; error: string } {
  if (new TextEncoder().encode(raw).length > MAX_PRESET_IMPORT_BYTES) {
    return { ok: false, error: '模板 JSON 文件过大（上限 64KB）' }
  }
  try {
    const parsed = JSON.parse(raw) as unknown
    const check = DielinePresetSchema.safeParse(parsed)
    if (!check.success) {
      return { ok: false, error: '模板 JSON 格式不符合 V2 规范或包含非法参数' }
    }
    return { ok: true, preset: check.data }
  } catch {
    return { ok: false, error: '无法解析 JSON 文件' }
  }
}

export function uniquePresetName(name: string, presets: DielineUserPreset[]): string {
  const base = name.trim().slice(0, 80) || '未命名预设'
  const names = new Set(presets.map((preset) => preset.name))
  if (!names.has(base)) return base
  for (let index = 2; index < 1000; index += 1) {
    const suffix = ` (${index})`
    const candidate = `${base.slice(0, 80 - suffix.length)}${suffix}`
    if (!names.has(candidate)) return candidate
  }
  return `${base.slice(0, 70)} (${Date.now()})`.slice(0, 80)
}

export function duplicatePreset(
  preset: DielineUserPreset,
  presets: DielineUserPreset[],
  now: string,
  id: string,
): DielineUserPreset {
  return {
    ...preset,
    id,
    name: uniquePresetName(`${preset.name} 副本`, presets),
    params: { ...preset.params },
    updatedAt: now,
  }
}

export function renamePreset(
  preset: DielineUserPreset,
  name: string,
  presets: DielineUserPreset[],
  now: string,
): DielineUserPreset {
  const others = presets.filter((item) => item.id !== preset.id)
  return {
    ...preset,
    name: uniquePresetName(name, others),
    updatedAt: now,
  }
}

export function exportPresetCollectionJson(presets: DielineUserPreset[]): string {
  return JSON.stringify(
    {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      presets,
    },
    null,
    2,
  )
}

export function importPresetCollectionJson(
  raw: string,
): { ok: true; presets: DielineUserPreset[] } | { ok: false; error: string } {
  if (new TextEncoder().encode(raw).length > MAX_PRESET_IMPORT_BYTES * 8) {
    return { ok: false, error: '预设集合 JSON 文件过大（上限 512KB）' }
  }
  try {
    const parsed = JSON.parse(raw) as unknown
    const candidates = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { presets?: unknown }).presets)
        ? ((parsed as { presets: unknown[] }).presets)
        : [parsed]
    const presets: DielineUserPreset[] = []
    for (const candidate of candidates.slice(0, MAX_USER_PRESETS)) {
      const check = DielinePresetSchema.safeParse(candidate)
      if (check.success) presets.push(check.data)
    }
    if (!presets.length) {
      return { ok: false, error: 'JSON 中没有符合 V2 规范的预设' }
    }
    return { ok: true, presets }
  } catch {
    return { ok: false, error: '无法解析 JSON 文件' }
  }
}

export function mergePresetCollections(
  existing: DielineUserPreset[],
  incoming: DielineUserPreset[],
  now: string,
  makeId: (preset: DielineUserPreset, index: number) => string,
): { presets: DielineUserPreset[]; imported: DielineUserPreset[]; skipped: number } {
  const merged = [...existing]
  const imported: DielineUserPreset[] = []
  let skipped = 0
  incoming.forEach((preset, index) => {
    if (merged.length >= MAX_USER_PRESETS) {
      skipped += 1
      return
    }
    const copy: DielineUserPreset = {
      ...preset,
      id: makeId(preset, index),
      name: uniquePresetName(preset.name, merged),
      params: { ...preset.params },
      updatedAt: now,
    }
    merged.unshift(copy)
    imported.push(copy)
  })
  return { presets: merged, imported, skipped }
}

export function filterAndSortPresets(
  presets: DielineUserPreset[],
  query: string,
  sort: 'updated' | 'name' | 'template',
): DielineUserPreset[] {
  const normalized = query.trim().toLowerCase()
  const filtered = normalized
    ? presets.filter(
        (preset) =>
          preset.name.toLowerCase().includes(normalized) ||
          preset.templateId.toLowerCase().includes(normalized),
      )
    : [...presets]
  return filtered.sort((a, b) => {
    if (sort === 'name') return a.name.localeCompare(b.name, 'zh-CN')
    if (sort === 'template') {
      return a.templateId.localeCompare(b.templateId) || a.name.localeCompare(b.name, 'zh-CN')
    }
    return b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name, 'zh-CN')
  })
}

const LEGACY_PARAM_MAP: Record<string, string> = {
  lengthMm: 'lengthMm',
  widthMm: 'widthMm',
  heightMm: 'heightMm',
  thicknessMm: 'thicknessMm',
  boardThicknessMm: 'boardThicknessMm',
  turnInMm: 'turnInMm',
  bleedMm: 'bleedMm',
  safeMm: 'safeMm',
  radiusMm: 'radiusMm',
  v2LengthMm: 'lengthMm',
  v2WidthMm: 'widthMm',
  v2HeightMm: 'heightMm',
  clearanceMm: 'clearanceMm',
  thumbNotch: 'thumbNotch',
  flapWidthMm: 'flapWidthMm',
  hasMagnet: 'hasMagnet',
  fluteThicknessMm: 'fluteThicknessMm',
  overlapMm: 'overlapMm',
  slotWidthMm: 'slotWidthMm',
  dividerBodyHeightMm: 'bodyHeightMm',
  dividerTabHeightMm: 'tabHeightMm',
  dividerTabWidthMm: 'tabWidthMm',
  dividerTabPosition: 'tabPosition',
  boardWidthMm: 'widthMm',
  boardHeightMm: 'heightMm',
  boardFoldType: 'foldType',
  punchSheetWidthMm: 'sheetWidthMm',
  punchSheetHeightMm: 'sheetHeightMm',
  punchMarginMm: 'marginMm',
  tokenShape: 'tokenShape',
  tokenSizeMm: 'tokenSizeMm',
  tokenGapMm: 'gapMm',
  nickCount: 'nickCount',
  leafletPageWidthMm: 'pageWidthMm',
  leafletPageHeightMm: 'pageHeightMm',
  leafletFoldType: 'foldType',
  leafletPages: 'pages',
  leafletPaperThicknessMm: 'paperThicknessMm',
  bandWidthMm: 'bandWidthMm',
  bandOverlapMm: 'overlapMm',
  bandPaperThicknessMm: 'paperThicknessMm',
  tagWidthMm: 'widthMm',
  tagHeightMm: 'heightMm',
  tagHoleDiameterMm: 'holeDiameterMm',
  tagHoleOffsetMm: 'holeOffsetMm',
  tagFolded: 'folded',
  v2L: 'lengthMm',
  v2W: 'widthMm',
  v2H: 'heightMm',
  v2Clearance: 'clearanceMm',
  v2Flap: 'flapWidthMm',
  v2HasMagnet: 'hasMagnet',
  v2ThumbNotch: 'thumbNotch',
  rigidLengthMm: 'lengthMm',
  rigidWidthMm: 'widthMm',
  rigidHeightMm: 'heightMm',
  cardWidthMm: 'widthMm',
  cardHeightMm: 'heightMm',
  boardW: 'widthMm',
  boardH: 'heightMm',
  punchW: 'sheetWidthMm',
  punchH: 'sheetHeightMm',
  divW: 'widthMm',
  divH: 'bodyHeightMm',
  leafW: 'pageWidthMm',
  leafH: 'pageHeightMm',
  bandW: 'bandWidthMm',
  tagW: 'widthMm',
  tagH: 'heightMm',
}

/** Converts both current per-template presets and v1.2 flat presets to safe params. */
export function presetParamsForTemplate(preset: DielineUserPreset): DielineTemplateParams {
  const mapped: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(preset.params)) {
    const mappedKey = LEGACY_PARAM_MAP[key] ?? key
    mapped[mappedKey] = value
  }
  // v1.2 card/divider/tag shared radius/bleed/safe and board/punch shared thickness.
  if (
    (preset.templateId === 'board' || preset.templateId === 'punchboard') &&
    mapped.boardThicknessMm === undefined &&
    typeof preset.params.boardThicknessMm === 'number'
  ) {
    mapped.boardThicknessMm = preset.params.boardThicknessMm
  }
  return sanitizeTemplateParams(preset.templateId, mapped)
}

export type SavedToolState = {
  schemaVersion: 3
  templateId: V2TemplateId
  paramsByTemplate: DielineParamsByTemplate
  layers: DielineLayerOptions
  pdfMode: PdfExportMode
  category: 'all' | 'favorites' | DielineCategory
  search: string
  favorites: V2TemplateId[]
  customMaterials: DielineMaterial[]
  materialByTemplate: MaterialByTemplate
}

const LayerSchema = z
  .object({
    cut: z.boolean().optional(),
    crease: z.boolean().optional(),
    bleed: z.boolean().optional(),
    safe: z.boolean().optional(),
    glue: z.boolean().optional(),
    nick: z.boolean().optional(),
    guide: z.boolean().optional(),
    dimensions: z.boolean().optional(),
  })
  .optional()

export function parseSavedToolState(raw: string | null): SavedToolState | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    const current = z
      .object({
        schemaVersion: z.literal(3),
        templateId: z.enum(VALID_TEMPLATES),
        paramsByTemplate: z.record(z.string(), ParamRecordSchema),
        layers: LayerSchema,
        pdfMode: z.enum(['annotated', 'production']).optional(),
        category: z
          .enum(['all', 'favorites', 'packaging', 'cards', 'boardgame', 'publishing', 'commercial'])
          .optional(),
        search: z.string().max(80).optional(),
        favorites: z.array(z.string()).max(100).optional(),
        customMaterials: z.array(z.unknown()).max(100).optional(),
        materialByTemplate: z.record(z.string(), z.string()).optional(),
      })
      .safeParse(parsed)
    if (current.success) {
      const customMaterials = sanitizeCustomMaterials(current.data.customMaterials)
      return {
        schemaVersion: 3,
        templateId: current.data.templateId,
        paramsByTemplate: sanitizeParamsByTemplate(current.data.paramsByTemplate),
        layers: { ...DEFAULT_LAYER_OPTIONS, ...current.data.layers },
        pdfMode: current.data.pdfMode ?? 'annotated',
        category: current.data.category ?? 'all',
        search: current.data.search ?? '',
        favorites: sanitizeFavoriteTemplates(current.data.favorites, VALID_TEMPLATES),
        customMaterials,
        materialByTemplate: sanitizeMaterialByTemplate(
          current.data.materialByTemplate,
          VALID_TEMPLATES,
          [...BUILTIN_MATERIALS, ...customMaterials],
        ),
      }
    }

    const legacy = z
      .object({
        schemaVersion: z.literal(2),
        templateId: z.enum(VALID_TEMPLATES),
        params: ParamRecordSchema,
      })
      .safeParse(parsed)
    if (!legacy.success) return null
    const paramsByTemplate = defaultParamsByTemplate()
    const legacyParams = legacy.data.params
    for (const templateId of ['tuck_end', 'lock_bottom', 'mailer', 'rigid'] as const) {
      paramsByTemplate[templateId] = sanitizeTemplateParams(templateId, {
        ...paramsByTemplate[templateId],
        lengthMm: legacyParams.lengthMm,
        widthMm: legacyParams.widthMm,
        heightMm: legacyParams.heightMm,
        thicknessMm: legacyParams.thicknessMm,
      })
    }
    return {
      schemaVersion: 3,
      templateId: legacy.data.templateId,
      paramsByTemplate,
      layers: { ...DEFAULT_LAYER_OPTIONS },
      pdfMode: 'annotated',
      category: 'all',
      search: '',
      favorites: [],
      customMaterials: [],
      materialByTemplate: {},
    }
  } catch {
    return null
  }
}
