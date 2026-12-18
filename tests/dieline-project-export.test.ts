import { describe, expect, it } from 'vitest'

import { buildDielineDocument } from '@/lib/dieline/build-document'
import { DEFAULT_TEMPLATE_PARAMS } from '@/lib/dieline/presets'
import { exportDielineProjectPack } from '@/lib/dieline/project-export'
import type { DielineProject } from '@/lib/dieline/projects'
import { DIELINE_CATALOG } from '@/lib/dieline/types'

const project = (): DielineProject => ({
  schemaVersion: 1,
  id: 'project-export-1',
  name: '游戏 A / 全套:部件',
  notes: '工厂确认版',
  components: [
    {
      id: 'component-box',
      name: '外盒',
      gameName: '游戏 A',
      templateId: 'drawer',
      params: { ...DEFAULT_TEMPLATE_PARAMS.drawer },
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
      params: { ...DEFAULT_TEMPLATE_PARAMS.card },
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
      params: { ...DEFAULT_TEMPLATE_PARAMS.leaflet },
      materialId: 'coated-paper-128',
      quantity: 1,
      notes: '',
      updatedAt: '2026-12-18',
    },
  ],
  createdAt: '2026-12-18',
  updatedAt: '2026-12-18',
})

describe('whole-project dieline export', () => {
  it('builds every catalog template from persisted default params', () => {
    expect(DIELINE_CATALOG).toHaveLength(46)
    for (const item of DIELINE_CATALOG) {
      const doc = buildDielineDocument(item.id, DEFAULT_TEMPLATE_PARAMS[item.id])
      expect(doc.templateId).toBe(item.id)
      expect(doc.sheets.length).toBeGreaterThan(0)
      expect(doc.fileBase.length).toBeGreaterThan(0)
    }
  })

  it('exports separate game/component folders with PDF, SVG, DXF and manifests', async () => {
    const result = await exportDielineProjectPack(project(), {
      exportedAt: '2026-12-18T00:00:00.000Z',
      materialNames: {
        'greyboard-20': '灰板 2.0mm',
        'coated-card-300': '铜版卡 300g',
        'coated-paper-128': '铜版纸 128g',
      },
    })

    expect(result.componentCount).toBe(3)
    expect(result.fileName).toBe('游戏 A - 全套-部件-dieline-pack.zip')
    expect(result.manifest.components.map((component) => component.gameName)).toEqual([
      '游戏 A',
      '游戏 A',
      '游戏 B',
    ])
    expect(result.manifest.components[1].materialName).toBe('铜版卡 300g')
    expect(result.manifest.components[1].quantity).toBe(110)

    const bytes = new Uint8Array(await result.blob.arrayBuffer())
    const text = new TextDecoder().decode(bytes)
    expect(bytes[0]).toBe(0x50) // P
    expect(bytes[1]).toBe(0x4b) // K
    expect(text).toContain('00-README.txt')
    expect(text).toContain('00-project-manifest.json')
    expect(text).toContain('00-project.json')
    expect(text).toContain('01-游戏 A-外盒-drawer/')
    expect(text).toContain('02-游戏 A-卡牌-card/')
    expect(text).toContain('03-游戏 B-说明书-leaflet/')
    expect(text).toContain('-annotated.pdf')
    expect(text).toContain('-production.pdf')
    expect(text).toContain('/svg/')
    expect(text).toContain('/dxf/')
    expect(text).toContain('component.json')
    expect(text).toContain('%PDF-')
    expect(result.fileCount).toBeGreaterThan(20)
  })

  it('cancels the whole pack when any component cannot be generated', async () => {
    const invalid = project()
    invalid.components[1].params = { ...invalid.components[1].params, widthMm: 0 }
    await expect(exportDielineProjectPack(invalid)).rejects.toThrow(/整项目导出已取消/)
    await expect(exportDielineProjectPack(invalid)).rejects.toThrow(/卡牌/)
  })

  it('rejects an empty project', async () => {
    const empty = project()
    empty.components = []
    await expect(exportDielineProjectPack(empty)).rejects.toThrow(/还没有部件/)
  })
})
