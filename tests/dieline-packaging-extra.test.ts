import { describe, expect, it } from 'vitest'

import { dielineDocToPdf } from '@/lib/dieline/pdf-v2'
import {
  DEFAULT_TEMPLATE_PARAMS,
  defaultParamsByTemplate,
  parseSavedToolState,
  presetParamsForTemplate,
} from '@/lib/dieline/presets'
import { dielineDocToDxfZip, dielineDocToSvgZip, sheetToDxf, sheetToSvg } from '@/lib/dieline/svg-dxf'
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
import { DIELINE_CATALOG } from '@/lib/dieline/types'

const docs = () => [
  buildAutoBottomDieline({ lengthMm: 120, widthMm: 80, heightMm: 60 }),
  buildTelescopicDieline({ lengthMm: 180, widthMm: 130, heightMm: 70, lidDepthMm: 55 }),
  buildFefco0427Dieline({ lengthMm: 240, widthMm: 170, heightMm: 55 }),
  buildGableDieline({ lengthMm: 180, widthMm: 120, heightMm: 160 }),
  buildSleeveDieline({ lengthMm: 150, widthMm: 100, heightMm: 60 }),
  buildTraySleeveDieline({ lengthMm: 180, widthMm: 130, heightMm: 50 }),
  buildHexBoxDieline({ sideMm: 60, heightMm: 90 }),
  buildOctagonBoxDieline({ sideMm: 45, heightMm: 90 }),
  buildTubeBoxDieline({ diameterMm: 90, heightMm: 180 }),
  buildTriangleBoxDieline({ sideMm: 90, lengthMm: 220 }),
]

describe('packaging template completion batch', () => {
  it('registers ten additional packaging templates with independent defaults', () => {
    const ids = docs().map((doc) => doc.templateId)
    expect(ids).toHaveLength(10)
    expect(new Set(ids).size).toBe(10)
    for (const id of ids) {
      expect(DIELINE_CATALOG.some((item) => item.id === id && item.category === 'packaging')).toBe(true)
      expect(DEFAULT_TEMPLATE_PARAMS[id]).toBeTruthy()
      expect(defaultParamsByTemplate()[id]).toEqual(DEFAULT_TEMPLATE_PARAMS[id])
    }
    expect(DIELINE_CATALOG).toHaveLength(32)
  })

  it('builds complete multi-part geometry with factory-confirmation warnings', () => {
    const byId = Object.fromEntries(docs().map((doc) => [doc.templateId, doc]))
    expect(byId.telescopic.sheets.map((sheet) => sheet.partCode)).toEqual([
      'FULL_LID_WRAP',
      'BASE_WRAP',
      'FULL_LID_CORE',
      'BASE_CORE',
    ])
    expect(byId.tray_sleeve.sheets).toHaveLength(3)
    expect(byId.hex_box.sheets).toHaveLength(3)
    expect(byId.octagon_box.sheets).toHaveLength(3)
    expect(byId.tube_box.sheets).toHaveLength(3)
    expect(byId.triangle_box.sheets).toHaveLength(3)
    for (const doc of docs()) {
      expect(doc.preview3d?.kind).toBe('packaging_extra')
      expect(doc.netAreaM2).toBeGreaterThan(0)
      expect(doc.warnings.join(' ')).toMatch(/待.*确认|待打样/)
      for (const sheet of doc.sheets) {
        expect(sheet.widthMm).toBeGreaterThan(0)
        expect(sheet.heightMm).toBeGreaterThan(0)
        expect(sheet.cutPolygons.length + sheet.circles.length).toBeGreaterThan(0)
      }
    }
  })

  it('exports every new template through SVG, DXF, ZIP and PDF', async () => {
    for (const doc of docs()) {
      expect(sheetToSvg(doc, 0)).toContain('<svg')
      expect(sheetToDxf(doc, 0)).toContain('SECTION')
      expect((await dielineDocToSvgZip(doc).arrayBuffer()).byteLength).toBeGreaterThan(100)
      expect((await dielineDocToDxfZip(doc).arrayBuffer()).byteLength).toBeGreaterThan(100)
      const pdf = Buffer.from(await dielineDocToPdf(doc, { mode: 'production' }).arrayBuffer())
      expect(pdf.subarray(0, 4).toString()).toBe('%PDF')
      expect(pdf.toString('latin1')).toContain('/OCProperties')
    }
  })

  it('validates structural limits instead of producing impossible geometry', () => {
    expect(() =>
      buildTelescopicDieline({ lengthMm: 180, widthMm: 130, heightMm: 70, lidDepthMm: 70 }),
    ).toThrow('全盖深度须小于总高')
    expect(() => buildTubeBoxDieline({ diameterMm: 20, heightMm: 180 })).toThrow()
    expect(() => buildGableDieline({ lengthMm: 180, widthMm: 120, heightMm: 160, handleHeightMm: 10 })).toThrow()
  })

  it('restores saved per-template params and maps legacy flat preset keys', () => {
    const paramsByTemplate = defaultParamsByTemplate()
    paramsByTemplate.hex_box = { ...paramsByTemplate.hex_box, sideMm: 72 }
    const restored = parseSavedToolState(
      JSON.stringify({
        schemaVersion: 3,
        templateId: 'hex_box',
        paramsByTemplate,
        layers: {},
        pdfMode: 'production',
        category: 'packaging',
        search: 'hex',
      }),
    )
    expect(restored?.paramsByTemplate.hex_box.sideMm).toBe(72)
    expect(restored?.paramsByTemplate.octagon_box.sideMm).toBe(45)

    const mapped = presetParamsForTemplate({
      schemaVersion: 2,
      id: 'legacy',
      name: 'legacy',
      templateId: 'drawer',
      params: { v2L: 161, v2W: 111, v2H: 51, v2Clearance: 2.2, v2ThumbNotch: false },
      updatedAt: '2026-12-18T00:00:00.000Z',
    })
    expect(mapped).toMatchObject({ lengthMm: 161, widthMm: 111, heightMm: 51, clearanceMm: 2.2, thumbNotch: false })
  })
})
