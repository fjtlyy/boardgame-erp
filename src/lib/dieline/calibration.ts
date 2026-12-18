import { z } from 'zod'

import {
  DEFAULT_TEMPLATE_PARAMS,
  sanitizeTemplateParams,
  type DielineParamsByTemplate,
  type DielineTemplateParams,
} from './presets'
import { DIELINE_CATALOG, type V2TemplateId } from './types'

export const DIELINE_CALIBRATION_STORAGE_KEY = 'haochi-dieline-calibration-v1'
export const MAX_CALIBRATION_PROFILES = 20
export const MAX_CALIBRATION_IMPORT_BYTES = 128 * 1024

export type CalibrationStatus = 'preview' | 'factory_confirmed' | 'production_approved'

export const CALIBRATION_STATUS_LABELS: Record<CalibrationStatus, string> = {
  preview: '报价预览（待工厂确认）',
  factory_confirmed: '工厂已确认',
  production_approved: '生产已批准',
}

export type CalibrationParameterKey =
  | 'glueFlapMm'
  | 'tongueMm'
  | 'clearanceMm'
  | 'turnInMm'
  | 'wrapMm'
  | 'bleedMm'
  | 'safeMm'
  | 'overlapMm'
  | 'flapWidthMm'
  | 'hingeMm'
  | 'hingeGapMm'
  | 'coreGapMm'
  | 'slotWidthMm'
  | 'gapMm'
  | 'nickCount'
  | 'peelTabMm'
  | 'glueWidthMm'
  | 'tearOffsetMm'

export type CalibrationParameterDefinition = {
  key: CalibrationParameterKey
  label: string
  unit: string
  min: number
  max: number
  step: number
  defaultValue: number
  note: string
}

export const CALIBRATION_PARAMETERS: CalibrationParameterDefinition[] = [
  { key: 'glueFlapMm', label: '粘口宽', unit: 'mm', min: 0, max: 80, step: 0.1, defaultValue: 15, note: '纸盒粘口/糊盒搭接' },
  { key: 'tongueMm', label: '插舌长', unit: 'mm', min: 0, max: 100, step: 0.1, defaultValue: 28, note: '插口/扣底插舌' },
  { key: 'clearanceMm', label: '套合间隙', unit: 'mm', min: 0, max: 20, step: 0.1, defaultValue: 1.5, note: '天地盒、抽屉、套筒、插槽松紧' },
  { key: 'turnInMm', label: '包边量', unit: 'mm', min: 0, max: 60, step: 0.1, defaultValue: 15, note: '灰板盒面纸包边' },
  { key: 'wrapMm', label: '棋板包边', unit: 'mm', min: 0, max: 60, step: 0.1, defaultValue: 15, note: '棋板/玩家面板包边' },
  { key: 'bleedMm', label: '出血', unit: 'mm', min: 0, max: 20, step: 0.1, defaultValue: 3, note: '印前出血' },
  { key: 'safeMm', label: '安全边距', unit: 'mm', min: 0, max: 30, step: 0.1, defaultValue: 3, note: '文字/图案安全区' },
  { key: 'overlapMm', label: '搭接量', unit: 'mm', min: 0, max: 100, step: 0.1, defaultValue: 20, note: '腰封、圆筒、瓦楞粘口搭接' },
  { key: 'flapWidthMm', label: '翻盖/勒口宽', unit: 'mm', min: 0, max: 200, step: 0.1, defaultValue: 45, note: '书型盒翻盖、护封/小册子勒口' },
  { key: 'hingeMm', label: '书封铰链', unit: 'mm', min: 0, max: 30, step: 0.1, defaultValue: 7, note: '胶装书封铰链压痕' },
  { key: 'hingeGapMm', label: '精装铰链槽', unit: 'mm', min: 0, max: 30, step: 0.1, defaultValue: 7, note: '精装书壳铰链槽' },
  { key: 'coreGapMm', label: '灰板中缝', unit: 'mm', min: 0, max: 30, step: 0.1, defaultValue: 3, note: '折叠棋板灰板分片间隙' },
  { key: 'slotWidthMm', label: '开槽宽', unit: 'mm', min: 0, max: 30, step: 0.1, defaultValue: 6, note: '瓦楞箱开槽' },
  { key: 'gapMm', label: '模切间距/桥位参考', unit: 'mm', min: 0, max: 30, step: 0.1, defaultValue: 3, note: '筹码、拼块、贴纸间距' },
  { key: 'nickCount', label: '连接点数量', unit: '个', min: 0, max: 12, step: 1, defaultValue: 2, note: '模切筹码连接点' },
  { key: 'peelTabMm', label: '标签揭起边', unit: 'mm', min: 0, max: 40, step: 0.1, defaultValue: 8, note: '标签易揭边' },
  { key: 'glueWidthMm', label: '记分本胶边', unit: 'mm', min: 0, max: 50, step: 0.1, defaultValue: 12, note: '记分本刷胶边' },
  { key: 'tearOffsetMm', label: '撕线偏移', unit: 'mm', min: 0, max: 60, step: 0.1, defaultValue: 18, note: '记分本撕线位置' },
]

