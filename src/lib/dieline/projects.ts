import { z } from 'zod'

import {
  sanitizeTemplateParams,
  type DielineTemplateParams,
} from './presets'
import { DIELINE_CATALOG, type V2TemplateId } from './types'

export const DIELINE_PROJECTS_STORAGE_KEY = 'haochi-dieline-projects-v1'
export const MAX_DIELINE_PROJECTS = 100
export const MAX_PROJECT_COMPONENTS = 100
export const MAX_PROJECT_IMPORT_BYTES = 256 * 1024

export type DielineProjectComponent = {
  id: string
  name: string
  gameName: string
  templateId: V2TemplateId
  params: DielineTemplateParams
  materialId?: string
  quantity: number
  notes: string
  updatedAt: string
}

export type DielineProject = {
  schemaVersion: 1
  id: string
  name: string
  notes: string
  components: DielineProjectComponent[]
  createdAt: string
  updatedAt: string
  dbRevision?: number
  dbUpdatedAt?: string
  updatedByName?: string
}

const TEMPLATE_IDS = DIELINE_CATALOG.map((item) => item.id) as [V2TemplateId, ...V2TemplateId[]]

const ParamRecordSchema = z
  .record(z.string().max(60), z.union([z.number().finite(), z.string().max(80), z.boolean()]))
  .refine((params) => Object.keys(params).length <= 80, '参数数量过多')

const ComponentSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().trim().min(1).max(100),
  gameName: z.string().trim().max(100).optional().default(''),
  templateId: z.enum(TEMPLATE_IDS),
  params: ParamRecordSchema,
  materialId: z.string().min(1).max(100).optional(),
  quantity: z.number().int().min(1).max(100000).optional().default(1),
  notes: z.string().max(500).optional().default(''),
  updatedAt: z.string().max(40).optional().default(''),
})

export const DielineProjectSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().min(1).max(100),
  name: z.string().trim().min(1).max(120),
  notes: z.string().max(1000).optional().default(''),
  components: z.array(ComponentSchema).max(MAX_PROJECT_COMPONENTS),
  createdAt: z.string().max(40).optional().default(''),
  updatedAt: z.string().max(40).optional().default(''),
  dbRevision: z.number().int().min(1).optional(),
  dbUpdatedAt: z.string().max(40).optional(),
  updatedByName: z.string().max(80).optional(),
})

export function validateDielineProject(value: unknown): DielineProject | null {
  const parsed = DielineProjectSchema.safeParse(value)
  if (!parsed.success) return null
  const seen = new Set<string>()
  const components: DielineProjectComponent[] = []
  for (const component of parsed.data.components) {
    if (seen.has(component.id)) continue
    seen.add(component.id)
    components.push({
      ...component,
      params: sanitizeTemplateParams(component.templateId, component.params),
    })
  }
  return { ...parsed.data, components }
}

export function parseDielineProjects(raw: string | null): DielineProject[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const seen = new Set<string>()
    const projects: DielineProject[] = []
    for (const item of parsed) {
      const project = validateDielineProject(item)
      if (!project || seen.has(project.id)) continue
      seen.add(project.id)
      projects.push(project)
      if (projects.length >= MAX_DIELINE_PROJECTS) break
    }
    return projects
  } catch {
    return []
  }
}

export function exportDielineProjectJson(project: DielineProject): string {
  return JSON.stringify(project, null, 2)
}

export function importDielineProjectJson(
  raw: string,
): { ok: true; project: DielineProject } | { ok: false; error: string } {
  if (new TextEncoder().encode(raw).length > MAX_PROJECT_IMPORT_BYTES) {
    return { ok: false, error: '项目 JSON 文件过大（上限 256KB）' }
  }
  try {
    const project = validateDielineProject(JSON.parse(raw) as unknown)
    if (!project) return { ok: false, error: '项目 JSON 格式不符合规范或包含非法模板/参数' }
    return { ok: true, project }
  } catch {
    return { ok: false, error: '无法解析项目 JSON 文件' }
  }
}

export function moveProjectComponent(
  components: DielineProjectComponent[],
  componentId: string,
  direction: -1 | 1,
): DielineProjectComponent[] {
  const index = components.findIndex((component) => component.id === componentId)
  const target = index + direction
  if (index < 0 || target < 0 || target >= components.length) return components
  const next = [...components]
  const [component] = next.splice(index, 1)
  next.splice(target, 0, component)
  return next
}

export function duplicateDielineProject(
  project: DielineProject,
  id: string,
  now: string,
): DielineProject {
  return {
    ...project,
    id,
    dbRevision: undefined,
    dbUpdatedAt: undefined,
    updatedByName: undefined,
    name: `${project.name} 副本`,
    components: project.components.map((component) => ({
      ...component,
      id: `${component.id}-${id}`,
      params: { ...component.params },
      updatedAt: now,
    })),
    createdAt: now,
    updatedAt: now,
  }
}

export function projectComponentSummary(project: DielineProject): {
  componentCount: number
  totalQuantity: number
  templateCount: number
  gameCount: number
} {
  return {
    componentCount: project.components.length,
    totalQuantity: project.components.reduce((sum, component) => sum + component.quantity, 0),
    templateCount: new Set(project.components.map((component) => component.templateId)).size,
    gameCount: new Set(
      project.components.map((component) => component.gameName.trim()).filter(Boolean),
    ).size,
  }
}


export function mergeDatabaseProjects(
  localProjects: DielineProject[],
  databaseProjects: DielineProject[],
): DielineProject[] {
  const databaseIds = new Set(databaseProjects.map((project) => project.id))
  return [
    ...databaseProjects,
    ...localProjects.filter((project) => !databaseIds.has(project.id)),
  ].slice(0, MAX_DIELINE_PROJECTS)
}

export function changedProjects(
  previous: DielineProject[],
  next: DielineProject[],
): DielineProject[] {
  const previousById = new Map(previous.map((project) => [project.id, project]))
  return next.filter((project) => {
    const old = previousById.get(project.id)
    if (!old) return true
    const comparable = (item: DielineProject) =>
      JSON.stringify({
        ...item,
        dbRevision: undefined,
        dbUpdatedAt: undefined,
        updatedByName: undefined,
      })
    return comparable(old) !== comparable(project)
  })
}
