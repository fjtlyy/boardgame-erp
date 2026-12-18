import { describe, expect, it } from 'vitest'

import { dielineDocToPdf } from '@/lib/dieline/pdf-v2'
import {
  DEFAULT_TEMPLATE_PARAMS,
  defaultParamsByTemplate,
  parseSavedToolState,
} from '@/lib/dieline/presets'
import { dielineDocToDxfZip, dielineDocToSvgZip, sheetToDxf, sheetToSvg } from '@/lib/dieline/svg-dxf'
import {
  buildAccordionManualDieline,
  buildBookletCoverDieline,
  buildDustJacketDieline,
  buildHardcoverCaseDieline,
  buildPerfectBoundDieline,
  buildSingleSheetManualDieline,
  buildSpiralBookDieline,
} from '@/lib/dieline/templates-publishing-extra'
import { DIELINE_CATALOG } from '@/lib/dieline/types'

const docs = () => [
  buildPerfectBoundDieline({ pageWidthMm: 170, pageHeightMm: 240 }),
  buildHardcoverCaseDieline({ trimWidthMm: 170, trimHeightMm: 240 }),
  buildDustJacketDieline({ bookWidthMm: 170, bookHeightMm: 240 }),
  buildSpiralBookDieline({ pageWidthMm: 210, pageHeightMm: 297 }),
  buildAccordionManualDieline({ panelWidthMm: 100, panelHeightMm: 180 }),
  buildSingleSheetManualDieline({ widthMm: 420, heightMm: 297 }),
  buildBookletCoverDieline({ pageWidthMm: 170, pageHeightMm: 240 }),
]

describe('publishing template completion batch', () => {
  it('registers seven publishing templates with independent defaults', () => {
    const ids = docs().map((doc) => doc.templateId)
    expect(ids).toHaveLength(7)
    expect(new Set(ids).size).toBe(7)
    for (const id of ids) {
      expect(DIELINE_CATALOG.some((item) => item.id === id && item.category === 'publishing')).toBe(true)
      expect(DEFAULT_TEMPLATE_PARAMS[id]).toBeTruthy()
      expect(defaultParamsByTemplate()[id]).toEqual(DEFAULT_TEMPLATE_PARAMS[id])
    }
    expect(DIELINE_CATALOG).toHaveLength(46)
  })

  it('builds complete book geometry with factory-confirmation warnings', () => {
    const byId = Object.fromEntries(docs().map((doc) => [doc.templateId, doc]))
    expect(byId.perfect_bound.sheets.map((sheet) => sheet.partCode)).toEqual([
      'PERFECT_COVER',
      'TEXT_BLOCK_PLAN',
    ])
    expect(byId.perfect_bound.finishedSizeLabel).toContain('书脊 6.76 mm')
    expect(byId.hardcover_case.sheets.map((sheet) => sheet.partCode)).toEqual([
      'HARDCOVER_WRAP',
      'HARDCOVER_BOARDS',
      'ENDPAPER',
    ])
    expect(byId.dust_jacket.sheets[0].creases).toHaveLength(4)
    expect(byId.spiral_book.sheets[0].circles.length).toBeGreaterThan(10)
    expect(byId.spiral_book.sheets[0].circles).toHaveLength(byId.spiral_book.sheets[1].circles.length)
    expect(byId.accordion_manual.sheets[0].creases).toHaveLength(5)
    expect(byId.single_sheet_manual.sheets.map((sheet) => sheet.partCode)).toEqual([
      'MANUAL_FRONT',
      'MANUAL_BACK',
    ])
    expect(byId.booklet_cover.sheets[0].creases).toHaveLength(3)

    for (const doc of docs()) {
      expect(doc.preview3d?.kind).toBe('publishing_extra')
      expect(doc.netAreaM2).toBeGreaterThan(0)
      expect(doc.warnings.join(' ')).toMatch(/待.*确认/)
      for (const sheet of doc.sheets) {
        expect(sheet.widthMm).toBeGreaterThan(0)
        expect(sheet.heightMm).toBeGreaterThan(0)
        expect(sheet.cutPolygons.length).toBeGreaterThan(0)
      }
    }
  })

  it('exports every publishing template through SVG, DXF, ZIP and PDF', async () => {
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

  it('validates binding-specific limits', () => {
    expect(() =>
      buildDustJacketDieline({ bookWidthMm: 120, bookHeightMm: 180, flapWidthMm: 120 }),
    ).toThrow('勒口宽度须小于书宽')
    expect(() =>
      buildBookletCoverDieline({ pageWidthMm: 170, pageHeightMm: 240, pages: 30 }),
    ).toThrow('页数须为 4 的倍数')
    expect(() =>
      buildPerfectBoundDieline({ pageWidthMm: 170, pageHeightMm: 240, pages: 20 }),
    ).toThrow()
    expect(() =>
      buildAccordionManualDieline({ panelWidthMm: 100, panelHeightMm: 180, panels: 2 }),
    ).toThrow()
  })

  it('restores publishing parameters independently from saved tool state', () => {
    const paramsByTemplate = defaultParamsByTemplate()
    paramsByTemplate.perfect_bound = { ...paramsByTemplate.perfect_bound, pages: 128 }
    paramsByTemplate.dust_jacket = { ...paramsByTemplate.dust_jacket, flapWidthMm: 90 }
    const restored = parseSavedToolState(
      JSON.stringify({
        schemaVersion: 3,
        templateId: 'perfect_bound',
        paramsByTemplate,
        layers: {},
        pdfMode: 'annotated',
        category: 'publishing',
        search: 'book',
      }),
    )
    expect(restored?.paramsByTemplate.perfect_bound.pages).toBe(128)
    expect(restored?.paramsByTemplate.hardcover_case.spineWidthMm).toBe(18)
    expect(restored?.paramsByTemplate.dust_jacket.flapWidthMm).toBe(90)
  })
})
