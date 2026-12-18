import { describe, expect, it } from 'vitest'

import {
  duplicateDielineProject,
  exportDielineProjectJson,
  importDielineProjectJson,
  moveProjectComponent,
  parseDielineProjects,
  projectComponentSummary,
  type DielineProject,
} from '@/lib/dieline/projects'

const project = (): DielineProject => ({
  schemaVersion: 1,
  id: 'project-1',
  name: '游戏 A 全套部件',
  notes: '客户确认版',
  components: [
    {
      id: 'component-box',
      name: '外盒',
      gameName: '游戏 A',
      templateId: 'drawer',
      params: { lengthMm: 300, widthMm: 300, heightMm: 70, boardThicknessMm: 2 },
      materialId: 'greyboard-20',
      quantity: 1,
      notes: '抽屉盒',
      updatedAt: '2026-12-18',
    },
    {
      id: 'component-cards',
      name: '卡牌',
      gameName: '游戏 A',
      templateId: 'card',
      params: { widthMm: 63, heightMm: 88, radiusMm: 3, bleedMm: 3, safeMm: 3 },
      materialId: 'coated-card-300',
      quantity: 110,
      notes: '',
      updatedAt: '2026-12-18',
    },
    {
      id: 'component-manual-b',
      name: '说明书',
      gameName: '游戏 B',
      templateId: 'leaflet',
      params: { pageWidthMm: 140, pageHeightMm: 200, foldType: 'saddle_booklet', pages: 16 },
      materialId: 'coated-paper-128',
      quantity: 1,
      notes: '',
      updatedAt: '2026-12-18',
    },
  ],
  createdAt: '2026-12-18',
  updatedAt: '2026-12-18',
})

describe('dieline project-level saving', () => {
  it('parses projects and sanitizes component params to template defaults', () => {
    const raw = project()
    raw.components[0].params = {
      lengthMm: 300,
      widthMm: 'bad',
      injected: 'x',
    } as never
    const parsed = parseDielineProjects(JSON.stringify([raw, raw]))
    expect(parsed).toHaveLength(1)
    expect(parsed[0].components).toHaveLength(3)
    expect(parsed[0].components[0].params.lengthMm).toBe(300)
    expect(typeof parsed[0].components[0].params.widthMm).toBe('number')
    expect(parsed[0].components[0].params).not.toHaveProperty('injected')
  })

  it('rejects invalid projects, duplicate components and oversized imports', () => {
    expect(parseDielineProjects('not json')).toEqual([])
    expect(parseDielineProjects(JSON.stringify([{ schemaVersion: 1, id: 'x' }]))).toEqual([])

    const duplicated = project()
    duplicated.components.push({ ...duplicated.components[0] })
    expect(parseDielineProjects(JSON.stringify([duplicated]))[0].components).toHaveLength(3)

    expect(importDielineProjectJson('x'.repeat(256 * 1024 + 1))).toMatchObject({ ok: false })
    expect(importDielineProjectJson(JSON.stringify({ schemaVersion: 2 }))).toMatchObject({
      ok: false,
    })
  })

  it('exports and imports a complete multi-component project', () => {
    const result = importDielineProjectJson(exportDielineProjectJson(project()))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.project.name).toBe('游戏 A 全套部件')
    expect(result.project.components.map((component) => component.templateId)).toEqual([
      'drawer',
      'card',
      'leaflet',
    ])
    expect(result.project.components[1].materialId).toBe('coated-card-300')
    expect(result.project.components[1].quantity).toBe(110)
  })

  it('moves components without mutating the original order', () => {
    const components = project().components
    const moved = moveProjectComponent(components, 'component-cards', -1)
    expect(moved.map((component) => component.id)).toEqual([
      'component-cards',
      'component-box',
      'component-manual-b',
    ])
    expect(components[0].id).toBe('component-box')
    expect(moveProjectComponent(components, 'component-box', -1)).toBe(components)
  })

  it('duplicates a project with independent component params', () => {
    const original = project()
    const copy = duplicateDielineProject(original, 'project-2', '2026-12-19')
    expect(copy.id).toBe('project-2')
    expect(copy.name).toContain('副本')
    expect(copy.components[0].id).not.toBe(original.components[0].id)
    copy.components[0].params.lengthMm = 999
    expect(original.components[0].params.lengthMm).toBe(300)
  })

  it('summarizes components, quantities, templates and games separately', () => {
    expect(projectComponentSummary(project())).toEqual({
      componentCount: 3,
      totalQuantity: 112,
      templateCount: 3,
      gameCount: 2,
    })
  })
})