export type CalibrationValues = Partial<Record<CalibrationParameterKey, number>>

export type DielineCalibrationProfile = {
  schemaVersion: 1
  id: string
  name: string
  status: CalibrationStatus
  factoryName: string
  confirmedBy: string
  confirmedAt: string
  notes: string
  values: CalibrationValues
  templateOverrides: Partial<Record<V2TemplateId, CalibrationValues>>
  createdAt: string
  updatedAt: string
}

export const BUILTIN_CALIBRATION_PROFILE: DielineCalibrationProfile = {
  schemaVersion: 1,
  id: 'builtin-preview',
  name: '未校准预览参数',
  status: 'preview',
  factoryName: '',
  confirmedBy: '',
  confirmedAt: '',
  notes: '系统预览值，未经工厂打样确认，不得直接作为量产刀模依据。',
  values: Object.fromEntries(
    CALIBRATION_PARAMETERS.map((parameter) => [parameter.key, parameter.defaultValue]),
  ) as CalibrationValues,
  templateOverrides: {
    rigid: { clearanceMm: 0.5 },
    telescopic: { clearanceMm: 0.8 },
    sleeve: { clearanceMm: 1 },
    hex_box: { clearanceMm: 1 },
    octagon_box: { clearanceMm: 1 },
    tube_box: { clearanceMm: 1 },
    standee_base: { clearanceMm: 0.4 },
    mailer: { glueFlapMm: 0, tongueMm: 22 },
    tuck_end: { tongueMm: 16 },
    lock_bottom: { tongueMm: 16 },
  },
  createdAt: '',
  updatedAt: '',
}

const PARAMETER_BY_KEY = new Map(CALIBRATION_PARAMETERS.map((parameter) => [parameter.key, parameter]))
const TEMPLATE_IDS = new Set(DIELINE_CATALOG.map((item) => item.id))

const ValuesSchema = z.record(z.string().max(60), z.number().finite())

export const CalibrationProfileSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().min(1).max(100),
  name: z.string().trim().min(1).max(120),
  status: z.enum(['preview', 'factory_confirmed', 'production_approved']),
  factoryName: z.string().trim().max(120).optional().default(''),
  confirmedBy: z.string().trim().max(80).optional().default(''),
  confirmedAt: z.string().max(40).optional().default(''),
  notes: z.string().max(1000).optional().default(''),
  values: ValuesSchema.optional().default({}),
  templateOverrides: z
    .record(z.string().max(60), ValuesSchema)
    .optional()
    .default({}),
  createdAt: z.string().max(40).optional().default(''),
  updatedAt: z.string().max(40).optional().default(''),
})

function sanitizeValues(value: unknown): CalibrationValues {
  if (!value || typeof value !== 'object') return {}
  const out: CalibrationValues = {}
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const definition = PARAMETER_BY_KEY.get(key as CalibrationParameterKey)
    if (!definition || typeof raw !== 'number' || !Number.isFinite(raw)) continue
    out[definition.key] = Math.min(definition.max, Math.max(definition.min, raw))
  }
  return out
}

function sanitizeProfile(value: unknown): DielineCalibrationProfile | null {
  const parsed = CalibrationProfileSchema.safeParse(value)
  if (!parsed.success) return null
  const templateOverrides: DielineCalibrationProfile['templateOverrides'] = {}
  for (const [templateId, values] of Object.entries(parsed.data.templateOverrides)) {
    if (!TEMPLATE_IDS.has(templateId as V2TemplateId)) continue
    templateOverrides[templateId as V2TemplateId] = sanitizeValues(values)
  }
  return {
    ...parsed.data,
    values: sanitizeValues(parsed.data.values),
    templateOverrides,
  }
}

export function parseCalibrationProfiles(raw: string | null): DielineCalibrationProfile[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const seen = new Set<string>()
    const profiles: DielineCalibrationProfile[] = []
    for (const item of parsed) {
      const profile = sanitizeProfile(item)
      if (!profile || profile.id === BUILTIN_CALIBRATION_PROFILE.id || seen.has(profile.id)) {
        continue
      }
      seen.add(profile.id)
      profiles.push(profile)
      if (profiles.length >= MAX_CALIBRATION_PROFILES) break
    }
    return profiles
  } catch {
    return []
  }
}

