import { z } from 'zod'

import type { V2TemplateId } from './types'

export const USER_PRESETS_STORAGE_KEY = 'haochi-dieline-user-presets-v2'
export const TOOL_STATE_STORAGE_KEY = 'haochi-dieline-tool-state-v2'
export const MAX_USER_PRESETS = 50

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
] as const

export const DielinePresetSchema = z.object({
  schemaVersion: z.literal(2),
  id: z.string().min(1).max(80),
  name: z.string().trim().min(1).max(80),
  templateId: z.enum(VALID_TEMPLATES),
  params: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])),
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

export type SavedToolState = {
  schemaVersion: 2
  templateId: V2TemplateId
  params: Record<string, number | string | boolean>
}

export function parseSavedToolState(raw: string | null): SavedToolState | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    const check = z
      .object({
        schemaVersion: z.literal(2),
        templateId: z.enum(VALID_TEMPLATES),
        params: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])),
      })
      .safeParse(parsed)
    return check.success ? check.data : null
  } catch {
    return null
  }
}
