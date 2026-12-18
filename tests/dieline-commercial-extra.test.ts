import { describe, expect, it } from 'vitest'

import { dielineDocToPdf } from '@/lib/dieline/pdf-v2'
import {
  DEFAULT_TEMPLATE_PARAMS,
  defaultParamsByTemplate,
  parseSavedToolState,
} from '@/lib/dieline/presets'
import { dielineDocToDxfZip, dielineDocToSvgZip, sheetToDxf, sheetToSvg } from '@/lib/dieline/svg-dxf'
import {
  buildBusinessCardDieline,
  buildEnvelopeDieline,
  buildFlyerDieline,
  buildLabelDieline,
  buildPostcardDieline,
  buildStickerSheetDieline,
  buildWrappingPaperDieline,
} from '@/lib/dieline/templates-commercial-extra'
import { DIELINE_CATALOG } from '@/lib/dieline/types'

const docs = () => [
  buildLabelDieline({ widthMm: 80, heightMm: 50 }),
  buildStickerSheetDieline({ sheetWidthMm: 210, sheetHeightMm: 297 }),
  buildEnvelopeDieline({ widthMm: 220, heightMm: 110 }),
  buildBusinessCardDieline({ widthMm: 90, heightMm: 54 }),
  buildFlyerDieline({ widthMm: 210, heightMm: 297 }),
  buildPostcardDieline({ widthMm: 148, heightMm: 105 }),
  buildWrappingPaperDieline({ widthMm: 700, heightMm: 500 }),
]

describe('commercial print template completion batch', () => {
  it('registers seven commercial templates and completes the 46-template catalog', () => {
    const ids = docs().map((doc) => doc.templateId)
    expect(ids).toHaveLength(7)
    expect(new Set(ids).size).toBe(7)
    for (const id of ids) {
      expect(DIELINE_CATALOG.some((item) => item.id === id && item.category === 'commercial')).toBe(true)
      expect(DEFAULT_TEMPLATE_PARAMS[id]).toBeTruthy()
      expect(defaultParamsByTemplate()[id]).toEqual(DEFAULT_TEMPLATE_PARAMS[id])
    }
    expect(DIELINE_CATALOG).toHaveLength(46)
  })

  it('builds complete commercial geometry with factory-confirmation warnings', () => {
    const byId = Object.fromEntries(docs().map((doc) => [doc.templateId, doc]))
    expect(byId.label.sheets[0].paths?.some((path) => path.layer === 'CUT')).toBe(true)
    expect(byId.sticker_sheet.finishedSizeLabel).toContain('3×5=15 枚')
    expect(byId.sticker_sheet.sheets[0].paths?.filter((path) => path.layer === 'CUT')).toHaveLength(15)
    expect(byId.envelope.sheets[0].creases).toHaveLength(4)
    expect(byId.envelope.sheets[0].glueAreas).toHaveLength(4)
    expect(byId.business_card.sheets.map((sheet) => sheet.partCode)).toEqual(['CARD_FRONT', 'CARD_BACK'])
    expect(byId.flyer.sheets.map((sheet) => sheet.partCode)).toEqual(['FLYER_FRONT', 'FLYER_BACK'])
    expect((byId.postcard.sheets[1].guides ?? []).length).toBeGreaterThan(3)
    expect(byId.wrapping_paper.finishedSizeLabel).toContain('循环 100×100 mm')
    expect(byId.wrapping_paper.sheets[0].labels ?? []).toHaveLength(35)

    for (const doc of docs()) {
      expect(doc.preview3d?.kind).toBe('commercial_extra')
      expect(doc.netAreaM2).toBeGreaterThan(0)
      expect(doc.warnings.join(' ')).toMatch(/待印厂.*确认/)
      for (const sheet of doc.sheets) {
        expect(sheet.widthMm).toBeGreaterThan(0)
        expect(sheet.heightMm).toBeGreaterThan(0)
        expect(sheet.cutPolygons.length + (sheet.paths ?? []).filter((path) => path.layer === 'CUT').length).toBeGreaterThan(0)
      }
    }
  })

  it('supports sticker shapes and envelope windows', () => {
    for (const shape of ['circle', 'square', 'rounded', 'hex'] as const) {
      const doc = buildStickerSheetDieline({
        sheetWidthMm: 210,
        sheetHeightMm: 297,
        shape,
      })
      expect(doc.sheets[0].paths?.filter((path) => path.layer === 'CUT')).toHaveLength(15)
    }
    const envelope = buildEnvelopeDieline({
      widthMm: 220,
      heightMm: 110,
      windowWidthMm: 90,
      windowHeightMm: 45,
    })
    expect(envelope.finishedSizeLabel).toContain('开窗 90×45 mm')
    expect(envelope.sheets[0].roundedRects.some((rect) => rect.layer === 'CUT')).toBe(true)
  })

  it('exports every commercial template through SVG, DXF, ZIP and PDF', async () => {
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

  it('validates layout limits and restores parameters independently', () => {
    expect(() =>
      buildStickerSheetDieline({
        sheetWidthMm: 100,
        sheetHeightMm: 100,
        stickerWidthMm: 90,
        stickerHeightMm: 90,
        marginMm: 20,
      }),
    ).toThrow('无法排版')
    expect(() =>
      buildEnvelopeDieline({ widthMm: 120, heightMm: 80, windowWidthMm: 110 }),
    ).toThrow()
    expect(() =>
      buildWrappingPaperDieline({ widthMm: 300, heightMm: 300, repeatWidthMm: 400 }),
    ).toThrow()

    const paramsByTemplate = defaultParamsByTemplate()
    paramsByTemplate.sticker_sheet = {
      ...paramsByTemplate.sticker_sheet,
      stickerShape: 'hex',
      stickerWidthMm: 50,
    }
    paramsByTemplate.envelope = { ...paramsByTemplate.envelope, windowWidthMm: 90 }
    const restored = parseSavedToolState(
      JSON.stringify({
        schemaVersion: 3,
        templateId: 'sticker_sheet',
        paramsByTemplate,
        layers: {},
        pdfMode: 'annotated',
        category: 'commercial',
        search: 'sticker',
      }),
    )
    expect(restored?.paramsByTemplate.sticker_sheet.stickerShape).toBe('hex')
    expect(restored?.paramsByTemplate.sticker_sheet.stickerWidthMm).toBe(50)
    expect(restored?.paramsByTemplate.label.widthMm).toBe(80)
    expect(restored?.paramsByTemplate.envelope.windowWidthMm).toBe(90)
  })
})