export function exportCalibrationProfileJson(profile: DielineCalibrationProfile): string {
  return JSON.stringify(profile, null, 2)
}

export function importCalibrationProfileJson(
  raw: string,
): { ok: true; profile: DielineCalibrationProfile } | { ok: false; error: string } {
  if (new TextEncoder().encode(raw).length > MAX_CALIBRATION_IMPORT_BYTES) {
    return { ok: false, error: '校准档案 JSON 文件过大（上限 128KB）' }
  }
  try {
    const profile = sanitizeProfile(JSON.parse(raw) as unknown)
    if (!profile) return { ok: false, error: '校准档案 JSON 格式不符合规范' }
    return { ok: true, profile }
  } catch {
    return { ok: false, error: '无法解析校准档案 JSON 文件' }
  }
}

export function calibrationValuesForTemplate(
  profile: DielineCalibrationProfile,
  templateId: V2TemplateId,
): CalibrationValues {
  return {
    ...profile.values,
    ...(profile.templateOverrides[templateId] ?? {}),
  }
}

export function applyCalibrationToParams(
  profile: DielineCalibrationProfile,
  templateId: V2TemplateId,
  params: DielineTemplateParams,
): {
  params: DielineTemplateParams
  appliedKeys: CalibrationParameterKey[]
  skippedKeys: CalibrationParameterKey[]
} {
  const defaults = DEFAULT_TEMPLATE_PARAMS[templateId]
  const values = calibrationValuesForTemplate(profile, templateId)
  const next = { ...params }
  const appliedKeys: CalibrationParameterKey[] = []
  const skippedKeys: CalibrationParameterKey[] = []

  for (const definition of CALIBRATION_PARAMETERS) {
    const value = values[definition.key]
    if (value === undefined) continue
    if (typeof defaults[definition.key] === 'number') {
      next[definition.key] = value
      appliedKeys.push(definition.key)
    } else {
      skippedKeys.push(definition.key)
    }
  }

  return {
    params: sanitizeTemplateParams(templateId, next),
    appliedKeys,
    skippedKeys,
  }
}

export function applyCalibrationToAllTemplates(
  profile: DielineCalibrationProfile,
  paramsByTemplate: DielineParamsByTemplate,
): {
  paramsByTemplate: DielineParamsByTemplate
  changedTemplateCount: number
  appliedParameterCount: number
} {
  let changedTemplateCount = 0
  let appliedParameterCount = 0
  const next = { ...paramsByTemplate }

  for (const item of DIELINE_CATALOG) {
    const result = applyCalibrationToParams(profile, item.id, paramsByTemplate[item.id])
    if (result.appliedKeys.length > 0) {
      next[item.id] = result.params
      changedTemplateCount += 1
      appliedParameterCount += result.appliedKeys.length
    }
  }

  return { paramsByTemplate: next, changedTemplateCount, appliedParameterCount }
}

export function captureCurrentTemplateCalibration(
  profile: DielineCalibrationProfile,
  templateId: V2TemplateId,
  params: DielineTemplateParams,
  now: string,
): DielineCalibrationProfile {
  const defaults = DEFAULT_TEMPLATE_PARAMS[templateId]
  const override: CalibrationValues = {}
  for (const definition of CALIBRATION_PARAMETERS) {
    const value = params[definition.key]
    if (typeof defaults[definition.key] === 'number' && typeof value === 'number') {
      override[definition.key] = Math.min(
        definition.max,
        Math.max(definition.min, value),
      )
    }
  }
  return {
    ...profile,
    templateOverrides: {
      ...profile.templateOverrides,
      [templateId]: override,
    },
    updatedAt: now,
  }
}

export function calibrationProfileWarnings(
  profile: DielineCalibrationProfile,
): string[] {
  const warnings: string[] = []
  if (profile.status === 'preview') {
    warnings.push('当前校准档案仍是报价预览状态，生产前需工厂确认。')
  }
  if (profile.status !== 'preview' && !profile.factoryName.trim()) {
    warnings.push('已标记工厂确认/生产批准，但尚未填写工厂名称。')
  }
  if (profile.status !== 'preview' && !profile.confirmedBy.trim()) {
    warnings.push('已标记工厂确认/生产批准，但尚未填写确认人。')
  }
  if (profile.status !== 'preview' && !profile.confirmedAt.trim()) {
    warnings.push('已标记工厂确认/生产批准，但尚未填写确认日期。')
  }
  return warnings
}
