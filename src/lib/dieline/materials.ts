import { z } from 'zod'

import type { V2TemplateId } from './types'

type DielineParamValue = string | number | boolean

export type DielineMaterial = {
  id: string
  name: string
  category: string
  gsm?: number
  thicknessMm: number
  note: string
  custom?: boolean
}

export const MAX_CUSTOM_MATERIALS = 50

export const BUILTIN_MATERIALS: DielineMaterial[] = [
  { id: 'white-card-250', name: '白卡 250g', category: '纸卡', gsm: 250, thicknessMm: 0.32, note: '纸卡盒常用，建议厚度可改' },
  { id: 'white-card-300', name: '白卡 300g', category: '纸卡', gsm: 300, thicknessMm: 0.4, note: '用户默认纸卡盒材料' },
  { id: 'white-card-350', name: '白卡 350g', category: '纸卡', gsm: 350, thicknessMm: 0.46, note: '较硬纸卡盒/吊牌' },
  { id: 'coated-card-300', name: '铜版卡 300g', category: '纸卡', gsm: 300, thicknessMm: 0.36, note: '用户默认卡牌材料' },
  { id: 'black-card-300', name: '黑卡 300g', category: '纸卡', gsm: 300, thicknessMm: 0.4, note: '黑芯/黑卡效果待打样确认' },
  { id: 'kraft-card-300', name: '牛皮卡 300g', category: '纸卡', gsm: 300, thicknessMm: 0.42, note: '牛皮纸盒/吊牌' },
  { id: 'coated-paper-128', name: '铜版纸 128g', category: '印刷纸', gsm: 128, thicknessMm: 0.11, note: '用户默认说明书材料' },
  { id: 'coated-paper-157', name: '铜版纸 157g', category: '印刷纸', gsm: 157, thicknessMm: 0.14, note: '宣传单/说明书' },
  { id: 'coated-paper-200', name: '铜版纸 200g', category: '印刷纸', gsm: 200, thicknessMm: 0.18, note: '护封/腰封/明信片' },
  { id: 'greyboard-15', name: '灰板 1.5mm', category: '灰板', thicknessMm: 1.5, note: '天地盒/棋板芯' },
  { id: 'greyboard-20', name: '灰板 2.0mm', category: '灰板', thicknessMm: 2, note: '桌游棋板/玩家面板常用' },
  { id: 'greyboard-25', name: '灰板 2.5mm', category: '灰板', thicknessMm: 2.5, note: '精装书壳/厚棋板' },
  { id: 'blue-board-20', name: '蓝板 2.0mm', category: '灰板', thicknessMm: 2, note: '拼图/棋板芯，硬度待确认' },
  { id: 'corrugated-e', name: 'E 坑瓦楞约 1.5mm', category: '瓦楞', thicknessMm: 1.5, note: '飞机盒/邮寄盒，实际厚度待确认' },
  { id: 'corrugated-b', name: 'B 坑瓦楞约 3mm', category: '瓦楞', thicknessMm: 3, note: '运输箱/邮寄盒，实际厚度待确认' },
  { id: 'corrugated-a', name: 'A 坑瓦楞约 5mm', category: '瓦楞', thicknessMm: 5, note: '重型运输箱，实际厚度待确认' },
]

const MaterialSchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().trim().min(1).max(60),
  category: z.string().trim().min(1).max(30),
  gsm: z.number().min(30).max(2000).optional(),
  thicknessMm: z.number().min(0.03).max(12),
  note: z.string().max(160).optional().default('自定义材料，厚度为建议值'),
})

export function sanitizeCustomMaterials(value: unknown): DielineMaterial[] {
  if (!Array.isArray(value)) return []
  const seen = new Set(BUILTIN_MATERIALS.map((material) => material.id))
  const result: DielineMaterial[] = []
  for (const item of value) {
    const parsed = MaterialSchema.safeParse(item)
    if (!parsed.success || seen.has(parsed.data.id)) continue
    seen.add(parsed.data.id)
    result.push({ ...parsed.data, custom: true })
    if (result.length >= MAX_CUSTOM_MATERIALS) break
  }
  return result
}

export function parseCustomMaterials(raw: string | null): DielineMaterial[] {
  if (!raw) return []
  try {
    return sanitizeCustomMaterials(JSON.parse(raw) as unknown)
  } catch {
    return []
  }
}

export type MaterialByTemplate = Partial<Record<V2TemplateId, string>>

export function sanitizeMaterialByTemplate(
  value: unknown,
  validTemplates: readonly V2TemplateId[],
  materials: DielineMaterial[],
): MaterialByTemplate {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const templateSet = new Set(validTemplates)
  const materialSet = new Set(materials.map((material) => material.id))
  const result: MaterialByTemplate = {}
  for (const [templateId, materialId] of Object.entries(value as Record<string, unknown>)) {
    if (templateSet.has(templateId as V2TemplateId) && typeof materialId === 'string' && materialSet.has(materialId)) {
      result[templateId as V2TemplateId] = materialId
    }
  }
  return result
}

const THICKNESS_PARAM_RANGES: Array<{ key: string; min: number; max: number }> = [
  { key: 'boardThicknessMm', min: 0.8, max: 4 },
  { key: 'fluteThicknessMm', min: 1, max: 8 },
  { key: 'paperThicknessMm', min: 0.05, max: 0.5 },
  { key: 'thicknessMm', min: 0.05, max: 5 },
]

export function applyMaterialToParams(
  params: Record<string, DielineParamValue>,
  material: DielineMaterial,
): { params: Record<string, DielineParamValue>; appliedKeys: string[]; compatible: boolean } {
  const target = THICKNESS_PARAM_RANGES.find(
    (item) =>
      typeof params[item.key] === 'number' &&
      material.thicknessMm >= item.min &&
      material.thicknessMm <= item.max,
  )
  if (!target) return { params: { ...params }, appliedKeys: [], compatible: false }
  return {
    params: { ...params, [target.key]: material.thicknessMm },
    appliedKeys: [target.key],
    compatible: true,
  }
}

export function toggleFavoriteTemplate(
  favorites: V2TemplateId[],
  templateId: V2TemplateId,
): V2TemplateId[] {
  return favorites.includes(templateId)
    ? favorites.filter((id) => id !== templateId)
    : [...favorites, templateId]
}

export function sanitizeFavoriteTemplates(
  value: unknown,
  validTemplates: readonly V2TemplateId[],
): V2TemplateId[] {
  if (!Array.isArray(value)) return []
  const valid = new Set(validTemplates)
  return [...new Set(value.filter((id): id is V2TemplateId => valid.has(id as V2TemplateId)))]
}
